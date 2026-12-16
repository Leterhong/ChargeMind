import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { requireCity } from "@/lib/city";
import { diffRequirements } from "@/lib/ai-agent/requirements";
import type { AgentRequirement } from "@/lib/ai-agent/types";

/**
 * V2.7 Phase 1：投资调查与版本基础设施。
 *
 * 约束：
 * - revision 只由服务端在事务内生成（Investigation 行锁），前端不可指定；
 * - 同一 Investigation 下 (investigationId, revision) 唯一；
 * - 历史 AgentTask 的 investigationId 为空，保持兼容，不做猜测回填；
 * - 本阶段只记录需求变更，不做证据继承/重跑判断。
 */

export interface InvestigationVersionSummary {
  taskId: string;
  revision: number;
  status: string;
  rawInput: string | null;
  requirement: AgentRequirement;
  reportId: string | null;
  candidateCount: number;
  createdAt: string;
  reports: Array<{ id: string; title: string; version: number; supersedesId: string | null; createdAt: string }>;
}

export interface InvestigationDetail {
  id: string;
  title: string;
  cityAdcode: string;
  cityName: string;
  status: string;
  currentRevision: number;
  rootRequirement: AgentRequirement;
  createdAt: string;
  updatedAt: string;
  versions: InvestigationVersionSummary[];
  revisions: Array<{
    id: string;
    revision: number;
    taskId: string | null;
    changedFields: string[];
    changeSummary: string;
    previousRequirement: AgentRequirement | null;
    currentRequirement: AgentRequirement;
    createdAt: string;
  }>;
}

function versionRequirement(task: { requirement: unknown }): AgentRequirement {
  return task.requirement as unknown as AgentRequirement;
}

function titleFor(cityName: string, rawInput: string): string {
  const base = rawInput.trim().replace(/\s+/g, " ").slice(0, 60);
  return base.length > 0 ? base : `${cityName}投资调查`;
}

/** 创建调查根（不创建任务）。rootRequirement 为初始结构化需求。 */
export async function createInvestigation(opts: {
  cityAdcode: string;
  title?: string | null;
  rawInput: string;
  requirement: AgentRequirement;
  ownerKey?: string | null;
}): Promise<{ id: string; title: string; currentRevision: number }> {
  const city = await requireCity(opts.cityAdcode);
  const title = (opts.title?.trim() || titleFor(city.name, opts.rawInput)).slice(0, 120);
  const inv = await prisma.investigation.create({
    data: {
      title,
      ownerKey: opts.ownerKey ?? null,
      cityAdcode: city.adcode,
      cityName: city.name,
      rootRequirement: opts.requirement as unknown as object,
      currentRevision: 0,
    },
  });
  return { id: inv.id, title: inv.title, currentRevision: inv.currentRevision };
}

/**
 * 事务内创建下一版本任务。
 * 行锁保证并发请求不会生成重复 revision；parentTaskId 指向上一个版本。
 */
