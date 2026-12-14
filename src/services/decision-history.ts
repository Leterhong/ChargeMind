import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";

/**
 * V2.10 Phase 0：决策历史追加保护。
 *
 * 所有会覆盖/删除 AgentDecision 的生产路径，都必须先在同一事务中调用本服务。
 * 历史快照只追加，不更新、不删除；同一决策内容重复归档幂等。
 */

export type DecisionSourceOperation =
  | "decision_created"
  | "decision_updated"
  | "decision_deleted"
  | "retry"
  | "cancel"
  | "regenerated";

type Tx = Prisma.TransactionClient;

function stable(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function hashSnapshot(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

function decisionEvidence(value: unknown): string[] {
  return uniqueSorted(stringArray(value));
}

function hypothesisStates(value: unknown): Array<{ code: string; status: string; conclusion: string | null }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is { code?: unknown; status?: unknown; conclusion?: unknown } => typeof v === "object" && v !== null)
    .map((v) => ({
      code: typeof v.code === "string" ? v.code : "",
      status: typeof v.status === "string" ? v.status : "",
      conclusion: typeof v.conclusion === "string" ? v.conclusion : null,
    }))
    .filter((v) => v.code.length > 0)
    .sort((a, b) => a.code.localeCompare(b.code));
}

function decisionHypotheses(value: unknown): DecisionRevisionDto["decisionHypotheses"] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null)
    .map((v) => ({
      hypothesisId: typeof v.hypothesisId === "string" ? v.hypothesisId : "",
      code: typeof v.code === "string" ? v.code : "",
      usageType: typeof v.usageType === "string" ? v.usageType : "",
      rationale: typeof v.rationale === "string" ? v.rationale : "",
      evidenceIds: uniqueSorted(stringArray(v.evidenceIds)),
      source: typeof v.source === "string" ? v.source : "rule",
    }))
    .filter((v) => v.hypothesisId.length > 0 && v.code.length > 0)
    .sort((a, b) => a.code.localeCompare(b.code));
}

async function nextRevision(tx: Tx, taskId: string) {
  const latest = await tx.decisionRevision.findFirst({
    where: { taskId },
    orderBy: { revision: "desc" },
    select: { id: true, revision: true, evidenceIds: true, hypothesisStates: true },
  });
  return { latest, revision: (latest?.revision ?? 0) + 1 };
}

async function validateDecisionEvidence(tx: Tx, taskId: string, cityAdcode: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await tx.agentEvidence.findMany({
    where: { id: { in: ids }, taskId, cityAdcode },
    select: { id: true },
  });
  const valid = new Set(rows.map((r) => r.id));
  const rejected = ids.filter((id) => !valid.has(id));
  if (rejected.length > 0) {
    throw Errors.invalid(`决策证据归属校验失败：${rejected.length} 条证据不属于任务 ${taskId} 或城市 ${cityAdcode}`);
  }
  return uniqueSorted(rows.map((r) => r.id));
}

/**
 * 归档当前 AgentDecision。调用方必须已经开启事务，并在同一事务中完成后续写操作。
 * 先锁 AgentTask 行，保证同一任务并发归档串行；唯一约束与 snapshotHash 兜底幂等。
 */
