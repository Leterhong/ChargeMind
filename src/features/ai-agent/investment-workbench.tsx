"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Bot, ChevronRight, FileText, Loader2, MapPin, Play, RotateCcw, Square, Wrench, X } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { SpatialMapWorkbench } from "@/features/ai-agent/spatial-map-workbench";
import { StrategyPanels } from "@/features/ai-agent/strategy-panels";
import { cn } from "@/lib/utils";
import type { AgentRequirement, AgentTaskDetailDto, AiRequirementUnderstanding } from "@/lib/ai-agent/types";

export interface WorkbenchModel {
  id: string;
  displayName: string;
  modelName: string;
  enabled: boolean;
  toolCallingSupported: string;
  capabilities?: {
    toolsUsable?: boolean;
    chat?: { status?: string };
    tools?: { status?: string };
    toolResult?: { status?: string };
    stream?: { status?: string };
    json?: { status?: string };
  } | null;
  lastProbeAt?: string | null;
}

export interface WorkbenchCity {
  adcode: string;
  name: string;
}

export interface InvestigationVersionItem {
  taskId: string;
  revision: number;
  status: string;
  rawInput: string | null;
  reportId: string | null;
  createdAt: string;
  reports: Array<{ id: string; title: string; version: number; supersedesId: string | null; createdAt: string }>;
}

export interface InvestigationItem {
  id: string;
  title: string;
  cityAdcode: string;
  cityName: string;
  status: string;
  currentRevision: number;
  createdAt: string;
  updatedAt: string;
  taskCount: number;
  revisionCount: number;
  versions: InvestigationVersionItem[];
}

export interface CandidateChangeItem {
  id: string;
  candidateKey: string;
  changeType: string;
  before: unknown;
  after: unknown;
  fields: unknown;
  summary: string;
  cause: string;
  causeConfidence: string;
  decisionImpact: string;
}

export interface CandidateComparisonData {
  investigationId: string;
  fromTask: { id: string; revision: number } | null;
  toTask: { id: string; revision: number };
  hasPrevious: boolean;
  hasIdentity: boolean;
  summary: Record<string, number>;
  changes: CandidateChangeItem[];
  candidates: Array<{ candidateKey: string; candidateId: string; name: string; lifecycle: string; score: number; grade: string; centerLng: number; centerLat: number; cellM: number; changeType: string | null; summary: string | null }>;
  note: string;
}

export interface UnlinkedReportItem {
  id: string;
  title: string;
  version: number;
  createdAt: string;
}

interface TaskListItem {
  id: string;
  status: string;
  progress: number;
  requirement: AgentRequirement;
  summary: string | null;
  reportId: string | null;
  candidateCount: number;
  createdAt: string;
  investigationId?: string | null;
  revision?: number;
  rawInput?: string | null;
}

const CATEGORY_LABELS: Array<{ key: string; label: string }> = [
  { key: "residential", label: "住宅" },
  { key: "office", label: "办公" },
  { key: "mall", label: "商业综合体" },
  { key: "transit_hub", label: "交通枢纽" },
  { key: "consumption", label: "消费场景" },
  { key: "education", label: "教育" },
  { key: "sports", label: "运动场馆" },
  { key: "parking", label: "停车场" },
  { key: "gas_station", label: "加油站" },
];

const EXAMPLE = "我准备在深圳市建设新能源汽车充电站，预算 100 万元，希望寻找三个值得进一步考察的区域，优先考虑住宅区和商业区。";

const AI_FIELD_LABELS: Record<string, string> = {
  cityKey: "城市",
  budgetWan: "预算（万元）",
  targetCount: "候选数量",
  categories: "偏好场景",
  districts: "区县偏好",
  radiusM: "服务半径（m）",
  constraints: "限制/排除条件",
  notes: "补充说明",
};

const REC_LABEL: Record<string, string> = {
  recommend_visit: "推荐实地考察",
  next_round: "可进入下一轮",
  not_priority: "暂不优先",
  insufficient: "数据不足，暂不判断",
};

