"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  ClipboardCheck,
  Clock3,
  GitBranch,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

type ModuleKey = "reflection" | "counterfactual" | "approval" | "execution" | "outcome" | "learning";
type JsonRecord = Record<string, unknown>;
type Tone = "blue" | "teal" | "gray" | "red" | "amber";

interface ReflectionVersionDto {
  id: string;
  version: number;
  status: string;
  engine: string;
  createdAt: string;
  validationStatus: string | null;
}

interface ReflectionFindingDto {
  id: string;
  code: string;
  severity: string;
  title: string | null;
  description: string | null;
  statement: string;
  factualBasis: string | null;
  confidence: string | null;
  limitation: string | null;
  relatedTaskIds: string[];
  relatedEvidenceIds: string[];
  relatedHypothesisCodes: string[];
}

interface ReflectionDto {
  id: string;
  taskId: string | null;
  investigationId: string | null;
  cityAdcode: string;
  scopeKey: string;
  kind: string;
  engine: string;
  version: number;
  supersedesId: string | null;
  status: string;
  structuredResult: unknown;
  rawModelOutput: string | null;
  modelConfigId: string | null;
  modelProvider: string | null;
  modelName: string | null;
  promptVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  validationStatus: string | null;
  validationErrors: unknown;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  confirmedById: string | null;
  inputHash: string;
  createdAt: string;
  updatedAt: string;
  findings: ReflectionFindingDto[];
}

interface ReflectionListResponse {
  reflection: ReflectionDto | null;
  versions: ReflectionVersionDto[];
  aiVersions: ReflectionVersionDto[];
}

interface AnalysisSummaryDto {
  id: string;
  attempt: number;
  version: number;
  status: string;
  comparisonResult: string | null;
  validationStatus: string;
  createdAt: string;
}

interface ScenarioDto {
  id: string;
  taskId: string;
  sourceReflectionId: string;
  cityAdcode: string;
  baselineSnapshotId: string;
  baselineFingerprint: string;
  scenarioType: string;
  title: string;
  description: string;
  assumptions: string[];
  constraints: string[];
  status: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  analyses: AnalysisSummaryDto[];
}

interface CounterfactualListResponse {
  taskId: string;
  cityAdcode: string;
  scenarios: ScenarioDto[];
}

interface AnalysisDto extends AnalysisSummaryDto {
  scenarioId: string;
  inputFingerprint: string;
  baselineSnapshotId: string;
  baselineMetrics: unknown;
  alternativePlan: unknown;
  deterministicComparison: unknown;
  structuredResult: unknown;
  rawModelOutput: string | null;
  modelConfigId: string | null;
  modelProvider: string | null;
  modelName: string | null;
  promptVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  validationErrors: unknown;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

interface AnalysisResponse {
  analysis: AnalysisDto;
  versions: AnalysisSummaryDto[];
}

interface ExecutionLimitsDto {
  allowScopeExpansion?: boolean;
  maxToolCalls?: number;
  maxDurationMs?: number;
}

interface ApprovalDto {
  id: string;
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  analysisId: string;
  status: string;
  analysisVersion: number;
  analysisInputFingerprint: string;
  baselineFingerprint: string;
  alternativePlanHash: string;
  alternativePlanSnapshot?: unknown;
  executionLimits: ExecutionLimitsDto | null;
  requestedBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ExecutionPlanStepDto {
  stepIndex: number;
  proposedTaskId: string;
  baselineStrategyId: string | null;
  tool: string;
  args: unknown;
  status: "ready" | "blocked";
  reason: string | null;
  toolValid: boolean;
  argsValid: boolean;
}

interface ExecutionPlanDto {
  schemaVersion?: string;
  scenarioId: string;
  approvalId: string;
  analysisId: string;
  analysisVersion: number;
  analysisInputFingerprint: string;
  baselineFingerprint: string;
  planHash: string;
  executable: boolean;
  steps: ExecutionPlanStepDto[];
  removedTaskIds: string[];
  plannedTaskCount: number;
  expectedToolCallCount: number;
  budget: { maxToolCalls: number; maxDurationMs: number };
  blockedReasons: string[];
}

interface ExecutionSummaryDto {
  id: string;
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  approvalId: string;
  analysisId: string;
  attempt: number;
  status: string;
  planHash: string;
  planSnapshot: ExecutionPlanDto;
  approvalSnapshot: unknown;
  baselineMetrics: unknown;
  taskStatusBefore: string | null;
  taskStatusAfter: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  errorMessage: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  callSummary?: { total: number; ok: number; error: number };
}

interface ExecutionCallDto {
  id: string;
  executionId: string;
  stepIndex: number;
  strategyTaskId: string | null;
  tool: string;
  args: unknown;
  status: string;
  resultSummary: string | null;
  resultData: unknown;
  evidence: unknown;
  sources: unknown;
  isSimulated: boolean;
  errorMessage: string | null;
  durationMs: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

interface OutcomeDto {
  id: string;
  executionId: string;
  status: string;
  baselineMetrics: unknown;
  plannedMetrics: unknown;
  actualMetrics: unknown;
  differences: unknown;
  resultSummary: string | null;
  createdAt: string;
}

interface EffectivenessDto {
  id: string;
  executionId: string;
  result: string;
  dimensions: unknown;
  reasons: unknown;
  supportingEvidence: unknown;
  createdAt: string;
}

interface ExecutionDetailResponse {
  execution: ExecutionSummaryDto;
  calls: ExecutionCallDto[];
  outcome: OutcomeDto | null;
  effectiveness: EffectivenessDto | null;
  learningRecords: LearningListRecord[];
}

interface LearningListRecord {
  id: string;
  taskId: string;
  cityAdcode: string;
  scenarioId: string | null;
  approvalId: string | null;
  executionId: string | null;
  status: string;
  title: string;
  effectivenessResult: string;
  confidence: string;
  validationStatus: string;
  businessScenario: string;
  dataVersion: string | null;
  executionStatus: string | null;
  createdAt: string;
}

interface LearningDetailDto extends LearningListRecord {
  originalStrategy: unknown;
  alternativeStrategy: unknown;
  observedResult: unknown;
  supportingEvidence: unknown;
  failureReason: string | null;
  applicableConditions: unknown;
  inapplicableConditions: unknown;
  updatedAt: string;
  execution: unknown;
}

const SCENARIO_TYPES: Array<{ value: string; label: string }> = [
  { value: "investigation_order", label: "调整调查顺序" },
  { value: "duplicate_elimination", label: "删除重复任务" },
  { value: "hypothesis_validation", label: "提前验证关键假设" },
  { value: "investigation_scope", label: "调整调查范围" },
  { value: "tool_selection", label: "替换工具选择" },
  { value: "evidence_gap", label: "补齐证据缺口" },
  { value: "strategy_branch", label: "策略分支比较" },
];

const MODULES: Array<{ key: ModuleKey; label: string; icon: typeof BookOpen }> = [
  { key: "reflection", label: "策略反思", icon: Sparkles },
  { key: "counterfactual", label: "反事实", icon: GitBranch },
  { key: "approval", label: "人工审批", icon: ClipboardCheck },
  { key: "execution", label: "真实执行", icon: Play },
  { key: "outcome", label: "结果评估", icon: Activity },
  { key: "learning", label: "学习记录", icon: BookOpen },
];

function record(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function shortId(value: string | null | undefined): string {
  return value ? value.slice(0, 8) : "—";
}

function formatTime(value: string | null | undefined): string {
  if (!value) return "暂无数据";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "暂无数据" : date.toLocaleString("zh-CN", { hour12: false });
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "暂无数据";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function durationBetween(start: string | null, finish: string | null): number | null {
  if (!start || !finish) return null;
  const a = new Date(start).getTime();
  const b = new Date(finish).getTime();
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, b - a) : null;
}

function statusLabel(status: string | null | undefined): string {
  const map: Record<string, string> = {
    draft: "草稿",
    pending: "待处理",
    queued: "排队中",
    running: "执行中",
    completed: "已完成",
    succeeded: "已完成",
    validation_failed: "校验失败",
    failed: "失败",
    cancelled: "已取消",
    superseded: "已被替代",
    confirmed: "已确认",
    ai_pending: "AI 处理中",
    ai_failed: "AI 失败",
    ready: "就绪",
    approved: "已批准",
    rejected: "已拒绝",
    expired: "已过期",
    blocked: "已阻止",
    partially_completed: "部分完成",
    ok: "成功",
    error: "失败",
    skipped: "跳过",
    candidate: "候选经验",
    validated: "已验证",
    observed: "真实观测",
    partial: "部分观测",
    unknown: "未知",
    planned: "计划值",
    estimated: "估算值",
    improved: "改善",
    potentially_improved: "潜在改善",
    no_clear_advantage: "无明显优势",
    insufficient_information: "信息不足",
    not_comparable: "不可比较",
    validated_improved: "验证改善",
    partially_improved: "部分改善",
    no_measurable_improvement: "无可测改善",
    regressed: "回退",
    inconclusive: "不确定",
    insufficient_data: "数据不足",
    not_executed: "未执行",
    observed_execution: "真实执行观测",
  };
  return status ? map[status] ?? status : "未知";
}

function statusTone(status: string | null | undefined): Tone {
  if (!status) return "gray";
  if (["succeeded", "completed", "ok", "approved", "validated", "validated_improved", "confirmed"].includes(status)) return "teal";
  if (["failed", "error", "rejected", "blocked", "expired", "validation_failed", "regressed"].includes(status)) return "red";
  if (["pending", "queued", "running", "partial", "partially_completed", "potentially_improved", "partially_improved"].includes(status)) return "amber";
  if (["candidate", "planned", "observed", "improved"].includes(status)) return "blue";
  return "gray";
}

function apiErrorText(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.code === "NOT_CONFIGURED") return `${error.message}。请先在任务或系统配置中选择可用模型，不会自动调用或重试。`;
    if (error.code === "MODEL_OUTPUT_BUDGET_TOO_LOW") return `${error.message}。系统不会自动提高 Token 预算。`;
    return error.message;
  }
  return error instanceof Error ? error.message : "请求失败";
}

function pretty(value: unknown): string {
  if (value == null) return "暂无数据";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function IdBlock({ label, value, tone = "gray" }: { label: string; value: string | null | undefined; tone?: Tone }) {
  return (
    <div className="min-w-0 rounded border border-slate-100 bg-slate-50/60 p-1.5">
      <div className="flex items-center justify-between gap-1">
        <span className="text-[10px] text-ink-muted">{label}</span>
        {value && <Badge tone={tone} className="px-1.5 py-0 text-[9px]">{shortId(value)}</Badge>}
      </div>
      <div className="mt-0.5 break-all font-mono text-[9px] leading-4 text-ink">{value ?? "暂无数据"}</div>
    </div>
  );
}

function Notice({ tone = "amber", title, children }: { tone?: Tone; title: string; children?: React.ReactNode }) {
  const styles: Record<Tone, string> = {
    blue: "border-blue-200 bg-blue-50/70 text-blue-900",
    teal: "border-emerald-200 bg-emerald-50/70 text-emerald-900",
    gray: "border-slate-200 bg-slate-50 text-slate-700",
    red: "border-red-200 bg-red-50 text-red-800",
    amber: "border-amber-200 bg-amber-50 text-amber-900",
  };
  return (
    <div className={cn("rounded-md border px-2 py-1.5 text-[11px]", styles[tone])}>
      <div className="flex items-start gap-1.5">
        {tone === "red" ? <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : tone === "teal" ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
        <div className="min-w-0">
          <div className="font-medium">{title}</div>
          {children && <div className="mt-0.5 leading-4 opacity-90">{children}</div>}
        </div>
      </div>
    </div>
  );
}

function Section({ title, children, defaultOpen = true }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="group rounded-md border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2 py-1.5 text-[11px] font-medium text-ink">
        <span>{title}</span>
        <ChevronDown className="h-3.5 w-3.5 text-ink-muted transition group-open:rotate-180" />
      </summary>
      <div className="space-y-1.5 border-t border-slate-100 px-2 py-2 text-[11px] leading-5 text-ink-muted">{children}</div>
    </details>
  );
}

function KeyValue({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-1.5 text-[11px]">
      <span className="text-ink-muted">{label}</span>
      <span className="min-w-0 break-words text-ink">{children}</span>
    </div>
  );
}

function TextLines({ value, empty = "暂无数据" }: { value: unknown; empty?: string }) {
  const items = stringList(value);
  if (items.length === 0) return <span className="text-ink-muted">{empty}</span>;
  return (
    <ul className="list-disc space-y-0.5 pl-4">
      {items.map((item, index) => <li key={`${index}-${item.slice(0, 20)}`}>{item}</li>)}
    </ul>
  );
}

function MetricLine({ value }: { value: unknown }) {
  const metric = record(value);
  const status = str(metric.status);
  const raw = metric.value;
  if (!status && raw === undefined) return <span>暂无数据</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge tone={statusTone(status)} className="px-1.5 py-0 text-[9px]">{statusLabel(status)}</Badge>
      <span className="font-medium text-ink">{raw == null ? "暂无数据" : typeof raw === "number" ? raw.toLocaleString("zh-CN") : String(raw)}</span>
      {str(metric.unit) && <span className="text-ink-muted">{str(metric.unit)}</span>}
      {str(metric.basis) && <span className="text-[10px] text-ink-muted">· {str(metric.basis)}</span>}
    </span>
  );
}

function JsonDetails({ title, value }: { title: string; value: unknown }) {
  return (
    <details className="rounded border border-slate-100 bg-slate-50/60">
      <summary className="cursor-pointer px-2 py-1 text-[10px] text-ink-muted">{title}</summary>
      <pre className="max-h-40 max-w-full overflow-auto whitespace-pre-wrap break-all px-2 pb-2 text-[9px] leading-4 text-ink">{pretty(value)}</pre>
    </details>
  );
}

const OUTCOME_DIFF_LABELS: Record<string, string> = {
  actualToolCalls: "实际工具调用",
  plannedToolCalls: "计划工具调用",
  baselineToolCalls: "基线工具调用",
  successfulToolCalls: "成功调用",
  failedToolCalls: "失败调用",
  skippedToolCalls: "跳过调用",
  duplicateCalls: "重复调用",
  successRate: "调用成功率",
  toolCallDeltaVsPlanned: "相对计划调用差",
  toolCallDeltaVsBaseline: "相对基线调用差",
  evidenceGain: "证据增益",
  hypothesisValidationGain: "假设验证增益",
  decisionChanged: "决策是否改变",
  newRisks: "新增风险",
};

function OutcomeDifferences({ value }: { value: unknown }) {
  const entries = Object.entries(record(value)).filter(([key, item]) => key !== "note" && item !== undefined);
  if (entries.length === 0) return <span>暂无数据</span>;
  return (
    <div className="grid grid-cols-2 gap-1">
      {entries.map(([key, raw]) => {
        const unknown = raw === "unknown" || raw == null;
        const display = key === "successRate" && typeof raw === "number"
          ? `${Math.round(raw * 100)}%`
          : unknown
            ? "未知"
            : typeof raw === "number"
              ? raw.toLocaleString("zh-CN")
              : String(raw);
        return (
          <div key={key} className="flex items-center justify-between gap-1 rounded border border-slate-100 px-1.5 py-1">
            <span className="truncate text-[10px] text-ink-muted">{OUTCOME_DIFF_LABELS[key] ?? key}</span>
            <span className={cn("shrink-0 text-[10px] font-medium", unknown ? "text-ink-muted" : "text-ink")}>{display}</span>
          </div>
        );
      })}
    </div>
  );
}

function EmptyModule({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 rounded-md border border-dashed border-slate-200 bg-white p-5 text-center">
      <CircleHelp className="h-5 w-5 text-brand-blue/60" />
      <div className="text-[12px] font-medium text-ink">{title}</div>
      <div className="max-w-md text-[10px] leading-4 text-ink-muted">{detail}</div>
    </div>
  );
}

export function StrategyLoopPanel({ taskId, taskStatus }: { taskId: string; taskStatus: string }) {
  const [module, setModule] = useState<ModuleKey>("reflection");
  const [reflection, setReflection] = useState<ReflectionDto | null>(null);
  const [reflectionVersions, setReflectionVersions] = useState<ReflectionVersionDto[]>([]);
  const [reflectionLoading, setReflectionLoading] = useState(false);
  const [reflectionAction, setReflectionAction] = useState(false);
  const [reflectionError, setReflectionError] = useState<string | null>(null);
  const [reflectionNotice, setReflectionNotice] = useState<string | null>(null);

  const [scenarios, setScenarios] = useState<ScenarioDto[]>([]);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisDto | null>(null);
  const [analysisVersions, setAnalysisVersions] = useState<AnalysisSummaryDto[]>([]);
  const [scenarioLoading, setScenarioLoading] = useState(false);
  const [analysisAction, setAnalysisAction] = useState(false);
  const [scenarioError, setScenarioError] = useState<string | null>(null);
  const [scenarioNotice, setScenarioNotice] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createType, setCreateType] = useState("investigation_order");
  const [createTitle, setCreateTitle] = useState("");
  const [createAssumptions, setCreateAssumptions] = useState("");
  const [createConstraints, setCreateConstraints] = useState("");
  const [createLoading, setCreateLoading] = useState(false);