export async function archiveDecisionSnapshot(
  tx: Tx,
  taskId: string,
  sourceOperation: DecisionSourceOperation,
) {
  await tx.$queryRaw`SELECT "id" FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
  const task = await tx.agentTask.findUnique({
    where: { id: taskId },
    select: { id: true, investigationId: true, cityAdcode: true },
  });
  if (!task) throw Errors.notFound("智能体任务");

  const decision = await tx.agentDecision.findUnique({ where: { taskId } });
  if (!decision) return null;

  const evidenceIds = decisionEvidence(decision.evidenceIds);
  const validEvidenceIds = await validateDecisionEvidence(tx, taskId, task.cityAdcode, evidenceIds);
  const hypotheses = await tx.investigationHypothesis.findMany({
    where: { taskId },
    select: { code: true, status: true, conclusion: true },
    orderBy: { code: "asc" },
  });
  const currentHypothesisStates = hypothesisStates(hypotheses);
  const decisionHypothesisRows = await tx.decisionHypothesis.findMany({
    where: { decisionId: decision.id },
    select: {
      hypothesisId: true,
      usageType: true,
      rationale: true,
      evidenceIds: true,
      source: true,
      hypothesis: { select: { code: true } },
    },
    orderBy: { hypothesis: { code: "asc" } },
  });
  const currentDecisionHypotheses = decisionHypothesisRows.map((r) => ({
    hypothesisId: r.hypothesisId,
    code: r.hypothesis.code,
    usageType: r.usageType,
    rationale: r.rationale,
    evidenceIds: uniqueSorted(stringArray(r.evidenceIds)),
    source: r.source,
  }));
  const adjustments = await tx.strategyAdjustment.findMany({
    where: {
      taskId,
      ...(decision.strategyPlanId ? { planId: decision.strategyPlanId } : {}),
      eventType: "strategy_change",
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  const modelCalls = await tx.strategyModelCall.findMany({
    where: {
      taskId,
      ...(decision.strategyPlanId ? { planId: decision.strategyPlanId } : {}),
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });

  const { latest, revision } = await nextRevision(tx, taskId);
  const previousEvidence = new Set(decisionEvidence(latest?.evidenceIds));
  const previousHypotheses = new Map(
    hypothesisStates(latest?.hypothesisStates).map((h) => [h.code, h.status]),
  );
  const changedHypothesisCodes = currentHypothesisStates
    .filter((h) => previousHypotheses.get(h.code) !== h.status)
    .map((h) => h.code);
  const newEvidenceIds = validEvidenceIds.filter((id) => !previousEvidence.has(id));

  const decisionSnapshot = {
    decisionType: decision.decisionType,
    recommendedCandidateId: decision.recommendedCandidateId,
    rationale: decision.rationale,
    uncertainty: decision.uncertainty,
    counterQuestions: decision.counterQuestions,
    confidence: decision.confidence,
    conditions: decision.conditions,
    riskAssessment: decision.riskAssessment,
    nextActions: decision.nextActions,
    strategyPlanId: decision.strategyPlanId,
    modelNarrative: decision.modelNarrative,
    challengeReview: decision.challengeReview,
    ...(currentDecisionHypotheses.length > 0 ? { decisionHypotheses: currentDecisionHypotheses } : {}),
  };
  const snapshot = {
    taskId,
    investigationId: task.investigationId,
    decisionType: decision.decisionType,
    recommendedCandidateId: decision.recommendedCandidateId,
    rationale: decision.rationale,
    decisionSnapshot,
    evidenceIds: validEvidenceIds,
    hypothesisStates: currentHypothesisStates,
    ...(currentDecisionHypotheses.length > 0 ? { decisionHypotheses: currentDecisionHypotheses } : {}),
    triggerAdjustmentIds: uniqueSorted(adjustments.map((a) => a.id)),
    triggerModelCallIds: uniqueSorted(modelCalls.map((m) => m.id)),
    ruleIds: [`decision_rule:${decision.decisionType}`],
  };
  // 幂等哈希只包含“当前决策事实”，不包含依赖于上一版本的 change 字段，
  // 否则同一决策第二次归档会因 newEvidenceIds 变空而误判为新快照。
  const snapshotHash = hashSnapshot(snapshot);
  const existing = await tx.decisionRevision.findUnique({
    where: { taskId_snapshotHash: { taskId, snapshotHash } },
  });
  if (existing) return existing;

  return tx.decisionRevision.create({
    data: {
      taskId,
      investigationId: task.investigationId,
      revision,
      previousDecisionId: latest?.id ?? null,
      decisionType: decision.decisionType,
      recommendedCandidateId: decision.recommendedCandidateId,
      rationale: decision.rationale,
      decisionSnapshot: decisionSnapshot as unknown as Prisma.InputJsonValue,
      evidenceIds: validEvidenceIds as unknown as Prisma.InputJsonValue,
      hypothesisStates: currentHypothesisStates as unknown as Prisma.InputJsonValue,
      ...(currentDecisionHypotheses.length > 0
        ? { decisionHypotheses: currentDecisionHypotheses as unknown as Prisma.InputJsonValue }
        : {}),
      changedHypothesisCodes: changedHypothesisCodes as unknown as Prisma.InputJsonValue,
      newEvidenceIds: newEvidenceIds as unknown as Prisma.InputJsonValue,
      triggerAdjustmentIds: uniqueSorted(adjustments.map((a) => a.id)) as unknown as Prisma.InputJsonValue,
      triggerModelCallIds: uniqueSorted(modelCalls.map((m) => m.id)) as unknown as Prisma.InputJsonValue,
      ruleIds: [`decision_rule:${decision.decisionType}`] as unknown as Prisma.InputJsonValue,
      changeSummary: `决策 ${decision.decisionType}（${sourceOperation}）：证据 ${validEvidenceIds.length} 条，新增 ${newEvidenceIds.length} 条；假设状态变化 ${changedHypothesisCodes.length} 项`,
      sourceOperation,
      snapshotHash,
    },
  });
}

/** 带历史保护的决策创建：若已存在旧决策，先归档再创建。 */
export async function createDecisionGuarded(
  tx: Tx,
  data: Prisma.AgentDecisionUncheckedCreateInput,
  sourceOperation: DecisionSourceOperation = "decision_created",
) {
  await archiveDecisionSnapshot(tx, data.taskId, sourceOperation);
  return tx.agentDecision.create({ data });
}

/** 带历史保护的决策更新：先归档旧决策，再更新。 */
export async function updateDecisionGuarded(
  tx: Tx,
  taskId: string,
  data: Prisma.AgentDecisionUncheckedUpdateInput,
  sourceOperation: DecisionSourceOperation = "decision_updated",
) {
  await archiveDecisionSnapshot(tx, taskId, sourceOperation);
  return tx.agentDecision.update({ where: { taskId }, data });
}

/** 带历史保护的决策删除：先归档旧决策，再删除。 */
export async function deleteDecisionGuarded(
  tx: Tx,
  taskId: string,
  sourceOperation: DecisionSourceOperation = "decision_deleted",
) {
  await archiveDecisionSnapshot(tx, taskId, sourceOperation);
  return tx.agentDecision.deleteMany({ where: { taskId } });
}

/** 带历史保护的 upsert：存在旧决策时先归档，再 upsert。 */
export async function upsertDecisionGuarded(
  tx: Tx,
  taskId: string,
  create: Prisma.AgentDecisionUncheckedCreateInput,
  update: Prisma.AgentDecisionUncheckedUpdateInput,
  sourceOperation: DecisionSourceOperation = "decision_updated",
) {
  await archiveDecisionSnapshot(tx, taskId, sourceOperation);
  return tx.agentDecision.upsert({ where: { taskId }, create, update });
}

export interface DecisionRevisionDto {
  id: string;
  taskId: string;
  investigationId: string | null;
  revision: number;
  previousDecisionId: string | null;
  decisionType: string;
  recommendedCandidateId: string | null;
  rationale: string;
  decisionSnapshot: unknown;
  evidenceIds: string[];
  hypothesisStates: Array<{ code: string; status: string; conclusion: string | null }>;
  decisionHypotheses: Array<{
    hypothesisId: string;
    code: string;
    usageType: string;
    rationale: string;
    evidenceIds: string[];
    source: string;
  }>;
  changedHypothesisCodes: string[];
  newEvidenceIds: string[];
  triggerAdjustmentIds: string[];
  triggerModelCallIds: string[];
  ruleIds: string[];
  changeSummary: string;
  sourceOperation: string;
  createdAt: string;
}

export async function listDecisionRevisions(taskId: string, cityAdcode: string) {
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: { id: true, cityAdcode: true, decision: true },
  });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const rows = await prisma.decisionRevision.findMany({
    where: { taskId },
    orderBy: { revision: "asc" },
  });
  const revisions: DecisionRevisionDto[] = rows.map((r) => ({
    id: r.id,
    taskId: r.taskId,
    investigationId: r.investigationId,
    revision: r.revision,
    previousDecisionId: r.previousDecisionId,
    decisionType: r.decisionType,
    recommendedCandidateId: r.recommendedCandidateId,
    rationale: r.rationale,
    decisionSnapshot: r.decisionSnapshot,
    evidenceIds: stringArray(r.evidenceIds),
    hypothesisStates: hypothesisStates(r.hypothesisStates),
    decisionHypotheses: decisionHypotheses(r.decisionHypotheses),
    changedHypothesisCodes: stringArray(r.changedHypothesisCodes),
    newEvidenceIds: stringArray(r.newEvidenceIds),
    triggerAdjustmentIds: stringArray(r.triggerAdjustmentIds),
    triggerModelCallIds: stringArray(r.triggerModelCallIds),
    ruleIds: stringArray(r.ruleIds),
    changeSummary: r.changeSummary,
    sourceOperation: r.sourceOperation,
    createdAt: r.createdAt.toISOString(),
  }));
  return {
    current: task.decision
      ? {
          decisionType: task.decision.decisionType,
          recommendedCandidateId: task.decision.recommendedCandidateId,
          rationale: task.decision.rationale,
          evidenceIds: stringArray(task.decision.evidenceIds),
          confidence: task.decision.confidence,
        }
      : null,
    revisions,
  };
}
