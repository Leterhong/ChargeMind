import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireCity } from "@/lib/city";
import { clearCandidateLifecycleForTask } from "@/services/candidate-lifecycle";
import type { AgentPlanStep, AgentRequirement, AgentTaskDetailDto, RequirementParseResult } from "@/lib/ai-agent/types";
import { parseRequirement, normalizeConfirmedRequirement, finalizeRequirement } from "@/lib/ai-agent/requirements";
import { capabilitiesAllowTools } from "@/lib/ai-agent/capabilities";
import { runModelDrivenTask, ModelFallbackError } from "@/lib/ai-agent/model-runner";
import { createTaskVersion } from "@/services/investigation";
import { runStrategyTask } from "@/services/strategy-engine";
import { deleteDecisionGuarded } from "@/services/decision-history";

function hashRequirement(req: AgentRequirement): string {
  const clone = { ...req } as Partial<AgentRequirement>;
  delete clone.updatedAt;
  return createHash("sha256").update(JSON.stringify(clone)).digest("hex").slice(0, 24);
}

function buildPlan(): AgentPlanStep[] {
  // 兼容历史计划展示：策略引擎会在启动时用 StrategyTask 覆盖此占位计划
  return [
    { key: "strategy", title: "生成调查策略与待验证假设", tool: null, status: "pending" },
    { key: "investigate", title: "执行真实工具调查并验证假设", tool: null, status: "pending" },
    { key: "risk", title: "风险研判与反向质疑", tool: null, status: "pending" },
    { key: "decision", title: "证据驱动决策与报告", tool: null, status: "pending" },
  ];
}

