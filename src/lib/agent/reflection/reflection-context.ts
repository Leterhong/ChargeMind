import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { TOOL_DEFS } from "@/lib/ai-agent/tools";

/**
 * V2.10 Phase 1.0：AI 复盘事实快照。
 *
 * 该文件只读数据库，不调用模型、不写业务表。所有 AI 可引用的事实都先在
 * 这里从真实表关系取出；AI 输出中的 ID、数量、状态和关系必须再经过
 * reflection-validator 校验，不能由模型自由生成。
 */

export const RULE_HYPOTHESIS_CODES = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "H7"]);

export interface ReflectionContextInput {
  taskId: string;
  cityAdcode: string;
  decisionRevisionId?: string | null;
}

type JsonObject = Record<string, unknown>;

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringArray(value: unknown): string[] {
  return asArray(value).filter((v): v is string => typeof v === "string" && v.length > 0);
}

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (typeof value === "object") {
    const obj = value as JsonObject;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function reflectionFingerprint(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

/** 把大字段压到可审计但不淹没上下文的长度；ID/状态/数字不被删除。 */
function preview(value: unknown, maxLength = 900): unknown {
  if (typeof value === "string") return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 16).map((v) => preview(v, maxLength));
  if (value && typeof value === "object") {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value as JsonObject)) out[k] = preview(v, maxLength);
    return out;
  }
  return value;
}

function parseDecisionHypotheses(value: unknown): Array<{
  hypothesisCode: string;
  usageType: string;
  rationale: string;
  evidenceIds: string[];
  source: string;
}> {
  return asArray(value)
    .map((raw) => {
      const item = asObject(raw);
      if (!item) return null;
      const code = typeof item.hypothesisCode === "string" ? item.hypothesisCode : typeof item.code === "string" ? item.code : "";
      if (!code) return null;
      return {
        hypothesisCode: code,
        usageType: typeof item.usageType === "string" ? item.usageType : "legacy_unknown",
        rationale: typeof item.rationale === "string" ? item.rationale : "",
        evidenceIds: stringArray(item.evidenceIds),
        source: typeof item.source === "string" ? item.source : "legacy",
      };
    })
    .filter((v): v is NonNullable<typeof v> => Boolean(v));
}

function selectedDecisionFromRevision(revision: {
  id: string;
  revision: number;
  previousDecisionId: string | null;
  decisionType: string;
  recommendedCandidateId: string | null;
  rationale: string;
  decisionSnapshot: unknown;
  evidenceIds: unknown;
  decisionHypotheses: unknown;
  createdAt: Date;
}) {
  const snapshot = asObject(revision.decisionSnapshot);
  return {
    source: "revision" as const,
    decisionId: revision.previousDecisionId,
    revisionId: revision.id,
    revisionNumber: revision.revision,
    decisionType: revision.decisionType,
    recommendedCandidateId: revision.recommendedCandidateId,
    rationale: revision.rationale,
    evidenceIds: stringArray(revision.evidenceIds),
    confidence: typeof snapshot?.confidence === "string" ? snapshot.confidence : null,
    conditions: preview(snapshot?.conditions ?? null),
    riskAssessment: preview(snapshot?.riskAssessment ?? null),
    nextActions: preview(snapshot?.nextActions ?? null),
    challengeReview: preview(snapshot?.challengeReview ?? null),
    createdAt: revision.createdAt.toISOString(),
    hypothesisRelations: parseDecisionHypotheses(revision.decisionHypotheses),
    relationsRecorded: asArray(revision.decisionHypotheses).length > 0,
  };
}

interface SelectedDecision {
  source: "current" | "revision";
  decisionId: string | null;
  revisionId: string | null;
  revisionNumber: number | null;
  decisionType: string;
  recommendedCandidateId: string | null;
  rationale: string;
  evidenceIds: string[];
  confidence: string | null;
  conditions: unknown;
  riskAssessment: unknown;
  nextActions: unknown;
  challengeReview: unknown;
  createdAt: string;
  hypothesisRelations: Array<{
    hypothesisCode: string;
    usageType: string;
    rationale: string;
    evidenceIds: string[];
    source: string;
  }>;
  relationsRecorded: boolean;
}

