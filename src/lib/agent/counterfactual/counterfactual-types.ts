/** V2.10 Phase 1.1：反事实策略分析的领域类型。 */

export const COUNTERFACTUAL_SCENARIO_TYPES = [
  "investigation_order",
  "duplicate_elimination",
  "hypothesis_validation",
  "investigation_scope",
  "tool_selection",
  "evidence_gap",
  "strategy_branch",
] as const;

export type CounterfactualScenarioType = (typeof COUNTERFACTUAL_SCENARIO_TYPES)[number];

export const COUNTERFACTUAL_COMPARISON_RESULTS = [
  "improved",
  "potentially_improved",
  "no_clear_advantage",
  "insufficient_information",
  "not_comparable",
] as const;

export type CounterfactualComparisonResult = (typeof COUNTERFACTUAL_COMPARISON_RESULTS)[number];

export type MetricStatus = "observed" | "planned" | "estimated" | "unknown";

export interface MetricValue {
  status: MetricStatus;
  value: number | string | null;
  unit: string;
  basis: string;
}

export type DuplicateClassification =
  | "exact_duplicate"
  | "overlapping_scope"
  | "similar_query"
  | "not_duplicate"
  | "unknown";

export interface DuplicatePair {
  leftToolCallId: string;
  rightToolCallId: string;
  tool: string;
  classification: DuplicateClassification;
  reason: string;
  leftTaskId: string | null;
  rightTaskId: string | null;
  evidenceIds: string[];
  datasetVersions: string[];
}

export interface DuplicateAnalysis {
  pairs: DuplicatePair[];
  exactGroups: Array<{
    tool: string;
    argsHash: string;
    toolCallIds: string[];
    strategyTaskIds: string[];
    evidenceIds: string[];
    datasetVersions: string[];
  }>;
  summary: Record<DuplicateClassification, number>;
}

export interface CounterfactualMetrics {
  taskCount: MetricValue;
  completedTaskCount: MetricValue;
  failedTaskCount: MetricValue;
  toolCallCount: MetricValue;
  successfulToolCallCount: MetricValue;
  failedToolCallCount: MetricValue;
  strategyInputTokens: MetricValue;
  strategyOutputTokens: MetricValue;
  investigationDurationMs: MetricValue;
  uncoveredHypothesisCount: MetricValue;
  unresolvedEvidenceCount: MetricValue;
  dataGapCount: MetricValue;
  exactDuplicateCallCount: MetricValue;
  overlappingScopePairCount: MetricValue;
  similarQueryPairCount: MetricValue;
}

export interface BaselineTask {
  strategyId: string;
  title: string;
  objective: string;
  taskType: string;
  hypothesisCode: string | null;
  dependencies: string[];
  requiredTools: string[];
  priority: number | null;
  orderIndex: number;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string | null;
  toolCallIds: string[];
  evidenceIds: string[];
}

export interface BaselineToolCall {
  id: string;
  strategyTaskId: string | null;
  tool: string;
  status: string;
  args: unknown;
  normalizedArgs: string;
  argsHash: string;
  resultSummary: string | null;
  resultFingerprint: string | null;
  evidenceIds: string[];
  datasetVersions: string[];
  createdAt: string;
  durationMs: number | null;
  source: string | null;
}

export interface BaselineEvidence {
  id: string;
  strategyTaskId: string | null;
  toolCallId: string | null;
  kind: string;
  label: string;
  attributionStatus: string;
  datasetVersion: string | null;
  createdAt: string;
  relations: Array<{ hypothesisCode: string; relationType: string }>;
  decisionHypothesisCodes: string[];
}

export interface BaselineHypothesis {
  code: string;
  statement: string;
  status: string;
  validationCapability: {
    status: string;
    reason: string | null;
    ruleKind: string | null;
  };
  relationCounts: {
    total: number;
    supporting: number;
    opposing: number;
    inconclusive: number;
  };
  decisionInvolvement: {
    usageType: string | null;
    usedInDecision: boolean;
  };
}

