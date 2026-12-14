import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";

/**
 * V2.10 Phase 0.1：证据归因的唯一写入口。
 *
 * 归因不是从 evidenceIds 数组反推，而是由调用方把“服务端假设判定的结果”传进来，
 * 本服务负责校验证据/假设归属、幂等写入显式关系，并同步 AgentEvidence 的归因状态。
 */

export type EvidenceRelationType =
  | "supporting"
  | "opposing"
  | "not_used"
  | "inconclusive"
  | "legacy_unknown";

export type EvidenceAttributionStatus =
  | "attributed"
  | "not_used"
  | "inconclusive"
  | "unattributable"
  | "pending"
  | "legacy_unknown";

export interface HypothesisEvaluationSnapshot {
  hypothesisId: string;
  code: string;
  status: "supported" | "rejected" | "inconclusive" | string;
  conclusion: string;
  supportingEvidenceIds: string[];
  opposingEvidenceIds: string[];
  /** H1–H7 有服务端可执行判定规则；模型新增假设默认没有 */
  hasRule: boolean;
}

export interface EvidenceRelationDraft {
  hypothesisCode: string;
  relationType: EvidenceRelationType;
  reason: string;
  source?: "rule" | "model" | "human" | "legacy";
}

export interface WriteEvidenceAttributionInput {
  evidenceId: string;
  taskId: string;
  strategyPlanId: string;
  strategyTaskId: string;
  cityAdcode: string;
  relations: EvidenceRelationDraft[];
  fallbackReason?: string;
}

type Db = Pick<typeof prisma, "agentEvidence" | "investigationHypothesis" | "evidenceHypothesisRelation">;

const RULE_HYPOTHESIS_CODES = ["H1", "H2", "H3", "H4", "H5", "H6", "H7"] as const;
const RULE_HYPOTHESIS_SET = new Set<string>(RULE_HYPOTHESIS_CODES);
const RELATION_TYPES = new Set<EvidenceRelationType>([
  "supporting",
  "opposing",
  "not_used",
  "inconclusive",
  "legacy_unknown",
]);

export function isRuleHypothesis(code: string): boolean {
  return RULE_HYPOTHESIS_SET.has(code);
}

export function ruleHypothesisCodes(): string[] {
  return [...RULE_HYPOTHESIS_CODES];
}

/**
 * 从服务端判定结果推导显式关系。
 *
 * 规则：
 * - 证据出现在 supportingEvidenceIds/opposingEvidenceIds 中，才建立 supporting/opposing。
 * - 任务声明的假设如果没有真正使用该证据，必须显式记录 not_used 或 inconclusive，不能静默归入。
 * - 模型新增假设没有可执行判定规则时，只能 not_used，不能伪装成支持/反驳。
 */
export function deriveEvidenceRelations(opts: {
  evidenceId: string;
  evaluations: HypothesisEvaluationSnapshot[];
  declaredHypothesisCode?: string | null;
}): EvidenceRelationDraft[] {
  const drafts = new Map<string, EvidenceRelationDraft>();
  const seen = new Set<string>();

  for (const evaluation of opts.evaluations) {
    const code = evaluation.code;
    if (seen.has(code)) continue;
    seen.add(code);
    const supports = evaluation.supportingEvidenceIds.includes(opts.evidenceId);
    const opposes = evaluation.opposingEvidenceIds.includes(opts.evidenceId);
    if (supports && opposes) {
      drafts.set(code, {
        hypothesisCode: code,
        relationType: "inconclusive",
        reason: `服务端判定同时将证据列入 ${code} 的支持与反驳集合，归因冲突，保留为待复核`,
        source: "rule",
      });
      continue;
    }
    if (supports) {
      drafts.set(code, {
        hypothesisCode: code,
        relationType: "supporting",
        reason: evaluation.conclusion || `证据进入假设 ${code} 的支持证据集合`,
        source: "rule",
      });
      continue;
    }
    if (opposes) {
      drafts.set(code, {
        hypothesisCode: code,
        relationType: "opposing",
        reason: evaluation.conclusion || `证据进入假设 ${code} 的反驳证据集合`,
        source: "rule",
      });
      continue;
    }
    if (opts.declaredHypothesisCode === code) {
      if (!evaluation.hasRule) {
        drafts.set(code, {
          hypothesisCode: code,
          relationType: "not_used",
          reason: `模型声明假设 ${code} 没有服务端可执行判定规则；工具证据不归入该假设，需后续人工或可验证规则确认`,
          source: "rule",
        });
      } else if (evaluation.status === "inconclusive") {
        drafts.set(code, {
          hypothesisCode: code,
          relationType: "inconclusive",
          reason: evaluation.conclusion || `证据不足以判定假设 ${code}`,
          source: "rule",
        });
      } else {
        drafts.set(code, {
          hypothesisCode: code,
          relationType: "not_used",
          reason: `任务声明了假设 ${code}，但该证据未进入其支持/反驳集合（当前结论：${evaluation.status}）`,
          source: "rule",
        });
      }
    }
  }

  // 声明了假设，但评估结果完全没有该假设（例如模型返回了不存在的 code）时，仍要留下明确解释。
  const declared = opts.declaredHypothesisCode ?? null;
  if (declared && !drafts.has(declared)) {
    const evaluation = opts.evaluations.find((e) => e.code === declared) ?? null;
    drafts.set(declared, {
      hypothesisCode: declared,
      relationType: "not_used",
      reason: evaluation
        ? `任务声明了假设 ${declared}，但该证据未进入其判定依据`
        : `任务声明的假设 ${declared} 不在当前 StrategyPlan 的可验证假设集合中；证据不归入该假设`,
      source: "rule",
    });
  }

  return [...drafts.values()];
}

