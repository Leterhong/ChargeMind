import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";

/**
 * V2.10 Phase 0.1：决策—假设关系的唯一写入口。
 *
 * 关系来自 decideFromEvidence 的实际判定分支（明确 usage hint），而不是从证据 ID 交集推断。
 * 每个假设（包括未采用假设）都有明确的 usageType，保证决策可审计。
 */

export type DecisionUsageType =
  | "supports_decision"
  | "opposes_decision"
  | "risk_constraint"
  | "not_adopted"
  | "inconclusive";

export interface DecisionHypothesisUsageHint {
  code: string;
  usageType: DecisionUsageType;
  rationale: string;
}

export interface ReplaceDecisionHypothesesInput {
  decisionId: string;
  taskId: string;
  strategyPlanId: string;
  cityAdcode: string;
  usageHints: DecisionHypothesisUsageHint[];
}

type Db = Pick<
  typeof prisma,
  "agentDecision" | "investigationHypothesis" | "agentEvidence" | "decisionHypothesis" | "evidenceHypothesisRelation"
>;

const USAGE_TYPES = new Set<DecisionUsageType>([
  "supports_decision",
  "opposes_decision",
  "risk_constraint",
  "not_adopted",
  "inconclusive",
]);

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

/**
 * 写入/刷新当前决策的假设关系。DecisionRevision 已经在决策更新前归档旧关系；
 * 本函数只维护当前版本，不删除 DecisionRevision 中的快照。
 */
export async function replaceDecisionHypotheses(
  input: ReplaceDecisionHypothesesInput,
  db: Db = prisma,
): Promise<{ count: number; usageTypes: Record<string, number> }> {
  const decision = await db.agentDecision.findFirst({
    where: { id: input.decisionId, taskId: input.taskId },
    select: { id: true, taskId: true, strategyPlanId: true },
  });
  if (!decision) throw Errors.invalid(`决策归属校验失败：${input.decisionId} 不属于任务 ${input.taskId}`);
  if (decision.strategyPlanId && decision.strategyPlanId !== input.strategyPlanId) {
    throw Errors.invalid(`决策归属校验失败：决策策略计划 ${decision.strategyPlanId} 与 ${input.strategyPlanId} 不一致`);
  }

  const hypotheses = await db.investigationHypothesis.findMany({
    where: { taskId: input.taskId, planId: input.strategyPlanId },
    select: {
      id: true,
      code: true,
      status: true,
      supportingEvidenceIds: true,
      opposingEvidenceIds: true,
    },
    orderBy: { code: "asc" },
  });
  if (hypotheses.length === 0) return { count: 0, usageTypes: {} };

  const hintByCode = new Map(input.usageHints.map((h) => [h.code, h]));
  for (const hint of input.usageHints) {
    if (!USAGE_TYPES.has(hint.usageType)) throw Errors.invalid(`非法决策假设使用类型：${hint.usageType}`);
    if (!hypotheses.some((h) => h.code === hint.code)) {
      throw Errors.invalid(`决策假设归属校验失败：${hint.code} 不属于计划 ${input.strategyPlanId}`);
    }
  }

  const allEvidenceIds = uniqueSorted(
    hypotheses.flatMap((h) => [
      ...stringArray(h.supportingEvidenceIds),
      ...stringArray(h.opposingEvidenceIds),
    ]),
  );
  const validEvidence = allEvidenceIds.length
    ? await db.agentEvidence.findMany({
        where: {
          id: { in: allEvidenceIds },
          taskId: input.taskId,
          cityAdcode: input.cityAdcode,
          OR: [
            { strategyPlanId: input.strategyPlanId },
            { strategyPlanId: null, attributionStatus: "legacy_unknown" },
          ],
        },
        select: { id: true },
      })
    : [];
  const validEvidenceIds = new Set(validEvidence.map((e) => e.id));
  const rejectedEvidence = allEvidenceIds.filter((id) => !validEvidenceIds.has(id));
  if (rejectedEvidence.length > 0) {
    throw Errors.invalid(
      `决策假设证据归属校验失败：${rejectedEvidence.length} 条证据不属于当前任务/城市/策略计划`,
    );
  }

  // 决策引用假设时，必须能追溯到“证据—假设”的显式关系；不能只看假设自身的 evidenceIds 字段。
  const relationRows = await db.evidenceHypothesisRelation.findMany({
    where: {
      hypothesisId: { in: hypotheses.map((h) => h.id) },
      evidenceId: { in: allEvidenceIds },
    },
    select: { hypothesisId: true, evidenceId: true, relationType: true },
  });
  const relationType = new Map(
    relationRows.map((r) => [`${r.hypothesisId}:${r.evidenceId}`, r.relationType]),
  );

  const counts: Record<string, number> = {};
  for (const hypothesis of hypotheses) {
    const hint = hintByCode.get(hypothesis.code);
    const usageType: DecisionUsageType = hint?.usageType ?? "not_adopted";
    const evidenceIds = uniqueSorted([
      ...stringArray(hypothesis.supportingEvidenceIds),
      ...stringArray(hypothesis.opposingEvidenceIds),
    ]).filter((id) => validEvidenceIds.has(id));
    if (["supports_decision", "opposes_decision", "risk_constraint"].includes(usageType)) {
      const expected = usageType === "supports_decision" ? ["supporting"] : usageType === "opposes_decision" ? ["opposing"] : ["supporting", "opposing"];
      const traceable = evidenceIds.some((id) => expected.includes(relationType.get(`${hypothesis.id}:${id}`) ?? ""));
      if (!traceable) {
        throw Errors.invalid(
          `决策假设 ${hypothesis.code} 声称 ${usageType}，但没有可追溯的显式证据—假设关系；不能伪造假设对决策的支持`,
        );
      }
    }
    const rationale =
      hint?.rationale?.trim() ||
      `假设 ${hypothesis.code} 未进入 decideFromEvidence 的实际判定分支（状态：${hypothesis.status}），仅保留为调查/报告依据`;
    await db.decisionHypothesis.upsert({
      where: { decisionId_hypothesisId: { decisionId: decision.id, hypothesisId: hypothesis.id } },
      create: {
        decisionId: decision.id,
        hypothesisId: hypothesis.id,
        usageType,
        rationale,
        evidenceIds: evidenceIds as unknown as Prisma.InputJsonValue,
        source: "rule",
      },
      update: {
        usageType,
        rationale,
        evidenceIds: evidenceIds as unknown as Prisma.InputJsonValue,
        source: "rule",
      },
    });
    counts[usageType] = (counts[usageType] ?? 0) + 1;
  }

  // 当前计划中已不存在的假设关系不再属于当前决策；旧关系已由 DecisionRevision 保留。
  const currentHypothesisIds = hypotheses.map((h) => h.id);
  await db.decisionHypothesis.deleteMany({
    where: { decisionId: decision.id, hypothesisId: { notIn: currentHypothesisIds } },
  });

  return { count: hypotheses.length, usageTypes: counts };
}