export interface CounterfactualBaseline {
  schemaVersion: "v210-phase1.1-counterfactual-baseline";
  sourceReflectionId: string;
  sourceReflectionVersion: number;
  baselineFingerprint: string;
  taskId: string;
  cityAdcode: string;
  taskStatus: string;
  taskIntent: string;
  taskMode: string;
  taskStartedAt: string | null;
  taskFinishedAt: string | null;
  taskDurationMs: number | null;
  plan: {
    id: string;
    goal: string;
    scope: unknown;
    constraints: unknown;
    status: string;
    counts: { tasks: number; hypotheses: number; evidence: number };
    maxRounds: number | null;
    maxToolCalls: number | null;
    startedAt: string | null;
    finishedAt: string | null;
    modelInputTokens: number;
    modelOutputTokens: number;
  } | null;
  tasks: BaselineTask[];
  toolCalls: BaselineToolCall[];
  evidence: BaselineEvidence[];
  hypotheses: BaselineHypothesis[];
  decision: {
    type: string;
    rationale: string;
    evidenceIds: string[];
    selectedRevisionId: string | null;
    revisionIds: string[];
    totalRevisions: number;
  } | null;
  observedMetrics: CounterfactualMetrics;
  duplicateAnalysis: DuplicateAnalysis;
  dataSufficiency: {
    dataInsufficient: boolean;
    decisionHypothesisMissing: boolean;
    timeliness: string;
    spatialCoverage: string;
    sourceCredibility: string;
    unresolvedEvidenceCount: number;
    uncoveredHypothesisCount: number;
  };
}

export interface AlternativeTask {
  proposedTaskId: string;
  baselineStrategyId: string | null;
  action: "keep" | "reorder" | "remove" | "replace_tool" | "add";
  title: string;
  objective: string;
  taskType: string;
  hypothesisCode: string | null;
  requiredTools: string[];
  dependencies: string[];
  orderIndex: number;
  rationale: string;
  planned: true;
}

export interface AlternativeBranch {
  branchCode: string;
  title: string;
  description: string;
  tasks: AlternativeTask[];
  basis: string;
}

export interface AlternativePlan {
  schemaVersion: "v210-phase1.1-alternative-plan";
  planningStatus: "not_executed";
  scenarioType: CounterfactualScenarioType;
  source: "deterministic_rule";
  baselinePlanId: string | null;
  tasks: AlternativeTask[];
  branches: AlternativeBranch[];
  removedDuplicateCalls: Array<{
    toolCallId: string;
    strategyTaskId: string | null;
    tool: string;
    reason: string;
  }>;
  addedTasks: AlternativeTask[];
  changedItems: Array<{
    changeCode: string;
    changeType: "reorder" | "remove_duplicate" | "replace_tool" | "add_task" | "branch";
    description: string;
    baselineRefs: string[];
  }>;
  constraintsCheck: {
    withinOriginalScope: boolean;
    withinToolBudget: boolean | null;
    requiresHumanApproval: true;
    violations: string[];
  };
  expectedEffects: Array<{
    effectCode: string;
    description: string;
    status: "potential" | "unknown";
    basis: string;
  }>;
}

export interface DeterministicComparison {
  baselineMetrics: CounterfactualMetrics;
  alternativeMetrics: {
    plannedTaskCount: MetricValue;
    plannedToolCallCount: MetricValue;
    removedExactDuplicateCallCount: MetricValue;
    addedTaskCount: MetricValue;
    scopeChanged: MetricValue;
    risksAdded: MetricValue;
  };
  dimensions: Array<{
    dimension: string;
    baseline: MetricValue;
    alternative: MetricValue;
    note: string;
  }>;
  eligibility: {
    canCompare: boolean;
    reasons: string[];
    allowedResults: CounterfactualComparisonResult[];
  };
  advantages: Array<{ code: string; description: string; basis: string }>;
  regressions: Array<{ code: string; description: string; basis: string }>;
  unknowns: Array<{ code: string; description: string; basis: string }>;
}

export interface CounterfactualSourceFinding {
  code: string;
  title: string;
  kind: string;
  severity: string;
  factualBasis: string | null;
}

export interface CounterfactualSourceReflection {
  id: string;
  version: number;
  taskId: string;
  cityAdcode: string;
  inputFingerprint: string;
  modelConfigId: string | null;
  modelProvider: string | null;
  modelName: string | null;
  promptVersion: string | null;
  summary: string | null;
  findings: CounterfactualSourceFinding[];
}

export interface CounterfactualAnalysisContext {
  schemaVersion: "v210-phase1.1-counterfactual-context";
  taskId: string;
  cityAdcode: string;
  scenario: {
    id: string;
    scenarioType: CounterfactualScenarioType;
    title: string;
    description: string;
    assumptions: string[];
    constraints: string[];
    baselineSnapshotId: string;
    baselineFingerprint: string;
  };
  sourceReflection: CounterfactualSourceReflection;
  baseline: CounterfactualBaseline;
  alternativePlan: AlternativePlan;
  deterministicComparison: DeterministicComparison;
  toolCatalog: Array<{ name: string; description: string; availability: "available" }>;
}
