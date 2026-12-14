import { z } from "zod";
import { COUNTERFACTUAL_COMPARISON_RESULTS, COUNTERFACTUAL_SCENARIO_TYPES } from "./counterfactual-types";

const metricSchema = z.object({
  status: z.enum(["observed", "planned", "estimated", "unknown"]),
  value: z.union([z.number(), z.string(), z.null()]),
  unit: z.string().min(1).max(40),
  basis: z.string().min(1).max(1200),
});

const refsSchema = {
  relatedTaskIds: z.array(z.string().min(1).max(80)).max(30).default([]),
  relatedEvidenceIds: z.array(z.string().min(1).max(80)).max(60).default([]),
  relatedHypothesisCodes: z.array(z.string().min(1).max(20)).max(30).default([]),
  relatedFindingCodes: z.array(z.string().min(1).max(80)).max(30).default([]),
  relatedDecisionRevisionIds: z.array(z.string().min(1).max(80)).max(20).default([]),
};

const observedFactSchema = z.object({
  factCode: z.string().min(1).max(80),
  statement: z.string().min(1).max(2000),
  observed: metricSchema.optional(),
  ...refsSchema,
});

const assumptionSchema = z.object({
  assumptionCode: z.string().min(1).max(80),
  statement: z.string().min(1).max(1500),
  rationale: z.string().min(1).max(1500),
  constraints: z.array(z.string().min(1).max(500)).max(10).default([]),
  ...refsSchema,
});

const alternativeTaskChangeSchema = z.object({
  baselineStrategyId: z.string().min(1).max(80).nullable(),
  proposedTaskId: z.string().min(1).max(120),
  action: z.enum(["keep", "reorder", "remove", "replace_tool", "add"]),
  title: z.string().min(1).max(300),
  rationale: z.string().min(1).max(1500),
  requiredTools: z.array(z.string().min(1).max(80)).max(8).default([]),
  hypothesisCode: z.string().min(1).max(20).nullable(),
});

const dimensionSchema = z.object({
  dimension: z.enum([
    "objective_coverage",
    "task_count",
    "tool_calls",
    "duplicate_investigation",
    "evidence_gaps",
    "hypothesis_coverage",
    "sequence",
    "budget",
    "risk",
    "decision_support",
  ]),
  observed: metricSchema,
  alternative: metricSchema,
  assessment: z.string().min(1).max(2000),
  basis: z.string().min(1).max(1500),
  ...refsSchema,
});

const simulatedOutcomeSchema = z.object({
  outcomeCode: z.string().min(1).max(80),
  statement: z.string().min(1).max(2500),
  outcomeType: z.enum(["qualitative_simulation", "deterministic_projection", "unknown"]),
  basis: z.string().min(1).max(1500),
  confidence: z.enum(["high", "medium", "low", "unknown"]),
  limitation: z.string().min(1).max(1000),
  observedFactsUsed: z.array(z.string().min(1).max(80)).max(20).default([]),
  assumptionsUsed: z.array(z.string().min(1).max(80)).max(20).default([]),
  ...refsSchema,
});

const answerSchema = z.object({
  questionCode: z.enum(["Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "Q8"]),
  answer: z.string().min(1).max(2500),
  ...refsSchema,
});

const recommendationSchema = z.object({
  recommendationCode: z.string().min(1).max(80),
  recommendationId: z.string().min(1).max(80).optional(),
  title: z.string().min(1).max(300).optional(),
  priority: z.enum(["critical", "high", "medium", "low"]),
  objective: z.string().min(1).max(500),
  currentProblem: z.string().min(1).max(1500).optional(),
  proposedChange: z.string().min(1).max(2000),
  expectedBenefit: z.string().min(1).max(1500),
  evidenceBasis: z.string().min(1).max(1500),
  relatedTaskIds: z.array(z.string().min(1).max(80)).max(30).default([]),
  relatedEvidenceIds: z.array(z.string().min(1).max(80)).max(60).default([]),
  relatedHypothesisCodes: z.array(z.string().min(1).max(20)).max(30).default([]),
  relatedFindingCodes: z.array(z.string().min(1).max(80)).max(30).default([]),
  proposedTool: z.string().min(1).max(300).nullable(),
  toolAvailability: z.enum(["available", "permission_required", "unavailable"]),
  estimatedCost: metricSchema,
  estimationStatus: z.enum(["observed", "planned", "estimated", "unknown"]).optional(),
  risks: z.array(z.string().min(1).max(800)).max(12).default([]),
  limitation: z.string().min(1).max(1200),
  requiresHumanApproval: z.literal(true),
});

export const COUNTERFACTUAL_OUTPUT_SCHEMA = z.object({
  summary: z.string().min(1).max(5000),
  observed_facts: z.array(observedFactSchema).min(1).max(30),
  counterfactual_assumptions: z.array(assumptionSchema).min(1).max(20),
  alternative_plan: z.object({
    planningStatus: z.literal("planned_not_executed"),
    planSummary: z.string().min(1).max(3000),
    taskChanges: z.array(alternativeTaskChangeSchema).min(1).max(40),
    expectedEffects: z.array(z.object({
      effectCode: z.string().min(1).max(80),
      description: z.string().min(1).max(1500),
      status: z.enum(["potential", "unknown"]),
      basis: z.string().min(1).max(1200),
    })).min(1).max(15),
    risks: z.array(z.string().min(1).max(1000)).max(20).default([]),
  }),
  comparison: z.object({
    result: z.enum(COUNTERFACTUAL_COMPARISON_RESULTS),
    resultBasis: z.string().min(1).max(3000),
    dimensions: z.array(dimensionSchema).length(10),
  }),
  decision_check: z.object({
    originalDecisionType: z.string().min(1).max(80),
    decisionChange: z.literal("not_changed"),
    explanation: z.string().min(1).max(1500),
  }),
  simulated_outcomes: z.array(simulatedOutcomeSchema).min(1).max(12),
  answers: z.array(answerSchema).length(8),
  recommendations: z.array(recommendationSchema).min(1).max(8),
  limitations: z.array(z.string().min(1).max(1200)).min(1).max(15),
  model_metadata: z.object({
    promptVersion: z.string().min(1).max(80),
  }).optional(),
});

export type CounterfactualOutput = z.infer<typeof COUNTERFACTUAL_OUTPUT_SCHEMA>;

export const COUNTERFACTUAL_SCENARIO_TYPE_SCHEMA = z.enum(COUNTERFACTUAL_SCENARIO_TYPES);

export const COUNTERFACTUAL_QUESTION_CODES = ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "Q8"] as const;
