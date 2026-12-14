import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import {
  validateStrategyFactChain,
  type FactChainIntegrityStatus,
  type FactChainIssue,
} from "@/services/strategy-fact-chain-validator";

/**
 * V2.10 Phase 0.1：策略事实链只读服务。
 *
 * 所有关系都来自数据库中的 StrategyTask / AgentToolCall / AgentEvidence /
 * EvidenceHypothesisRelation / AgentDecision / DecisionHypothesis；
 * 不根据前端拼接、证据 ID 交集或模型自由文本生成关系。
 */

export interface FactChainRelationDto {
  hypothesisId: string;
  hypothesisCode: string;
  relationType: string;
  reason: string;
  source: string;
}

export interface FactChainEvidenceDto {
  evidenceId: string;
  toolCallId: string | null;
  kind: string;
  label: string;
  source: string;
  createdAt: string;
  attributionStatus: string;
  attributionReason: string | null;
  relations: FactChainRelationDto[];
  decisionImpact: {
    direct: boolean;
    indirect: boolean;
    decisionId: string | null;
    reason: string;
  };
}

export interface FactChainHypothesisDto {
  hypothesisId: string;
  code: string;
  status: string;
  declaredOnly: boolean;
  relationTypes: string[];
  evidenceIds: string[];
  decisionUsage: string | null;
}

export interface FactChainTaskDto {
  strategyTaskId: string;
  strategyId: string;
  taskType: string;
  title: string;
  status: string;
  declaredHypothesisCode: string | null;
  toolCalls: Array<{
    id: string;
    tool: string;
    status: string;
    source: string;
    round: number | null;
    durationMs: number;
    evidenceIds: string[];
  }>;
  evidence: FactChainEvidenceDto[];
  hypotheses: FactChainHypothesisDto[];
  decisionImpact: {
    direct: boolean;
    indirect: boolean;
    decisionId: string | null;
    reason: string;
  };
}

export interface FactChainDecisionDto {
  decisionId: string;
  decisionType: string;
  recommendedCandidateId: string | null;
  confidence: string | null;
  rationale: string;
  evidenceIds: string[];
  hypothesisRelations: Array<{
    hypothesisId: string;
    hypothesisCode: string;
    usageType: string;
    rationale: string;
    evidenceIds: string[];
    source: string;
  }>;
}

export interface StrategyFactChain {
  taskId: string;
  strategyPlanId: string;
  integrity: {
    status: FactChainIntegrityStatus;
    totalTasks: number;
    linkedToolCalls: number;
    linkedEvidence: number;
    attributedEvidence: number;
    linkedHypotheses: number;
    decisionHypotheses: number;
    legacyUnknown: number;
    unattributed: number;
    issues: FactChainIssue[];
  };
  tasks: FactChainTaskDto[];
  decisions: FactChainDecisionDto[];
  unusedEvidence: Array<{ evidenceId: string; strategyTaskId: string | null; reason: string }>;
  unresolved: Array<{
    evidenceId: string;
    strategyTaskId: string | null;
    attributionStatus: string;
    reason: string;
    legacy: boolean;
  }>;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

async function load(taskId: string) {
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      cityAdcode: true,
      decision: {
        select: {
          id: true,
          taskId: true,
          strategyPlanId: true,
          recommendedCandidateId: true,
          decisionType: true,
          rationale: true,
          confidence: true,
          evidenceIds: true,
          hypothesisRelations: {
            select: {
              hypothesisId: true,
              usageType: true,
              rationale: true,
              evidenceIds: true,
              source: true,
              hypothesis: { select: { id: true, code: true, planId: true, taskId: true } },
            },
          },
        },
      },
      strategyPlan: {
        select: {
          id: true,
          taskId: true,
          cityAdcode: true,
          tasks: {
            orderBy: { orderIndex: "asc" },
            select: {
              id: true,
              strategyId: true,
              taskType: true,
              title: true,
              status: true,
              hypothesisCode: true,
              toolCalls: {
                orderBy: { createdAt: "asc" },
                select: {
                  id: true,
                  tool: true,
                  status: true,
                  source: true,
                  round: true,
                  durationMs: true,
                },
              },
            },
          },
          evidence: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              taskId: true,
              strategyPlanId: true,
              strategyTaskId: true,
              toolCallId: true,
              cityAdcode: true,
              kind: true,
              label: true,
              source: true,
              createdAt: true,
              attributionStatus: true,
              attributionReason: true,
              evidenceHypothesisRelations: {
                select: {
                  hypothesisId: true,
                  relationType: true,
                  reason: true,
                  source: true,
                  hypothesis: { select: { id: true, code: true, planId: true, taskId: true, status: true } },
                },
              },
            },
          },
          hypotheses: {
            orderBy: { code: "asc" },
            select: { id: true, code: true, status: true, planId: true, taskId: true },
          },
        },
      },
    },
  });
  if (!task) throw Errors.notFound("智能体任务");
  if (!task.strategyPlan) throw Errors.notFound("策略计划");
  return task;
}