export async function createTaskVersion(opts: {
  cityAdcode: string;
  requirement: AgentRequirement;
  rawInput: string;
  conversationId: string;
  investigationId?: string | null;
  modelConfigId?: string | null;
  budget?: unknown;
  ownerKey?: string | null;
  isAdmin?: boolean;
}): Promise<{ taskId: string; investigationId: string; revision: number; parentTaskId: string | null }> {
  const city = await requireCity(opts.cityAdcode);
  if (opts.requirement.cityKey !== city.adcode) {
    throw Errors.forbidden("需求城市与当前城市不一致，拒绝创建调查版本");
  }

  return prisma.$transaction(async (tx) => {
    let investigationId = opts.investigationId ?? null;
    let previousTask: { id: string; revision: number; requirement: unknown } | null = null;
    let nextRevision: number;

    if (investigationId) {
      // 行锁：同一调查的版本号串行生成
      const rows = await tx.$queryRaw<Array<{ id: string; cityAdcode: string; currentRevision: number; title: string; ownerKey: string | null }>>`
        SELECT "id", "cityAdcode", "currentRevision", "title", "ownerKey"
        FROM "Investigation"
        WHERE "id" = ${investigationId}
        FOR UPDATE
      `;
      const inv = rows[0];
      if (!inv) throw Errors.notFound("投资调查");
      if (inv.cityAdcode !== city.adcode) throw Errors.forbidden("调查不属于当前城市");
      if (!opts.isAdmin && (!opts.ownerKey || inv.ownerKey !== opts.ownerKey)) {
        throw Errors.forbidden("调查不属于当前访问者");
      }
      previousTask = await tx.agentTask.findFirst({
        where: { investigationId },
        orderBy: { revision: "desc" },
        select: { id: true, revision: true, requirement: true },
      });
      nextRevision = inv.currentRevision + 1;
      await tx.investigation.update({ where: { id: investigationId }, data: { currentRevision: nextRevision } });
    } else {
      const inv = await tx.investigation.create({
        data: {
          title: titleFor(city.name, opts.rawInput),
          ownerKey: opts.ownerKey ?? null,
          cityAdcode: city.adcode,
          cityName: city.name,
          rootRequirement: opts.requirement as unknown as object,
          currentRevision: 1,
        },
      });
      investigationId = inv.id;
      nextRevision = 1;
    }

    const previousRequirement = previousTask ? versionRequirement(previousTask) : null;
    const diff = diffRequirements(previousRequirement, opts.requirement);

    const task = await tx.agentTask.create({
      data: {
        ownerKey: opts.ownerKey ?? null,
        conversationId: opts.conversationId,
        investigationId,
        parentTaskId: previousTask?.id ?? null,
        revision: nextRevision,
        rawInput: opts.rawInput.slice(0, 2000),
        requirementVersion: nextRevision,
        cityAdcode: city.adcode,
        requirement: opts.requirement as unknown as object,
        status: "queued",
        plan: [] as unknown as object,
        modelConfigId: opts.modelConfigId ?? null,
        budget: (opts.budget ?? null) as unknown as object,
      },
    });

    await tx.agentRequirementRevision.create({
      data: {
        investigationId,
        taskId: task.id,
        revision: nextRevision,
        previousRequirement: (previousRequirement ?? undefined) as unknown as object,
        currentRequirement: opts.requirement as unknown as object,
        changedFields: diff.changedFields as unknown as object,
        changeSummary: diff.changeSummary,
      },
    });

    return { taskId: task.id, investigationId, revision: nextRevision, parentTaskId: previousTask?.id ?? null };
  });
}