function attributionStatusFor(relations: EvidenceRelationDraft[]): EvidenceAttributionStatus {
  if (relations.some((r) => r.relationType === "supporting" || r.relationType === "opposing")) {
    return "attributed";
  }
  if (relations.some((r) => r.relationType === "inconclusive")) {
    return "inconclusive";
  }
  if (relations.some((r) => r.relationType === "not_used")) {
    return "not_used";
  }
  return "unattributable";
}

/**
 * 校验并写入证据—假设关系。调用方必须传入真实的服务端判定结果，不得用字符串匹配或
 * 证据 ID 交集代替。
 */
export async function writeEvidenceAttribution(
  input: WriteEvidenceAttributionInput,
  db: Db = prisma,
): Promise<{ status: EvidenceAttributionStatus; relationCount: number }> {
  const evidence = await db.agentEvidence.findFirst({
    where: {
      id: input.evidenceId,
      taskId: input.taskId,
      strategyPlanId: input.strategyPlanId,
      strategyTaskId: input.strategyTaskId,
      cityAdcode: input.cityAdcode,
    },
    select: { id: true, strategyTaskId: true, strategyPlanId: true, cityAdcode: true, attributionStatus: true },
  });
  if (!evidence) {
    throw Errors.invalid(
      `证据归因校验失败：证据 ${input.evidenceId} 不属于任务 ${input.taskId}、策略 ${input.strategyPlanId} 或城市 ${input.cityAdcode}`,
    );
  }
  if (evidence.attributionStatus === "legacy_unknown") {
    throw Errors.invalid(`历史证据 ${input.evidenceId} 已标记 legacy_unknown，禁止补写归因关系`);
  }

  const codes = [...new Set(input.relations.map((r) => r.hypothesisCode).filter(Boolean))];
  const hypotheses = codes.length
    ? await db.investigationHypothesis.findMany({
        where: { planId: input.strategyPlanId, taskId: input.taskId, code: { in: codes } },
        select: { id: true, code: true },
      })
    : [];
  const byCode = new Map(hypotheses.map((h) => [h.code, h]));
  const relations = input.relations.filter((r) => {
    if (!r.hypothesisCode) return false;
    if (!RELATION_TYPES.has(r.relationType)) {
      throw Errors.invalid(`非法证据—假设关系类型：${r.relationType}`);
    }
    if (!byCode.has(r.hypothesisCode)) {
      throw Errors.invalid(
        `假设归属校验失败：${r.hypothesisCode} 不属于策略计划 ${input.strategyPlanId} / 任务 ${input.taskId}`,
      );
    }
    return true;
  });

  for (const relation of relations) {
    const hypothesis = byCode.get(relation.hypothesisCode)!;
    const reason = relation.reason.trim() || "服务端规则归因";
    await db.evidenceHypothesisRelation.upsert({
      where: {
        evidenceId_hypothesisId: {
          evidenceId: evidence.id,
          hypothesisId: hypothesis.id,
        },
      },
      create: {
        evidenceId: evidence.id,
        hypothesisId: hypothesis.id,
        relationType: relation.relationType,
        reason,
        source: relation.source ?? "rule",
      },
      update: {
        relationType: relation.relationType,
        reason,
        source: relation.source ?? "rule",
      },
    });
  }

  const status = attributionStatusFor(relations);
  const reason =
    status === "attributed"
      ? relations
          .filter((r) => r.relationType === "supporting" || r.relationType === "opposing")
          .map((r) => `${r.hypothesisCode}:${r.relationType}`)
          .join("；")
      : relations.length > 0
        ? relations.map((r) => `${r.hypothesisCode}:${r.relationType}`).join("；")
        : input.fallbackReason?.trim() || "没有可匹配的服务端假设判定规则，且调用方未提供原因";

  await db.agentEvidence.update({
    where: { id: evidence.id },
    data: {
      attributionStatus: status,
      attributionReason: status === "attributed" ? null : reason,
      attributedAt: new Date(),
    },
  });

  return { status, relationCount: relations.length };
}

/** 归因写入失败时也要留下可审计状态，而不是让证据停留在 pending。 */
export async function markEvidenceUnattributable(
  evidenceId: string,
  reason: string,
  db: Db = prisma,
): Promise<void> {
  await db.agentEvidence.update({
    where: { id: evidenceId },
    data: {
      attributionStatus: "unattributable",
      attributionReason: reason.slice(0, 2000),
      attributedAt: new Date(),
    },
  });
}
