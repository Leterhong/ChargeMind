import { z } from "zod";

/**
 * V2.10 Phase 1.0：AI 复盘输出协议。
 *
 * 模型只能返回下列结构；数字、ID、工具名、决策类型和关系必须来自
 * deterministic context，并由 reflection-validator 做二次校验。
 */

const id = z.string().min(1).max(80);
const code = z.string().min(1).max(40);
const text = (max: number) => z.string().min(1).max(max);
const optionalText = (max: number) => z.string().max(max).default("");
const idList = z.array(id).max(40).default([]);
const codeList = z.array(code).max(40).default([]);

export const REFLECTION_FINDING_SCHEMA = z
  .object({
    findingCode: code,
    category: code,
    severity: z.enum(["high", "medium", "low"]),
    title: text(180),
    description: text(1800),
    relatedTaskIds: idList,
    relatedEvidenceIds: idList,
    relatedHypothesisCodes: codeList,
    relatedDecisionRevisionIds: idList,
    factualBasis: text(1400),
    confidence: z.enum(["high", "medium", "low"]),
    limitation: optionalText(900),
  })
  .passthrough();

export const REFLECTION_RECOMMENDATION_SCHEMA = z
  .object({
    recommendationCode: code,
    priority: z.enum(["high", "medium", "low"]),
    target: text(240),
    reason: text(1200),
    proposedAction: text(1200),
    proposedTool: z.string().max(80).default(""),
    toolAvailability: z.enum(["available", "unavailable", "unknown"]),
    relatedTaskIds: idList,
    relatedEvidenceIds: idList,
    relatedHypothesisCodes: codeList,
    expectedInformationGain: z
      .object({
        type: z.literal("qualitative_ai_expectation"),
        description: text(900),
      })
      .passthrough(),
    successCriteria: z.array(z.string().min(1).max(300)).min(1).max(6),
    risk: text(600),
    limitation: optionalText(600),
  })
  .passthrough();

export const REFLECTION_OUTPUT_SCHEMA = z
  .object({
    summary: text(4000),
    objective_review: z
      .object({
        restated_decision_question: text(1200),
        constraints_identified: z.array(z.string().min(1).max(300)).max(20).default([]),
        scope_assessment: text(1200),
        uninvestigated_questions: z.array(z.string().min(1).max(300)).max(20).default([]),
        objective_drift: text(1200),
      })
      .passthrough(),
    strategy_review: z
      .object({
        initial_plan_assessment: text(1600),
        duplication: z.array(z.string().min(1).max(400)).max(20).default([]),
        sequencing: text(1000),
        dependency_issues: z.array(z.string().min(1).max(400)).max(20).default([]),
        over_investigation: text(1000),
        missing_investigations: z.array(z.string().min(1).max(400)).max(20).default([]),
        adjustment_quality: text(1200),
      })
      .passthrough(),
    hypothesis_review: z
      .array(
        z
          .object({
            hypothesisCode: code,
            assessment: text(1000),
            verifiability: z.enum(["available", "unavailable", "unknown"]),
            evidence_sufficiency: z.enum(["sufficient", "insufficient", "unknown"]),
            issues: z.array(z.string().min(1).max(400)).max(12).default([]),
            decision_involvement: text(600),
            limitation: optionalText(600),
          })
          .passthrough(),
      )
      .max(60)
      .default([]),
    evidence_review: z
      .object({
        sufficiency: text(1000),
        source_concentration: text(1000),
        attribution_issues: z.array(z.string().min(1).max(400)).max(20).default([]),
        opposing_evidence_handling: text(1000),
        conclusion_evidence_match: text(1200),
        timeliness: text(800),
        spatial_bias: text(800),
      })
      .passthrough(),
    decision_review: z
      .object({
        decisionType: z.string().min(1).max(60),
        evidence_support: text(1000),
        within_data_capability: text(1000),
        optimism_bias: text(800),
        risk_consideration: text(1000),
        should_remain: text(800),
        further_investigation_needed: text(800),
      })
      .passthrough(),
    data_gaps: z
      .array(
        z
          .object({
            gapCode: code,
            description: text(1000),
            relatedTaskIds: idList,
            relatedEvidenceIds: idList,
            relatedHypothesisCodes: codeList,
            severity: z.enum(["high", "medium", "low"]),
            limitation: optionalText(600),
          })
          .passthrough(),
      )
      .max(30)
      .default([]),
    findings: z.array(REFLECTION_FINDING_SCHEMA).min(1).max(40),
    next_investigation_recommendations: z.array(REFLECTION_RECOMMENDATION_SCHEMA).max(30).default([]),
    limitations: z.array(z.string().min(1).max(800)).min(1).max(20),
    model_metadata: z
      .object({
        provider: z.string().max(120).optional(),
        model: z.string().max(120).optional(),
        promptVersion: z.string().max(80).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type ReflectionOutput = z.infer<typeof REFLECTION_OUTPUT_SCHEMA>;
export type ReflectionFindingOutput = z.infer<typeof REFLECTION_FINDING_SCHEMA>;
export type ReflectionRecommendationOutput = z.infer<typeof REFLECTION_RECOMMENDATION_SCHEMA>;