export async function buildReflectionContext(input: ReflectionContextInput) {
  const task = await prisma.agentTask.findUnique({
    where: { id: input.taskId },
    include: {
      investigation: { select: { id: true, title: true, status: true, cityAdcode: true } },
      strategyPlan: {
        include: {
          tasks: { orderBy: { orderIndex: "asc" } },
          hypotheses: { orderBy: { code: "asc" } },
          adjustments: { orderBy: { createdAt: "asc" } },
          evidence: {
            orderBy: { createdAt: "asc" },
            include: { evidenceHypothesisRelations: { include: { hypothesis: { select: { code: true, status: true } } } } },
          },
          modelCalls: { orderBy: { createdAt: "asc" }, select: { id: true, purpose: true, status: true, accepted: true, inputTokens: true, outputTokens: true, latencyMs: true, createdAt: true } },
        },
      },
      decision: {
        include: {
          hypothesisRelations: {
            include: { hypothesis: { select: { code: true, status: true } } },
          },
        },
      },
      decisionRevisions: { orderBy: { revision: "asc" } },
      toolCalls: { orderBy: { createdAt: "asc" } },
      evidence: {
        orderBy: { createdAt: "asc" },
        include: { evidenceHypothesisRelations: { include: { hypothesis: { select: { code: true, status: true } } } } },
      },
    },
  });

  if (!task) throw Errors.notFound("智能体任务");
  if (task.cityAdcode !== input.cityAdcode) throw Errors.forbidden("复盘任务不属于当前城市");

  const plan = task.strategyPlan;
  const revisions = task.decisionRevisions;
  let selectedDecision: SelectedDecision | null = task.decision
    ? {
        source: "current" as const,
        decisionId: task.decision.id,
        revisionId: null as string | null,
        revisionNumber: null as number | null,
        decisionType: task.decision.decisionType,
        recommendedCandidateId: task.decision.recommendedCandidateId,
        rationale: task.decision.rationale,
        evidenceIds: stringArray(task.decision.evidenceIds),
        confidence: task.decision.confidence,
        conditions: preview(task.decision.conditions),
        riskAssessment: preview(task.decision.riskAssessment),
        nextActions: preview(task.decision.nextActions),
        challengeReview: preview(task.decision.challengeReview),
        createdAt: task.decision.createdAt.toISOString(),
        hypothesisRelations: task.decision.hypothesisRelations.map((r) => ({
          hypothesisCode: r.hypothesis.code,
          usageType: r.usageType,
          rationale: r.rationale,
          evidenceIds: stringArray(r.evidenceIds),
          source: r.source,
        })),
        relationsRecorded: task.decision.hypothesisRelations.length > 0,
      }
    : null;

  if (input.decisionRevisionId) {
    const revision = revisions.find((r) => r.id === input.decisionRevisionId);
    if (!revision) throw Errors.invalid("指定的决策历史版本不属于当前任务");
    selectedDecision = selectedDecisionFromRevision(revision);
  }

  const evidence = (plan?.evidence ?? task.evidence).map((e) => {
    const relations = e.evidenceHypothesisRelations.map((r) => ({
      hypothesisCode: r.hypothesis.code,
      hypothesisStatus: r.hypothesis.status,
      relationType: r.relationType,
      reason: r.reason,
      source: r.source,
    }));
    return {
      id: e.id,
      strategyTaskId: e.strategyTaskId,
      toolCallId: e.toolCallId,
      kind: e.kind,
      label: e.label,
      source: e.source,
      cityAdcode: e.cityAdcode,
      datasetVersion: e.datasetVersion,
      dataFingerprint: e.dataFingerprint,
      algorithmVersion: e.algorithmVersion,
      attributionStatus: e.attributionStatus,
      attributionReason: e.attributionReason,
      collectedAt: e.createdAt.toISOString(),
      summaryPreview: preview(e.summary, 1200),
      paramsPreview: preview(e.params, 500),
      relations,
    };
  });

  const evidenceById = new Map(evidence.map((e) => [e.id, e]));
  const directEvidenceIds = new Set(selectedDecision?.evidenceIds ?? []);
  const indirectEvidence = new Map<string, string[]>();
  for (const relation of selectedDecision?.hypothesisRelations ?? []) {
    if (relation.usageType === "not_adopted" || relation.usageType === "inconclusive") continue;
    for (const evidenceId of relation.evidenceIds) {
      const list = indirectEvidence.get(evidenceId) ?? [];
      list.push(relation.hypothesisCode);
      indirectEvidence.set(evidenceId, list);
    }
  }

  const evidenceWithImpact = evidence.map((e) => {
    const via = Array.from(new Set(indirectEvidence.get(e.id) ?? [])).sort();
    const direct = directEvidenceIds.has(e.id);
    const decisionImpact = direct
      ? { direct: true, indirect: false, viaHypothesisCodes: [], reason: "直接进入最终决策的 evidenceIds" }
      : via.length > 0
        ? { direct: false, indirect: true, viaHypothesisCodes: via, reason: "通过 DecisionHypothesis.evidenceIds 间接进入最终决策" }
        : { direct: false, indirect: false, viaHypothesisCodes: [], reason: "仅用于调查，未进入最终决策" };
    return { ...e, decisionImpact };
  });

  const hypotheses = (plan?.hypotheses ?? []).map((h) => {
    const relations = evidence.flatMap((e) =>
      e.relations
        .filter((r) => r.hypothesisCode === h.code)
        .map((r) => ({ evidenceId: e.id, relationType: r.relationType, reason: r.reason, source: r.source })),
    );
    const byType = (type: string) => relations.filter((r) => r.relationType === type).length;
    const decisionRelation = selectedDecision?.hypothesisRelations.find((r) => r.hypothesisCode === h.code) ?? null;
    const hasRule = RULE_HYPOTHESIS_CODES.has(h.code);
    const evidenceConsistency =
      h.status === "supported" && byType("supporting") === 0
        ? "invalid"
        : h.status === "rejected" && byType("opposing") === 0
          ? "invalid"
          : h.status === "inconclusive" && relations.length === 0
            ? "legacy_or_unattributed"
            : "ok";
    return {
      id: h.id,
      code: h.code,
      statement: h.statement,
      source: h.source,
      status: h.status,
      confidence: h.confidence,
      conclusion: h.conclusion,
      verificationCriteria: preview(h.verificationCriteria, 800),
      toolsPlanned: preview(h.toolsPlanned, 500),
      toolsExecuted: preview(h.toolsExecuted, 500),
      verifiedAt: iso(h.verifiedAt),
      validationCapability: hasRule
        ? { status: "available", reason: "已有 H1–H7 确定性验证规则" }
        : { status: "unavailable", reason: "当前没有可执行的服务端验证规则；只能标记未使用/待验证，不得判定成立" },
      relationCounts: {
        supporting: byType("supporting"),
        opposing: byType("opposing"),
        not_used: byType("not_used"),
        inconclusive: byType("inconclusive"),
        legacy_unknown: byType("legacy_unknown"),
        total: relations.length,
      },
      relations,
      decisionInvolvement: decisionRelation
        ? { usageType: decisionRelation.usageType, rationale: decisionRelation.rationale }
        : { usageType: selectedDecision ? "not_recorded" : null, rationale: selectedDecision ? "当前决策没有该假设的显式关系" : "当前没有最终决策" },
      evidenceConsistency,
    };
  });

  const hypothesisCodes = new Set(hypotheses.map((h) => h.code));
  const toolCalls = task.toolCalls.map((c) => ({
    id: c.id,
    strategyTaskId: c.strategyTaskId,
    tool: c.tool,
    status: c.status,
    source: c.source,
    round: c.round,
    cityKey: c.cityKey,
    isSimulated: c.isSimulated,
    durationMs: c.durationMs,
    createdAt: c.createdAt.toISOString(),
    error: c.errorMessage,
    resultSummary: preview(c.resultSummary, 500),
  }));
  const taskRows = (plan?.tasks ?? []).map((t) => {
    const calls = toolCalls.filter((c) => c.strategyTaskId === t.id);
    const taskEvidence = evidenceWithImpact.filter((e) => e.strategyTaskId === t.id);
    return {
      id: t.id,
      strategyId: t.strategyId,
      taskType: t.taskType,
      title: t.title,
      objective: t.objective,
      hypothesisCode: t.hypothesisCode,
      requiredTools: stringArray(t.requiredTools),
      dependencies: stringArray(t.dependencies),
      priority: t.priority,
      status: t.status,
      proposedBy: t.proposedBy,
      rationale: t.rationale,
      evidenceIdsFromTask: stringArray(t.evidenceIds),
      successCriteria: preview(t.successCriteria, 600),
      stopConditions: preview(t.stopConditions, 600),
      summary: t.summary,
      error: t.error,
      startedAt: iso(t.startedAt),
      finishedAt: iso(t.finishedAt),
      toolCalls: calls,
      evidence: taskEvidence.map((e) => ({
        id: e.id,
        attributionStatus: e.attributionStatus,
        relationCodes: e.relations.map((r) => `${r.hypothesisCode}:${r.relationType}`),
        decisionImpact: e.decisionImpact,
      })),
      hasToolExecution: calls.length > 0,
    };
  });

  const toolCounts = {
    total: toolCalls.length,
    ok: toolCalls.filter((c) => c.status === "ok").length,
    failed: toolCalls.filter((c) => c.status !== "ok").length,
    simulated: toolCalls.filter((c) => c.isSimulated).length,
    withoutStrategyTask: toolCalls.filter((c) => !c.strategyTaskId).length,
    cancelled: 0,
    cancelledNote: "AgentToolCall 没有 cancelled 状态；取消通过任务状态/未完成记录体现，不能伪造调用数",
  };
  const evidenceStatusCounts = {
    total: evidence.length,
    attributed: evidence.filter((e) => e.attributionStatus === "attributed").length,
    not_used: evidence.filter((e) => e.attributionStatus === "not_used").length,
    inconclusive: evidence.filter((e) => e.attributionStatus === "inconclusive").length,
    unattributable: evidence.filter((e) => e.attributionStatus === "unattributable").length,
    pending: evidence.filter((e) => e.attributionStatus === "pending").length,
    legacy_unknown: evidence.filter((e) => e.attributionStatus === "legacy_unknown").length,
  };
  const taskTypeCounts = taskRows.reduce<Record<string, number>>((acc, t) => {
    acc[t.taskType] = (acc[t.taskType] ?? 0) + 1;
    return acc;
  }, {});

  const decisionHistory = revisions.map((r) => ({
    revisionId: r.id,
    revision: r.revision,
    decisionType: r.decisionType,
    rationale: r.rationale,
    evidenceIds: stringArray(r.evidenceIds),
    changedHypothesisCodes: stringArray(r.changedHypothesisCodes),
    newEvidenceIds: stringArray(r.newEvidenceIds),
    decisionHypotheses: parseDecisionHypotheses(r.decisionHypotheses),
    relationsRecorded: asArray(r.decisionHypotheses).length > 0,
    changeSummary: r.changeSummary,
    sourceOperation: r.sourceOperation,
    createdAt: r.createdAt.toISOString(),
  }));

  const adjustments = (plan?.adjustments ?? []).map((a) => ({
    id: a.id,
    round: a.round,
    trigger: a.trigger,
    source: a.source,
    eventType: a.eventType,
    reason: a.reason,
    status: a.status,
    beforePlan: preview(a.beforePlan, 500),
    afterPlan: preview(a.afterPlan, 500),
    triggerEvidenceIds: stringArray(a.triggerEvidenceIds),
    modelCall: a.modelCall,
    createdAt: a.createdAt.toISOString(),
  }));

  const validationGaps = hypotheses
    .filter((h) => h.validationCapability.status === "unavailable")
    .map((h) => ({ code: h.code, status: h.status, reason: h.validationCapability.reason }));
  const hypothesisEvidenceGaps = hypotheses
    .filter((h) => ["supported", "rejected"].includes(h.status) && h.relationCounts.total === 0)
    .map((h) => ({ code: h.code, status: h.status, reason: "状态为 supported/rejected，但没有显式证据—假设关系" }));
  const unresolvedEvidence = evidenceWithImpact
    .filter((e) => ["legacy_unknown", "inconclusive", "unattributable", "pending"].includes(e.attributionStatus))
    .map((e) => ({ id: e.id, attributionStatus: e.attributionStatus, reason: e.attributionReason ?? "未记录原因" }));
  const unusedEvidence = evidenceWithImpact
    .filter((e) => !e.decisionImpact.direct && !e.decisionImpact.indirect)
    .map((e) => ({ id: e.id, attributionStatus: e.attributionStatus, reason: e.decisionImpact.reason }));
  const dataQualityEvidence = evidenceWithImpact.find((e) => e.kind === "data_quality");
  const dataQualitySummary = asObject(dataQualityEvidence?.summaryPreview);
  const coverage = dataQualitySummary?.coverageRange ?? dataQualitySummary?.spatialCoverage ?? null;
  const dataSufficiency = {
    dataInsufficient: selectedDecision ? selectedDecision.decisionType === "insufficient_data" : null,
    dataInsufficientReason: selectedDecision
      ? selectedDecision.decisionType === "insufficient_data"
        ? "最终决策类型为 insufficient_data"
        : "最终决策类型不是 insufficient_data；这不等于数据充分"
      : "没有最终决策，无法判断",
    evidenceCompleteness: evidenceStatusCounts,
    hypothesisEvidenceGaps,
    validationCapabilityGaps: validationGaps,
    decisionHypothesisMissing: Boolean(selectedDecision && selectedDecision.hypothesisRelations.length === 0),
    unresolvedEvidence,
    timeliness: {
      status: "unknown",
      reason: "当前数据库没有统一的 dataUpdatedAt 字段；只有证据 collectedAt，不能把采集时间当作数据更新时效",
    },
    spatialCoverage: coverage
      ? { status: "known", value: preview(coverage, 500) }
      : { status: "unknown", reason: "没有可验证的 spatial coverage 值；不猜测区县覆盖比例" },
    sourceCredibility: {
      status: "unknown",
      reason: "AgentEvidence 没有来源可信度评分；只能审计 source 类型，不能臆造可信度",
    },
    unknowns: [
      "数据更新时效不可验证",
      ...(coverage ? [] : ["空间覆盖比例不可验证"]),
      "来源可信度没有服务端评分",
      ...(task.requirement ? [] : ["缺少结构化 requirement"]),
      ...(plan ? [] : ["没有策略计划"]),
    ],
  };

  const context = {
    schemaVersion: "v210-phase1.0-reflection-context",
    generatedAt: new Date().toISOString(),
    task: {
      id: task.id,
      investigationId: task.investigationId,
      investigation: task.investigation
        ? { id: task.investigation.id, title: task.investigation.title, status: task.investigation.status, cityAdcode: task.investigation.cityAdcode }
        : null,
      cityAdcode: task.cityAdcode,
      status: task.status,
      intent: task.intent,
      revision: task.revision,
      rawInput: task.rawInput,
      requirement: preview(task.requirement, 1800),
      datasetVersion: task.datasetVersion,
      dataFingerprint: task.dataFingerprint,
      modelConfigId: task.modelConfigId,
      modelName: task.modelName,
      mode: task.mode,
      startedAt: iso(task.startedAt),
      finishedAt: iso(task.finishedAt),
      summary: task.summary,
      error: task.error,
    },
    plan: plan
      ? {
          id: plan.id,
          goal: plan.goal,
          scope: preview(plan.scope, 900),
          constraints: preview(plan.constraints, 900),
          focus: preview(plan.focus, 900),
          stopConditions: preview(plan.stopConditions, 900),
          expectedOutputs: preview(plan.expectedOutputs, 900),
          status: plan.status,
          round: plan.round,
          source: plan.source,
          driver: plan.driver,
          modelConfigId: plan.modelConfigId,
          summary: plan.summary,
          blockedReason: plan.blockedReason,
          budget: {
            maxRounds: plan.maxRounds,
            maxToolCalls: plan.maxToolCalls,
            maxStrategyCalls: plan.maxStrategyCalls,
            maxHypothesisCalls: plan.maxHypothesisCalls,
            maxAdjustmentCalls: plan.maxAdjustmentCalls,
            maxChallengeCalls: plan.maxChallengeCalls,
            strategyCalls: plan.strategyCalls,
            hypothesisCalls: plan.hypothesisCalls,
            adjustmentCalls: plan.adjustmentCalls,
            challengeCalls: plan.challengeCalls,
            modelInputTokens: plan.modelInputTokens,
            modelOutputTokens: plan.modelOutputTokens,
            timeBudgetMs: plan.timeBudgetMs,
          },
          counts: {
            tasks: taskRows.length,
            taskTypes: taskTypeCounts,
            hypotheses: hypotheses.length,
            evidence: evidence.length,
            toolCalls: toolCalls.length,
            adjustments: adjustments.length,
            modelCalls: plan.modelCalls.length,
          },
          startedAt: iso(plan.startedAt),
          finishedAt: iso(plan.finishedAt),
          createdAt: iso(plan.createdAt),
        }
      : null,
    execution: {
      tasks: taskRows,
      toolCalls,
      toolCounts,
      adjustments,
    },
    hypotheses,
    evidence: evidenceWithImpact,
    decisions: {
      selected: selectedDecision,
      current: task.decision
        ? {
            id: task.decision.id,
            decisionType: task.decision.decisionType,
            rationale: task.decision.rationale,
            evidenceIds: stringArray(task.decision.evidenceIds),
            hypothesisRelations: task.decision.hypothesisRelations.map((r) => ({
              hypothesisCode: r.hypothesis.code,
              usageType: r.usageType,
              rationale: r.rationale,
              evidenceIds: stringArray(r.evidenceIds),
            })),
            createdAt: task.decision.createdAt.toISOString(),
          }
        : null,
      revisions: decisionHistory,
      totalRevisions: decisionHistory.length,
    },
    decisionImpact: {
      directEvidenceIds: Array.from(directEvidenceIds).sort(),
      indirectEvidence: Array.from(indirectEvidence.entries())
        .map(([evidenceId, codes]) => ({ evidenceId, viaHypothesisCodes: Array.from(new Set(codes)).sort() }))
        .sort((a, b) => a.evidenceId.localeCompare(b.evidenceId)),
      unusedEvidence,
      unresolvedEvidence,
    },
    dataSufficiency,
    factInventory: {
      taskIds: [task.id],
      strategyTaskIds: taskRows.map((t) => t.id),
      hypothesisCodes: Array.from(hypothesisCodes),
      evidenceIds: evidence.map((e) => e.id),
      decisionRevisionIds: revisions.map((r) => r.id),
      toolNames: Array.from(new Set(toolCalls.map((c) => c.tool))),
      registeredToolNames: Object.keys(TOOL_DEFS),
    },
  };

  return {
    context,
    // generatedAt 是展示时间，不参与输入幂等指纹；否则同一事实每次请求都会得到新版本。
    fingerprint: reflectionFingerprint({ ...context, generatedAt: null }),
    taskId: task.id,
    cityAdcode: task.cityAdcode,
    strategyPlanId: plan?.id ?? null,
    selectedDecisionId: selectedDecision?.decisionId ?? null,
    selectedDecisionRevisionId: selectedDecision?.revisionId ?? null,
  };
}

export type ReflectionContext = Awaited<ReturnType<typeof buildReflectionContext>>["context"];
export type ReflectionContextResult = Awaited<ReturnType<typeof buildReflectionContext>>;
