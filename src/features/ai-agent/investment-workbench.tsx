"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Bot, ChevronRight, FileText, GitCompareArrows, Layers3, ListTree, Loader2, MapPin, Play, RotateCcw, ShieldCheck, Square, Target, Wrench, X } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { SpatialMapWorkbench } from "@/features/ai-agent/spatial-map-workbench";
import { SpatialCandidateRail } from "@/features/ai-agent/spatial-candidate-rail";
import { SpatialDetailPanel, type PanelSelection } from "@/features/ai-agent/spatial-detail-panel";
import { SpatialEvidenceExplorer } from "@/features/ai-agent/spatial-evidence-explorer";
import { useSpatialContext, useStrategySnapshot } from "@/features/ai-agent/use-spatial-context";
import { InvestigationTimeline } from "@/features/ai-agent/investigation-timeline";
import { StrategyPanels } from "@/features/ai-agent/strategy-panels";
import { StrategyLoopPanel } from "@/features/ai-agent/strategy-loop-panel";
import { cn } from "@/lib/utils";
import type { AgentRequirement, AgentTaskDetailDto, AiRequirementUnderstanding } from "@/lib/ai-agent/types";
import type { MapSelection, SpatialEvidenceDto } from "@/lib/ai-agent/spatial-context";
import type { StrategyTraceEventDto } from "@/services/strategy-read";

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

const TOOL_STATUS_LABEL: Record<string, string> = {
  ok: "成功",
  error: "失败",
  failed: "失败",
};