export async function getStrategyFactChain(
  taskId: string,
  cityAdcode: string,
): Promise<StrategyFactChain> {
  const task = await load(taskId);
  if (task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const plan = task.strategyPlan!;
  if (plan.taskId !== task.id || plan.cityAdcode !== task.cityAdcode) {
    throw Errors.forbidden("策略计划归属与当前任务/城市不一致");
  }

  const evidence = plan.evidence.filter(
    (e) => e.taskId === task.id && e.strategyPlanId === plan.id && e.cityAdcode === task.cityAdcode,
  );
  const toolCallEvidence = new Map<string, string[]>();
  for (const e of evidence) {
    if (!e.toolCallId) continue;
    toolCallEvidence.set(e.toolCallId, [...(toolCallEvidence.get(e.toolCallId) ?? []), e.id]);
  }

  const decision = task.decision;
  const decisionEvidence = new Set(stringArray(decision?.evidenceIds));
  const decisionHypothesisById = new Map(
    (decision?.hypothesisRelations ?? []).map((r) => [r.hypothesisId, r]),
  );
  const indirectEvidence = new Map<string, string[]>();
  for (const relation of decision?.hypothesisRelations ?? []) {
    if (relation.usageType === "not_adopted") continue;
    for (const id of stringArray(relation.evidenceIds)) {
      indirectEvidence.set(id, [...(indirectEvidence.get(id) ?? []), relation.hypothesis.code]);
    }
  }

  const tasks: FactChainTaskDto[] = plan.tasks.map((t) => {
    const taskEvidence = evidence.filter((e) => e.strategyTaskId === t.id);
    const taskHypotheses = new Map<
      string,
      { hypothesisId: string; code: string; status: string; relationTypes: string[]; evidenceIds: string[]; declaredOnly: boolean }
    >();
    for (const e of taskEvidence) {
      for (const relation of e.evidenceHypothesisRelations) {
        if (relation.hypothesis.planId !== plan.id || relation.hypothesis.taskId !== task.id) continue;
        const existing = taskHypotheses.get(relation.hypothesisId) ?? {
          hypothesisId: relation.hypothesisId,
          code: relation.hypothesis.code,
          status: relation.hypothesis.status,
          relationTypes: [],
          evidenceIds: [],
          declaredOnly: false,
        };
        existing.relationTypes.push(relation.relationType);
        existing.evidenceIds.push(e.id);
        taskHypotheses.set(relation.hypothesisId, existing);
      }
    }
    if (t.hypothesisCode) {
      const h = plan.hypotheses.find((x) => x.code === t.hypothesisCode);
      if (h && !taskHypotheses.has(h.id)) {
        taskHypotheses.set(h.id, {
          hypothesisId: h.id,
          code: h.code,
          status: h.status,
          relationTypes: [],
          evidenceIds: [],
          declaredOnly: true,
        });
      }
    }

    const evidenceDtos: FactChainEvidenceDto[] = taskEvidence.map((e) => {
      const direct = decisionEvidence.has(e.id);
      const indirect = indirectEvidence.has(e.id);
      const indirectCodes = indirectEvidence.get(e.id) ?? [];
      const reason = direct && indirect
        ? `直接进入 AgentDecision.evidenceIds；同时通过 ${indirectCodes.join("/")} 间接影响决策`
        : direct
          ? "直接进入 AgentDecision.evidenceIds"
          : indirect
            ? `通过 DecisionHypothesis ${indirectCodes.join("/")} 间接影响决策`
            : "仅用于调查，未进入当前决策的直接或间接影响链";
      return {
        evidenceId: e.id,
        toolCallId: e.toolCallId,
        kind: e.kind,
        label: e.label,
        source: e.source,
        createdAt: e.createdAt.toISOString(),
        attributionStatus: e.attributionStatus,
        attributionReason: e.attributionReason,
        relations: e.evidenceHypothesisRelations
          .filter((r) => r.hypothesis.planId === plan.id && r.hypothesis.taskId === task.id)
          .map((r) => ({
            hypothesisId: r.hypothesisId,
            hypothesisCode: r.hypothesis.code,
            relationType: r.relationType,
            reason: r.reason,
            source: r.source,
          })),
        decisionImpact: {
          direct,
          indirect,
          decisionId: decision?.id ?? null,
          reason,
        },
      };
    });

    const direct = evidenceDtos.some((e) => e.decisionImpact.direct);
    const indirect = evidenceDtos.some((e) => e.decisionImpact.indirect);
    const decisionId = decision?.id ?? null;
    const impactReason = direct
      ? "该任务有证据直接进入 AgentDecision.evidenceIds"
      : indirect
        ? "该任务证据通过 DecisionHypothesis 间接影响决策"
        : decision
          ? "该任务证据仅用于调查，未进入当前决策影响链"
          : "当前任务没有决策";

    return {
      strategyTaskId: t.id,
      strategyId: t.strategyId,
      taskType: t.taskType,
      title: t.title,
      status: t.status,
      declaredHypothesisCode: t.hypothesisCode,
      toolCalls: t.toolCalls.map((c) => ({
        id: c.id,
        tool: c.tool,
        status: c.status,
        source: c.source,
        round: c.round,
        durationMs: c.durationMs,
        evidenceIds: uniqueSorted(toolCallEvidence.get(c.id) ?? []),
      })),
      evidence: evidenceDtos,
      hypotheses: [...taskHypotheses.values()]
        .map((h) => ({
          hypothesisId: h.hypothesisId,
          code: h.code,
          status: h.status,
          declaredOnly: h.declaredOnly,
          relationTypes: uniqueSorted(h.relationTypes),
          evidenceIds: uniqueSorted(h.evidenceIds),
          decisionUsage: decisionHypothesisById.get(h.hypothesisId)?.usageType ?? null,
        }))
        .sort((a, b) => a.code.localeCompare(b.code)),
      decisionImpact: { direct, indirect, decisionId, reason: impactReason },
    };
  });

  const decisions: FactChainDecisionDto[] = decision
    ? [
        {
          decisionId: decision.id,
          decisionType: decision.decisionType,
          recommendedCandidateId: decision.recommendedCandidateId,
          confidence: decision.confidence,
          rationale: decision.rationale,
          evidenceIds: uniqueSorted(stringArray(decision.evidenceIds)),
          hypothesisRelations: decision.hypothesisRelations
            .filter((r) => r.hypothesis.planId === plan.id && r.hypothesis.taskId === task.id)
            .map((r) => ({
              hypothesisId: r.hypothesisId,
              hypothesisCode: r.hypothesis.code,
              usageType: r.usageType,
              rationale: r.rationale,
              evidenceIds: uniqueSorted(stringArray(r.evidenceIds)),
              source: r.source,
            }))
            .sort((a, b) => a.hypothesisCode.localeCompare(b.hypothesisCode)),
        },
      ]
    : [];

  const unusedEvidence = evidence
    .filter((e) => !decisionEvidence.has(e.id) && !indirectEvidence.has(e.id))
    .map((e) => ({
      evidenceId: e.id,
      strategyTaskId: e.strategyTaskId,
      reason: "仅用于调查，未进入当前决策的直接证据或 DecisionHypothesis.evidenceIds",
    }));

  const unresolved = evidence
    .filter((e) => ["legacy_unknown", "pending", "unattributable", "inconclusive"].includes(e.attributionStatus))
    .map((e) => ({
      evidenceId: e.id,
      strategyTaskId: e.strategyTaskId,
      attributionStatus: e.attributionStatus,
      reason:
        e.attributionReason ||
        (e.attributionStatus === "legacy_unknown"
          ? "历史证据没有可确认的显式归因，保持 legacy_unknown"
          : "未记录归因原因"),
      legacy: e.attributionStatus === "legacy_unknown",
    }));

  const validation = await validateStrategyFactChain(taskId, cityAdcode);
  return {
    taskId: task.id,
    strategyPlanId: plan.id,
    integrity: {
      status: validation.status,
      totalTasks: validation.totalTasks,
      linkedToolCalls: validation.linkedToolCalls,
      linkedEvidence: validation.linkedEvidence,
      attributedEvidence: validation.attributedEvidence,
      linkedHypotheses: validation.linkedHypotheses,
      decisionHypotheses: validation.decisionHypotheses,
      legacyUnknown: validation.legacyUnknown,
      unattributed: validation.unattributed,
      issues: validation.issues,
    },
    tasks,
    decisions,
    unusedEvidence,
    unresolved,
  };
}