/** 创建任务（内部调度执行；不阻塞 HTTP 请求）。 */
export async function startAgentTask(opts: {
  message: string;
  conversationId?: string | null;
  requirement?: AgentRequirement | null;
  modelConfigId?: string | null;
  budget?: { maxModelCalls?: number; maxToolCalls?: number; maxInputTokens?: number; maxMinutes?: number } | null;
  /** V2.7：已有调查 → 创建下一版本；不传 → 创建新调查 */
  investigationId?: string | null;
  /** V2.7：用户本次原始自然语言输入（不丢失） */
  rawInput?: string | null;
  /** 资源归属：当前访问者 ID（admin 会话同样传入自身 visitorId） */
  ownerKey?: string | null;
  isAdmin?: boolean;
}): Promise<{ taskId?: string; conversationId: string; investigationId?: string; revision?: number; parentTaskId?: string | null; needsConfirmation?: boolean; requirement?: AgentRequirement; questions?: string[]; parse?: RequirementParseResult }> {
  const currentCity = await getCurrentCityKey();
  const city = await requireCity(currentCity);
  const ownerKey = opts.ownerKey ?? null;
  const admin = Boolean(opts.isAdmin);

  let req: AgentRequirement;
  if (opts.requirement) {
    req = finalizeRequirement(normalizeConfirmedRequirement(opts.requirement, city.adcode, city.name));
  } else {
    const parsed = await parseRequirement(opts.message, city.adcode);
    if (parsed.cityMismatch) {
      throw Errors.invalid(`当前城市为「${parsed.cityMismatch.current}」，需求中提到「${parsed.cityMismatch.requested}」。请先在顶栏切换城市后再发起分析，避免跨城混用数据`);
    }
    req = parsed.requirement;
  }

  // 未确认/缺关键条件：只返回需求与追问，不创建任务
  if (req.missing.length > 0) {
    return { conversationId: opts.conversationId ?? "", needsConfirmation: true, requirement: req, questions: req.questions };
  }

  let conversationId = opts.conversationId ?? null;
  if (conversationId) {
    const exists = await prisma.chatSession.findUnique({ where: { id: conversationId }, select: { id: true, ownerKey: true } });
    if (!exists) conversationId = null;
    else if (!admin && (!ownerKey || exists.ownerKey !== ownerKey)) {
      throw Errors.forbidden("会话不属于当前访问者");
    }
  }
  if (!conversationId) {
    const session = await prisma.chatSession.create({ data: { title: opts.message.slice(0, 40) || "AI 选址任务", ownerKey } });
    conversationId = session.id;
  }

  if (opts.investigationId) {
    const inv = await prisma.investigation.findUnique({ where: { id: opts.investigationId }, select: { id: true, ownerKey: true } });
    if (!inv) throw Errors.notFound("投资调查");
    if (!admin && (!ownerKey || inv.ownerKey !== ownerKey)) throw Errors.forbidden("调查不属于当前访问者");
  }

  // 防止重复任务：同调查/同会话 + 同需求 + 活跃状态 → 复用
  const active = await prisma.agentTask.findMany({
    where: {
      cityAdcode: city.adcode,
      status: { in: ["queued", "running"] },
      ...(opts.investigationId ? { investigationId: opts.investigationId } : { conversationId }),
      ...(admin ? {} : { ownerKey: ownerKey ?? "__no_owner__" }),
    },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  const hash = hashRequirement(req);
  const dup = active.find((t) => hashRequirement(t.requirement as unknown as AgentRequirement) === hash);
  if (dup) return { taskId: dup.id, conversationId, investigationId: dup.investigationId ?? undefined, revision: dup.revision, parentTaskId: dup.parentTaskId };

  if (opts.modelConfigId) {
    const cfg = await prisma.modelConfig.findUnique({ where: { id: opts.modelConfigId }, select: { id: true, visitorId: true, scope: true } });
    if (!cfg) throw Errors.notFound("模型配置");
    if (cfg.scope !== "visitor" || !ownerKey || cfg.visitorId !== ownerKey) {
      throw Errors.forbidden("模型配置不属于当前浏览器，请重新选择或配置自己的模型");
    }
  }

  const created = await createTaskVersion({
    cityAdcode: city.adcode,
    requirement: req,
    rawInput: opts.rawInput ?? opts.message,
    conversationId,
    investigationId: opts.investigationId ?? null,
    modelConfigId: opts.modelConfigId ?? null,
    budget: opts.budget ?? null,
    ownerKey,
    isAdmin: admin,
  });

  await prisma.chatMessage.create({
    data: {
      sessionId: conversationId,
      role: "user",
      content: opts.rawInput ?? opts.message,
      payload: { requirement: req, investigationId: created.investigationId, revision: created.revision } as unknown as object,
    },
  });

  // 进程内调度（单副本可靠机制；重启由 recoverStaleTasks 标记中断）
  setTimeout(() => {
    void runAgentTask(created.taskId).catch((e: unknown) => logger.error("agent_task_crash", { taskId: created.taskId, err: e }));
  }, 30);

  return { taskId: created.taskId, conversationId, investigationId: created.investigationId, revision: created.revision, parentTaskId: created.parentTaskId };
}

/** 执行任务：逐步调用真实工具、落库证据、失败即失败。 */
export async function runAgentTask(taskId: string): Promise<void> {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId } });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.status === "cancelled") return;

  const req = task.requirement as unknown as AgentRequirement;
  const city = await requireCity(task.cityAdcode).catch(() => null);
  if (!city) {
    await prisma.agentTask.update({
      where: { id: taskId },
      data: { status: "failed", error: "城市不存在或未启用，任务无法执行", finishedAt: new Date() },
    });
    return;
  }

  // 已进入 V2.9 策略引擎的任务，重试必须沿用同一策略计划与证据检查点；
  // 不能因为模型具备 Tool Calling 就改走 model_tools 并删除旧计划。
  const existingStrategyPlan = await prisma.strategyPlan.findUnique({ where: { taskId }, select: { driver: true } });
  if (task.mode === "strategy" || existingStrategyPlan?.driver === "deterministic") {
    await runStrategyTask(taskId);
    return;
  }

  // V2.6 原生工具路径只保留给未关联 Investigation 的旧任务/协议任务。
  // V2.9 调查任务必须走策略引擎，否则会绕过策略、假设、动态调整与反向质疑。
  if (task.modelConfigId && !task.investigationId) {
    const cfg = await prisma.modelConfig.findUnique({ where: { id: task.modelConfigId } });
    if (!cfg) {
      await prisma.agentTask.update({ where: { id: taskId }, data: { mode: "fallback", modelError: "模型配置不存在，已降级为确定性分析" } });
    } else if (!cfg.enabled) {
      await prisma.agentTask.update({ where: { id: taskId }, data: { mode: "fallback", modelError: "模型配置已停用，已降级为确定性分析" } });
    } else if (!capabilitiesAllowTools(cfg.capabilities)) {
      await prisma.agentTask.update({
        where: { id: taskId },
        data: { mode: "fallback", modelName: `${cfg.displayName} / ${cfg.modelId}`, modelError: "该模型未通过 Tool Calling/工具结果回传能力探测，已降级为确定性分析" },
      });
    } else {
      try {
        await runModelDrivenTask(taskId);
        return;
      } catch (e) {
        if (e instanceof ModelFallbackError) {
          await prisma.agentTask.update({
            where: { id: taskId },
            data: { mode: "fallback", modelName: `${cfg.displayName} / ${cfg.modelId}`, modelError: `模型不可用：${e.reason}；已降级为确定性分析` },
          });
        } else {
          // 模型任务已在 runner 内标记失败，避免把失败伪装成成功
          return;
        }
      }
    }
  }
  // V2.9：调查任务统一进入 AI 策略决策引擎（策略→假设→动态调整→风险→证据决策）。
  // 有模型配置时由策略引擎调用模型顾问；无可用模型时确定性降级。
  await runStrategyTask(taskId);
}

