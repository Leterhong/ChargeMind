import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import type { EvidenceRelationType } from "@/services/evidence-attribution";
import type { DecisionUsageType } from "@/services/decision-attribution";

/**
 * V2.10 Phase 0.1：严格事实链完整性检查。
 *
 * 只根据数据库里的显式关系判断；历史未知只标记 legacy_unknown，不推测补全。
 */

export type FactChainIntegrityStatus = "complete" | "partial" | "legacy_unknown" | "invalid";

export interface FactChainIssue {
  code: string;
  severity: "error" | "warning";
  taskId?: string;
  evidenceId?: string;
  hypothesisId?: string;
  message: string;
}

export interface FactChainValidationResult {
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
}

const TASK_TYPES = new Set(["investigation", "synthesis", "validation", "review"]);
const RELATION_TYPES = new Set<EvidenceRelationType>([
  "supporting",
  "opposing",
  "not_used",
  "inconclusive",
  "legacy_unknown",
]);
const USAGE_TYPES = new Set<DecisionUsageType>([
  "supports_decision",
  "opposes_decision",
  "risk_constraint",
  "not_adopted",
  "inconclusive",
]);

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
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
          evidenceIds: true,
          hypothesisRelations: {
            select: {
              hypothesisId: true,
              usageType: true,
              evidenceIds: true,
              rationale: true,
              source: true,
              hypothesis: { select: { id: true, code: true, planId: true, taskId: true, status: true } },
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
              status: true,
              hypothesisCode: true,
              toolCalls: { select: { id: true, strategyTaskId: true } },
            },
          },
          evidence: {
            select: {
              id: true,
              taskId: true,
              strategyTaskId: true,
              strategyPlanId: true,
              cityAdcode: true,
              attributionStatus: true,
              attributionReason: true,
              evidenceHypothesisRelations: {
                select: {
                  hypothesisId: true,
                  relationType: true,
                  reason: true,
                  source: true,
                  hypothesis: { select: { id: true, code: true, planId: true, taskId: true } },
                },
              },
            },
          },
          hypotheses: {
            select: {
              id: true,
              code: true,
              planId: true,
              taskId: true,
              status: true,
              supportingEvidenceIds: true,
              opposingEvidenceIds: true,
            },
          },
        },
      },
    },
  });
  if (!task) throw Errors.notFound("智能体任务");
  if (!task.strategyPlan) throw Errors.notFound("策略计划");
  return task;
}

