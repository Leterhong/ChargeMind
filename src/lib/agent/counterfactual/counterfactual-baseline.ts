import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { reflectionFingerprint } from "@/lib/agent/reflection/reflection-context";
import type {
  BaselineEvidence,
  BaselineHypothesis,
  BaselineTask,
  BaselineToolCall,
  CounterfactualBaseline,
} from "./counterfactual-types";
import {
  buildObservedMetrics,
  classifyDuplicateCalls,
  hashJson,
  normalizeToolArgs,
  sha256,
} from "./counterfactual-metrics";

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function array(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function strings(v: unknown): string[] {
  return array(v).map((x) => (typeof x === "string" ? x : "")).filter(Boolean);
}
function time(v: unknown): string | null {
  return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null;
}
function durationMs(start: string | null, finish: string | null): number | null {
  if (!start || !finish) return null;
  return Math.max(0, new Date(finish).getTime() - new Date(start).getTime());
}

export interface SourceReflectionForBaseline {
  id: string;
  taskId: string | null;
  cityAdcode: string;
  version: number;
  inputFingerprint: string | null;
  inputSnapshot: unknown;
}

/** 校验来源快照并构建只读基线；不会写任何策略/证据/决策表。 */
export async function buildCounterfactualBaseline(source: SourceReflectionForBaseline): Promise<CounterfactualBaseline> {
  if (!source.taskId) throw Errors.invalid("来源复盘没有关联任务，不能建立反事实场景");
  if (!source.inputFingerprint) throw Errors.invalid("来源复盘没有事实快照指纹，不能作为反事实基线");
  const snapshot = record(source.inputSnapshot);
  if (Object.keys(snapshot).length === 0) throw Errors.invalid("来源复盘没有事实快照，不能作为反事实基线");

  const snapshotTask = record(snapshot.task);
  if (str(snapshotTask.id) !== source.taskId) {
    throw Errors.invalid("来源复盘快照的任务与当前任务不一致，已拒绝");
  }
  if (str(snapshotTask.cityAdcode) !== source.cityAdcode) {
    throw Errors.invalid("来源复盘快照的城市与当前城市不一致，已拒绝");
  }
  const actualFingerprint = reflectionFingerprint({ ...record(source.inputSnapshot), generatedAt: null });
  if (actualFingerprint !== source.inputFingerprint) {
    throw Errors.invalid("来源复盘快照指纹不一致，快照可能已损坏或被修改，已拒绝");
  }

  const planRaw = snapshot.plan === null || snapshot.plan === undefined ? null : record(snapshot.plan);
  const execution = record(snapshot.execution);
  const tasksRaw = array(execution.tasks).map(record);
  const callsRaw = array(execution.toolCalls).map(record);
  const evidenceRaw = array(snapshot.evidence).map(record);
  const hypothesesRaw = array(snapshot.hypotheses).map(record);
  const decisionsRaw = record(snapshot.decisions);
  const selectedDecision = record(decisionsRaw.selected ?? decisionsRaw.current);
  const revisions = array(decisionsRaw.revisions).map(record);
  const dataSufficiency = record(snapshot.dataSufficiency);

  const callIds = callsRaw.map((c) => str(c.id)).filter((x): x is string => Boolean(x));
  const dbCalls = callIds.length > 0
    ? await prisma.agentToolCall.findMany({
        where: { id: { in: callIds } },
        select: { id: true, args: true, isSimulated: true },
      })
    : [];
  const dbCallById = new Map(dbCalls.map((c) => [c.id, c]));

  const evidenceIdsByCall = new Map<string, string[]>();
  const evidenceIdsByTask = new Map<string, string[]>();
  for (const e of evidenceRaw) {
    const id = str(e.id);
    if (!id) continue;
    const callId = str(e.toolCallId);
    if (callId) evidenceIdsByCall.set(callId, [...(evidenceIdsByCall.get(callId) ?? []), id]);
    const taskId = str(e.strategyTaskId);
    if (taskId) evidenceIdsByTask.set(taskId, [...(evidenceIdsByTask.get(taskId) ?? []), id]);
  }

  const toolCalls: BaselineToolCall[] = callsRaw.map((c) => {
    const id = str(c.id) ?? "";
    const db = dbCallById.get(id);
    const args = db?.args ?? null;
    const resultSummary = str(c.resultSummary);
    const datasetVersions = [
      ...new Set(
        evidenceRaw
          .filter((e) => str(e.toolCallId) === id)
          .map((e) => str(e.datasetVersion))
          .filter((x): x is string => Boolean(x)),
      ),
    ];
    return {
      id,
      strategyTaskId: str(c.strategyTaskId),
      tool: str(c.tool) ?? "unknown",
      status: str(c.status) ?? "unknown",
      args,
      normalizedArgs: normalizeToolArgs(args),
      argsHash: hashJson(args),
      resultSummary,
      resultFingerprint: resultSummary ? sha256(resultSummary) : null,
      evidenceIds: [...new Set(evidenceIdsByCall.get(id) ?? [])],
      datasetVersions,
      createdAt: time(c.createdAt) ?? "",
      durationMs: num(c.durationMs),
      source: str(c.source),
    };
  });

  const strategyIdByDbTaskId = new Map<string, string>();
  const tasks: BaselineTask[] = tasksRaw.map((t, index) => {
    const strategyId = str(t.strategyId) ?? `TASK_${index + 1}`;
    const dbTaskId = str(t.id);
    if (dbTaskId) strategyIdByDbTaskId.set(dbTaskId, strategyId);
    const nestedCallIds = array(t.toolCalls).map((x) => str(record(x).id)).filter((x): x is string => Boolean(x));
    const nestedEvidenceIds = array(t.evidence).map((x) => str(record(x).id)).filter((x): x is string => Boolean(x));
    return {
      strategyId,
      title: str(t.title) ?? strategyId,
      objective: str(t.objective) ?? "",
      taskType: str(t.taskType) ?? "investigation",
      hypothesisCode: str(t.hypothesisCode),
      dependencies: strings(t.dependencies),
      requiredTools: strings(t.requiredTools),
      priority: num(t.priority),
      orderIndex: num(t.orderIndex) ?? index + 1,
      status: str(t.status) ?? "unknown",
      startedAt: time(t.startedAt),
      finishedAt: time(t.finishedAt),
      summary: str(t.summary),
      toolCallIds: [...new Set([...nestedCallIds, ...toolCalls.filter((c) => c.strategyTaskId === dbTaskId).map((c) => c.id)])],
      evidenceIds: [...new Set([...nestedEvidenceIds, ...(evidenceIdsByTask.get(dbTaskId ?? "") ?? [])])],
    };
  });

  const decisionEvidenceCodes = new Map<string, Set<string>>();
  for (const rel of array(selectedDecision.hypothesisRelations).map(record)) {
    const code = str(rel.hypothesisCode);
    if (!code) continue;
    for (const evidenceId of strings(rel.evidenceIds)) {
      const set = decisionEvidenceCodes.get(evidenceId) ?? new Set<string>();
      set.add(code);
      decisionEvidenceCodes.set(evidenceId, set);
    }
  }

  const evidence: BaselineEvidence[] = evidenceRaw.map((e) => {
    const id = str(e.id) ?? "";
    const relations = array(e.relations).map((r) => {
      const row = record(r);
      return { hypothesisCode: str(row.hypothesisCode) ?? "", relationType: str(row.relationType) ?? "unknown" };
    }).filter((r) => r.hypothesisCode);
    return {
      id,
      strategyTaskId: str(e.strategyTaskId),
      toolCallId: str(e.toolCallId),
      kind: str(e.kind) ?? "unknown",
      label: str(e.label) ?? "未知证据",
      attributionStatus: str(e.attributionStatus) ?? "unknown",
      datasetVersion: str(e.datasetVersion),
      createdAt: time(e.collectedAt) ?? "",
      relations,
      decisionHypothesisCodes: [...(decisionEvidenceCodes.get(id) ?? new Set<string>())],
    };
  });

  // 对外统一使用 StrategyTask.strategyId，而不是数据库主键；否则重复调用无法与任务计划对齐。
  for (const call of toolCalls) {
    if (!call.strategyTaskId) continue;
    call.strategyTaskId = strategyIdByDbTaskId.get(call.strategyTaskId) ?? call.strategyTaskId;
  }
  for (const item of evidence) {
    if (!item.strategyTaskId) continue;
    item.strategyTaskId = strategyIdByDbTaskId.get(item.strategyTaskId) ?? item.strategyTaskId;
  }

  const hypotheses: BaselineHypothesis[] = hypothesesRaw.map((h) => {
    const validation = record(h.validationCapability);
    const relationCounts = record(h.relationCounts);
    const involvement = record(h.decisionInvolvement);
    return {
      code: str(h.code) ?? "",
      statement: str(h.statement) ?? "",
      status: str(h.status) ?? "unknown",
      validationCapability: {
        status: str(validation.status) ?? "unknown",
        reason: str(validation.reason),
        ruleKind: str(validation.ruleKind),
      },
      relationCounts: {
        total: num(relationCounts.total) ?? 0,
        supporting: num(relationCounts.supporting) ?? 0,
        opposing: num(relationCounts.opposing) ?? 0,
        inconclusive: num(relationCounts.inconclusive) ?? 0,
      },
      decisionInvolvement: {
        usageType: str(involvement.usageType),
        usedInDecision: involvement.usedInDecision === true,
      },
    };
  }).filter((h) => h.code);

  const duplicateAnalysis = classifyDuplicateCalls(
    toolCalls.map((c) => ({
      id: c.id,
      tool: c.tool,
      strategyTaskId: c.strategyTaskId,
      args: c.args,
      normalizedArgs: c.normalizedArgs,
      argsHash: c.argsHash,
      resultFingerprint: c.resultFingerprint,
      evidenceIds: c.evidenceIds,
      datasetVersions: c.datasetVersions,
    })),
  );

  const plan = planRaw
    ? {
        id: str(planRaw.id) ?? "",
        goal: str(planRaw.goal) ?? "",
        scope: planRaw.scope ?? null,
        constraints: planRaw.constraints ?? null,
        status: str(planRaw.status) ?? "unknown",
        counts: {
          tasks: num(record(planRaw.counts).tasks) ?? tasks.length,
          hypotheses: num(record(planRaw.counts).hypotheses) ?? hypotheses.length,
          evidence: num(record(planRaw.counts).evidence) ?? evidence.length,
        },
        maxRounds: num(record(planRaw.budget).maxRounds),
        maxToolCalls: num(record(planRaw.budget).maxToolCalls),
        startedAt: time(planRaw.startedAt),
        finishedAt: time(planRaw.finishedAt),
        modelInputTokens: num(record(planRaw.budget).modelInputTokens) ?? 0,
        modelOutputTokens: num(record(planRaw.budget).modelOutputTokens) ?? 0,
      }
    : null;

  const taskStartedAt = time(snapshotTask.startedAt);
  const taskFinishedAt = time(snapshotTask.finishedAt);
  const observedMetrics = buildObservedMetrics({
    tasks,
    toolCalls,
    hypotheses,
    evidence,
    plan,
    task: { startedAt: taskStartedAt, finishedAt: taskFinishedAt },
    duplicateAnalysis,
  });

  return {
    schemaVersion: "v210-phase1.1-counterfactual-baseline",
    sourceReflectionId: source.id,
    sourceReflectionVersion: source.version,
    baselineFingerprint: source.inputFingerprint,
    taskId: source.taskId,
    cityAdcode: source.cityAdcode,
    taskStatus: str(snapshotTask.status) ?? "unknown",
    taskIntent: str(snapshotTask.intent) ?? "unknown",
    taskMode: str(snapshotTask.mode) ?? "unknown",
    taskStartedAt,
    taskFinishedAt,
    taskDurationMs: durationMs(taskStartedAt, taskFinishedAt),
    plan,
    tasks,
    toolCalls,
    evidence,
    hypotheses,
    decision: selectedDecision && Object.keys(selectedDecision).length > 0
      ? {
          type: str(selectedDecision.decisionType) ?? "unknown",
          rationale: str(selectedDecision.rationale) ?? "",
          evidenceIds: strings(selectedDecision.evidenceIds),
          selectedRevisionId: str(selectedDecision.revisionId),
          revisionIds: revisions.map((r) => str(r.revisionId)).filter((x): x is string => Boolean(x)),
          totalRevisions: num(decisionsRaw.totalRevisions) ?? revisions.length,
        }
      : null,
    observedMetrics,
    duplicateAnalysis,
    dataSufficiency: {
      dataInsufficient: dataSufficiency.dataInsufficient === true,
      decisionHypothesisMissing: dataSufficiency.decisionHypothesisMissing === true,
      timeliness: str(record(dataSufficiency.timeliness).status) ?? "unknown",
      spatialCoverage: str(record(dataSufficiency.spatialCoverage).status) ?? "unknown",
      sourceCredibility: str(record(dataSufficiency.sourceCredibility).status) ?? "unknown",
      unresolvedEvidenceCount: observedMetrics.unresolvedEvidenceCount.value as number,
      uncoveredHypothesisCount: observedMetrics.uncoveredHypothesisCount.value as number,
    },
  };
}