export async function cancelAgentTask(taskId: string): Promise<{ status: string }> {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { status: true, reportId: true } });
  if (!task) throw Errors.notFound("智能体任务");
  if (!["queued", "running"].includes(task.status)) throw Errors.invalid(`任务状态 ${task.status} 不可取消`);
  const updated = await prisma.$transaction(async (tx) => {
    // 条件更新（CAS）：并发取消/完成时只有一个请求能成功
    const claimed = await tx.agentTask.updateMany({
      where: { id: taskId, status: { in: ["queued", "running"] } },
      data: { status: "cancelled", finishedAt: new Date(), summary: "用户已取消任务；未写入候选/报告结果。", reportId: null },
    });
    if (claimed.count !== 1) throw Errors.invalid("任务状态已变化，不可取消");
    if (task.reportId) await tx.report.deleteMany({ where: { id: task.reportId } });
    // 归档与删除必须同一事务：归档失败则取消事务整体回滚，旧决策不会被删除。
    await deleteDecisionGuarded(tx, taskId, "cancel");
    await tx.agentCandidate.deleteMany({ where: { taskId } });
    return { status: "cancelled" };
  });
  await clearCandidateLifecycleForTask(taskId).catch(() => undefined);
  return { status: updated.status };
}

export async function retryAgentTask(taskId: string): Promise<{ status: string }> {
  // 策略引擎重试优先保留已物化候选；模型路径（driver=model_tools）仍按旧逻辑重建。
  const plan = await prisma.strategyPlan.findUnique({ where: { taskId }, select: { driver: true } });
  const preserveCandidates = plan?.driver === "deterministic";
  await prisma.$transaction(async (tx) => {
    // 条件更新（CAS）：并发重试只有一个请求能抢占，避免同一任务并行执行两次。
    const claimed = await tx.agentTask.updateMany({
      where: { id: taskId, status: { in: ["failed", "cancelled"] } },
      data: { status: "queued", progress: 0, error: null, summary: null, finishedAt: null, reportId: null, plan: buildPlan() as unknown as object },
    });
    if (claimed.count !== 1) throw Errors.invalid("任务状态已变化，不可重试");
    // 归档旧决策与删除必须同一事务；归档失败则整个重试准备回滚。
    await deleteDecisionGuarded(tx, taskId, "retry");
    if (!preserveCandidates) await tx.agentCandidate.deleteMany({ where: { taskId } });
  });
  if (!preserveCandidates) await clearCandidateLifecycleForTask(taskId).catch(() => undefined);
  setTimeout(() => {
    void runAgentTask(taskId).catch((e: unknown) => logger.error("agent_task_retry_crash", { taskId, err: e }));
  }, 30);
  return { status: "queued" };
}

/** 服务器重启/进程崩溃后的状态恢复：把僵死任务标记失败，不伪装成功。 */
export async function recoverStaleAgentTasks(ownerKey?: string | null, admin = false): Promise<number> {
  const cutoff = new Date(Date.now() - 10 * 60 * 1000);
  const res = await prisma.agentTask.updateMany({
    where: {
      status: { in: ["queued", "running"] },
      updatedAt: { lt: cutoff },
      ...(admin ? {} : { ownerKey: ownerKey ?? "__no_owner__" }),
    },
    data: { status: "failed", error: "服务重启或任务中断，已标记失败，可重试", finishedAt: new Date() },
  });
  return res.count;
}