  const [approvals, setApprovals] = useState<ApprovalDto[]>([]);
  const [selectedApprovalId, setSelectedApprovalId] = useState<string | null>(null);
  const [approvedPlan, setApprovedPlan] = useState<ExecutionPlanDto | null>(null);
  const [approvalAction, setApprovalAction] = useState(false);
  const [approvalNote, setApprovalNote] = useState("");
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);

  const [executions, setExecutions] = useState<ExecutionSummaryDto[]>([]);
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);
  const [executionDetail, setExecutionDetail] = useState<ExecutionDetailResponse | null>(null);
  const [executionAction, setExecutionAction] = useState(false);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [executionNotice, setExecutionNotice] = useState<string | null>(null);

  const [learning, setLearning] = useState<LearningListRecord[]>([]);
  const [selectedLearningId, setSelectedLearningId] = useState<string | null>(null);
  const [learningDetail, setLearningDetail] = useState<LearningDetailDto | null>(null);
  const [learningLoading, setLearningLoading] = useState(false);
  const [learningError, setLearningError] = useState<string | null>(null);

  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const taskSeqRef = useRef(0);
  const scenarioSeqRef = useRef(0);

  const selectedScenario = scenarios.find((s) => s.id === selectedScenarioId) ?? null;
  const selectedApproval = approvals.find((a) => a.id === selectedApprovalId) ?? null;
  const selectedLearning = learning.find((r) => r.id === selectedLearningId) ?? null;
  const loopReady = Boolean(reflection || scenarios.length > 0 || learning.length > 0);

  const loadReflection = useCallback(async () => {
    setReflectionLoading(true);
    setReflectionError(null);
    try {
      const data = await api.get<ReflectionListResponse>(`/api/agent/tasks/${taskId}/reflection?engine=ai`);
      setReflection(data.reflection);
      setReflectionVersions(data.versions ?? data.aiVersions ?? []);
    } catch (error) {
      setReflectionError(apiErrorText(error));
    } finally {
      setReflectionLoading(false);
    }
  }, [taskId]);

  const loadLearning = useCallback(async () => {
    setLearningLoading(true);
    setLearningError(null);
    try {
      const data = await api.get<{ records: LearningListRecord[] }>(`/api/agent/tasks/${taskId}/learning`);
      const rows = data.records ?? [];
      setLearning(rows);
      setSelectedLearningId((current) => (current && rows.some((r) => r.id === current) ? current : rows[0]?.id ?? null));
    } catch (error) {
      setLearningError(apiErrorText(error));
    } finally {
      setLearningLoading(false);
    }
  }, [taskId]);

  const loadLearningDetail = useCallback(async (learningId: string) => {
    setLearningLoading(true);
    setLearningError(null);
    try {
      const data = await api.get<{ record: LearningDetailDto }>(`/api/agent/tasks/${taskId}/learning/${learningId}`);
      setLearningDetail(data.record);
    } catch (error) {
      setLearningError(apiErrorText(error));
    } finally {
      setLearningLoading(false);
    }
  }, [taskId]);

  const loadAnalysis = useCallback(async (scenarioId: string, version?: number) => {
    const suffix = version ? `?version=${version}` : "";
    try {
      const data = await api.get<AnalysisResponse>(`/api/agent/tasks/${taskId}/counterfactual/${scenarioId}/analysis${suffix}`);
      setAnalysis(data.analysis);
      setAnalysisVersions(data.versions ?? []);
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 404) {
        setAnalysis(null);
        setAnalysisVersions([]);
      } else {
        throw error;
      }
    }
  }, [taskId]);

  const loadScenarioData = useCallback(async (scenarioId: string) => {
    const seq = ++scenarioSeqRef.current;
    setScenarioLoading(true);
    setScenarioError(null);
    setApprovalError(null);
    setExecutionError(null);
    try {
      const [analysisResult, approvalResult, executionResult] = await Promise.allSettled([
        loadAnalysis(scenarioId),
        api.get<{ approvals: ApprovalDto[] }>(`/api/agent/tasks/${taskId}/counterfactual/${scenarioId}/approval`),
        api.get<{ executions: ExecutionSummaryDto[] }>(`/api/agent/tasks/${taskId}/counterfactual/${scenarioId}/execution`),
      ]);
      if (seq !== scenarioSeqRef.current) return;
      if (analysisResult.status === "rejected") setScenarioError(apiErrorText(analysisResult.reason));
      if (approvalResult.status === "fulfilled") {
        const rows = approvalResult.value.approvals ?? [];
        setApprovals(rows);
        setSelectedApprovalId((current) => (current && rows.some((a) => a.id === current) ? current : rows[0]?.id ?? null));
      } else {
        setApprovals([]);
        setSelectedApprovalId(null);
        setApprovalError(apiErrorText(approvalResult.reason));
      }
      if (executionResult.status === "fulfilled") {
        const rows = executionResult.value.executions ?? [];
        setExecutions(rows);
        setSelectedExecutionId((current) => (current && rows.some((e) => e.id === current) ? current : rows[0]?.id ?? null));
      } else {
        setExecutions([]);
        setSelectedExecutionId(null);
        setExecutionError(apiErrorText(executionResult.reason));
      }
    } catch (error) {
      if (seq === scenarioSeqRef.current) setScenarioError(apiErrorText(error));
    } finally {
      if (seq === scenarioSeqRef.current) setScenarioLoading(false);
    }
  }, [loadAnalysis, taskId]);

  const loadExecutionDetail = useCallback(async (executionId: string) => {
    const data = await api.get<ExecutionDetailResponse>(`/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/execution/${executionId}`);
    setExecutionDetail(data);
  }, [selectedScenarioId, taskId]);

  useEffect(() => {
    const seq = ++taskSeqRef.current;
    scenarioSeqRef.current += 1;
    setBootLoading(true);
    setBootError(null);
    setReflection(null);
    setReflectionVersions([]);
    setScenarios([]);
    setSelectedScenarioId(null);
    setAnalysis(null);
    setAnalysisVersions([]);
    setApprovals([]);
    setExecutions([]);
    setExecutionDetail(null);
    setLearning([]);
    setLearningDetail(null);
    setSelectedLearningId(null);

    const boot = async () => {
      const [reflectionResult, scenarioResult, learningResult] = await Promise.allSettled([
        api.get<ReflectionListResponse>(`/api/agent/tasks/${taskId}/reflection?engine=ai`),
        api.get<CounterfactualListResponse>(`/api/agent/tasks/${taskId}/counterfactual`),
        api.get<{ records: LearningListRecord[] }>(`/api/agent/tasks/${taskId}/learning`),
      ]);
      if (seq !== taskSeqRef.current) return;
      if (reflectionResult.status === "fulfilled") {
        setReflection(reflectionResult.value.reflection);
        setReflectionVersions(reflectionResult.value.versions ?? reflectionResult.value.aiVersions ?? []);
      } else {
        setReflectionError(apiErrorText(reflectionResult.reason));
      }
      if (scenarioResult.status === "fulfilled") {
        const rows = scenarioResult.value.scenarios ?? [];
        const learningRows = learningResult.status === "fulfilled" ? (learningResult.value.records ?? []) : [];
        const preferredScenarioId = learningRows[0]?.scenarioId ?? null;
        setScenarios(rows);
        setSelectedScenarioId(
          preferredScenarioId && rows.some((r) => r.id === preferredScenarioId)
            ? preferredScenarioId
            : rows[0]?.id ?? null,
        );
      } else {
        setScenarioError(apiErrorText(scenarioResult.reason));
      }
      if (learningResult.status === "fulfilled") {
        const rows = learningResult.value.records ?? [];
        setLearning(rows);
        setSelectedLearningId((current) => (current && rows.some((r) => r.id === current) ? current : rows[0]?.id ?? null));
      } else {
        setLearningError(apiErrorText(learningResult.reason));
      }
      if ([reflectionResult, scenarioResult, learningResult].every((r) => r.status === "rejected")) {
        setBootError("策略闭环数据加载失败；这不是“无记录”，请检查服务状态或重试。");
      }
      setBootLoading(false);
    };
    void boot();
  }, [taskId]);

  useEffect(() => {
    if (!selectedScenarioId) {
      setAnalysis(null);
      setAnalysisVersions([]);
      setApprovals([]);
      setExecutions([]);
      setSelectedApprovalId(null);
      setSelectedExecutionId(null);
      setExecutionDetail(null);
      return;
    }
    void loadScenarioData(selectedScenarioId);
  }, [selectedScenarioId, loadScenarioData]);

  useEffect(() => {
    if (!selectedApproval || selectedApproval.status !== "approved") {
      setApprovedPlan(null);
      return;
    }
    let active = true;
    void api.get<{ plan: ExecutionPlanDto }>(`/api/agent/tasks/${taskId}/counterfactual/${selectedApproval.scenarioId}/approval/${selectedApproval.id}/plan`)
      .then((data) => { if (active) setApprovedPlan(data.plan); })
      .catch((error) => { if (active) setApprovalError(apiErrorText(error)); });
    return () => { active = false; };
  }, [selectedApproval, taskId]);

  useEffect(() => {
    if (!selectedExecutionId || !selectedScenarioId) {
      setExecutionDetail(null);
      return;
    }
    let active = true;
    const load = async () => {
      try {
        const data = await api.get<ExecutionDetailResponse>(`/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/execution/${selectedExecutionId}`);
        if (active) setExecutionDetail(data);
      } catch (error) {
        if (active) setExecutionError(apiErrorText(error));
      }
    };
    void load();
    const liveStatus = executionDetail?.execution.status;
    const shouldPoll = selectedExecutionId && (!executionDetail || ["pending", "queued", "running"].includes(liveStatus ?? ""));
    const timer = shouldPoll ? window.setInterval(() => { void load(); }, 2500) : null;
    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
    };
  }, [executionDetail?.execution.status, selectedExecutionId, selectedScenarioId, taskId]);

  useEffect(() => {
    if (selectedLearningId) void loadLearningDetail(selectedLearningId);
    else setLearningDetail(null);
  }, [loadLearningDetail, selectedLearningId]);

  const triggerReflection = async () => {
    setReflectionAction(true);
    setReflectionError(null);
    setReflectionNotice(null);
    try {
      const data = await api.post<{ reflection: ReflectionDto; created: boolean; status: string; duplicate: boolean }>(
        `/api/agent/tasks/${taskId}/reflection`,
        { engine: "ai" },
      );
      setReflection(data.reflection);
      setReflectionNotice(data.duplicate ? "相同事实已存在复盘版本，服务端幂等返回，未重复调用模型。" : `复盘状态：${statusLabel(data.status)}`);
      await loadReflection();
    } catch (error) {
      setReflectionError(apiErrorText(error));
    } finally {
      setReflectionAction(false);
    }
  };

  const selectReflectionVersion = async (reflectionId: string) => {
    setReflectionLoading(true);
    setReflectionError(null);
    try {
      const data = await api.get<{ reflection: ReflectionDto }>(`/api/agent/tasks/${taskId}/reflection/${reflectionId}`);
      setReflection(data.reflection);
    } catch (error) {
      setReflectionError(apiErrorText(error));
    } finally {
      setReflectionLoading(false);
    }
  };

  const createScenario = async () => {
    if (!reflection?.id || reflection.status !== "completed") {
      setScenarioError("创建反事实场景需要一个已通过校验的 completed AI 复盘。");
      return;
    }
    setCreateLoading(true);
    setScenarioError(null);
    setScenarioNotice(null);
    try {
      const data = await api.post<{ scenario: ScenarioDto; created: boolean }>(`/api/agent/tasks/${taskId}/counterfactual`, {
        sourceReflectionId: reflection.id,
        scenarioType: createType,
        title: createTitle.trim() || undefined,
        assumptions: createAssumptions.split("\n").map((s) => s.trim()).filter(Boolean),
        constraints: createConstraints.split("\n").map((s) => s.trim()).filter(Boolean),
      });
      setCreateOpen(false);
      setCreateTitle("");
      setCreateAssumptions("");
      setCreateConstraints("");
      setScenarioNotice(data.created ? "反事实场景已创建，尚未生成 AI 分析。" : "相同输入已存在场景，服务端幂等返回。");
      setScenarios((rows) => [data.scenario, ...rows.filter((s) => s.id !== data.scenario.id)]);
      setSelectedScenarioId(data.scenario.id);
    } catch (error) {
      setScenarioError(apiErrorText(error));
    } finally {
      setCreateLoading(false);
    }
  };

  const analyzeScenario = async () => {
    if (!selectedScenarioId) return;
    setAnalysisAction(true);
    setScenarioError(null);
    setScenarioNotice(null);
    try {
      const data = await api.post<{ analysis: AnalysisDto; created: boolean; status: string; duplicate: boolean }>(
        `/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/analyze`,
        { forceNewVersion: false },
      );
      setAnalysis(data.analysis);
      setScenarioNotice(
        data.duplicate
          ? "相同输入已存在分析版本，服务端幂等返回，未重复调用模型。"
          : `分析状态：${statusLabel(data.status)}${data.analysis.validationStatus === "ok" ? "" : "；未通过校验，不能进入审批。"}`
      );
      await loadScenarioData(selectedScenarioId);
      await loadReflection();
    } catch (error) {
      setScenarioError(apiErrorText(error));
    } finally {
      setAnalysisAction(false);
    }
  };

  const selectAnalysisVersion = async (version: number) => {
    if (!selectedScenarioId) return;
    setScenarioLoading(true);
    setScenarioError(null);
    try {
      await loadAnalysis(selectedScenarioId, version);
    } catch (error) {
      setScenarioError(apiErrorText(error));
    } finally {
      setScenarioLoading(false);
    }
  };

  const createApproval = async () => {
    if (!selectedScenarioId || !analysis) return;
    setApprovalAction(true);
    setApprovalError(null);
    setApprovalNotice(null);
    try {
      const data = await api.post<{ approval: ApprovalDto; created: boolean }>(
        `/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/approval`,
        { analysisId: analysis.id, executionLimits: { allowScopeExpansion: false, maxToolCalls: 28, maxDurationMs: 180000 } },
      );
      setApprovals((rows) => [data.approval, ...rows.filter((a) => a.id !== data.approval.id)]);
      setSelectedApprovalId(data.approval.id);
      setApprovalNotice(data.created ? "审批申请已创建，等待真实管理员会话决策。" : "该分析已有有效审批，返回已有记录。");
    } catch (error) {
      setApprovalError(apiErrorText(error));
    } finally {
      setApprovalAction(false);
    }
  };

  const refreshApprovals = async () => {
    if (!selectedScenarioId) return;
    try {
      const data = await api.get<{ approvals: ApprovalDto[] }>(`/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/approval`);
      setApprovals(data.approvals ?? []);
      setSelectedApprovalId((current) => (current && data.approvals.some((a) => a.id === current) ? current : data.approvals[0]?.id ?? null));
    } catch (error) {
      setApprovalError(apiErrorText(error));
    }
  };

  const decideApproval = async (action: "approve" | "reject") => {
    if (!selectedScenarioId || !selectedApproval) return;
    setApprovalAction(true);
    setApprovalError(null);
    setApprovalNotice(null);
    try {
      const data = await api.post<{ approval: ApprovalDto; changed: boolean }>(
        `/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/approval/${selectedApproval.id}/decision`,
        { action, note: approvalNote.trim() || undefined },
      );
      setApprovals((rows) => rows.map((a) => (a.id === data.approval.id ? data.approval : a)));
      setApprovalNotice(data.changed ? `审批已${action === "approve" ? "批准" : "拒绝"}，审批人绑定当前管理员会话。` : "审批状态未变化（可能已决策或已过期）。");
      setApprovalNote("");
    } catch (error) {
      setApprovalError(apiErrorText(error));
    } finally {
      setApprovalAction(false);
    }
  };

  const cancelApproval = async () => {
    if (!selectedScenarioId || !selectedApproval) return;
    setApprovalAction(true);
    setApprovalError(null);
    setApprovalNotice(null);
    try {
      const data = await api.post<{ approval: ApprovalDto; cancelled: boolean }>(
        `/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/approval/${selectedApproval.id}/cancel`,
        {},
      );
      setApprovals((rows) => rows.map((a) => (a.id === data.approval.id ? data.approval : a)));
      setApprovalNotice("审批已取消。");
    } catch (error) {
      setApprovalError(apiErrorText(error));
    } finally {
      setApprovalAction(false);
    }
  };

  const createExecution = async () => {
    if (!selectedScenarioId || !selectedApproval || selectedApproval.status !== "approved") return;
    setExecutionAction(true);
    setExecutionError(null);
    setExecutionNotice(null);
    try {
      const data = await api.post<{ execution: ExecutionSummaryDto; created: boolean; plan: ExecutionPlanDto }>(
        `/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/execution`,
        { approvalId: selectedApproval.id },
      );
      setExecutions((rows) => [data.execution, ...rows.filter((e) => e.id !== data.execution.id)]);
      setSelectedExecutionId(data.execution.id);
      setExecutionNotice(data.created ? `执行记录已创建：${statusLabel(data.execution.status)}。尚未调用工具。` : "该审批已有执行记录，返回已有尝试。");
    } catch (error) {
      setExecutionError(apiErrorText(error));
    } finally {
      setExecutionAction(false);
    }
  };

  const refreshExecutions = async () => {
    if (!selectedScenarioId) return;
    try {
      const data = await api.get<{ executions: ExecutionSummaryDto[] }>(`/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/execution`);
      setExecutions(data.executions ?? []);
      setSelectedExecutionId((current) => (current && data.executions.some((e) => e.id === current) ? current : data.executions[0]?.id ?? null));
    } catch (error) {
      setExecutionError(apiErrorText(error));
    }
  };

  const runExecution = async () => {
    if (!selectedScenarioId || !selectedExecutionId || !executionDetail) return;
    setExecutionAction(true);
    setExecutionError(null);
    setExecutionNotice(null);
    try {
      const data = await api.post<{ execution: ExecutionSummaryDto; calls: ExecutionCallDto[]; executed: boolean }>(
        `/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/execution/${selectedExecutionId}/run`,
        {},
      );
      await loadExecutionDetail(selectedExecutionId);
      await loadLearning();
      if (selectedLearningId) await loadLearningDetail(selectedLearningId);
      setExecutionNotice(data.executed ? `真实执行完成：${statusLabel(data.execution.status)}。` : "执行未发生（已结束、已取消或并发请求未获得运行权）。");
    } catch (error) {
      setExecutionError(apiErrorText(error));
    } finally {
      setExecutionAction(false);
    }
  };

  const cancelExecution = async () => {
    if (!selectedScenarioId || !selectedExecutionId) return;
    setExecutionAction(true);
    setExecutionError(null);
    setExecutionNotice(null);
    try {
      await api.post(`/api/agent/tasks/${taskId}/counterfactual/${selectedScenarioId}/execution/${selectedExecutionId}/cancel`, {});
      await loadExecutionDetail(selectedExecutionId);
      setExecutionNotice("取消请求已提交；已执行的步骤不会回滚，取消后的步骤不应视为成功。");
    } catch (error) {
      setExecutionError(apiErrorText(error));
    } finally {
      setExecutionAction(false);
    }
  };

  const chain = useMemo(() => ([
    { key: "reflection" as ModuleKey, label: "复盘", id: reflection?.id ?? null, status: reflection?.status ?? null },
    { key: "counterfactual" as ModuleKey, label: "场景", id: selectedScenario?.id ?? null, status: selectedScenario?.status ?? null },
    { key: "counterfactual" as ModuleKey, label: "分析", id: analysis?.id ?? null, status: analysis?.validationStatus ?? analysis?.status ?? null },
    { key: "approval" as ModuleKey, label: "审批", id: selectedApproval?.id ?? null, status: selectedApproval?.status ?? null },
    { key: "execution" as ModuleKey, label: "执行", id: executionDetail?.execution.id ?? null, status: executionDetail?.execution.status ?? null },
    { key: "learning" as ModuleKey, label: "经验", id: selectedLearning?.id ?? null, status: selectedLearning?.status ?? null },
  ]), [analysis?.id, analysis?.status, analysis?.validationStatus, executionDetail?.execution.id, executionDetail?.execution.status, reflection?.id, reflection?.status, selectedApproval?.id, selectedApproval?.status, selectedLearning?.id, selectedLearning?.status, selectedScenario?.id, selectedScenario?.status]);

  const reflectionStructured = record(reflection?.structuredResult);
  const strategyReview = record(reflectionStructured.strategy_review);
  const evidenceReview = record(reflectionStructured.evidence_review);
  const decisionReview = record(reflectionStructured.decision_review);
  const recommendations = list(reflectionStructured.next_investigation_recommendations);
  const dataGaps = list(reflectionStructured.data_gaps);
  const hypothesisReview = list(reflectionStructured.hypothesis_review);

  const analysisStructured = record(analysis?.structuredResult);
  const analysisComparison = record(analysisStructured.comparison);
  const analysisPlan = record(analysisStructured.alternative_plan);
  const analysisRecommendations = list(analysisStructured.recommendations);
  const analysisFacts = list(analysisStructured.observed_facts);
  const analysisAssumptions = list(analysisStructured.counterfactual_assumptions);
  const analysisLimitations = stringList(analysisStructured.limitations);
  const serverPlan = record(analysis?.alternativePlan);
  const serverPlanTasks = list(serverPlan.tasks);
  const serverPlanCheck = record(serverPlan.constraintsCheck);
  const comparisonMetrics = list(record(analysis?.deterministicComparison).dimensions);

  const approvalPlan = record(selectedApproval?.alternativePlanSnapshot);
  const approvalPlanTasks = list(approvalPlan.tasks);

  const calls = executionDetail?.calls ?? [];
  const callCounts = {
    total: calls.length,
    ok: calls.filter((c) => c.status === "ok").length,
    error: calls.filter((c) => c.status === "error").length,
    cancelled: calls.filter((c) => c.status === "cancelled").length,
    skipped: calls.filter((c) => c.status === "skipped").length,
  };
  const planSteps = executionDetail?.execution.planSnapshot?.steps ?? [];
  const unexecutedSteps = planSteps.filter((step) => !calls.some((call) => call.stepIndex === step.stepIndex));
  const totalCallDuration = calls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0);
  const wallDuration = durationBetween(executionDetail?.execution.startedAt ?? null, executionDetail?.execution.finishedAt ?? null);
  const actualMetrics = record(executionDetail?.outcome?.actualMetrics);
  const outcomeDifferences = record(executionDetail?.outcome?.differences);
  const effectivenessDimensions = list(executionDetail?.effectiveness?.dimensions);
  const effectivenessReasons = stringList(executionDetail?.effectiveness?.reasons);
  const unknownMetrics = Object.entries(actualMetrics).filter(([, value]) => str(record(value).status) === "unknown");

  if (bootLoading) {
    return (
      <div className="flex min-h-36 items-center justify-center gap-2 text-xs text-ink-muted">
        <Loader2 className="h-4 w-4 animate-spin text-brand-blue" /> 加载策略闭环记录（只读，不触发模型）…
      </div>
    );
  }

  return (
    <div id="strategy-loop-panel" className="min-w-0 max-h-[540px] space-y-2 overflow-y-auto pr-1">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] font-semibold text-ink">策略闭环</span>
            <Badge tone={loopReady ? "teal" : "gray"}>{loopReady ? "已有真实记录" : "暂无闭环记录"}</Badge>
            <span className="text-[10px] text-ink-muted">任务 {shortId(taskId)} · {statusLabel(taskStatus)}</span>
          </div>
          <div className="mt-0.5 text-[10px] text-ink-muted">反思 → 反事实 → 审批 → 真实执行 → 结果 → 候选学习；所有步骤由当前管理员主动操作。</div>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => { void loadReflection(); void loadLearning(); if (selectedScenarioId) void loadScenarioData(selectedScenarioId); }}>
            <RefreshCw className="h-3.5 w-3.5" /> 刷新
          </Button>
        </div>
      </div>

      {bootError && <Notice tone="red" title="策略闭环加载失败">{bootError}</Notice>}

      <div className="grid grid-cols-3 gap-1 rounded-md border border-slate-200 bg-slate-50/60 p-1">
        {MODULES.map((item) => {
          const Icon = item.icon;
          const active = module === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setModule(item.key)}
              className={cn(
                "flex min-w-0 items-center gap-1 rounded px-1.5 py-1 text-left text-[10px] transition",
                active ? "bg-brand-blue text-white shadow-sm" : "bg-white text-ink-muted hover:text-brand-blue",
              )}
            >
              <Icon className="h-3 w-3 shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
        {chain.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setModule(item.key)}
            title={item.id ?? "暂无记录"}
            className={cn(
              "flex w-full min-w-0 items-center justify-between gap-1 rounded border px-1.5 py-1 text-left text-[9px]",
              item.id ? "border-slate-200 bg-white text-ink hover:border-brand-blue/50" : "border-dashed border-slate-200 bg-slate-50 text-ink-muted",
            )}
          >
            <span className="min-w-0 truncate"><span className="font-medium">{item.label}</span> <span className="font-mono">{item.id ? shortId(item.id) : "—"}</span></span>
            {item.status && <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", item.status === "approved" || item.status === "completed" || item.status === "succeeded" ? "bg-emerald-500" : item.status === "failed" || item.status === "rejected" ? "bg-red-500" : "bg-amber-400")} />}
          </button>
        ))}
      </div>

      {module === "reflection" && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <Badge tone={statusTone(reflection?.status)}>{statusLabel(reflection?.status)}</Badge>
              <span className="text-[10px] text-ink-muted">{reflection ? `v${reflection.version} · ${reflection.engine}` : "尚无 AI 复盘"}</span>
            </div>
            <Button size="sm" variant="outline" onClick={() => void triggerReflection()} disabled={reflectionAction || reflectionLoading}>
              {reflectionAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} 发起 AI 复盘
            </Button>
          </div>
          <Notice tone="blue" title="模型调用边界">
            仅在点击按钮时调用已配置模型一次；相同事实由服务端幂等返回，不会自动重试或自动提高 Token 预算。无模型配置时直接显示配置错误。
          </Notice>
          {reflectionError && <Notice tone="red" title="反思读取或生成失败">{reflectionError}</Notice>}
          {reflectionNotice && <Notice tone="teal" title="反思操作结果">{reflectionNotice}</Notice>}
          {reflectionVersions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-ink-muted">版本</span>
              {reflectionVersions.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => void selectReflectionVersion(v.id)}
                  className={cn("rounded border px-1.5 py-0.5 text-[9px]", reflection?.id === v.id ? "border-brand-blue bg-blue-50 text-brand-blue" : "border-slate-200 bg-white text-ink-muted")}
                >
                  v{v.version} · {statusLabel(v.status)}
                </button>
              ))}
            </div>
          )}
          {!reflection ? (
            <EmptyModule title="尚无 AI 复盘记录" detail="该任务可以发起一次 AI 复盘；不会在页面加载时自动调用模型。若模型未配置，会明确提示而不是伪造结果。" />
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1">
                <IdBlock label="Reflection ID" value={reflection.id} tone={statusTone(reflection.status)} />
                <IdBlock label="Task ID" value={reflection.taskId ?? taskId} />
                <div className="col-span-2 grid grid-cols-2 gap-1 text-[10px]">
                  <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">模型 </span>{reflection.modelName ?? reflection.modelProvider ?? "未记录"}</div>
                  <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">调用时间 </span>{formatTime(reflection.finishedAt ?? reflection.startedAt)}</div>
                  <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">Token </span>{reflection.inputTokens == null && reflection.outputTokens == null ? "暂无数据" : `输入 ${reflection.inputTokens ?? "暂无"} / 输出 ${reflection.outputTokens ?? "暂无"}`}</div>
                  <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">校验 </span>{reflection.validationStatus ?? "暂无数据"}</div>
                </div>
              </div>
              {reflection.status === "validation_failed" && <Notice tone="amber" title="模型输出未通过校验">该版本不会伪装成成功复盘，也不会进入反事实审批。错误：{reflection.errorMessage ?? pretty(reflection.validationErrors)}</Notice>}
              {reflection.status === "failed" && <Notice tone="red" title="复盘失败">{reflection.errorMessage ?? "模型调用失败"}</Notice>}
              {reflection.status === "superseded" && <Notice tone="gray" title="该版本已被新版本替代">仅保留审计查看，不应作为当前策略依据。</Notice>}
              {reflection.status === "completed" && (
                <>
                  <Section title="复盘摘要">
                    <p className="whitespace-pre-wrap text-ink">{str(reflectionStructured.summary) ?? "暂无摘要"}</p>
                  </Section>
                  <Section title="策略问题">
                    <KeyValue label="初始计划">{str(strategyReview.initial_plan_assessment) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="重复调查"><TextLines value={strategyReview.duplication} /></KeyValue>
                    <KeyValue label="顺序与依赖">{str(strategyReview.sequencing) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="依赖问题"><TextLines value={strategyReview.dependency_issues} /></KeyValue>
                    <KeyValue label="过度调查">{str(strategyReview.over_investigation) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="遗漏调查"><TextLines value={strategyReview.missing_investigations} /></KeyValue>
                  </Section>
                  <Section title="证据质量">
                    <KeyValue label="充足性">{str(evidenceReview.sufficiency) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="来源集中">{str(evidenceReview.source_concentration) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="归因问题"><TextLines value={evidenceReview.attribution_issues} /></KeyValue>
                    <KeyValue label="结论匹配">{str(evidenceReview.conclusion_evidence_match) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="时效性">{str(evidenceReview.timeliness) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="空间偏置">{str(evidenceReview.spatial_bias) ?? "暂无数据"}</KeyValue>
                  </Section>
                  <Section title="假设判断">
                    {hypothesisReview.length === 0 ? <span>暂无假设判断</span> : hypothesisReview.map((item, index) => {
                      const h = record(item);
                      return (
                        <div key={index} className="rounded border border-slate-100 p-1.5">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="font-mono text-[10px] text-ink">{str(h.hypothesisCode) ?? "—"}</span>
                            <Badge tone={statusTone(str(h.evidence_sufficiency) === "sufficient" ? "completed" : "unknown")} className="px-1.5 py-0 text-[9px]">{str(h.evidence_sufficiency) ?? "unknown"}</Badge>
                            <span className="text-[10px] text-ink-muted">可验证：{str(h.verifiability) ?? "unknown"}</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-ink">{str(h.assessment) ?? "暂无评估"}</div>
                          <TextLines value={h.issues} empty="无列出的假设问题" />
                        </div>
                      );
                    })}
                  </Section>
                  <Section title="决策依据">
                    <KeyValue label="原决策">{str(decisionReview.decisionType) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="证据支持">{str(decisionReview.evidence_support) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="数据能力边界">{str(decisionReview.within_data_capability) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="风险考虑">{str(decisionReview.risk_consideration) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="是否保持">{str(decisionReview.should_remain) ?? "暂无数据"}</KeyValue>
                    <KeyValue label="是否补查">{str(decisionReview.further_investigation_needed) ?? "暂无数据"}</KeyValue>
                  </Section>
                  <Section title="数据缺口">
                    {dataGaps.length === 0 ? <span>暂无数据缺口</span> : dataGaps.map((item, index) => {
                      const gap = record(item);
                      return (
                        <div key={index} className="rounded border border-amber-100 bg-amber-50/40 p-1.5">
                          <div className="flex items-center gap-1"><span className="font-mono text-[10px] text-ink">{str(gap.gapCode) ?? "—"}</span><Badge tone={statusTone(str(gap.severity))}>{str(gap.severity) ?? "unknown"}</Badge></div>
                          <div className="text-[11px] text-ink">{str(gap.description) ?? "暂无描述"}</div>
                          {str(gap.limitation) && <div className="text-[10px] text-ink-muted">限制：{str(gap.limitation)}</div>}
                        </div>
                      );
                    })}
                  </Section>
                  <Section title="改进建议">
                    {recommendations.length === 0 ? <span>暂无建议</span> : recommendations.map((item, index) => {
                      const rec = record(item);
                      return (
                        <div key={index} className="rounded border border-blue-100 bg-blue-50/40 p-1.5">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[11px] font-medium text-ink">{str(rec.target) ?? "未命名建议"}</span>
                            <Badge tone={statusTone(str(rec.priority))}>{str(rec.priority) ?? "unknown"}</Badge>
                            <span className="text-[9px] text-ink-muted">工具 {str(rec.proposedTool) || "未指定"} · {str(rec.toolAvailability) ?? "unknown"}（仅注册可用性）</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-ink-muted">{str(rec.proposedAction) ?? "暂无动作"}</div>
                          <div className="text-[10px] text-ink-muted">理由：{str(rec.reason) ?? "暂无数据"}</div>
                          <div className="text-[10px] text-ink-muted">风险：{str(rec.risk) ?? "暂无数据"}</div>
                        </div>
                      );
                    })}
                  </Section>
                  <Section title={`AI 发现（${reflection.findings.length}）`} defaultOpen={false}>
                    {reflection.findings.map((finding) => (
                      <div key={finding.id} className="rounded border border-slate-100 p-1.5">
                        <div className="flex items-center gap-1"><Badge tone={statusTone(finding.severity)}>{finding.severity}</Badge><span className="font-mono text-[10px] text-ink">{finding.code}</span></div>
                        <div className="mt-0.5 font-medium text-ink">{finding.title ?? finding.code}</div>
                        <div className="text-[11px] text-ink-muted">{finding.description ?? finding.statement}</div>
                        <div className="mt-0.5 text-[10px] text-ink-muted">事实依据：{finding.factualBasis ?? "暂无数据"}</div>
                      </div>
                    ))}
                  </Section>
                  <JsonDetails title="查看原始结构化复盘（审计）" value={reflection.structuredResult} />
                </>
              )}
            </div>
          )}
        </div>
      )}

      {module === "counterfactual" && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-1">
              <Badge tone={statusTone(selectedScenario?.status)}>{statusLabel(selectedScenario?.status)}</Badge>
              <span className="text-[10px] text-ink-muted">{selectedScenario ? selectedScenario.title : "选择场景"}</span>
            </div>
            <div className="flex items-center gap-1">
              <Button size="sm" variant="outline" onClick={() => setCreateOpen((v) => !v)} disabled={!reflection || reflection.status !== "completed"}>
                <GitBranch className="h-3.5 w-3.5" /> 新建场景
              </Button>
              <Button size="sm" variant="outline" onClick={() => void analyzeScenario()} disabled={!selectedScenarioId || analysisAction}>
                {analysisAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} 生成分析
              </Button>
            </div>
          </div>
          <Notice tone="blue" title="口径说明">
            反事实只记录替代计划；observed 来自真实调查事实，planned 是计划值，estimated 只在有明确依据时出现，unknown 不猜测。工具 available 仅代表注册可用，不代表执行。
          </Notice>
          {scenarioError && <Notice tone="red" title="反事实读取或分析失败">{scenarioError}</Notice>}
          {scenarioNotice && <Notice tone="teal" title="反事实操作结果">{scenarioNotice}</Notice>}
          {createOpen && (
            <div className="space-y-1.5 rounded-md border border-blue-200 bg-blue-50/40 p-2">
              <div className="grid gap-1.5 sm:grid-cols-2">
                <label className="text-[10px] text-ink-muted">场景类型
                  <select value={createType} onChange={(e) => setCreateType(e.target.value)} className="mt-0.5 w-full rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-ink">
                    {SCENARIO_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </label>
                <label className="text-[10px] text-ink-muted">标题（可选）
                  <Input value={createTitle} onChange={(e) => setCreateTitle(e.target.value)} placeholder="例如：先核验关键假设" className="mt-0.5 h-7 text-[11px]" />
                </label>
              </div>
              <label className="block text-[10px] text-ink-muted">用户假设（每行一条）
                <Textarea value={createAssumptions} onChange={(e) => setCreateAssumptions(e.target.value)} rows={2} className="mt-0.5 text-[11px]" placeholder="例如：前移假设验证不会改变原目标" />
              </label>
              <label className="block text-[10px] text-ink-muted">用户约束（每行一条）
                <Textarea value={createConstraints} onChange={(e) => setCreateConstraints(e.target.value)} rows={2} className="mt-0.5 text-[11px]" placeholder="例如：不扩大调查范围" />
              </label>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] text-ink-muted">来源复盘：{reflection ? `${shortId(reflection.id)} · v${reflection.version}` : "未就绪"}</span>
                <div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => setCreateOpen(false)}>取消</Button><Button size="sm" onClick={() => void createScenario()} disabled={createLoading}>{createLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} 创建场景</Button></div>
              </div>
            </div>
          )}
          {scenarios.length > 0 ? (
            <div className="flex gap-1 overflow-x-auto pb-0.5">
              {scenarios.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedScenarioId(s.id)}
                  className={cn(
                    "min-w-[128px] max-w-[180px] rounded border p-1.5 text-left text-[10px]",
                    s.id === selectedScenarioId ? "border-brand-blue bg-blue-50" : "border-slate-200 bg-white hover:border-brand-blue/40",
                  )}
                >
                  <div className="truncate font-medium text-ink">{s.title}</div>
                  <div className="mt-0.5 flex items-center gap-1 text-ink-muted"><span>{s.scenarioType}</span><span>· {statusLabel(s.status)}</span></div>
                  <div className="font-mono text-[8px] text-ink-muted">{shortId(s.id)}</div>
                </button>
              ))}
            </div>
          ) : (
            <EmptyModule title="暂无反事实场景" detail={reflection?.status === "completed" ? "可以从已通过校验的 AI 复盘创建一个新的反事实场景。" : "需要先有 completed 的 AI 复盘，才能创建反事实场景。"} />
          )}
          {selectedScenario && (
            <div className="space-y-2">
              <IdBlock label="Scenario ID" value={selectedScenario.id} tone={statusTone(selectedScenario.status)} />
              <div className="grid grid-cols-2 gap-1">
                <IdBlock label="来源 Reflection" value={selectedScenario.sourceReflectionId} />
                <IdBlock label="基线 Fingerprint" value={selectedScenario.baselineFingerprint} />
              </div>
              <div className="rounded-md border border-slate-200 bg-white p-2 text-[11px] text-ink-muted">
                <div>{selectedScenario.description}</div>
                <div className="mt-1"><span className="text-ink">假设：</span>{selectedScenario.assumptions.join("；") || "暂无"}</div>
                <div><span className="text-ink">约束：</span>{selectedScenario.constraints.join("；") || "暂无"}</div>
              </div>
              {analysis ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge tone={statusTone(analysis.status)}>{statusLabel(analysis.status)}</Badge>
                      <Badge tone={statusTone(analysis.comparisonResult)}>比较：{statusLabel(analysis.comparisonResult)}</Badge>
                      <span className="text-[10px] text-ink-muted">v{analysis.version} · attempt {analysis.attempt}</span>
                    </div>
                    {analysisVersions.length > 1 && (
                      <select
                        value={analysis.version}
                        onChange={(e) => void selectAnalysisVersion(Number(e.target.value))}
                        className="h-6 rounded border border-slate-200 bg-white px-1 text-[10px] text-ink"
                      >
                        {analysisVersions.map((v) => <option key={v.id} value={v.version}>v{v.version} · {statusLabel(v.status)}</option>)}
                      </select>
                    )}
                  </div>
                  <IdBlock label="Analysis ID" value={analysis.id} tone={statusTone(analysis.validationStatus)} />
                  <div className="grid grid-cols-2 gap-1 text-[10px]">
                    <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">模型 </span>{analysis.modelName ?? analysis.modelProvider ?? "未记录"}</div>
                    <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">Token </span>{analysis.inputTokens == null && analysis.outputTokens == null ? "暂无数据" : `${analysis.inputTokens ?? "暂无"}/${analysis.outputTokens ?? "暂无"}`}</div>
                  </div>
                  {analysis.validationStatus !== "ok" && <Notice tone="amber" title="分析未通过校验，不能审批">{analysis.errorMessage ?? pretty(analysis.validationErrors)}</Notice>}
                  {analysis.validationStatus === "ok" && (
                    <>
                      <Section title="比较结论">
                        <div className="text-[11px] text-ink">{str(analysisComparison.resultBasis) ?? str(analysisStructured.summary) ?? "暂无结论"}</div>
                        <div className="mt-1 space-y-1">
                          {comparisonMetrics.map((item, index) => {
                            const dim = record(item);
                            return (
                              <div key={index} className="rounded border border-slate-100 p-1.5">
                                <div className="text-[10px] font-medium text-ink">{str(dim.dimension) ?? "指标"}</div>
                                <div className="grid grid-cols-2 gap-1 text-[10px]"><div>当前：<MetricLine value={dim.baseline} /></div><div>替代：<MetricLine value={dim.alternative} /></div></div>
                                {str(dim.note) && <div className="text-[10px] text-ink-muted">{str(dim.note)}</div>}
                              </div>
                            );
                          })}
                        </div>
                      </Section>
                      <Section title="服务端替代计划（审批/执行来源）">
                        <KeyValue label="计划状态">{str(serverPlan.planningStatus) ?? "未记录"} · {str(serverPlan.source) ?? "unknown"}</KeyValue>
                        <KeyValue label="范围检查">{serverPlanCheck.withinOriginalScope === true ? "在原范围内" : serverPlanCheck.withinOriginalScope === false ? "超出原范围（需审批允许）" : "未知"} · {serverPlanCheck.requiresHumanApproval ? "需要人工审批" : "未声明审批"}</KeyValue>
                        <TextLines value={serverPlanCheck.violations} empty="无约束违规" />
                        <div className="space-y-1">
                          {serverPlanTasks.map((item, index) => {
                            const task = record(item);
                            return (
                              <div key={index} className="rounded border border-slate-100 p-1.5">
                                <div className="flex items-center gap-1"><Badge tone={statusTone(str(task.action))}>{str(task.action) ?? "—"}</Badge><span className="text-[11px] font-medium text-ink">{str(task.title) ?? str(task.proposedTaskId) ?? "任务"}</span></div>
                                <div className="text-[10px] text-ink-muted">工具：{stringList(task.requiredTools).join(", ") || "未指定"} · 依赖：{stringList(task.dependencies).join(", ") || "无"}</div>
                                {str(task.rationale) && <div className="text-[10px] text-ink-muted">{str(task.rationale)}</div>}
                              </div>
                            );
                          })}
                        </div>
                      </Section>
                      <Section title="AI 定性分析与建议" defaultOpen={false}>
                        <KeyValue label="AI 摘要">{str(analysisStructured.summary) ?? "暂无数据"}</KeyValue>
                        <KeyValue label="观察事实">{analysisFacts.length} 条</KeyValue>
                        <KeyValue label="反事实假设">{analysisAssumptions.length} 条</KeyValue>
                        <TextLines value={analysisLimitations} empty="暂无限制" />
                      </Section>
                      <Section title="AI 建议 / 风险 / 证据依据" defaultOpen={false}>
                        {analysisRecommendations.map((item, index) => {
                          const rec = record(item);
                          return (
                            <div key={index} className="rounded border border-slate-100 p-1.5">
                              <div className="flex flex-wrap items-center gap-1"><span className="text-[11px] font-medium text-ink">{str(rec.title) ?? str(rec.objective) ?? "建议"}</span><Badge tone={statusTone(str(rec.priority))}>{str(rec.priority) ?? "—"}</Badge></div>
                              <div className="text-[10px] text-ink-muted">{str(rec.proposedChange) ?? "暂无内容"}</div>
                              <div className="text-[10px] text-ink-muted">预期收益：{str(rec.expectedBenefit) ?? "暂无数据"}</div>
                              <div className="text-[10px] text-ink-muted">证据依据：{str(rec.evidenceBasis) ?? "暂无数据"}</div>
                              <div className="text-[10px] text-ink-muted">工具：{str(rec.proposedTool) || "未指定"} · {str(rec.toolAvailability) ?? "unknown"}（注册可用性，不代表已执行）</div>
                              <TextLines value={rec.risks} empty="未列出风险" />
                              {str(rec.limitation) && <div className="text-[10px] text-ink-muted">限制：{str(rec.limitation)}</div>}
                            </div>
                          );
                        })}
                      </Section>
                      <JsonDetails title="查看替代计划原始快照（审计）" value={analysis.alternativePlan} />
                    </>
                  )}
                </div>
              ) : (
                <EmptyModule title="该场景尚无分析" detail="点击“生成分析”会主动调用一次已配置模型；失败或校验不通过会保留审计记录，不会自动重试。" />
              )}
            </div>
          )}
        </div>
      )}

      {module === "approval" && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex items-center gap-1"><Badge tone={statusTone(selectedApproval?.status)}>{statusLabel(selectedApproval?.status)}</Badge><span className="text-[10px] text-ink-muted">{approvals.length} 条审批记录</span></div>
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => void refreshApprovals()}><RefreshCw className="h-3.5 w-3.5" /> 刷新</Button>
              <Button size="sm" variant="outline" onClick={() => void createApproval()} disabled={!analysis || analysis.status !== "completed" || analysis.validationStatus !== "ok" || approvalAction}>创建审批</Button>
            </div>
          </div>
          <Notice tone="blue" title="审批绑定">
            审批只接受服务端生成的 analysisId，并冻结 task、city、scenario、analysisVersion、fingerprint、baselineFingerprint、计划 hash 与计划快照；前端不能改参绕过。
          </Notice>
          {approvalError && <Notice tone="red" title="审批失败">{approvalError}</Notice>}
          {approvalNotice && <Notice tone="teal" title="审批操作结果">{approvalNotice}</Notice>}
          {!selectedScenarioId ? <EmptyModule title="请先选择反事实场景" detail="审批必须绑定具体任务、城市、场景和分析版本。" /> : (
            <>
              <div className="text-[10px] text-ink-muted">当前分析：{analysis ? <span className="font-mono text-ink">{analysis.id}</span> : "该场景暂无分析，不能创建审批"}</div>
              {approvals.length > 0 ? (
                <div className="flex gap-1 overflow-x-auto pb-0.5">
                  {approvals.map((a) => (
                    <button key={a.id} type="button" onClick={() => setSelectedApprovalId(a.id)} className={cn("min-w-[116px] rounded border p-1.5 text-left text-[10px]", a.id === selectedApprovalId ? "border-brand-blue bg-blue-50" : "border-slate-200 bg-white")}>
                      <div className="flex items-center justify-between gap-1"><span className="truncate">审批 v{a.analysisVersion}</span><span className="h-1.5 w-1.5 rounded-full" style={{ background: a.status === "approved" ? "#10b981" : a.status === "rejected" ? "#ef4444" : "#f59e0b" }} /></div>
                      <div className="text-ink-muted">{statusLabel(a.status)}</div>
                      <div className="font-mono text-[8px] text-ink-muted">{shortId(a.id)}</div>
                    </button>
                  ))}
                </div>
              ) : <EmptyModule title="暂无审批记录" detail="审批申请只能从 completed 且 validationStatus=ok 的分析创建。" />}
              {selectedApproval && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-1">
                    <IdBlock label="Approval ID" value={selectedApproval.id} tone={statusTone(selectedApproval.status)} />
                    <IdBlock label="Task / City" value={`${selectedApproval.taskId} / ${selectedApproval.cityAdcode}`} />
                    <IdBlock label="Analysis ID" value={selectedApproval.analysisId} />
                    <IdBlock label="Analysis Version" value={String(selectedApproval.analysisVersion)} />
                    <IdBlock label="Analysis Fingerprint" value={selectedApproval.analysisInputFingerprint} />
                    <IdBlock label="Baseline Fingerprint" value={selectedApproval.baselineFingerprint} />
                    <div className="col-span-2"><IdBlock label="Alternative Plan Hash" value={selectedApproval.alternativePlanHash} tone="amber" /></div>
                  </div>
                  <div className="flex flex-wrap gap-1 text-[10px]">
                    <Badge tone="gray">申请人 {selectedApproval.requestedBy || "暂无"}</Badge>
                    <Badge tone={selectedApproval.decidedBy ? "teal" : "gray"}>审批人 {selectedApproval.decidedBy ?? "尚未审批"}</Badge>
                    <Badge tone="gray">审批时间 {formatTime(selectedApproval.decidedAt)}</Badge>
                    <Badge tone={selectedApproval.expiresAt ? "amber" : "gray"}>过期 {formatTime(selectedApproval.expiresAt)}</Badge>
                  </div>
                  <div className="rounded border border-slate-100 bg-slate-50/60 p-1.5 text-[10px] text-ink-muted">
                    <div>执行限制：工具上限 {selectedApproval.executionLimits?.maxToolCalls ?? "暂无数据"} · 时长上限 {formatDuration(selectedApproval.executionLimits?.maxDurationMs)} · 允许扩围 {selectedApproval.executionLimits?.allowScopeExpansion ? "是" : "否"}</div>
                    <div>决策备注：{selectedApproval.decisionNote ?? "暂无"}</div>
                  </div>
                  <Section title="审批绑定计划快照">
                    {approvalPlanTasks.length === 0 ? <span>审批记录未包含可读计划任务</span> : approvalPlanTasks.map((item, index) => {
                      const task = record(item);
                      return (
                        <div key={index} className="rounded border border-slate-100 p-1.5">
                          <div className="flex items-center gap-1"><Badge tone={statusTone(str(task.action))}>{str(task.action) ?? "—"}</Badge><span className="text-[11px] font-medium text-ink">{str(task.title) ?? str(task.proposedTaskId) ?? "任务"}</span></div>
                          <div className="text-[10px] text-ink-muted">工具 {stringList(task.requiredTools).join(", ") || "未指定"} · 依赖 {stringList(task.dependencies).join(", ") || "无"}</div>
                        </div>
                      );
                    })}
                    {approvalPlanTasks.length > 0 && <JsonDetails title="查看绑定计划原始快照" value={selectedApproval.alternativePlanSnapshot} />}
                  </Section>
                  {selectedApproval.status === "expired" && <Notice tone="red" title="审批已过期">服务端会拒绝创建执行；不能通过前端修改过期时间绕过。</Notice>}
                  {selectedApproval.status === "pending" && (
                    <div className="space-y-1.5 rounded border border-amber-200 bg-amber-50/50 p-2">
                      <div className="text-[10px] text-amber-900">当前管理员将作为 decidedBy 写入审批记录。审批操作不可撤销，请核对 analysisVersion 与 fingerprint。</div>
                      <Textarea value={approvalNote} onChange={(e) => setApprovalNote(e.target.value)} rows={2} placeholder="审批备注（可选）" className="text-[11px]" />
                      <div className="flex flex-wrap gap-1">
                        <Button size="sm" onClick={() => void decideApproval("approve")} disabled={approvalAction}><CheckCircle2 className="h-3.5 w-3.5" /> 批准</Button>
                        <Button size="sm" variant="outline" onClick={() => void decideApproval("reject")} disabled={approvalAction}><XCircle className="h-3.5 w-3.5" /> 拒绝</Button>
                        <Button size="sm" variant="ghost" onClick={() => void cancelApproval()} disabled={approvalAction}>取消审批</Button>
                      </div>
                    </div>
                  )}
                  {selectedApproval.status === "approved" && (
                    <Section title="批准后执行计划（服务端实时校验）">
                      {approvedPlan ? (
                        <>
                          <div className="flex items-center gap-1"><Badge tone={approvedPlan.executable ? "teal" : "red"}>{approvedPlan.executable ? "可执行" : "已阻止"}</Badge><span className="text-[10px] text-ink-muted">{approvedPlan.steps.length} 步 · 预算 {approvedPlan.budget.maxToolCalls} 次 / {formatDuration(approvedPlan.budget.maxDurationMs)}</span></div>
                          <TextLines value={approvedPlan.blockedReasons} empty="无阻止原因" />
                          {approvedPlan.steps.map((step) => (
                            <div key={step.stepIndex} className="rounded border border-slate-100 p-1.5 text-[10px]">
                              <div className="flex items-center gap-1"><span className="font-mono text-ink">#{step.stepIndex}</span><span className="font-mono text-ink">{step.tool}</span><Badge tone={step.status === "ready" ? "teal" : "red"}>{step.status}</Badge></div>
                              <div className="break-all text-ink-muted">{pretty(step.args)}</div>
                              {step.reason && <div className="text-red-600">{step.reason}</div>}
                            </div>
                          ))}
                          <JsonDetails title="查看执行计划原始快照" value={approvedPlan} />
                        </>
                      ) : <span>正在读取或暂无执行计划</span>}
                    </Section>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {module === "execution" && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex items-center gap-1"><Badge tone={statusTone(executionDetail?.execution.status)}>{statusLabel(executionDetail?.execution.status)}</Badge><span className="text-[10px] text-ink-muted">{executions.length} 条执行记录</span></div>
            <div className="flex flex-wrap gap-1">
              <Button size="sm" variant="ghost" onClick={() => void refreshExecutions()}><RefreshCw className="h-3.5 w-3.5" /> 刷新</Button>
              <Button size="sm" variant="outline" onClick={() => void createExecution()} disabled={!selectedApproval || selectedApproval.status !== "approved" || executionAction}>创建执行记录</Button>
              <Button size="sm" onClick={() => void runExecution()} disabled={!executionDetail || !["pending", "queued"].includes(executionDetail.execution.status) || executionAction}>
                {executionAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} 执行已批准计划
              </Button>
            </div>
          </div>
          <Notice tone="blue" title="真实执行边界">
            只有 approved 审批才能创建执行；服务端再次校验计划 hash、快照、工具注册表与 Zod 参数。执行记录使用 StrategyExecutionCall 独立账本，不写入原调查 AgentToolCall/Evidence，也不改变原决策。
          </Notice>
          {executionError && <Notice tone="red" title="执行失败">{executionError}</Notice>}
          {executionNotice && <Notice tone="teal" title="执行操作结果">{executionNotice}</Notice>}
          {executions.length > 0 && (
            <div className="flex gap-1 overflow-x-auto pb-0.5">
              {executions.map((e) => (
                <button key={e.id} type="button" onClick={() => setSelectedExecutionId(e.id)} className={cn("min-w-[122px] rounded border p-1.5 text-left text-[10px]", e.id === selectedExecutionId ? "border-brand-blue bg-blue-50" : "border-slate-200 bg-white")}>
                  <div className="flex items-center justify-between gap-1"><span>attempt {e.attempt}</span><span className="h-1.5 w-1.5 rounded-full" style={{ background: e.status === "completed" ? "#10b981" : e.status === "failed" || e.status === "blocked" ? "#ef4444" : "#f59e0b" }} /></div>
                  <div className="text-ink-muted">{statusLabel(e.status)} · {e.callSummary ? `${e.callSummary.ok}/${e.callSummary.total}` : "未执行"}</div>
                  <div className="font-mono text-[8px] text-ink-muted">{shortId(e.id)}</div>
                </button>
              ))}
            </div>
          )}
          {!executionDetail ? (
            <EmptyModule title="暂无执行详情" detail={selectedApproval?.status === "approved" ? "已批准审批可以创建执行记录；创建后再点击“执行已批准计划”。" : "需要先在审批模块批准一个计划。"} />
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1">
                <IdBlock label="Execution ID" value={executionDetail.execution.id} tone={statusTone(executionDetail.execution.status)} />
                <IdBlock label="Approval ID" value={executionDetail.execution.approvalId} />
                <IdBlock label="Plan Hash" value={executionDetail.execution.planHash} />
                <IdBlock label="Task Status 前/后" value={`${executionDetail.execution.taskStatusBefore ?? "暂无"} / ${executionDetail.execution.taskStatusAfter ?? "暂无"}`} />
              </div>
              <div className="rounded border border-slate-100 bg-slate-50/60 p-1.5 text-[10px] text-ink-muted">
                计划步骤 {planSteps.length} · 实际调用 {callCounts.total} · 真实调用 {calls.filter((c) => !c.isSimulated).length} · 模拟 {calls.filter((c) => c.isSimulated).length} · 成功 {callCounts.ok} · 失败 {callCounts.error} · 跳过 {callCounts.skipped} · 取消 {callCounts.cancelled} · 调用耗时求和 {formatDuration(totalCallDuration)} · 墙钟耗时 {formatDuration(wallDuration)}
              </div>
              <div className="flex flex-wrap gap-1">
                {["pending", "queued", "running"].includes(executionDetail.execution.status) && <Button size="sm" variant="outline" onClick={() => void cancelExecution()} disabled={executionAction}>取消执行</Button>}
                {executionDetail.execution.status === "blocked" && <Notice tone="red" title="执行被阻止">{executionDetail.execution.errorMessage ?? "计划不可执行"}</Notice>}
              </div>
              <Section title={`计划步骤（${planSteps.length}）`}>
                {planSteps.length === 0 ? <span>暂无计划步骤</span> : planSteps.map((step) => {
                  const call = calls.find((c) => c.stepIndex === step.stepIndex);
                  return (
                    <div key={step.stepIndex} className="rounded border border-slate-100 p-1.5 text-[10px]">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="font-mono text-ink">#{step.stepIndex}</span>
                        <span className="font-mono text-ink">{step.tool}</span>
                        <Badge tone={step.status === "ready" ? "teal" : "red"}>{step.status === "ready" ? "计划就绪" : "计划阻止"}</Badge>
                        {call ? <Badge tone={statusTone(call.status)}>{statusLabel(call.status)}</Badge> : <Badge tone="gray">未执行</Badge>}
                      </div>
                      <div className="break-all text-ink-muted">{pretty(step.args)}</div>
                      {step.reason && <div className="text-red-600">{step.reason}</div>}
                      {call?.resultSummary && <div className="text-ink">{call.resultSummary}</div>}
                      {call?.errorMessage && <div className="text-red-600">{call.errorMessage}</div>}
                    </div>
                  );
                })}
              </Section>
              <Section title={`实际执行调用（${calls.length}）`} defaultOpen={false}>
                {calls.length === 0 ? <span>尚未执行</span> : calls.map((call) => (
                  <div key={call.id} className="rounded border border-slate-100 p-1.5 text-[10px]">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="font-mono text-ink">#{call.stepIndex}</span>
                      <span className="font-mono text-ink">{call.tool}</span>
                      <Badge tone={statusTone(call.status)}>{statusLabel(call.status)}</Badge>
                      {call.isSimulated ? <Badge tone="red">模拟，非真实</Badge> : <Badge tone="teal">真实调用</Badge>}
                      <span className="text-ink-muted">{formatDuration(call.durationMs)}</span>
                    </div>
                    <div className="text-ink-muted">参数：{pretty(call.args)}</div>
                    <div className="text-ink-muted">开始：{formatTime(call.startedAt)} · 结束：{formatTime(call.finishedAt)}</div>
                    {call.resultSummary && <div className="text-ink">{call.resultSummary}</div>}
                    {call.errorMessage && <div className="text-red-600">{call.errorMessage}</div>}
                    <JsonDetails title="结果 / 证据 / 来源（审计）" value={{ resultData: call.resultData, evidence: call.evidence, sources: call.sources }} />
                  </div>
                ))}
              </Section>
              <JsonDetails title="查看执行计划快照（审计）" value={executionDetail.execution.planSnapshot} />
            </div>
          )}
        </div>
      )}

      {module === "outcome" && (
        <div className="space-y-2">
          {!executionDetail ? <EmptyModule title="暂无执行结果" detail="执行完成后由服务端生成 StrategyOutcome 与 StrategyEffectiveness；未执行时不会有结果。" /> : (
            <>
              <div className="flex flex-wrap items-center gap-1"><Badge tone={statusTone(executionDetail.outcome?.status)}>{statusLabel(executionDetail.outcome?.status)}</Badge><span className="text-[10px] text-ink-muted">执行 {shortId(executionDetail.execution.id)} · {statusLabel(executionDetail.execution.status)}</span></div>
              <Notice tone="blue" title="独立执行账本">
                StrategyExecutionCall 只记录本次策略执行，不写入原调查的 AgentToolCall、AgentEvidence 或 StrategyTask；因此本结果不能自动改写原决策。
              </Notice>
              {!executionDetail.outcome ? <EmptyModule title="尚未生成结果评估" detail="执行状态为 pending/queued/running 时不会生成结果；取消或阻止也不会伪造成功。" /> : (
                <>
                  <IdBlock label="Outcome ID" value={executionDetail.outcome.id} tone={statusTone(executionDetail.outcome.status)} />
                  <div className="grid grid-cols-3 gap-1 text-center">
                    <div className="rounded border border-slate-100 p-1.5"><div className="text-[16px] font-semibold text-ink">{callCounts.total}</div><div className="text-[9px] text-ink-muted">实际步骤</div></div>
                    <div className="rounded border border-emerald-100 bg-emerald-50/50 p-1.5"><div className="text-[16px] font-semibold text-emerald-700">{callCounts.ok}</div><div className="text-[9px] text-emerald-700">成功</div></div>
                    <div className="rounded border border-red-100 bg-red-50/50 p-1.5"><div className="text-[16px] font-semibold text-red-700">{callCounts.error}</div><div className="text-[9px] text-red-700">失败</div></div>
                  </div>
                  <div className="rounded border border-slate-100 bg-slate-50/60 p-1.5 text-[10px] text-ink-muted">
                    <div>结果摘要：{executionDetail.outcome.resultSummary ?? "暂无数据"}</div>
                    <div>墙钟耗时：{formatDuration(wallDuration)} · 调用耗时求和：{formatDuration(totalCallDuration)}</div>
                    <div>计划/实际：计划 {planSteps.length} 步，实际调用 {callCounts.total} 次，未执行 {unexecutedSteps.length} 步，取消 {callCounts.cancelled}，跳过 {callCounts.skipped}。</div>
                    <div>计划与实际差异：</div>
                    <OutcomeDifferences value={outcomeDifferences} />
                    {str(outcomeDifferences.note) && <div className="mt-1 text-[9px] text-ink-muted">{str(outcomeDifferences.note)}</div>}
                  </div>
                  <Section title="可确认改善（严格口径）">
                    <Badge tone={statusTone(executionDetail.effectiveness?.result)}>{statusLabel(executionDetail.effectiveness?.result)}</Badge>
                    <div className="mt-1 text-[11px] text-ink">
                      {executionDetail.effectiveness?.result === "partially_improved"
                        ? "只能确认执行完成度/调用数量层面的部分改善；不能证明策略有效、投资改善或商业收益。"
                        : executionDetail.effectiveness?.result === "validated_improved"
                          ? "数据库记录了 validated_improved，但仍需查看支撑证据与适用范围，不能自动称为最佳策略。"
                          : "没有可确认的策略改善。工具调用成功不等于策略有效。"}
                    </div>
                    <TextLines value={effectivenessReasons} empty="暂无评估原因" />
                  </Section>
                  <Section title="尚无法验证的指标">
                    {unknownMetrics.length === 0 ? <span>当前结果没有 unknown 字段</span> : unknownMetrics.map(([key, value]) => (
                      <div key={key} className="flex flex-wrap items-center gap-1"><span className="font-mono text-[10px] text-ink">{key}</span><MetricLine value={value} /></div>
                    ))}
                    <div className="mt-1 text-[10px] text-ink-muted">unknown 不会被前端估算成 0；当前引擎不会自动写入 AgentEvidence、假设验证或决策修订。</div>
                  </Section>
                  <Section title="评估维度" defaultOpen={false}>
                    {effectivenessDimensions.map((item, index) => {
                      const dim = record(item);
                      return (
                        <div key={index} className="rounded border border-slate-100 p-1.5 text-[10px]">
                          <div className="flex items-center gap-1"><span className="font-mono text-ink">{str(dim.key) ?? "dimension"}</span><Badge tone={statusTone(str(dim.status))}>{statusLabel(str(dim.status))}</Badge></div>
                          <div className="text-ink-muted">observed {String(dim.observed ?? "暂无")} · planned {String(dim.planned ?? "暂无")}</div>
                          {str(dim.reason) && <div className="text-ink-muted">{str(dim.reason)}</div>}
                        </div>
                      );
                    })}
                  </Section>
                  <Section title="后续建议">
                    <div className="text-[11px] text-ink-muted">
                      如需验证策略是否有效，应另行发起执行后的证据归属、假设复核、决策复核和风险复核；当前 Stage 3 不会自动改写原调查决策，也不会把本次执行称为已验证最佳策略。
                    </div>
                    {executionDetail.effectiveness?.supportingEvidence != null && <JsonDetails title="查看支撑证据" value={executionDetail.effectiveness.supportingEvidence} />}
                  </Section>
                  <JsonDetails title="查看 Outcome 原始结构（审计）" value={{ baselineMetrics: executionDetail.outcome.baselineMetrics, plannedMetrics: executionDetail.outcome.plannedMetrics, actualMetrics: executionDetail.outcome.actualMetrics, differences: executionDetail.outcome.differences }} />
                </>
              )}
            </>
          )}
        </div>
      )}

      {module === "learning" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1"><Badge tone={statusTone(selectedLearning?.status)}>{statusLabel(selectedLearning?.status)}</Badge><span className="text-[10px] text-ink-muted">{learning.length} 条候选经验</span></div>
            <Button size="sm" variant="ghost" onClick={() => void loadLearning()}><RefreshCw className="h-3.5 w-3.5" /> 刷新</Button>
          </div>
          <Notice tone="blue" title="经验状态">
            当前真实执行只生成 candidate；validated 需要真实效果验证。不得把候选经验称为已验证最佳策略，也不得修改服务端强行生成 validated。
          </Notice>
          {learningError && <Notice tone="red" title="学习记录读取失败">{learningError}</Notice>}
          {learning.length === 0 ? <EmptyModule title="暂无候选学习记录" detail="只有真实完成或部分完成的执行才会沉淀经验；取消、阻止和全失败不会生成经验。" /> : (
            <>
              <div className="space-y-1">
                {learning.map((r) => (
                  <button key={r.id} type="button" onClick={() => setSelectedLearningId(r.id)} className={cn("w-full rounded border p-1.5 text-left text-[10px]", r.id === selectedLearningId ? "border-brand-blue bg-blue-50" : "border-slate-200 bg-white")}>
                    <div className="flex items-center justify-between gap-1"><span className="truncate font-medium text-ink">{r.title}</span><Badge tone={statusTone(r.status)}>{statusLabel(r.status)}</Badge></div>
                    <div className="text-ink-muted">{statusLabel(r.effectivenessResult)} · 置信 {statusLabel(r.confidence)} · 执行 {statusLabel(r.executionStatus)}</div>
                    <div className="font-mono text-[8px] text-ink-muted">{r.id}</div>
                  </button>
                ))}
              </div>
              {selectedLearning && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-1">
                    <IdBlock label="Learning ID" value={selectedLearning.id} tone={statusTone(selectedLearning.status)} />
                    <IdBlock label="Execution ID" value={selectedLearning.executionId} />
                    <IdBlock label="Approval ID" value={selectedLearning.approvalId} />
                    <IdBlock label="Scenario ID" value={selectedLearning.scenarioId} />
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[10px]">
                    <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">状态 </span>{statusLabel(selectedLearning.status)}</div>
                    <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">人工确认 </span>{selectedLearning.status === "validated" ? "数据库标记 validated" : "无独立人工确认字段；仅候选"}</div>
                    <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">业务场景 </span>{selectedLearning.businessScenario}</div>
                    <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">数据版本 </span>{selectedLearning.dataVersion ?? "暂无数据"}</div>
                    <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">效果 </span>{statusLabel(selectedLearning.effectivenessResult)}</div>
                    <div className="rounded border border-slate-100 p-1.5"><span className="text-ink-muted">校验 </span>{statusLabel(selectedLearning.validationStatus)}</div>
                  </div>
                  {learningLoading && <div className="flex items-center gap-1 text-[10px] text-ink-muted"><Loader2 className="h-3 w-3 animate-spin" /> 读取经验详情…</div>}
                  {learningDetail && learningDetail.id === selectedLearning.id && (
                    <>
                      <Section title="经验总结与来源">
                        <KeyValue label="候选经验">{learningDetail.title}</KeyValue>
                        <KeyValue label="来源执行">{learningDetail.executionId ?? "暂无"}</KeyValue>
                        <KeyValue label="来源审批">{learningDetail.approvalId ?? "暂无"}</KeyValue>
                        <KeyValue label="效果结论">{learningDetail.effectivenessResult}</KeyValue>
                        <KeyValue label="失败原因">{learningDetail.failureReason ?? "暂无"}</KeyValue>
                      </Section>
                      <Section title="执行结果与支持证据" defaultOpen={false}>
                        <JsonDetails title="观察结果" value={learningDetail.observedResult} />
                        <JsonDetails title="支持证据" value={learningDetail.supportingEvidence} />
                      </Section>
                      <Section title="适用与不适用条件" defaultOpen={false}>
                        <div className="text-[11px] text-ink">适用：{pretty(learningDetail.applicableConditions)}</div>
                        <div className="text-[11px] text-ink">不适用：{pretty(learningDetail.inapplicableConditions)}</div>
                        <div className="text-[10px] text-ink-muted">这些条件来自真实执行记录的约束，不代表已证明可复制的商业经验。</div>
                      </Section>
                      <JsonDetails title="查看学习记录原始结构（审计）" value={learningDetail} />
                    </>
                  )}
                  <div className="text-[10px] text-ink-muted">创建时间 {formatTime(selectedLearning.createdAt)} · 当前阶段最多沉淀 candidate，不是模型训练或权重更新。</div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