export async function validateStrategyFactChain(
  taskId: string,
  cityAdcode: string,
): Promise<FactChainValidationResult> {
  const task = await load(taskId);
  if (task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const plan = task.strategyPlan!;
  if (plan.taskId !== task.id || plan.cityAdcode !== task.cityAdcode) {
    throw Errors.forbidden("策略计划归属与当前任务/城市不一致");
  }

  const issues: FactChainIssue[] = [];
  const tasks = plan.tasks;
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const evidenceById = new Map(plan.evidence.map((e) => [e.id, e]));
  const hasLegacyEvidence = plan.evidence.some((e) => e.attributionStatus === "legacy_unknown");
  const decision = task.decision;

  for (const t of tasks) {
    if (!TASK_TYPES.has(t.taskType)) {
      issues.push({
        code: "TASK_TYPE_MISSING",
        severity: "error",
        taskId: t.id,
        message: `策略任务 ${t.strategyId} 缺少合法的 taskType（当前：${t.taskType}）`,
      });
    }
    if (["S9", "S10"].includes(t.strategyId) && t.taskType !== "synthesis") {
      issues.push({
        code: "SYNTHESIS_TASK_MISCLASSIFIED",
        severity: "error",
        taskId: t.id,
        message: `${t.strategyId} 必须标记为 synthesis`,
      });
    }
    if (t.taskType === "investigation" && t.status === "completed" && t.toolCalls.length === 0) {
      issues.push({
        code: "INVESTIGATION_WITHOUT_TOOLS",
        severity: "error",
        taskId: t.id,
        message: `调查任务 ${t.strategyId} 已完成但没有工具调用；不能用综合任务伪装调查任务`,
      });
    }
    if (t.taskType === "validation" && !t.hypothesisCode) {
      issues.push({
        code: "VALIDATION_WITHOUT_HYPOTHESIS",
        severity: "error",
        taskId: t.id,
        message: `验证任务 ${t.strategyId} 没有关联假设`,
      });
    }
  }

  for (const call of tasks.flatMap((t) => t.toolCalls)) {
    const owner = call.strategyTaskId;
    if (!owner || !taskById.has(owner)) {
      issues.push({
        code: "TOOL_CALL_ORPHAN",
        severity: "error",
        message: `工具调用 ${call.id} 的 strategyTaskId 不属于当前策略计划`,
      });
    }
  }

  for (const evidence of plan.evidence) {
    if (evidence.taskId !== task.id || evidence.cityAdcode !== task.cityAdcode) {
      issues.push({
        code: "EVIDENCE_CROSS_TASK_OR_CITY",
        severity: "error",
        evidenceId: evidence.id,
        message: "证据不属于当前任务或城市",
      });
    }
    if (evidence.strategyPlanId !== plan.id) {
      issues.push({
        code: "EVIDENCE_WRONG_PLAN",
        severity: "error",
        evidenceId: evidence.id,
        message: "证据 strategyPlanId 不属于当前策略计划",
      });
    }
    if (!evidence.strategyTaskId || !taskById.has(evidence.strategyTaskId)) {
      issues.push({
        code: "EVIDENCE_ORPHAN",
        severity: "error",
        evidenceId: evidence.id,
        message: "证据没有归属于当前策略计划中的 StrategyTask",
      });
    }
    if (evidence.attributionStatus === "legacy_unknown") {
      issues.push({
        code: "LEGACY_EVIDENCE_UNKNOWN",
        severity: "warning",
        evidenceId: evidence.id,
        message: "历史证据归因未知，保留 legacy_unknown，不推测回填",
      });
    } else if (evidence.attributionStatus === "pending") {
      issues.push({
        code: "EVIDENCE_ATTRIBUTION_PENDING",
        severity: "error",
        evidenceId: evidence.id,
        message: "新证据归因仍为 pending",
      });
    } else if (evidence.attributionStatus !== "attributed") {
      if (!evidence.attributionReason || evidence.attributionReason.trim().length === 0) {
        issues.push({
          code: "EVIDENCE_UNATTRIBUTED_NO_REASON",
          severity: "error",
          evidenceId: evidence.id,
          message: `证据归因状态 ${evidence.attributionStatus} 但没有记录原因`,
        });
      }
    }
    for (const relation of evidence.evidenceHypothesisRelations) {
      if (!RELATION_TYPES.has(relation.relationType as EvidenceRelationType)) {
        issues.push({
          code: "INVALID_EVIDENCE_RELATION_TYPE",
          severity: "error",
          evidenceId: evidence.id,
          hypothesisId: relation.hypothesisId,
          message: `非法证据—假设关系类型 ${relation.relationType}`,
        });
      }
      if (!relation.reason?.trim()) {
        issues.push({
          code: "EVIDENCE_RELATION_NO_REASON",
          severity: "error",
          evidenceId: evidence.id,
          hypothesisId: relation.hypothesisId,
          message: "证据—假设关系缺少 reason",
        });
      }
      if (relation.hypothesis.planId !== plan.id || relation.hypothesis.taskId !== task.id) {
        issues.push({
          code: "EVIDENCE_RELATION_CROSS_SCOPE",
          severity: "error",
          evidenceId: evidence.id,
          hypothesisId: relation.hypothesisId,
          message: "证据—假设关系跨策略计划或任务",
        });
      }
    }
  }

  for (const hypothesis of plan.hypotheses) {
    const relations = plan.evidence
      .flatMap((e) => e.evidenceHypothesisRelations)
      .filter((r) => r.hypothesisId === hypothesis.id);
    if (["supported", "rejected"].includes(hypothesis.status) && relations.length === 0) {
      issues.push({
        code: "HYPOTHESIS_STATUS_WITHOUT_RELATION",
        severity: hasLegacyEvidence ? "warning" : "error",
        hypothesisId: hypothesis.id,
        message: `假设 ${hypothesis.code} 状态为 ${hypothesis.status}，但没有显式证据关系`,
      });
    }
    if (hypothesis.planId !== plan.id || hypothesis.taskId !== task.id) {
      issues.push({
        code: "HYPOTHESIS_CROSS_SCOPE",
        severity: "error",
        hypothesisId: hypothesis.id,
        message: `假设 ${hypothesis.code} 不属于当前计划/任务`,
      });
    }
  }

  if (decision) {
    const decisionEvidence = new Set(stringArray(decision.evidenceIds));
    for (const id of decisionEvidence) {
      if (!evidenceById.has(id)) {
        issues.push({
          code: "DECISION_EVIDENCE_ORPHAN",
          severity: "error",
          message: `决策证据 ${id} 不在当前策略计划中`,
        });
      }
    }
    if (decision.hypothesisRelations.length === 0 && plan.hypotheses.length > 0) {
      issues.push({
        code: "DECISION_HYPOTHESES_MISSING",
        severity: hasLegacyEvidence ? "warning" : "error",
        message: "决策没有显式记录实际参与/未采用的假设",
      });
    }
    for (const relation of decision.hypothesisRelations) {
      if (!USAGE_TYPES.has(relation.usageType as DecisionUsageType)) {
        issues.push({
          code: "INVALID_DECISION_USAGE_TYPE",
          severity: "error",
          hypothesisId: relation.hypothesisId,
          message: `非法决策假设使用类型 ${relation.usageType}`,
        });
      }
      if (relation.hypothesis.planId !== plan.id || relation.hypothesis.taskId !== task.id) {
        issues.push({
          code: "DECISION_HYPOTHESIS_CROSS_SCOPE",
          severity: "error",
          hypothesisId: relation.hypothesisId,
          message: "决策假设关系跨策略计划或任务",
        });
      }
      for (const id of stringArray(relation.evidenceIds)) {
        if (!evidenceById.has(id)) {
          issues.push({
            code: "DECISION_HYPOTHESIS_EVIDENCE_ORPHAN",
            severity: "error",
            hypothesisId: relation.hypothesisId,
            message: `决策假设关系引用了不存在的证据 ${id}`,
          });
        }
      }
    }
  }

  const linkedToolCalls = tasks.flatMap((t) => t.toolCalls).filter((c) => Boolean(c.strategyTaskId)).length;
  const linkedEvidence = plan.evidence.filter((e) => Boolean(e.strategyTaskId)).length;
  const attributedEvidence = plan.evidence.filter((e) => e.attributionStatus === "attributed").length;
  const linkedHypotheses = plan.hypotheses.filter((h) =>
    plan.evidence.some((e) => e.evidenceHypothesisRelations.some((r) => r.hypothesisId === h.id)),
  ).length;
  const legacyUnknown = plan.evidence.filter((e) => e.attributionStatus === "legacy_unknown").length;
  const unattributed = plan.evidence.filter((e) =>
    ["pending", "unattributable"].includes(e.attributionStatus),
  ).length;

  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const status: FactChainIntegrityStatus = errors.length
    ? "invalid"
    : legacyUnknown > 0 || warnings.some((i) => i.code.startsWith("LEGACY") || i.code.includes("MISSING"))
      ? "legacy_unknown"
      : warnings.length
        ? "partial"
        : "complete";

  return {
    status,
    totalTasks: tasks.length,
    linkedToolCalls,
    linkedEvidence,
    attributedEvidence,
    linkedHypotheses,
    decisionHypotheses: decision?.hypothesisRelations.length ?? 0,
    legacyUnknown,
    unattributed,
    issues,
  };
}