const DECISION_LABEL: Record<string, string> = {
  recommended: "推荐",
  conditional: "有条件推荐",
  further_investigation: "需补充调查",
  not_recommended: "不推荐",
  insufficient_data: "数据不足",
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
  initialTaskId,
  jsapiKey,
  securityCode,
}: {
  city: WorkbenchCity;
  models: WorkbenchModel[];
  initialInvestigations: InvestigationItem[];
  initialTasks: TaskListItem[];
  unlinkedReports: UnlinkedReportItem[];
  initialTaskId?: string | null;
  jsapiKey: string;
  securityCode: string;
}) {
  const [tasks, setTasks] = useState<TaskListItem[]>(initialTasks);
  const [investigations, setInvestigations] = useState<InvestigationItem[]>(initialInvestigations);
  useEffect(() => setTasks(initialTasks), [initialTasks]);
  useEffect(() => setInvestigations(initialInvestigations), [initialInvestigations]);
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
  const [taskLoading, setTaskLoading] = useState(false);
  const loadSeqRef = useRef(0);
  const prevCityRef = useRef(city.adcode);
  const [selectedRank, setSelectedRank] = useState<number | null>(null);
  const [mapFocusToken, setMapFocusToken] = useState(0);
  const [panelSelection, setPanelSelection] = useState<PanelSelection>(null);
  const [mapSelection, setMapSelection] = useState<MapSelection | null>(null);
  const [evidenceFocusEvidence, setEvidenceFocusEvidence] = useState<SpatialEvidenceDto | null>(null);
  const [evidenceFocusToken, setEvidenceFocusToken] = useState(0);
  const [compareRanks, setCompareRanks] = useState<number[]>([]);
  const [bottomTab, setBottomTab] = useState<"timeline" | "strategy" | "evidence" | "compare" | "loop">("timeline");
  const [bottomOpen, setBottomOpen] = useState(true);
  const [composerOpen, setComposerOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [showAllInvestigations, setShowAllInvestigations] = useState(false);
  const visibleInvestigations = showAllInvestigations ? investigations : investigations.slice(0, 4);

  const {
    data: spatialCtx,
    loading: spatialLoading,
    error: spatialError,
    retry: retrySpatial,
  } = useSpatialContext(task?.id ?? null);
  const {
    data: strategyDetail,
    loading: strategyLoading,
    error: strategyError,
    retry: refreshStrategy,
  } = useStrategySnapshot(task?.id ?? null, task?.status ?? null);

  const focusEvidenceOnMap = useCallback((evidence: SpatialEvidenceDto) => {
    setEvidenceFocusEvidence(evidence);
    setEvidenceFocusToken((t) => t + 1);
  }, []);

  const selectCandidate = useCallback(
    (rank: number) => {
      const candidate = task?.candidates.find((c) => c.rank === rank);
      setSelectedRank(rank);
      setMapFocusToken((t) => t + 1);
      setEvidenceFocusEvidence(null);
      setPanelSelection({ type: "candidate", rank });
      if (candidate) {
        setMapSelection({
          type: "candidate",
          id: candidate.id,
          rank: candidate.rank,
          name: candidate.name,
          lng: candidate.centerLng,
          lat: candidate.centerLat,
        });
      }
    },
    [task],
  );

  const selectEvidence = useCallback(
    (id: string) => {
      setPanelSelection({ type: "evidence", id });
      const evidence = spatialCtx?.evidence.find((e) => e.id === id);
      if (evidence) focusEvidenceOnMap(evidence);
    },
    [focusEvidenceOnMap, spatialCtx],
  );

  const selectHypothesis = useCallback((id: string) => {
    setEvidenceFocusEvidence(null);
    setPanelSelection({ type: "hypothesis", id });
  }, []);

  const selectAdjustment = useCallback(
    (id: string) => {
      setPanelSelection({ type: "adjustment", id });
      setEvidenceFocusEvidence(null);
      const adjustment = strategyDetail?.adjustments.find((a) => a.id === id);
      const evidenceId = adjustment?.triggerEvidenceIds.find((evId) => spatialCtx?.evidence.some((e) => e.id === evId));
      const evidence = evidenceId ? spatialCtx?.evidence.find((e) => e.id === evidenceId) : null;
      if (evidence) focusEvidenceOnMap(evidence);
    },
    [focusEvidenceOnMap, spatialCtx, strategyDetail],
  );

  const handleMapSelection = useCallback((object: MapSelection) => {
    setMapSelection(object);
    setEvidenceFocusEvidence(null);
    if (object.type === "candidate") {
      setSelectedRank(object.rank);
      setPanelSelection({ type: "candidate", rank: object.rank });
    } else {
      setPanelSelection({ type: "object", object });
    }
  }, []);

  const toggleCompare = useCallback((rank: number) => {
    setCompareRanks((prev) => {
      if (prev.includes(rank)) return prev.filter((x) => x !== rank);
      if (prev.length >= 3) return prev;
      return [...prev, rank];
    });
  }, []);

  const openCompare = useCallback(() => {
    setBottomTab("compare");
    setBottomOpen(true);
  }, []);

  const handleTimelineEvent = useCallback(
    (event: StrategyTraceEventDto) => {
      if (event.kind === "evidence") {
        const id = event.refId ?? event.evidenceIds[0];
        if (id) selectEvidence(id);
        return;
      }
      if (event.kind === "hypothesis" && event.refId) {
        selectHypothesis(event.refId);
        return;
      }
      if (event.kind === "adjustment" && event.refId) {
        selectAdjustment(event.refId);
        return;
      }
      if (event.kind === "tool") {
        setBottomTab("evidence");
        setBottomOpen(true);
        return;
      }
      if (event.kind === "challenge" || event.kind === "decision") {
        setBottomTab("strategy");
        setBottomOpen(true);
      }
    },
    [selectAdjustment, selectEvidence, selectHypothesis],
  );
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

  useEffect(() => {
    try {
      if (window.localStorage.getItem("chargemind:onboarding:v1") !== "1") setGuideOpen(true);
    } catch {
      // 隐私模式下 localStorage 不可用时，不阻断工作台
    }
  }, []);

  function dismissGuide() {
    setGuideOpen(false);
    try {
      window.localStorage.setItem("chargemind:onboarding:v1", "1");
    } catch {
      // 忽略存储失败，仅本次会话隐藏
    }
  }

  const selectedCandidate = task?.candidates.find((c) => c.rank === selectedRank) ?? task?.candidates[0] ?? null;
  const compareCandidates = (task?.candidates ?? []).filter((c) => compareRanks.includes(c.rank));
  const compareRows: Array<[string, (c: (typeof compareCandidates)[number]) => string]> = [
    ["机会分 / 等级", (c) => `${c.score} · ${c.grade} · ${c.confidence}`],
    ["需求代理", (c) => String(c.metrics.demandScore ?? "暂无数据")],
    ["供给缺口", (c) => String(c.metrics.supplyGapScore ?? "暂无数据")],
    ["竞争评分", (c) => String(c.metrics.competitionScore ?? "暂无数据")],
    ["最近充电站", (c) => (c.metrics.nearestFacilityM != null ? `${c.metrics.nearestFacilityM}m` : "暂无数据")],
    ["3km 竞争设施", (c) => String(c.metrics.facilityWithinRadius ?? "暂无数据")],
    ["城市半径覆盖", (c) => (c.coverage?.cityRadiusCoverage1000m != null ? `${(Number(c.coverage.cityRadiusCoverage1000m) * 100).toFixed(1)}%` : "暂无数据")],
    ["格网", (c) => `${c.cellM}m`],
    ["数据完整度", (c) => String(c.metrics.completenessScore ?? "暂无数据")],
    ["主要风险", (c) => c.risks[0] ?? "暂无数据"],
    ["关联证据", (c) => String(spatialCtx?.evidence.filter((e) => e.candidateIds.includes(c.id) || c.evidenceId === e.id).length ?? 0)],
  ];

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
    const seq = ++loadSeqRef.current;
    setTask(null);
    setTaskLoading(true);
    setError(null);
    try {
      const detail = await api.get<AgentTaskDetailDto>(`/api/agent/tasks/${id}`);
      if (seq !== loadSeqRef.current) return;
      setTask(detail);
      setRequirement(detail.requirement);
      setInvestigationId(detail.investigationId ?? null);
      setComparison(null);
      setAiExplanation(null);
      setCompareError(null);
      setPanelSelection(detail.candidates[0] ? { type: "candidate", rank: detail.candidates[0].rank } : null);
      setSelectedRank(detail.candidates[0]?.rank ?? null);
      setCandidateHistory(null);
      setMapSelection(null);
      setEvidenceFocusEvidence(null);
      setCompareRanks([]);
      setComposerOpen(false);
      setError(null);
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.set("task", id);
        window.history.replaceState(null, "", url);
      }
      setMessages((m) => {
        if (m.some((x) => x.text.includes(`任务 ${detail.id.slice(0, 6)}`))) return m;
        return [...m, { role: "assistant", text: `已加载历史任务 ${detail.id.slice(0, 6)}（${STATUS_LABEL[detail.status] ?? detail.status}）。` }];
      });
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setError(e instanceof ApiClientError ? e.message : "任务加载失败，请刷新或重新选择历史任务。");
    } finally {
      if (seq === loadSeqRef.current) setTaskLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialTaskId) {
      void loadTask(initialTaskId);
      return;
    }
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("task")) {
        url.searchParams.delete("task");
        window.history.replaceState(null, "", url);
      }
    }
  }, [initialTaskId, loadTask]);

  // 城市切换必须清空旧城市的任务上下文；router.refresh 会保留客户端 state。
  useEffect(() => {
    if (prevCityRef.current === city.adcode) return;
    prevCityRef.current = city.adcode;
    loadSeqRef.current += 1;
    setTask(null);
    setTaskLoading(false);
    setError(null);
    setRequirement(null);
    setInvestigationId(null);
    setComparison(null);
    setAiExplanation(null);
    setAiError(null);
    setCompareError(null);
    setPanelSelection(null);
    setSelectedRank(null);
    setCandidateHistory(null);
    setMapSelection(null);
    setEvidenceFocusEvidence(null);
    setCompareRanks([]);
    setComposerOpen(false);
    setInvestigations([]);
    setTasks([]);
    setShowAllInvestigations(false);
    setMessages([{ role: "assistant", text: `已切换到${city.name}。请重新选择${city.name}的调查任务；旧城市任务不会继续展示。` }]);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.delete("task");
      window.history.replaceState(null, "", url);
    }
  }, [city.adcode, city.name]);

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
      loadSeqRef.current += 1;
      setTaskLoading(false);
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.set("task", id);
        window.history.replaceState(null, "", url);
      }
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
              setPanelSelection(detail.candidates[0] ? { type: "candidate", rank: detail.candidates[0].rank } : null);
              setCandidateHistory(null);
              setMapSelection(null);
              setEvidenceFocusEvidence(null);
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
    <div className="min-h-[calc(100vh-64px)] bg-surface-muted">
      <header className="border-b border-surface-border bg-white/90 px-3 py-2 backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold text-primary-deep">ChargeMind 空间智能工作台</h1>
              <Badge tone="blue">首席策略家</Badge>
              <Badge tone="teal">V2.10 策略闭环</Badge>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-muted">
              <span className="flex items-center gap-1"><MapPin className="h-3 w-3 text-brand-blue" /> {city.name}（{city.adcode}）</span>
              {task ? (
                <>
                  <span>任务 {task.id.slice(0, 8)} · V{task.revision > 0 ? task.revision : "—"}</span>
                  <span>状态 {STATUS_LABEL[task.status] ?? task.status} · 进度 {task.progress}%</span>
                  <span>任务数据 {task.datasetVersion ?? "未记录"} · 城市数据集 {spatialCtx?.dataset?.cityDatasetVersion ?? "未记录"}</span>
                  <span>算法 {spatialCtx?.meta.algorithmVersions.join(" / ") || "未记录"}</span>
                  {strategyDetail?.decision && <span>决策 {DECISION_LABEL[strategyDetail.decision.decisionType] ?? strategyDetail.decision.decisionType}</span>}
                </>
              ) : taskLoading ? (
                <span className="flex items-center gap-1 text-brand-blue"><Loader2 className="h-3 w-3 animate-spin" /> 正在加载历史任务…</span>
              ) : (
                <span>尚未加载调查任务</span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={() => setComposerOpen((v) => !v)}>
              {composerOpen ? "收起调查目标" : "新建 / 调整调查"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { void retrySpatial(); void refreshStrategy(); }} disabled={!task || spatialLoading}>
              {spatialLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} 刷新空间
            </Button>
            {task?.reportId && (
              <Button size="sm" variant="ghost" onClick={() => void openReport()}>
                <FileText className="h-3.5 w-3.5" /> 报告
              </Button>
            )}
          </div>
        </div>
      </header>
      {guideOpen && (
        <div className="mx-3 mt-3 flex flex-wrap items-center gap-2 rounded-card border border-blue-100 bg-blue-50/60 px-3 py-2 text-[11px]">
          <Badge tone="blue">首次使用</Badge>
          <span className="flex items-center gap-1 font-medium text-ink"><Target className="h-3.5 w-3.5 text-brand-blue" /> 从投资目标到可追溯证据，只需四步</span>
          <span className="text-ink-muted">① 描述预算与偏好 · ② 确认 AI 结构化需求 · ③ 运行真实工具调查 · ④ 在地图查看候选与证据，并在底部打开“策略闭环”。</span>
          <button type="button" onClick={dismissGuide} className="ml-auto flex items-center gap-1 rounded border border-blue-200 bg-white px-2 py-1 text-[10px] text-brand-blue hover:border-brand-blue/50">
            <X className="h-3 w-3" /> 知道了
          </button>
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 p-3 xl:grid-cols-[250px_minmax(0,1fr)_340px] 2xl:grid-cols-[270px_minmax(0,1fr)_380px]">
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
              visibleInvestigations.map((inv) => (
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
            {investigations.length > 4 && (
              <button
                type="button"
                onClick={() => setShowAllInvestigations((v) => !v)}
                className="w-full rounded border border-dashed border-slate-200 px-2 py-1.5 text-[11px] text-ink-muted hover:border-brand-blue/50 hover:text-brand-blue"
              >
                {showAllInvestigations ? "收起较早调查" : `查看全部历史调查（${investigations.length}）`}
              </button>
            )}
            {tasks.length > 0 && (
              <div className="space-y-1 border-t border-slate-100 pt-2">
                <div className="text-[11px] font-medium text-ink-muted">未归档任务（V2.6 历史兼容，不参与参赛主流程）</div>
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
          <details className="rounded-card border border-border-soft bg-white">
            <summary className="cursor-pointer list-none px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink">历史报告（未关联任务）</span>
                <Badge tone="gray">{unlinkedReports.length} 条</Badge>
              </div>
              <p className="mt-0.5 text-[10px] text-ink-muted">旧版报告，保留只读访问，不参与参赛主流程；默认收起，避免干扰当前任务。</p>
            </summary>
            <div className="max-h-40 space-y-1 overflow-auto border-t border-slate-100 px-3 py-2 text-[11px]">
              {unlinkedReports.slice(0, 6).map((r) => (
                <a key={r.id} href={`/api/reports/${r.id}/export`} target="_blank" rel="noreferrer" className="block truncate text-brand-blue hover:underline">
                  {r.title} · v{r.version}
                </a>
              ))}
              {unlinkedReports.length > 6 && <p className="text-[10px] text-ink-muted">仅展示最近 6 条，共 {unlinkedReports.length} 条历史报告。</p>}
            </div>
          </details>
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

      {/* 中：需求确认（可折叠）+ 地图主工作区 + 时间线/策略/证据底栏 */}
      <section className="min-w-0 space-y-3" aria-label="空间智能调查工作区">
        <details
          open={composerOpen}
          onToggle={(e) => setComposerOpen(e.currentTarget.open)}
          className="rounded-card border border-surface-border bg-white shadow-sm"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2">
            <span className="flex items-center gap-2 text-sm font-medium text-ink">
              <Target className="h-4 w-4 text-brand-blue" />
              调查目标与需求确认
              <Badge tone={task ? "gray" : "amber"}>{task ? "已加载任务，可收起" : "请先确认调查目标"}</Badge>
            </span>
            <ChevronRight className={cn("h-4 w-4 text-ink-muted transition-transform", composerOpen && "rotate-90")} />
          </summary>
          <div className="space-y-3 border-t border-surface-border p-2">
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">AI 城市新能源投资决策工作台</CardTitle>
                <CardDescription>需求理解 → 策略计划 → 工具取证 → 假设验证 → 动态调整 → 证据决策</CardDescription>
              </div>
              <Badge tone="blue">V2.9 策略智能体 · 首席策略家</Badge>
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
                <Button variant="ghost" onClick={() => { setRequirement(null); setTask(null); setInvestigationId(null); setAiResult(null); setAiError(null); setPanelSelection(null); setSelectedRank(null); setCandidateHistory(null); setMapSelection(null); setEvidenceFocusEvidence(null); setCompareRanks([]); setComposerOpen(true); setMessages((m) => [...m, { role: "assistant", text: "已新建调查，请输入新的投资需求。" }]); }}>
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
                <Badge tone={task.investigationId ? "blue" : "gray"}>{task.investigationId ? "已关联调查" : "历史兼容任务（V2.6）"}</Badge>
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
                        <Badge tone={t.status === "ok" ? "teal" : "red"}>{TOOL_STATUS_LABEL[t.status] ?? t.status}</Badge>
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
                <div>模型 {task.modelName ?? (task.mode === "strategy" && task.modelCalls > 0 ? "策略引擎已调用模型顾问" : "未启用")}</div>
                <div>模型调用 {task.modelCalls} 次</div>
                <div>工具调用 {task.toolCallCount} 次</div>
                <div>
                  {task.mode === "strategy" && task.modelCalls > 0
                    ? "Token 用量见下方策略轨迹"
                    : `Token 输入 ${task.inputTokens ?? "未提供"} / 输出 ${task.outputTokens ?? "未提供"}`}
                </div>
              </div>
              {task.error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">失败原因：{task.error}（未生成候选/报告）</div>}
            </CardContent>
          </Card>
        )}
          </div>
        </details>

        {task ? (
          <Card className="overflow-hidden">
            <CardContent className="p-0">
              <SpatialMapWorkbench
                task={task}
                ctx={spatialCtx}
                ctxLoading={spatialLoading}
                ctxError={spatialError}
                onRetryContext={() => void retrySpatial()}
                selectedRank={selectedRank}
                focusToken={mapFocusToken}
                onSelectRank={selectCandidate}
                selection={mapSelection}
                onSelectObject={handleMapSelection}
                evidenceFocus={evidenceFocusEvidence ? { evidence: evidenceFocusEvidence, token: evidenceFocusToken } : null}
                comparison={comparison}
                jsapiKey={jsapiKey}
                securityCode={securityCode}
                heightClass="h-[min(64vh,720px)] min-h-[500px]"
              />
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent className="flex h-60 flex-col items-center justify-center gap-2 text-xs text-ink-muted">
              {taskLoading ? <><Loader2 className="h-6 w-6 animate-spin text-brand-blue" />正在加载历史任务与空间证据…</> : <><MapPin className="h-6 w-6 text-brand-blue/60" />先确认调查目标或加载一个历史任务，地图会成为空间证据的主工作区。</>}
            </CardContent>
          </Card>
        )}

        {task && task.candidates.length > 0 && (
          <SpatialCandidateRail
            candidates={task.candidates}
            selectedRank={selectedRank}
            compareRanks={compareRanks}
            onSelect={selectCandidate}
            onToggleCompare={toggleCompare}
            onOpenCompare={openCompare}
            versionLabel={`V${task.revision > 0 ? task.revision : "—"} · 同一数据口径`}
          />
        )}

        {task && (
          <div className="rounded-card border border-surface-border bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-border px-2 py-1.5">
              <div className="flex flex-wrap items-center gap-1 text-[11px]">
                {([
                  { key: "timeline", label: "调查时间线", count: strategyDetail?.trace.length ?? 0, icon: ListTree },
                  { key: "strategy", label: "策略与决策", count: (strategyDetail?.adjustments.length ?? 0) + (strategyDetail?.hypotheses.length ?? 0), icon: GitCompareArrows },
                  { key: "evidence", label: "证据与工具", count: spatialCtx?.evidence.length ?? 0, icon: Layers3 },
                  { key: "compare", label: "候选对比", count: compareRanks.length, icon: Target },
                  { key: "loop", label: "策略闭环", count: null, icon: ShieldCheck },
                ] as const).map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => { setBottomTab(tab.key); setBottomOpen(true); }}
                      className={cn(
                        "flex items-center gap-1 rounded-md px-2 py-1",
                        bottomTab === tab.key ? "bg-brand-blue text-white" : "text-ink-muted hover:bg-slate-100",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" /> {tab.label}
                      {tab.count != null && <span className={cn("rounded px-1 text-[10px]", bottomTab === tab.key ? "bg-white/20" : "bg-slate-100")}>{tab.count}</span>}
                    </button>
                  );
                })}
              </div>
              <button type="button" onClick={() => setBottomOpen((v) => !v)} className="text-[10px] text-ink-muted hover:text-brand-blue">
                {bottomOpen ? "收起" : "展开"}
              </button>
            </div>
            {bottomOpen && (
              <div className="p-2">
                {bottomTab === "timeline" && <InvestigationTimeline taskId={task.id} taskStatus={task.status} onOpenEvent={handleTimelineEvent} />}
                {bottomTab === "strategy" && <StrategyPanels taskId={task.id} taskStatus={task.status} />}
                {bottomTab === "loop" && <StrategyLoopPanel taskId={task.id} taskStatus={task.status} />}
                {bottomTab === "evidence" && (
                  <SpatialEvidenceExplorer
                    ctx={spatialCtx}
                    strategy={strategyDetail}
                    onSelectEvidence={selectEvidence}
                    onSelectHypothesis={selectHypothesis}
                    onSelectAdjustment={selectAdjustment}
                  />
                )}
                {bottomTab === "compare" && (
                  <div className="space-y-2 p-1 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-ink-muted">
                        同一任务版本 V{task.revision > 0 ? task.revision : "—"} · 数据集 {spatialCtx?.dataset?.cityDatasetVersion ?? task.datasetVersion ?? "未记录"} · 算法 {spatialCtx?.meta.algorithmVersions.join(" / ") || "未记录"}
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => setCompareRanks([])} disabled={compareRanks.length === 0}>清空对比</Button>
                    </div>
                    {compareCandidates.length < 2 ? (
                      <p className="rounded-md border border-dashed border-slate-200 p-4 text-center text-ink-muted">在候选条中勾选 2–3 个候选区域后查看同口径对比。</p>
                    ) : (
                      <div className="overflow-auto">
                        <table className="w-full min-w-[540px] border-collapse text-left">
                          <thead>
                            <tr className="border-b border-slate-200 text-[10px] text-ink-muted">
                              <th className="p-1.5">指标</th>
                              {compareCandidates.map((c) => <th key={c.id} className="p-1.5 font-medium text-ink">#{c.rank} {c.name}</th>)}
                            </tr>
                          </thead>
                          <tbody>
                            {compareRows.map(([label, get]) => (
                              <tr key={label} className="border-b border-slate-100 align-top">
                                <td className="p-1.5 text-ink-muted">{label}</td>
                                {compareCandidates.map((c) => <td key={c.id} className="p-1.5 text-ink">{get(c)}</td>)}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <p className="text-[10px] text-ink-muted">仅比较同一任务版本、同一数据集与算法版本；机会评分不是投资收益率。若版本不同，不提供直接对比。</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 右：空间对象 / 证据 / 假设 / 调整详情 */}
      <aside className="min-w-0 space-y-3">
        <SpatialDetailPanel
          task={task}
          ctx={spatialCtx}
          ctxError={spatialError}
          strategy={strategyDetail}
          strategyLoading={strategyLoading}
          strategyError={strategyError}
          selection={panelSelection}
          onSelectCandidate={selectCandidate}
          onSelectEvidence={selectEvidence}
          onSelectHypothesis={selectHypothesis}
          onSelectAdjustment={selectAdjustment}
          onClearSelection={() => { setPanelSelection(null); setMapSelection(null); setEvidenceFocusEvidence(null); }}
          onLocateEvidence={focusEvidenceOnMap}
          onRetryContext={() => void retrySpatial()}
          onRefreshStrategy={() => void refreshStrategy()}
          className="max-h-[calc(100vh-110px)] min-h-[420px]"
        />

        {selectedCandidate && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">候选补充研判 #{selectedCandidate.rank}</CardTitle>
              <CardDescription className="text-[11px]">
                {selectedCandidate.candidateKey ?? "历史候选（无跨版本身份）"} · {selectedCandidate.lifecycle ?? "legacy"}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-[11px]">
              {selectedCandidate.candidateKey && (
                <Button size="sm" variant="outline" onClick={() => void loadCandidateHistory(selectedCandidate.candidateKey!)}>加载跨版本历史</Button>
              )}
              {candidateHistory?.candidateKey === selectedCandidate.candidateKey && (
                <div className="rounded-md bg-slate-50 p-2">
                  <div className="font-medium text-ink">跨版本轨迹</div>
                  {candidateHistory.history.map((h) => <div key={h.revision}>V{h.revision} · {h.lifecycle ?? "legacy"} · {h.score}（{h.grade}）</div>)}
                  {candidateHistory.changes.map((ch, i) => <div key={i} className="text-ink-muted">{ch.changeType}：{ch.summary}（{ch.cause}）</div>)}
                </div>
              )}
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
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void openReport()}><FileText className="h-3.5 w-3.5" /> 预览报告</Button>
                  <a className="inline-flex items-center gap-1 rounded-md border border-border-soft px-2 py-1 text-xs text-brand-blue" href={`/api/reports/${task.reportId}/export`} target="_blank" rel="noreferrer">
                    导出 HTML/PDF <ChevronRight className="h-3 w-3" />
                  </a>
                </div>
              )}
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
    </div>
  );
}