export async function getAgentTaskDetail(taskId: string, cityAdcode?: string): Promise<AgentTaskDetailDto> {
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    include: {
      candidates: { orderBy: { rank: "asc" } },
      toolCalls: { orderBy: { createdAt: "asc" } },
      evidence: { orderBy: { createdAt: "asc" } },
      decision: true,
      reports: { orderBy: { version: "desc" }, select: { id: true, title: true, version: true, supersedesId: true, createdAt: true } },
      requirementRevision: true,
    },
  });
  if (!task) throw Errors.notFound("智能体任务");
  if (cityAdcode && task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const evidence = task.evidence;
  const quality = (evidence.find((e) => e.kind === "data_quality")?.summary ?? null) as AgentTaskDetailDto["dataQuality"];
  const duplicates = (evidence.find((e) => e.kind === "data_quality")?.summary as { duplicates?: unknown } | null)?.duplicates ?? null;
  const report = task.reportId
    ? await prisma.report.findUnique({ where: { id: task.reportId }, select: { id: true, title: true, createdAt: true, version: true, supersedesId: true } })
    : null;

  return {
    id: task.id,
    conversationId: task.conversationId,
    investigationId: task.investigationId,
    parentTaskId: task.parentTaskId,
    revision: task.revision,
    rawInput: task.rawInput,
    requirementVersion: task.requirementVersion,
    datasetVersion: task.datasetVersion,
    dataFingerprint: task.dataFingerprint,
    cityAdcode: task.cityAdcode,
    status: task.status as AgentTaskDetailDto["status"],
    progress: task.progress,
    requirement: task.requirement as unknown as AgentRequirement,
    plan: (task.plan as unknown as AgentPlanStep[] | null) ?? null,
    summary: task.summary,
    error: task.error,
    reportId: task.reportId,
    modelConfigId: task.modelConfigId,
    toolCallCount: task.toolCallCount,
    mode: (task.mode as "model" | "deterministic" | "fallback" | "strategy") ?? "deterministic",
    modelName: task.modelName,
    modelError: task.modelError,
    modelCalls: task.modelCalls,
    inputTokens: task.inputTokens,
    outputTokens: task.outputTokens,
    budget: (task.budget as unknown as AgentTaskDetailDto["budget"]) ?? null,
    trust: (task.trust as unknown as AgentTaskDetailDto["trust"]) ?? null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    startedAt: task.startedAt?.toISOString() ?? null,
    finishedAt: task.finishedAt?.toISOString() ?? null,
    candidates: task.candidates.map((c) => ({
      id: c.id,
      rank: c.rank,
      name: c.name,
      districtName: c.districtName,
      districtBasis: c.districtBasis,
      centerLng: c.centerLng,
      centerLat: c.centerLat,
      cellM: c.cellM,
      score: c.score,
      grade: c.grade,
      confidence: c.confidence,
      metrics: c.metrics as Record<string, number | string | null>,
      coverage: c.coverage as Record<string, unknown>,
      competition: c.competition as Record<string, unknown>,
      strengths: c.strengths as string[],
      risks: c.risks as string[],
      investigations: c.investigations as string[],
      aiJudgement: c.aiJudgement as AgentTaskDetailDto["candidates"][number]["aiJudgement"],
      evidenceId: c.evidenceId,
      candidateKey: c.candidateKey,
      lifecycle: c.lifecycle,
      matchStatus: c.matchStatus,
      matchConfidence: c.matchConfidence,
    })),
    toolCalls: task.toolCalls.map((t) => ({
      id: t.id,
      tool: t.tool,
      stepIndex: t.stepIndex,
      status: t.status,
      args: t.args,
      resultSummary: t.resultSummary,
      errorMessage: t.errorMessage,
      durationMs: t.durationMs,
      createdAt: t.createdAt.toISOString(),
    })),
    evidence: evidence.map((e) => ({
      id: e.id,
      kind: e.kind,
      label: e.label,
      source: e.source,
      sourceId: e.sourceId,
      cityAdcode: e.cityAdcode,
      algorithmVersion: e.algorithmVersion,
      params: e.params,
      summary: e.summary,
      createdAt: e.createdAt.toISOString(),
    })),
    decision: task.decision
      ? {
          recommendedCandidateId: task.decision.recommendedCandidateId,
          rationale: task.decision.rationale,
          uncertainty: task.decision.uncertainty as string[],
          evidenceIds: task.decision.evidenceIds as string[],
          modelNarrative: task.decision.modelNarrative,
          counterQuestions: (task.decision.counterQuestions as string[] | null) ?? [],
          confidence: task.decision.confidence,
        }
      : null,
    dataQuality: quality,
    duplicateAssessment: duplicates as AgentTaskDetailDto["duplicateAssessment"],
    report: report ? { id: report.id, title: report.title, createdAt: report.createdAt.toISOString() } : null,
    reports: task.reports.map((r) => ({ id: r.id, title: r.title, version: r.version, supersedesId: r.supersedesId, createdAt: r.createdAt.toISOString() })),
    change: task.requirementRevision
      ? {
          changedFields: (task.requirementRevision.changedFields as string[]) ?? [],
          changeSummary: task.requirementRevision.changeSummary,
          previousRequirement: (task.requirementRevision.previousRequirement as unknown as AgentRequirement | null) ?? null,
        }
      : null,
  };
}

export async function listAgentTasks(cityAdcode: string, limit = 20, ownerKey?: string | null, admin = false) {
  await recoverStaleAgentTasks(ownerKey, admin);
  return prisma.agentTask.findMany({
    where: { cityAdcode, ...(admin ? {} : { ownerKey: ownerKey ?? "__no_owner__" }) },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      status: true,
      progress: true,
      requirement: true,
      summary: true,
      reportId: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { candidates: true, toolCalls: true } },
    },
  });
}