const STATUS_LABEL: Record<string, string> = {  queued: "排队中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

function statusTone(status: string): "teal" | "amber" | "red" | "gray" | "blue" {
  if (status === "succeeded") return "teal";
  if (status === "running") return "blue";
  if (status === "queued") return "amber";
  if (status === "failed") return "red";
  return "gray";
}

export function InvestmentWorkbench({
  city,
  models,
  initialInvestigations,
  initialTasks,
  unlinkedReports,
  jsapiKey,
  securityCode,
}: {
  city: WorkbenchCity;
  models: WorkbenchModel[];
  initialInvestigations: InvestigationItem[];
  initialTasks: TaskListItem[];
  unlinkedReports: UnlinkedReportItem[];
  jsapiKey: string;
  securityCode: string;
}) {
  const [tasks, setTasks] = useState<TaskListItem[]>(initialTasks);
  const [investigations, setInvestigations] = useState<InvestigationItem[]>(initialInvestigations);
  const [investigationId, setInvestigationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Array<{ role: "user" | "assistant"; text: string }>>([
    {
      role: "assistant",
      text: `你好，我是 ChargeMind 选址智能体。当前城市：${city.name}。\n我会先理解你的投资需求，再调用 V2.4 空间分析工具（覆盖/密度/竞争/盲区/机会）分析真实数据，最后生成可追溯的决策报告。\n请描述：预算、候选数量、偏好场景（住宅/办公/商业/交通等）。我不会编造数据，也不会承诺投资回报。`,
    },
  ]);
  const [input, setInput] = useState(EXAMPLE);
  const [requirement, setRequirement] = useState<AgentRequirement | null>(null);
  const [questions, setQuestions] = useState<string[]>([]);
  const [parsing, setParsing] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiRequirementUnderstanding | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<CandidateComparisonData | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [aiExplanation, setAiExplanation] = useState<{ summary: string; causes: Array<{ candidateKey: string; cause: string; explanation: string }>; caveats: string[]; source: string } | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [candidateHistory, setCandidateHistory] = useState<{ candidateKey: string; history: Array<{ revision: number; lifecycle: string | null; score: number; grade: string; createdAt: string }>; changes: Array<{ changeType: string; summary: string; cause: string }> } | null>(null);
  const aiTokenRef = useRef<object | null>(null);
  const aiInFlightRef = useRef(false);
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);
  const [task, setTask] = useState<AgentTaskDetailDto | null>(null);
  const [selectedRank, setSelectedRank] = useState<number | null>(null);
  const [mapFocusToken, setMapFocusToken] = useState(0);
  const selectCandidate = useCallback((rank: number) => {
    setSelectedRank(rank);
    setMapFocusToken((t) => t + 1);
  }, []);
  const [modelId, setModelId] = useState<string>("");
  const [maxModelCalls, setMaxModelCalls] = useState(10);
  const [maxToolCalls, setMaxToolCalls] = useState(16);
  const [error, setError] = useState<string | null>(null);
  const [reportPreview, setReportPreview] = useState<{ title: string; sections: Array<{ heading: string; body: string }> } | null>(null);
  const pollRef = useRef<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const enabledModels = models.filter((m) => m.enabled);
  // 默认选择第一个可用模型（不自动调用；用户仍须点击“AI 理解需求”）
  useEffect(() => {
    if (modelId || enabledModels.length === 0) return;
    const preferred = enabledModels.find((m) => !/ssrf|probe|invalid/i.test(m.displayName)) ?? enabledModels[0];
    if (!preferred) return;
    setModelId(preferred.id);
  }, [enabledModels, modelId]);
  const selectedModel = enabledModels.find((m) => m.id === modelId) ?? null;
  const selectedCandidate = task?.candidates.find((c) => c.rank === selectedRank) ?? task?.candidates[0] ?? null;

  const didMountRef = useRef(false);
  useEffect(() => {
    // 首次进入不自动滚动到底部，避免页面一打开就跳过需求输入区
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, task?.progress]);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const loadTask = useCallback(async (id: string) => {
    const detail = await api.get<AgentTaskDetailDto>(`/api/agent/tasks/${id}`);
    setTask(detail);
    setRequirement(detail.requirement);
    setInvestigationId(detail.investigationId ?? null);
    setComparison(null);
    setAiExplanation(null);
    setCompareError(null);
    setMessages((m) => {
      if (m.some((x) => x.text.includes(`任务 ${detail.id.slice(0, 6)}`))) return m;
      return [...m, { role: "assistant", text: `已加载历史任务 ${detail.id.slice(0, 6)}（${STATUS_LABEL[detail.status] ?? detail.status}）。` }];
    });
    if (detail.candidates.length > 0) setSelectedRank(detail.candidates[0]!.rank);
  }, []);

  const refreshInvestigations = useCallback(async () => {
    try {
      const rows = await api.get<InvestigationItem[]>("/api/agent/investigations?limit=10");
      setInvestigations(rows);
    } catch {
      // 调查列表刷新失败不阻断任务
    }
  }, []);

  const pollTask = useCallback(
    (id: string) => {
      stopPolling();
      pollRef.current = window.setInterval(() => {
        void (async () => {
          try {
            const detail = await api.get<AgentTaskDetailDto>(`/api/agent/tasks/${id}`);
            setTask(detail);
            setInvestigationId(detail.investigationId ?? null);
            if (["succeeded", "failed", "cancelled"].includes(detail.status)) {
              stopPolling();
              startingRef.current = false;
              setStarting(false);
              setTasks((prev) => {
                const rest = prev.filter((t) => t.id !== detail.id);
                return [
                  {
                    id: detail.id,
                    status: detail.status,
                    progress: detail.progress,
                    requirement: detail.requirement,
                    summary: detail.summary,
                    reportId: detail.reportId,
                    candidateCount: detail.candidates.length,
                    createdAt: detail.createdAt,
                  },
                  ...rest,
                ];
              });
              if (detail.candidates.length > 0) setSelectedRank(detail.candidates[0]!.rank);
              void refreshInvestigations();
              setMessages((m) => [
                ...m,
                {
                  role: "assistant",
                  text:
                    detail.status === "succeeded"
                      ? detail.summary ?? "分析完成。"
                      : detail.status === "cancelled"
                        ? "任务已取消；没有写入候选或报告结果。"
                        : `任务失败：${detail.error ?? "未知错误"}。没有生成任何候选或报告，可重试。`,
                },
              ]);
            }
          } catch {
            // 轮询失败不误报成功，下一轮继续
          }
        })();
      }, 1200);
    },
    [refreshInvestigations, stopPolling],
  );

  const applyUnderstanding = useCallback((res: AiRequirementUnderstanding, text: string) => {
    setRequirement(res.requirement);
    setQuestions(res.clarificationQuestions ?? res.requirement.questions ?? []);
    setAiResult(res);
    setAiError(null);
    setMessages((m) => [
      ...m,
      {
        role: "assistant",
        text:
          (res.source === "model" ? "AI 已理解需求：" : "已使用规则解析：") +
          res.summary +
          "\n" +
          (res.missingInformation.length > 0 ? `仍需确认：${res.missingInformation.join("；")}\n` : "") +
          "请在下方检查 AI 识别结果与结构化表单，修改后点击“确认并开始调查”。",
      },
    ]);
    if (text) setInput(text);
  }, []);

  const understandAI = useCallback(async () => {
    const text = input.trim();
    if (text.length < 2 || aiLoading || aiInFlightRef.current) return;
    if (!modelId) {
      setAiError("请先在左侧选择已配置的 AI 模型；也可以使用“规则解析”继续。");
      return;
    }
    const token = {};
    aiTokenRef.current = token;
    aiInFlightRef.current = true;
    setAiLoading(true);
    setAiError(null);
    setMessages((m) => [...m, { role: "user", text }]);
    try {
      const res = await api.post<AiRequirementUnderstanding>("/api/agent/requirements/understand", {
        rawInput: text,
        modelConfigId: modelId,
        investigationId,
        fallback: false,
      });
      if (aiTokenRef.current !== token) return;
      applyUnderstanding(res, text);
    } catch (e) {
      if (aiTokenRef.current !== token) return;
      const msg = e instanceof ApiClientError ? e.message : "AI 需求理解失败";
      setAiError(msg);
      setMessages((m) => [...m, { role: "assistant", text: `AI 需求理解失败：${msg}。原始输入已保留，可改用规则解析或手动填写。` }]);
    } finally {
      if (aiTokenRef.current === token) {
        aiTokenRef.current = null;
        aiInFlightRef.current = false;
        setAiLoading(false);
      }
    }
  }, [aiLoading, applyUnderstanding, input, investigationId, modelId]);

  const cancelAI = useCallback(() => {
    aiTokenRef.current = null;
    aiInFlightRef.current = false;
    setAiLoading(false);
    setAiError(null);
    setMessages((m) => [...m, { role: "assistant", text: "已取消等待 AI 理解结果；原始输入保留，不会创建调查版本。" }]);
  }, []);

  const parseRule = useCallback(async () => {
    const text = input.trim();
    if (text.length < 2 || parsing) return;
    setParsing(true);
    setAiError(null);
    setMessages((m) => [...m, { role: "user", text }]);
    try {
      const res = await api.post<AiRequirementUnderstanding>("/api/agent/requirements/understand", {
        rawInput: text,
        investigationId,
        fallback: true,
      });
      applyUnderstanding(res, text);
    } catch (e) {
      const msg = e instanceof ApiClientError ? e.message : "规则解析失败";
      setAiError(msg);
      setMessages((m) => [...m, { role: "assistant", text: `规则解析失败：${msg}` }]);
    } finally {
      setParsing(false);
    }
  }, [applyUnderstanding, input, investigationId, parsing]);

  const loadComparison = useCallback(async () => {
    if (!task?.investigationId) return;
    setCompareLoading(true);
    setCompareError(null);
    try {
      const res = await api.get<CandidateComparisonData>(`/api/agent/investigations/${task.investigationId}/compare?toTaskId=${encodeURIComponent(task.id)}`);
      setComparison(res);
      setAiExplanation(null);
    } catch (e) {
      setCompareError(e instanceof ApiClientError ? e.message : "版本对比加载失败");
    } finally {
      setCompareLoading(false);
    }
  }, [task?.id, task?.investigationId]);

  const explainChanges = useCallback(async () => {
    if (!comparison || !task?.investigationId) return;
    setExplaining(true);
    setCompareError(null);
    try {
      const res = await api.post<{ summary: string; causes: Array<{ candidateKey: string; cause: string; explanation: string }>; caveats: string[]; source: string }>("/api/agent/candidates/explain", {
        investigationId: task.investigationId,
        fromTaskId: comparison.fromTask?.id,
        toTaskId: comparison.toTask.id,
        modelConfigId: modelId || undefined,
      });
      setAiExplanation(res);
    } catch (e) {
      setCompareError(e instanceof ApiClientError ? e.message : "变化解释失败");
    } finally {
      setExplaining(false);
    }
  }, [comparison, modelId, task?.investigationId]);

  const loadCandidateHistory = useCallback(async (key: string) => {
    if (!task?.investigationId || !key) return;
    try {
      const res = await api.get<{ candidateKey: string; history: Array<{ revision: number; lifecycle: string | null; score: number; grade: string; createdAt: string }>; changes: Array<{ changeType: string; summary: string; cause: string }> }>(`/api/agent/investigations/${task.investigationId}/candidates/${encodeURIComponent(key)}`);
      setCandidateHistory(res);
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "候选轨迹加载失败");
    }
  }, [task?.investigationId]);

  const confirm = useCallback(async () => {
    if (!requirement || startingRef.current) return;
    if (!requirement.budgetWan || !requirement.targetCount) {
      setError("请先填写预算与候选数量");
      return;
    }
    setError(null);
    startingRef.current = true;
    setStarting(true);
    setMessages((m) => [
      ...m,
      { role: "user", text: `确认分析：预算 ${requirement.budgetWan} 万，候选 ${requirement.targetCount} 个，半径 ${requirement.radiusM}m。` },
    ]);
    try {
      const res = await api.post<{ taskId: string; conversationId: string; investigationId?: string; revision?: number }>("/api/agent/investigate", {
        message: input.trim() || "用户确认的选址需求",
        confirmed: true,
        requirement,
        modelConfigId: modelId || undefined,
        investigationId,
        rawInput: input.trim() || "用户确认的选址需求",
      });
      if (!res.taskId) {
        startingRef.current = false;
        setStarting(false);
        setError("任务创建失败");
        return;
      }
      if (res.investigationId) setInvestigationId(res.investigationId);
      setMessages((m) => [...m, { role: "assistant", text: `已创建调查版本 ${res.revision ? `V${res.revision}` : ""}（任务 ${res.taskId.slice(0, 8)}），正在按步骤调用真实工具…` }]);
      pollTask(res.taskId);
    } catch (e) {
      const msg = e instanceof ApiClientError ? e.message : "任务创建失败";
      setError(msg);
      startingRef.current = false;
      setStarting(false);
    }
  }, [input, investigationId, modelId, pollTask, requirement]);

  const cancel = useCallback(async () => {
    if (!task) return;
    try {
      await api.del(`/api/agent/tasks/${task.id}`);
      const detail = await api.get<AgentTaskDetailDto>(`/api/agent/tasks/${task.id}`);
      setTask(detail);
      stopPolling();
      startingRef.current = false;
      setStarting(false);
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "取消失败");
    }
  }, [stopPolling, task]);

  const retry = useCallback(async () => {
    if (!task) return;
    try {
      await api.post(`/api/agent/tasks/${task.id}`, {});
      setError(null);
      startingRef.current = true;
      setStarting(true);
      pollTask(task.id);
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "重试失败");
    }
  }, [pollTask, task]);

  const openReport = useCallback(async () => {
    if (!task?.reportId) return;
    try {
      const r = await api.get<{ title: string; content: { sections?: Array<{ heading: string; body: string }> } }>(`/api/reports/${task.reportId}`);
      setReportPreview({ title: r.title, sections: r.content.sections ?? [] });
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "报告读取失败");
    }
  }, [task?.reportId]);

  const requirementSource = (key: keyof AgentRequirement["sources"]) => {
    const v = requirement?.sources?.[key];
    if (v === "explicit") return { text: "用户明确", tone: "teal" as const };
    if (v === "context") return { text: "当前城市", tone: "blue" as const };
    if (v === "inferred") return { text: "AI 推断", tone: "amber" as const };
    return { text: "默认", tone: "gray" as const };
  };

  return (
    <div className="grid min-h-[calc(100vh-64px)] grid-cols-1 gap-3 p-3 xl:grid-cols-[260px_minmax(0,1fr)_380px] 2xl:grid-cols-[280px_minmax(0,1fr)_420px]">
      {/* 左：调查/历史任务与报告 */}
      <aside className="space-y-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">投资调查</CardTitle>
            <CardDescription className="text-xs">当前城市 {city.name} · 按版本追溯</CardDescription>
          </CardHeader>
          <CardContent className="max-h-[62vh] space-y-2 overflow-auto pt-0">
            {investigations.length === 0 ? (
              <p className="text-xs text-ink-muted">暂无投资调查</p>
            ) : (
              investigations.map((inv) => (
                <div key={inv.id} className="rounded-md border border-border-soft bg-white p-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="line-clamp-2 font-medium text-ink">{inv.title}</span>
                    <Badge tone="blue">V{inv.currentRevision}</Badge>
                  </div>
                  <div className="mt-1 text-[11px] text-ink-muted">
                    {inv.versions.length} 个版本 · {inv.taskCount} 个任务 · 更新 {new Date(inv.updatedAt).toLocaleString("zh-CN")}
                  </div>
                  <div className="mt-1 space-y-1">
                    {inv.versions.map((v) => (
                      <button
                        key={v.taskId}
                        type="button"
                        onClick={() => void loadTask(v.taskId)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded border px-1.5 py-1 text-left text-[11px]",
                          task?.id === v.taskId ? "border-brand-blue bg-blue-50/40" : "border-slate-100 hover:border-brand-blue/50",
                        )}
                      >
                        <span className="truncate">
                          V{v.revision} · {v.rawInput?.slice(0, 28) || "（原始输入未保存）"}
                        </span>
                        <Badge tone={statusTone(v.status)}>{STATUS_LABEL[v.status] ?? v.status}</Badge>
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
            {tasks.length > 0 && (
              <div className="space-y-1 border-t border-slate-100 pt-2">
                <div className="text-[11px] font-medium text-ink-muted">未归档任务（V2.6 历史）</div>
                {tasks.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => void loadTask(t.id)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded border px-1.5 py-1 text-left text-[11px]",
                      task?.id === t.id ? "border-brand-blue bg-blue-50/40" : "border-slate-100 hover:border-brand-blue/50",
                    )}
                  >
                    <span className="truncate">{t.requirement?.cityName ?? city.name} · {t.requirement?.targetCount ?? "-"} 个候选 · {new Date(t.createdAt).toLocaleDateString("zh-CN")}</span>
                    <Badge tone={statusTone(t.status)}>{STATUS_LABEL[t.status] ?? t.status}</Badge>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
        {unlinkedReports.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">历史报告（未关联任务）</CardTitle>
              <CardDescription className="text-xs">legacy/unlinked，保留访问</CardDescription>
            </CardHeader>
            <CardContent className="max-h-40 space-y-1 overflow-auto text-[11px]">
              {unlinkedReports.map((r) => (
                <a key={r.id} href={`/api/reports/${r.id}/export`} target="_blank" rel="noreferrer" className="block truncate text-brand-blue hover:underline">
                  {r.title} · v{r.version}
                </a>
              ))}
            </CardContent>
          </Card>
        )}
        <Card>
          <CardContent className="space-y-2 p-3 text-xs">
            <div className="font-medium text-ink">模型</div>
            {enabledModels.length === 0 ? (
              <p className="text-ink-muted">
                未配置模型：当前由确定性规划器完成工具调用，结论来自真实工具结果。
                <Link href="/settings" className="ml-1 text-brand-blue underline">去配置</Link>
              </p>
            ) : (
              <select className="h-8 w-full rounded-md border border-border-soft bg-white px-2" value={modelId} onChange={(e) => setModelId(e.target.value)}>
                <option value="">确定性模式（不调用模型）</option>
                {enabledModels.map((m) => (
                  <option key={m.id} value={m.id}>{m.displayName}（{m.modelName}）</option>
                ))}
              </select>
            )}
            {selectedModel && (
              <div className="space-y-1 rounded-md bg-slate-50 p-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1">
                  <Badge tone={selectedModel.capabilities?.toolsUsable ? "teal" : "amber"}>
                    工具调用：{selectedModel.capabilities?.toolsUsable ? "可用" : "未通过探测/未检测"}
                  </Badge>
                  <Badge tone={selectedModel.capabilities?.stream?.status === "ok" ? "teal" : "gray"}>流式：{selectedModel.capabilities?.stream?.status ?? "未检测"}</Badge>
                  <Badge tone={selectedModel.capabilities?.json?.status === "ok" ? "teal" : "gray"}>JSON：{selectedModel.capabilities?.json?.status ?? "未检测"}</Badge>
                </div>
                <div className="text-ink-muted">
                  {selectedModel.lastProbeAt ? `最近探测 ${new Date(selectedModel.lastProbeAt).toLocaleString("zh-CN")}` : "尚未做完整能力探测"}
                </div>
                {!selectedModel.capabilities?.toolsUsable && (
                  <div className="text-amber-700">该模型未通过 Tool Calling 探测：任务会显式降级为确定性分析，不会假装模型驱动。</div>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <label className="space-y-1">
                <span className="text-ink-muted">最大模型调用</span>
                <Input type="number" min={1} max={15} value={maxModelCalls} onChange={(e) => setMaxModelCalls(Math.max(1, Math.min(15, Number(e.target.value) || 1)))} className="h-7" />
              </label>
              <label className="space-y-1">
                <span className="text-ink-muted">最大工具调用</span>
                <Input type="number" min={4} max={30} value={maxToolCalls} onChange={(e) => setMaxToolCalls(Math.max(4, Math.min(30, Number(e.target.value) || 4)))} className="h-7" />
              </label>
            </div>
            {enabledModels.length > 0 && !modelId && (
              <p className="text-[11px] text-amber-700">未选择模型：AI 理解需求需先选择模型；也可以直接使用“规则解析”。</p>
            )}
            <p className="text-[11px] text-ink-muted">
              模型只能通过服务端工具读取业务数据；不接触数据库、不执行 SQL/Shell、不修改证据。未配置模型时不产生任何模型费用。
            </p>
          </CardContent>
        </Card>
      </aside>

      {/* 中：对话 + 需求确认 + 执行过程 + 候选 */}
      <section className="min-w-0 space-y-3" aria-label="需求理解与调查执行">
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">AI 城市新能源投资决策工作台</CardTitle>
                <CardDescription>需求理解 → 数据质量 → V2.4 空间分析 → 候选比较 → 可追溯报告</CardDescription>
              </div>
              <Badge tone="blue">V2.7 投资调查</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="max-h-[34vh] space-y-3 overflow-auto rounded-lg bg-slate-50/70 p-3">
              {messages.map((m, i) => (
                <div key={i} className={cn("flex gap-2", m.role === "user" && "justify-end")}>
                  {m.role === "assistant" && <Bot className="mt-0.5 h-4 w-4 shrink-0 text-brand-blue" />}
                  <div className={cn("max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm", m.role === "user" ? "bg-brand-blue text-white" : "border border-border-soft bg-white text-ink")}>
                    {m.text}
                  </div>
                </div>
              ))}
              <div ref={bottomRef} />
            </div>
            <div className="flex gap-2">
              <Textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                rows={2}
                placeholder="描述投资需求：城市、预算、候选数量、偏好场景…"
                className="min-h-[64px]"
              />
              <div className="flex w-32 flex-col gap-2">
                <Button onClick={() => void understandAI()} disabled={aiLoading || input.trim().length < 2 || !modelId} title={!modelId ? "请先选择模型" : undefined}>
                  {aiLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bot className="h-4 w-4" />}
                  {aiLoading ? "理解中…" : "AI 理解需求"}
                </Button>
                {aiLoading && (
                  <Button variant="ghost" size="sm" onClick={cancelAI}>
                    取消理解
                  </Button>
                )}
                <Button variant="outline" onClick={() => void parseRule()} disabled={parsing || input.trim().length < 2}>
                  {parsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                  规则解析
                </Button>
                <Button variant="ghost" onClick={() => { setRequirement(null); setTask(null); setInvestigationId(null); setAiResult(null); setAiError(null); setMessages((m) => [...m, { role: "assistant", text: "已新建调查，请输入新的投资需求。" }]); }}>
                  新任务
                </Button>
              </div>
            </div>
            {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
          </CardContent>
        </Card>

        {requirement && (
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">结构化需求（确认后才能分析）</CardTitle>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void confirm()} disabled={starting || !requirement.budgetWan || !requirement.targetCount}>
                    {starting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                    确认并分析
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 text-xs md:grid-cols-4">
              <label className="space-y-1">
                <span className="flex items-center gap-1 text-ink-muted">城市 <Badge tone={requirementSource("cityKey").tone}>{requirementSource("cityKey").text}</Badge></span>
                <Input value={requirement.cityName} readOnly className="h-8" />
              </label>
              <label className="space-y-1">
                <span className="flex items-center gap-1 text-ink-muted">预算（万元）<Badge tone={requirementSource("budgetWan").tone}>{requirementSource("budgetWan").text}</Badge></span>
                <Input
                  type="number"
                  min={1}
                  value={requirement.budgetWan ?? ""}
                  onChange={(e) => setRequirement({ ...requirement, budgetWan: e.target.value === "" ? null : Number(e.target.value), sources: { ...requirement.sources, budgetWan: "explicit" } })}
                  className="h-8"
                />
              </label>
              <label className="space-y-1">
                <span className="flex items-center gap-1 text-ink-muted">候选数量<Badge tone={requirementSource("targetCount").tone}>{requirementSource("targetCount").text}</Badge></span>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  value={requirement.targetCount ?? ""}
                  onChange={(e) => setRequirement({ ...requirement, targetCount: e.target.value === "" ? null : Number(e.target.value), sources: { ...requirement.sources, targetCount: "explicit" } })}
                  className="h-8"
                />
              </label>
              <label className="space-y-1">
                <span className="flex items-center gap-1 text-ink-muted">服务半径（m）<Badge tone={requirementSource("radiusM").tone}>{requirementSource("radiusM").text}</Badge></span>
                <select
                  className="h-8 w-full rounded-md border border-border-soft bg-white px-2"
                  value={requirement.radiusM}
                  onChange={(e) => setRequirement({ ...requirement, radiusM: Number(e.target.value), sources: { ...requirement.sources, radiusM: "explicit" } })}
                >
                  {[500, 800, 1000, 2000, 3000].map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
              <div className="col-span-2 space-y-1 md:col-span-4">
                <span className="flex items-center gap-1 text-ink-muted">偏好场景<Badge tone={requirementSource("categories").tone}>{requirementSource("categories").text}</Badge></span>
                <div className="flex flex-wrap gap-2">
                  {CATEGORY_LABELS.map((c) => {
                    const on = requirement.categories.includes(c.key);
                    return (
                      <button
                        key={c.key}
                        type="button"
                        onClick={() =>
                          setRequirement({
                            ...requirement,
                            categories: on ? requirement.categories.filter((x) => x !== c.key) : [...requirement.categories, c.key],
                            sources: { ...requirement.sources, categories: "explicit" },
                          })
                        }
                        className={cn("rounded-full border px-2 py-0.5", on ? "border-brand-blue bg-blue-50 text-brand-blue" : "border-border-soft text-ink-muted")}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <label className="col-span-2 space-y-1 md:col-span-2">
                <span className="text-ink-muted">补充说明</span>
                <Input value={requirement.notes} onChange={(e) => setRequirement({ ...requirement, notes: e.target.value })} className="h-8" />
              </label>
              <div className="col-span-2 md:col-span-2">
                <span className="text-ink-muted">条件来源</span>
                <p className="mt-1 text-[11px] text-ink-muted">明确/上下文/推断/默认会在报告中逐项标注；预算与候选数量缺失时不会自动猜测。</p>
              </div>
              {questions.length > 0 && (
                <div className="col-span-2 rounded-md bg-amber-50 px-3 py-2 text-amber-800 md:col-span-4">
                  <div className="font-medium">需要确认</div>
                  <ul className="mt-1 list-disc pl-4">{questions.map((q) => <li key={q}>{q}</li>)}</ul>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {aiResult && (
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm">AI 需求理解结果</CardTitle>
                <Badge tone={aiResult.source === "model" ? "teal" : "amber"}>{aiResult.source === "model" ? "模型解析" : "规则解析"}</Badge>
              </div>
              <CardDescription>{aiResult.summary}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2 2xl:grid-cols-3">
                {Object.entries(aiResult.extractedFields).map(([key, f]) => (
                  <div key={key} className="rounded-md bg-slate-50 p-2">
                    <div className="flex items-center justify-between gap-1 text-[11px] text-ink-muted">
                      <span>{AI_FIELD_LABELS[key] ?? key}</span>
                      <Badge tone={f.source === "explicit" ? "teal" : f.source === "inferred" ? "amber" : "gray"}>
                        {f.source === "explicit" ? "用户明确" : f.source === "inferred" ? "AI 推断" : f.source === "context" ? "上版继承" : "默认"}
                      </Badge>
                    </div>
                    <div className="mt-1 font-medium text-ink">
                      {Array.isArray(f.value) ? (f.value.length > 0 ? f.value.join("、") : "—") : f.value === null || f.value === undefined ? "—" : String(f.value)}
                    </div>
                    {f.note && <div className="mt-0.5 text-[10px] text-ink-muted">{f.note}</div>}
                  </div>
                ))}
              </div>
              {aiResult.warnings.length > 0 && (
                <div className="rounded-md bg-amber-50 p-2 text-amber-800">
                  <div className="font-medium">提醒</div>
                  <ul className="list-disc pl-4">{aiResult.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                </div>
              )}
              {aiResult.uncertainFields.length > 0 && (
                <div>
                  <div className="font-medium text-ink">不确定项</div>
                  <ul className="list-disc pl-4 text-ink-muted">{aiResult.uncertainFields.map((u) => <li key={u.field}>{u.field}：{u.reason}</li>)}</ul>
                </div>
              )}
              {aiResult.missingInformation.length > 0 && (
                <div>
                  <div className="font-medium text-ink">缺失信息 / 待确认</div>
                  <ul className="list-disc pl-4 text-amber-700">{aiResult.missingInformation.map((m) => <li key={m}>{m}</li>)}</ul>
                </div>
              )}
              {aiResult.assumptions.length > 0 && (
                <div>
                  <div className="font-medium text-ink">AI 假设（不是用户事实）</div>
                  <ul className="list-disc pl-4 text-ink-muted">{aiResult.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => void understandAI()} disabled={aiLoading || !modelId}>
                  重新理解
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void parseRule()} disabled={parsing}>
                  改用规则解析
                </Button>
                <span className="self-center text-[11px] text-ink-muted">请检查并修改下方结构化需求，确认后才会创建调查版本。</span>
              </div>
            </CardContent>
          </Card>
        )}

        {aiError && (
          <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            AI 需求理解失败：{aiError}。原始输入已保留，可重试或改用规则解析。
          </div>
        )}

        {task && (
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm">
                  调查版本 {task.revision > 0 ? `V${task.revision}` : "legacy"}
                </CardTitle>
                <Badge tone={task.investigationId ? "blue" : "gray"}>{task.investigationId ? "已关联调查" : "未归档任务"}</Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              <details open={Boolean(task.rawInput)}>
                <summary className="cursor-pointer text-ink-muted">用户原始需求</summary>
                <p className="mt-1 whitespace-pre-wrap rounded bg-slate-50 p-2 text-ink">{task.rawInput ?? "（历史任务未保存原始输入）"}</p>
              </details>
              {task.change && (
                <div className="rounded-md bg-blue-50/50 p-2">
                  <div className="font-medium text-ink">本版本需求变更</div>
                  <div className="text-ink-muted">{task.change.changeSummary}</div>
                  {task.change.changedFields.length > 0 && (
                    <div className="mt-1 text-[11px] text-ink-muted">变更字段：{task.change.changedFields.join("、")}</div>
                  )}
                </div>
              )}
              {task.investigationId && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                  <span>调查 ID：{task.investigationId}</span>
                  {task.revision > 1 && (
                    <Button size="sm" variant="outline" onClick={() => void loadComparison()} disabled={compareLoading}>
                      {compareLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : null} 对比上一版本
                    </Button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {(comparison || compareError) && task && (
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm">跨版本候选对比</CardTitle>
                <Badge tone="blue">V{comparison?.fromTask?.revision ?? "?"} → V{comparison?.toTask.revision ?? task.revision}</Badge>
              </div>
              <CardDescription>{comparison?.note ?? "只比较同一调查内的版本；历史候选没有身份时不猜测。"}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {compareError && <div className="rounded bg-red-50 p-2 text-red-700">{compareError}</div>}
              {comparison && !comparison.hasIdentity && (
                <div className="rounded bg-amber-50 p-2 text-amber-800">该版本缺少 candidateKey（历史数据），无法生成可靠对比。</div>
              )}
              {comparison?.hasPrevious && (
                <div className="flex flex-wrap gap-1.5">
                  {[
                    ["new", "新增"], ["active", "持续"], ["changed", "变化"], ["reactivated", "重新激活"],
                    ["eliminated", "淘汰"], ["pending_review", "待确认"],
                  ].map(([key, label]) => (
                    <Badge key={key} tone={key === "eliminated" ? "red" : key === "pending_review" ? "gray" : key === "new" ? "teal" : "blue"}>
                      {label} {comparison.summary[key as string] ?? 0}
                    </Badge>
                  ))}
                </div>
              )}
              {comparison?.changes.length === 0 && comparison.hasPrevious && (
                <div className="text-ink-muted">本次版本未产生候选变化记录。</div>
              )}
              <div className="max-h-64 space-y-1 overflow-auto">
                {comparison?.changes.slice(0, 30).map((c) => {
                  const current = comparison.candidates.find((x) => x.candidateKey === c.candidateKey);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => { if (current) selectCandidate(task.candidates.find((x) => x.id === current.candidateId)?.rank ?? 1); }}
                      className="w-full rounded-md border border-surface-border p-2 text-left hover:bg-surface-muted"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-ink">{current?.name ?? c.candidateKey}</span>
                        <Badge tone={c.changeType === "eliminated" ? "red" : c.changeType === "pending_review" ? "gray" : c.changeType === "new" ? "teal" : "amber"}>{c.changeType}</Badge>
                      </div>
                      <div className="mt-0.5 text-[11px] text-ink-muted">{c.summary}</div>
                      <div className="mt-0.5 text-[10px] text-ink-muted">原因 {c.cause}（{c.causeConfidence}） · 决策影响 {c.decisionImpact}</div>
                    </button>
                  );
                })}
              </div>
              {comparison?.hasPrevious && (
                <div className="space-y-2 border-t border-slate-100 pt-2">
                  <Button size="sm" variant="outline" onClick={() => void explainChanges()} disabled={explaining}>
                    {explaining ? <Loader2 className="h-3 w-3 animate-spin" /> : null} AI 解释变化
                  </Button>
                  {aiExplanation && (
                    <div className="rounded-md bg-blue-50/50 p-2">
                      <div className="font-medium text-ink">变化解释（{aiExplanation.source === "model" ? "模型" : "确定性"}）</div>
                      <p className="mt-0.5 text-ink-muted">{aiExplanation.summary}</p>
                      {aiExplanation.causes.map((x) => <div key={x.candidateKey} className="mt-0.5 text-[11px] text-ink-muted">{x.candidateKey} · {x.cause}：{x.explanation}</div>)}
                      {aiExplanation.caveats.length > 0 && <div className="mt-1 text-[10px] text-amber-700">{aiExplanation.caveats.join("；")}</div>}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {task && (
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm">执行过程 <span className="text-xs font-normal text-ink-muted">{task.progress}%</span></CardTitle>
                <div className="flex items-center gap-2">
                  <Badge tone={task.mode === "model" ? "teal" : task.mode === "strategy" ? "blue" : task.mode === "fallback" ? "amber" : "gray"}>
                    {task.mode === "model" ? "模型驱动" : task.mode === "strategy" ? "策略引擎" : task.mode === "fallback" ? "确定性降级" : "确定性模式"}
                  </Badge>
                  <Badge tone={statusTone(task.status)}>{STATUS_LABEL[task.status] ?? task.status}</Badge>
                  {["queued", "running"].includes(task.status) && (
                    <Button size="sm" variant="outline" onClick={() => void cancel()}><Square className="h-3.5 w-3.5" /> 取消</Button>
                  )}
                  {["failed", "cancelled"].includes(task.status) && (
                    <Button size="sm" variant="outline" onClick={() => void retry()}><RotateCcw className="h-3.5 w-3.5" /> 重试</Button>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div className="h-full bg-brand-blue transition-all" style={{ width: `${task.progress}%` }} />
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                <ol className="space-y-1 text-xs">
                  {(task.plan ?? []).map((s) => (
                    <li key={s.key} className="flex items-start gap-2">
                      <span className={cn("mt-1 h-2 w-2 rounded-full", s.status === "done" ? "bg-emerald-500" : s.status === "failed" ? "bg-red-500" : s.status === "running" ? "bg-blue-500 animate-pulse" : s.status === "skipped" ? "bg-slate-300" : "bg-slate-200")} />
                      <div>
                        <div className="flex items-center gap-1">
                          <span className="text-ink">{s.title}</span>
                          {s.tool && <span className="text-[10px] text-ink-muted">{s.tool}</span>}
                        </div>
                        {s.summary && <div className="text-[11px] text-ink-muted">{s.summary}</div>}
                        {s.error && <div className="text-[11px] text-red-600">{s.error}</div>}
                      </div>
                    </li>
                  ))}
                </ol>
                <div className="max-h-44 space-y-1 overflow-auto rounded-md border border-border-soft p-2 text-[11px]">
                  <div className="font-medium text-ink">工具调用</div>
                  {task.toolCalls.length === 0 ? <div className="text-ink-muted">等待执行…</div> : task.toolCalls.map((t) => (
                    <div key={t.id} className="border-b border-slate-100 pb-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] text-ink">{t.tool}</span>
                        <Badge tone={t.status === "ok" ? "teal" : "red"}>{t.status}</Badge>
                      </div>
                      <div className="text-ink-muted">{t.resultSummary || t.errorMessage || "—"}</div>
                      <div className="text-[10px] text-ink-muted">{t.durationMs}ms</div>
                    </div>
                  ))}
                </div>
              </div>
              {task.modelError && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  模型状态：{task.modelError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2 text-[11px] text-ink-muted md:grid-cols-4">
                <div>模型 {task.modelName ?? "未启用"}</div>
                <div>模型调用 {task.modelCalls} 次</div>
                <div>工具调用 {task.toolCallCount} 次</div>
                <div>Token 输入 {task.inputTokens ?? "未提供"} / 输出 {task.outputTokens ?? "未提供"}</div>
              </div>
              {task.error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">失败原因：{task.error}（未生成候选/报告）</div>}
            </CardContent>
          </Card>
        )}

        {task && <StrategyPanels taskId={task.id} taskStatus={task.status} />}

        {task && task.candidates.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">候选区域（{task.candidates.length}）</CardTitle>
              <CardDescription>点击卡片联动右侧地图；所有指标来自 V2.4 机会分析</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 md:grid-cols-2">
              {task.candidates.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => selectCandidate(c.rank)}
                  className={cn("rounded-lg border p-3 text-left text-xs", selectedRank === c.rank || (!selectedRank && c.rank === 1) ? "border-brand-blue bg-blue-50/30" : "border-border-soft bg-white")}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-ink">#{c.rank} {c.name}</span>
                    <Badge tone={c.grade === "A" ? "teal" : c.grade === "B" ? "blue" : "gray"}>{c.grade} · {c.score}</Badge>
                  </div>
                  <div className="mt-1 text-ink-muted">
                    需求 {String(c.metrics.demandScore ?? "-")} · 缺口 {String(c.metrics.supplyGapScore ?? "-")} · 竞争 {String(c.metrics.competitionScore ?? "-")} · 最近站 {String(c.metrics.nearestFacilityM ?? "-")}m
                  </div>
                  {c.districtName && <div className="mt-1 text-[11px] text-ink-muted">区县（近似）：{c.districtName}</div>}
                  <div className="mt-1 text-[11px] text-ink-muted">优势：{c.strengths[0] ?? "无高置信优势"}</div>
                  <div className="mt-0.5 text-[11px] text-amber-700">风险：{c.risks[0] ?? "—"}</div>
                  {c.aiJudgement && (
                    <div className="mt-1 rounded bg-slate-50 px-2 py-1 text-[11px] text-ink">
                      AI 研判：{REC_LABEL[c.aiJudgement.recommendation] ?? c.aiJudgement.recommendation}
                      {c.aiJudgement.confidence ? ` · ${c.aiJudgement.confidence}` : ""}
                    </div>
                  )}
                </button>
              ))}
            </CardContent>
          </Card>
        )}
      </section>

      {/* 右：条件、数据质量、地图与风险 */}
      <aside className="space-y-3">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">当前城市与数据</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex items-center gap-2 text-ink"><MapPin className="h-4 w-4 text-brand-blue" /> {city.name}（{city.adcode}）</div>
            {task?.dataQuality ? (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-md bg-slate-50 p-2"><div className="text-[11px] text-ink-muted">代表性</div><div className="font-medium">{task.dataQuality.level}</div></div>
                  <div className="rounded-md bg-slate-50 p-2"><div className="text-[11px] text-ink-muted">500m 格网占用</div><div className="font-medium">{(task.dataQuality.occupancy500m * 100).toFixed(1)}%</div></div>
                  <div className="rounded-md bg-slate-50 p-2"><div className="text-[11px] text-ink-muted">头部集中度</div><div className="font-medium">{(task.dataQuality.topGridShare * 100).toFixed(0)}%</div></div>
                  <div className="rounded-md bg-slate-50 p-2"><div className="text-[11px] text-ink-muted">需求 POI</div><div className="font-medium">{task.dataQuality.demandPoiCount}</div></div>
                </div>
                <div className="rounded-md bg-amber-50 p-2 text-[11px] text-amber-800">{task.dataQuality.notes?.[0] ?? "数据为空间代理指标"}</div>
                {task.duplicateAssessment && (
                  <div className="text-[11px] text-ink-muted">近似重复 {task.duplicateAssessment.nearCoordinatePairs} 对 · 同名异坐标 {task.duplicateAssessment.sameNamePairs} 对（只标记不删除）</div>
                )}
              </>
            ) : <p className="text-ink-muted">等待质量评估…</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">候选地图</CardTitle></CardHeader>
          <CardContent className="p-2">
            {task ? (
              <SpatialMapWorkbench
                task={task}
                selectedRank={selectedRank}
                focusToken={mapFocusToken}
                onSelectRank={setSelectedRank}
                comparison={comparison}
                jsapiKey={jsapiKey}
                securityCode={securityCode}
              />
            ) : (
              <div className="flex h-60 items-center justify-center rounded-md bg-slate-50 text-xs text-ink-muted">完成一次调查后显示空间图层</div>
            )}
          </CardContent>
        </Card>

        {selectedCandidate && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">候选详情 #{selectedCandidate.rank}</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                <span>{selectedCandidate.candidateKey ?? "历史候选（无身份）"}</span>
                <Badge tone={selectedCandidate.lifecycle === "eliminated" ? "red" : selectedCandidate.lifecycle === "pending_review" ? "gray" : selectedCandidate.lifecycle === "changed" ? "amber" : "teal"}>{selectedCandidate.lifecycle ?? "legacy"}</Badge>
              </div>
              <div className="text-ink-muted">{selectedCandidate.centerLng.toFixed(6)}, {selectedCandidate.centerLat.toFixed(6)} · 格网 {selectedCandidate.cellM}m</div>
              {selectedCandidate.candidateKey && (
                <Button size="sm" variant="outline" onClick={() => void loadCandidateHistory(selectedCandidate.candidateKey!)}>历史轨迹</Button>
              )}
              {candidateHistory?.candidateKey === selectedCandidate.candidateKey && (
                <div className="rounded-md bg-slate-50 p-2 text-[11px]">
                  <div className="font-medium text-ink">跨版本轨迹</div>
                  {candidateHistory.history.map((h) => <div key={h.revision}>V{h.revision} · {h.lifecycle ?? "legacy"} · {h.score}（{h.grade}）</div>)}
                  {candidateHistory.changes.map((ch, i) => <div key={i} className="text-ink-muted">{ch.changeType}：{ch.summary}（{ch.cause}）</div>)}
                </div>
              )}
              <div>机会分 <b>{selectedCandidate.score}</b>（{selectedCandidate.grade} / {selectedCandidate.confidence}）；最近站 {String(selectedCandidate.metrics.nearestFacilityM ?? "-")}m</div>
              <div>
                <div className="font-medium text-ink">优势</div>
                <ul className="list-disc pl-4 text-ink-muted">{selectedCandidate.strengths.map((s) => <li key={s}>{s}</li>)}</ul>
              </div>
              <div>
                <div className="font-medium text-ink">风险</div>
                <ul className="list-disc pl-4 text-amber-700">{selectedCandidate.risks.map((s) => <li key={s}>{s}</li>)}</ul>
              </div>
              <div>
                <div className="font-medium text-ink">建议调查</div>
                <ul className="list-disc pl-4 text-ink-muted">{selectedCandidate.investigations.map((s) => <li key={s}>{s}</li>)}</ul>
              </div>
              {selectedCandidate.aiJudgement && (
                <div className="space-y-1 rounded-md bg-blue-50/50 p-2">
                  <div className="font-medium text-ink">AI 深度研判</div>
                  <div>结论：{REC_LABEL[selectedCandidate.aiJudgement.recommendation] ?? selectedCandidate.aiJudgement.recommendation}</div>
                  <div>优势：{(selectedCandidate.aiJudgement.strengths ?? []).join("；") || "—"}</div>
                  <div>劣势：{(selectedCandidate.aiJudgement.weaknesses ?? []).join("；") || "—"}</div>
                  <div>风险：{(selectedCandidate.aiJudgement.risks ?? []).join("；") || "—"}</div>
                  <div className="text-amber-700">反向质疑：{(selectedCandidate.aiJudgement.counterQuestions ?? []).join("；") || "—"}</div>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {task?.trust && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">决策可信度</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-[11px]">
              {(["data", "algorithm", "explanation", "investment"] as const).map((k) => (
                <div key={k} className="flex items-center justify-between gap-2">
                  <span className="text-ink-muted">{{ data: "数据可信度", algorithm: "算法计算", explanation: "AI 解释", investment: "投资决策" }[k]}</span>
                  <Badge tone={task.trust![k].level === "high" ? "teal" : task.trust![k].level === "medium" ? "blue" : "amber"}>{task.trust![k].level}</Badge>
                </div>
              ))}
              <p className="pt-1 text-ink-muted">四类分别计算，不合成单一分数；模型不能覆盖。</p>
            </CardContent>
          </Card>
        )}

        {task?.decision && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">决策与不确定性</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-xs">
              <p className="text-ink">{task.decision.rationale}</p>
              <ul className="list-disc pl-4 text-ink-muted">{task.decision.uncertainty.map((u) => <li key={u}>{u}</li>)}</ul>
              {(task.decision.counterQuestions ?? []).length > 0 && (
                <div>
                  <div className="font-medium text-amber-700">反向质疑</div>
                  <ul className="list-disc pl-4 text-amber-700">{task.decision.counterQuestions.map((q) => <li key={q}>{q}</li>)}</ul>
                </div>
              )}
              {task.reportId && (
                <div className="space-y-1">
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => void openReport()}><FileText className="h-3.5 w-3.5" /> 预览报告</Button>
                    <a className="inline-flex items-center gap-1 rounded-md border border-border-soft px-2 text-xs text-brand-blue" href={`/api/reports/${task.reportId}/export`} target="_blank" rel="noreferrer">
                      导出 HTML/PDF <ChevronRight className="h-3 w-3" />
                    </a>
                  </div>
                  {task.reports.length > 1 && (
                    <div className="space-y-1 border-t border-slate-100 pt-1">
                      <div className="text-[11px] font-medium text-ink-muted">同一任务历史报告</div>
                      {task.reports.map((r) => (
                        <a key={r.id} href={`/api/reports/${r.id}/export`} target="_blank" rel="noreferrer" className="block truncate text-[11px] text-brand-blue hover:underline">
                          v{r.version} · {new Date(r.createdAt).toLocaleString("zh-CN")}{r.id === task.reportId ? " · 当前" : ""}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {task && task.evidence.length > 0 && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">证据链（{task.evidence.length}）</CardTitle></CardHeader>
            <CardContent className="max-h-48 space-y-1 overflow-auto text-[11px]">
              {task.evidence.map((e) => (
                <div key={e.id} className="rounded border border-slate-100 p-1.5">
                  <div className="font-medium text-ink">{e.label}</div>
                  <div className="text-ink-muted">{e.source}{e.sourceId ? `:${e.sourceId}` : ""} · {e.algorithmVersion ?? "-"}</div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </aside>

      {reportPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog">
          <div className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-lg bg-white p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-semibold">{reportPreview.title}</h3>
              <button type="button" onClick={() => setReportPreview(null)} aria-label="关闭"><X className="h-4 w-4" /></button>
            </div>
            {reportPreview.sections.map((s) => (
              <div key={s.heading} className="mb-3">
                <div className="text-sm font-medium text-ink">{s.heading}</div>
                <p className="whitespace-pre-wrap text-xs text-ink-muted">{s.body}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
