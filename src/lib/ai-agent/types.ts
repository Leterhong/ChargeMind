/**
 * V2.5 AI 选址智能体：共享类型。
 *
 * 设计约束：
 * - 需求对象必须区分“用户明确提供 / 来自当前城市上下文 / AI 推断 / 默认值”；
 * - 工具结果必须带来源、城市、算法版本与参数，供证据链与报告追溯；
 * - 任何结论都必须能回指 evidence，不允许模型凭空补数。
 */

import type { AgentTrust } from "@/lib/ai-agent/trust";

export type RequirementSource = "explicit" | "context" | "inferred" | "default";

export interface AgentRequirement {
  cityKey: string;
  cityName: string;
  districts: string[];
  budgetWan: number | null;
  targetCount: number | null;
  facilityType: string;
  /** 需求 POI 类别（residential/office/consumption/mall/parking/transit_hub/sports/education） */
  categories: string[];
  radiusM: number;
  gridM: number;
  constraints: string[];
  notes: string;
  sources: Record<string, RequirementSource>;
  missing: string[];
  questions: string[];
  updatedAt: string;
}

export interface RequirementParseResult {
  requirement: AgentRequirement;
  topics: string[];
  cityMismatch: { requested: string; current: string } | null;
}

export interface AgentPlanStep {
  key: string;
  title: string;
  tool: string | null;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  summary?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
}

export interface AgentEvidenceInput {
  toolCallId?: string | null;
  kind: string;
  label: string;
  source: string;
  sourceId?: string | null;
  cityAdcode: string;
  algorithmVersion?: string | null;
  params?: unknown;
  summary?: unknown;
}

export interface AgentEvidenceDto {
  id: string;
  kind: string;
  label: string;
  source: string;
  sourceId: string | null;
  cityAdcode: string;
  algorithmVersion: string | null;
  params: unknown;
  summary: unknown;
  createdAt: string;
}

export interface ToolEvidenceMeta {
  kind: string;
  label: string;
  source: string;
  sourceId?: string | null;
  algorithmVersion?: string | null;
  params?: unknown;
  summary?: unknown;
}

export interface ToolExecutionResult {
  /** 供模型/报告阅读的简短摘要（必须来自真实结果） */
  summary: string;
  /** 结构化数据（落库前会裁剪，避免把整包 payload 塞进 tool call） */
  data: unknown;
  evidence: ToolEvidenceMeta;
  citations: string[];
}

export interface CandidateDraft {
  rank: number;
  /** V2.9：落库后的候选 ID（策略引擎决策关联用；筛选阶段为空） */
  candidateId?: string | null;
  name: string;
  districtName: string | null;
  districtBasis: string | null;
  centerLng: number;
  centerLat: number;
  cellM: number;
  score: number;
  grade: string;
  confidence: string;
  metrics: Record<string, number | string | null>;
  coverage: Record<string, unknown>;
  competition: Record<string, unknown>;
  strengths: string[];
  risks: string[];
  investigations: string[];
  evidenceId?: string | null;
  aiJudgement?: {
    strengths: string[];
    weaknesses: string[];
    risks: string[];
    counterQuestions: string[];
    recommendation: string;
    confidence?: string;
    source?: string;
  } | null;
}

export interface CandidateComparison {
  headers: string[];
  rows: string[][];
  recommendedRank: number | null;
  rationale: string;
  uncertainty: string[];
}

export interface DataQualityAssessment {
  cityAdcode: string;
  facilityCount: number;
  poiTotal: number;
  demandPoiCount: number;
  demandCategories: Record<string, number>;
  occupancy500m: number;
  topGridShare: number;
  districtsCovered: number;
  cacheQueryCenters: number;
  level: "high" | "medium" | "low";
  sufficient: boolean;
  notes: string[];
  updatedAt: string;
}

export interface DuplicateAssessment {
  nearCoordinatePairs: number;
  sameNamePairs: number;
  groups: Array<{
    type: "near_coordinate" | "same_name_diff_coord" | "exact_duplicate";
    ids: string[];
    names: string[];
    distanceM: number | null;
  }>;
  policy: string;
}

export interface AiRequirementField {
  value: unknown;
  source: "explicit" | "inferred" | "context" | "default";
  note?: string;
}

export interface AiRequirementUnderstanding {
  requirement: AgentRequirement;
  extractedFields: Record<string, AiRequirementField>;
  uncertainFields: Array<{ field: string; reason: string }>;
  missingInformation: string[];
  clarificationQuestions: string[];
  assumptions: string[];
  summary: string;
  warnings: string[];
  /** model = 真实模型解析；deterministic = 规则解析降级 */
  source: "model" | "deterministic";
  model: { configId: string; displayName: string; modelId: string } | null;
  /** 实际使用的需求理解规则版本（服务端写入，前端只展示） */
  ruleVersion?: string;
}

export interface AgentTaskDetailDto {
  id: string;
  conversationId: string | null;
  investigationId: string | null;
  parentTaskId: string | null;
  revision: number;
  rawInput: string | null;
  requirementVersion: number;
  datasetVersion: string | null;
  dataFingerprint: string | null;
  cityAdcode: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progress: number;
  requirement: AgentRequirement;
  plan: AgentPlanStep[] | null;
  summary: string | null;
  error: string | null;
  reportId: string | null;
  modelConfigId: string | null;
  toolCallCount: number;
  mode: "model" | "deterministic" | "fallback" | "strategy";
  modelName: string | null;
  modelError: string | null;
  modelCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  budget: { maxModelCalls: number; maxToolCalls: number; maxInputTokens: number; maxMinutes: number } | null;
  trust: AgentTrust | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  candidates: Array<CandidateDraft & { id: string; evidenceId: string | null; candidateKey: string | null; lifecycle: string | null; matchStatus: string | null; matchConfidence: number | null }>;
  toolCalls: Array<{
    id: string;
    tool: string;
    stepIndex: number | null;
    status: string;
    args: unknown;
    resultSummary: string;
    errorMessage: string | null;
    durationMs: number;
    createdAt: string;
  }>;
  evidence: AgentEvidenceDto[];
  decision: {
    recommendedCandidateId: string | null;
    rationale: string;
    uncertainty: string[];
    evidenceIds: string[];
    modelNarrative: string | null;
    counterQuestions: string[];
    confidence: string | null;
  } | null;
  dataQuality: DataQualityAssessment | null;
  duplicateAssessment: DuplicateAssessment | null;
  report: { id: string; title: string; createdAt: string } | null;
  reports: Array<{ id: string; title: string; version: number; supersedesId: string | null; createdAt: string }>;
  change: {
    changedFields: string[];
    changeSummary: string;
    previousRequirement: AgentRequirement | null;
  } | null;
}