function reportSummary(rows: Array<{ id: string; title: string; version: number; supersedesId: string | null; createdAt: Date }>) {
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    version: r.version,
    supersedesId: r.supersedesId,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function getInvestigationDetail(id: string, cityAdcode: string, opts: { versionLimit?: number; revisionLimit?: number; ownerKey?: string | null; isAdmin?: boolean } = {}): Promise<InvestigationDetail> {
  const inv = await prisma.investigation.findUnique({ where: { id } });
  if (!inv) throw Errors.notFound("投资调查");
  if (inv.cityAdcode !== cityAdcode) throw Errors.forbidden("调查不属于当前城市");
  if (!opts.isAdmin && (!opts.ownerKey || inv.ownerKey !== opts.ownerKey)) throw Errors.forbidden("调查不属于当前访问者");

  const [tasks, revisions] = await Promise.all([
    prisma.agentTask.findMany({
      where: { investigationId: id },
      orderBy: { revision: "desc" },
      take: Math.min(50, Math.max(1, opts.versionLimit ?? 20)),
      select: {
        id: true,
        revision: true,
        status: true,
        rawInput: true,
        requirement: true,
        reportId: true,
        createdAt: true,
        _count: { select: { candidates: true } },
        reports: {
          orderBy: { version: "desc" },
          select: { id: true, title: true, version: true, supersedesId: true, createdAt: true },
        },
      },
    }),
    prisma.agentRequirementRevision.findMany({
      where: { investigationId: id },
      orderBy: { revision: "desc" },
      take: Math.min(50, Math.max(1, opts.revisionLimit ?? 20)),
    }),
  ]);

  return {
    id: inv.id,
    title: inv.title,
    cityAdcode: inv.cityAdcode,
    cityName: inv.cityName,
    status: inv.status,
    currentRevision: inv.currentRevision,
    rootRequirement: inv.rootRequirement as unknown as AgentRequirement,
    createdAt: inv.createdAt.toISOString(),
    updatedAt: inv.updatedAt.toISOString(),
    versions: tasks.map((t) => ({
      taskId: t.id,
      revision: t.revision,
      status: t.status,
      rawInput: t.rawInput,
      requirement: versionRequirement(t),
      reportId: t.reportId,
      candidateCount: t._count.candidates,
      createdAt: t.createdAt.toISOString(),
      reports: reportSummary(t.reports),
    })),
    revisions: revisions.map((r) => ({
      id: r.id,
      revision: r.revision,
      taskId: r.taskId,
      changedFields: r.changedFields as string[],
      changeSummary: r.changeSummary,
      previousRequirement: (r.previousRequirement as unknown as AgentRequirement | null) ?? null,
      currentRequirement: r.currentRequirement as unknown as AgentRequirement,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

export async function listInvestigations(cityAdcode: string, limit = 20, offset = 0, ownerKey?: string | null, admin = false) {
  const rows = await prisma.investigation.findMany({
    where: { cityAdcode, ...(admin ? {} : { ownerKey: ownerKey ?? "__no_owner__" }) },
    orderBy: { updatedAt: "desc" },
    take: Math.min(50, Math.max(1, limit)),
    skip: Math.max(0, offset),
    include: {
      tasks: {
        orderBy: { revision: "desc" },
        take: 10,
        select: {
          id: true,
          revision: true,
          status: true,
          rawInput: true,
          requirement: true,
          reportId: true,
          createdAt: true,
          reports: { orderBy: { version: "desc" }, select: { id: true, title: true, version: true, supersedesId: true, createdAt: true } },
        },
      },
      _count: { select: { tasks: true, revisions: true } },
    },
  });
  return rows.map((inv) => ({
    id: inv.id,
    title: inv.title,
    cityAdcode: inv.cityAdcode,
    cityName: inv.cityName,
    status: inv.status,
    currentRevision: inv.currentRevision,
    createdAt: inv.createdAt.toISOString(),
    updatedAt: inv.updatedAt.toISOString(),
    taskCount: inv._count.tasks,
    revisionCount: inv._count.revisions,
    versions: inv.tasks.map((t) => ({
      taskId: t.id,
      revision: t.revision,
      status: t.status,
      rawInput: t.rawInput,
      reportId: t.reportId,
      createdAt: t.createdAt.toISOString(),
      reports: reportSummary(t.reports),
    })),
  }));
}

export async function listRevisions(investigationId: string, cityAdcode: string, limit = 20, offset = 0, ownerKey?: string | null, admin = false) {
  const inv = await prisma.investigation.findUnique({ where: { id: investigationId }, select: { cityAdcode: true, ownerKey: true } });
  if (!inv) throw Errors.notFound("投资调查");
  if (inv.cityAdcode !== cityAdcode) throw Errors.forbidden("调查不属于当前城市");
  if (!admin && (!ownerKey || inv.ownerKey !== ownerKey)) throw Errors.forbidden("调查不属于当前访问者");
  const [total, rows] = await Promise.all([
    prisma.agentRequirementRevision.count({ where: { investigationId } }),
    prisma.agentRequirementRevision.findMany({
      where: { investigationId },
      orderBy: { revision: "desc" },
      take: Math.min(50, Math.max(1, limit)),
      skip: Math.max(0, offset),
    }),
  ]);
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      revision: r.revision,
      taskId: r.taskId,
      changedFields: r.changedFields as string[],
      changeSummary: r.changeSummary,
      previousRequirement: r.previousRequirement as unknown as AgentRequirement | null,
      currentRequirement: r.currentRequirement as unknown as AgentRequirement,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}
