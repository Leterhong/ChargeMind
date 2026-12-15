"use client";

import { useMemo } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  ChevronRight,
  Database,
  FileSearch,
  FlaskConical,
  GitBranch,
  Layers,
  Loader2,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Target,
  Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AgentTaskDetailDto } from "@/lib/ai-agent/types";
import type {
  MapSelection,
  SpatialContextDto,
  SpatialEvidenceDto,
} from "@/lib/ai-agent/spatial-context";
import type { AdjustmentDto, HypothesisDto, StrategyDetailDto } from "@/services/strategy-read";

export type PanelSelection =
  | { type: "candidate"; rank: number }
  | { type: "evidence"; id: string }
  | { type: "hypothesis"; id: string }
  | { type: "adjustment"; id: string }
  | { type: "object"; object: MapSelection }
  | null;

const HYPOTHESIS_TONE: Record<string, "teal" | "red" | "amber" | "gray"> = {
  supported: "teal",
  rejected: "red",
  inconclusive: "amber",
  pending: "gray",
};

const HYPOTHESIS_TEXT: Record<string, string> = {
  supported: "成立",
  rejected: "否定",
  inconclusive: "证据不足",
  pending: "待验证",
};

const ATTRIBUTION_TEXT: Record<string, string> = {
  attributed: "已归属",
  not_used: "未使用",
  inconclusive: "证据不足",
  unattributable: "无法归属",
  pending: "待归属",
  legacy_unknown: "历史未知",
};

const ADJUSTMENT_TEXT: Record<string, string> = {
  approved: "服务端已批准",
  executed: "已执行",
  rejected: "服务端已拒绝",
  failed: "执行失败",
};

const TRIGGER_TEXT: Record<string, string> = {
  hypothesis_rejected: "假设被否定",
  data_insufficient: "数据不足",
  tool_failure: "工具失败",
  metric_threshold: "指标越界",
  model_suggestion: "模型建议",
};

function shortId(id: string | null | undefined): string {
  if (!id) return "—";
  return id.length > 12 ? `${id.slice(0, 10)}…` : id;
}

function fmtNumber(value: unknown, digits = 0): string {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return "暂无数据";
  return n.toLocaleString("zh-CN", { maximumFractionDigits: digits });
}

function fmtPct(value: unknown, digits = 1): string {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return "暂无数据";
  return `${(n * 100).toFixed(digits)}%`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function renderValue(value: unknown): string {
  if (value == null) return "未记录";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return fmtNumber(value, 2);
  if (typeof value === "string") return value.length > 160 ? `${value.slice(0, 160)}…` : value;
  if (Array.isArray(value)) {
    const strings = value.filter((x): x is string => typeof x === "string");
    if (strings.length === value.length) return strings.length > 0 ? strings.slice(0, 4).join("；") : "空";
    return `${value.length} 条记录`;
  }
  if (typeof value === "object") return `${Object.keys(value as object).length} 个字段`;
  return String(value);
}

function SummaryView({ value }: { value: unknown }) {
  const obj = asRecord(value);
  if (!obj) return <p className="text-xs leading-relaxed text-ink-muted">{renderValue(value)}</p>;
  const entries = Object.entries(obj).filter(([, v]) => v != null);
  if (entries.length === 0) return <p className="text-xs text-ink-muted">该证据没有结构化摘要。</p>;
  return (
    <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-[11px]">
      {entries.slice(0, 12).map(([k, v]) => (
        <div key={k} className="grid grid-cols-[108px_minmax(0,1fr)] gap-2 border-b border-slate-100 py-0.5 last:border-0">
          <dt className="truncate text-ink-muted">{k}</dt>
          <dd className="min-w-0 break-words text-ink">{renderValue(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

function planTitles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((x) => asRecord(x))
    .filter((x): x is Record<string, unknown> => Boolean(x))
    .map((x) => (typeof x.title === "string" ? x.title : typeof x.strategyId === "string" ? x.strategyId : ""))
    .filter(Boolean);
}

function EvidenceRow({
  evidence,
  onSelect,
  active,
}: {
  evidence: SpatialEvidenceDto;
  onSelect: (id: string) => void;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(evidence.id)}
      className={cn(
        "flex w-full items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors",
        active ? "border-brand-blue bg-blue-50/60" : "border-slate-100 bg-white hover:border-brand-blue/50 hover:bg-slate-50",
      )}
    >
      <span className="min-w-0">
        <span className="block truncate font-medium text-ink">{evidence.label}</span>
        <span className="mt-0.5 block text-[10px] text-ink-muted">
          {evidence.source} · {ATTRIBUTION_TEXT[evidence.attributionStatus] ?? evidence.attributionStatus}
          {evidence.spatial ? ` · ${evidence.spatial.type === "city" ? "城市级" : "可定位"}` : " · 无空间位置"}
        </span>
      </span>
      <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" />
    </button>
  );
}

function QualityBlock({ ctx }: { ctx: SpatialContextDto }) {
  const q = ctx.quality;
  const ds = ctx.dataset;
  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50/80 p-2 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1 font-medium text-ink"><Database className="h-3.5 w-3.5 text-brand-blue" /> 数据质量与版本</span>
        <Badge tone={q?.level === "high" ? "teal" : q?.level === "medium" ? "amber" : "gray"}>{q?.level ? `代表性 ${q.level}` : "质量未知"}</Badge>
      </div>
      <div className="grid grid-cols-2 gap-1.5 text-[10px]">
        <div><span className="text-ink-muted">任务数据版本</span><div className="text-ink">{ctx.meta.taskDatasetVersion ?? "未记录"}</div></div>
        <div><span className="text-ink-muted">城市数据集</span><div className="text-ink">{ds?.cityDatasetVersion ?? "未知"}{ds?.datasetStatus ? ` · ${ds.datasetStatus}` : ""}</div></div>
        <div><span className="text-ink-muted">算法版本</span><div className="text-ink">{ctx.meta.algorithmVersions.join(" / ") || "未记录"}</div></div>
        <div><span className="text-ink-muted">数据完整度</span><div className="text-ink">{ctx.meta.dataCompleteness != null ? fmtPct(ctx.meta.dataCompleteness) : "未知"}</div></div>
        <div><span className="text-ink-muted">数据采集时间</span><div className="text-ink">{ds?.lastCollectedAt ? new Date(ds.lastCollectedAt).toLocaleString("zh-CN") : "未记录"}</div></div>
        <div><span className="text-ink-muted">500m 格网占用</span><div className="text-ink">{q?.occupancy500m != null ? fmtPct(q.occupancy500m) : "暂无数据"}</div></div>
      </div>
      {q?.notes?.[0] && <p className="text-[10px] leading-relaxed text-amber-700">{q.notes[0]}</p>}
      {ctx.truncated && <p className="text-[10px] text-amber-700">POI 点位已截断显示（每类最多 800 个最近点），当前地图不是全量数据。</p>}
      {ds?.missingCategories != null && <p className="text-[10px] text-amber-700">缺失类别：{renderValue(ds.missingCategories)}</p>}
      <p className="border-t border-slate-200 pt-1 text-[10px] leading-relaxed text-ink-muted">
        数据质量分不是投资决策置信度；未知数据不会自动当作 0。机会评分不是投资收益率或盈利预测。
      </p>
    </div>
  );
}

function LinkedHypotheses({
  strategy,
  hypothesisIds,
  onSelect,
}: {
  strategy: StrategyDetailDto | null;
  hypothesisIds: string[];
  onSelect: (id: string) => void;
}) {
  const rows = useMemo(
    () => hypothesisIds.map((id) => strategy?.hypotheses.find((h) => h.id === id)).filter((h): h is HypothesisDto => Boolean(h)),
    [hypothesisIds, strategy],
  );
  if (rows.length === 0) return <p className="text-[11px] text-ink-muted">当前关联没有可展示的假设记录。</p>;
  return (
    <div className="space-y-1">
      {rows.map((h) => (
        <button key={h.id} type="button" onClick={() => onSelect(h.id)} className="w-full rounded-md border border-slate-100 bg-white p-2 text-left text-[11px] hover:border-brand-blue/50">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink">{h.code}</span>
            <Badge tone={HYPOTHESIS_TONE[h.status] ?? "gray"}>{HYPOTHESIS_TEXT[h.status] ?? h.status}</Badge>
          </div>
          <p className="mt-0.5 line-clamp-2 text-ink-muted">{h.statement}</p>
        </button>
      ))}
    </div>
  );
}

export function SpatialDetailPanel({
  task,
  ctx,
  ctxError,
  strategy,
  strategyLoading,
  strategyError,
  selection,
  onSelectCandidate,
  onSelectEvidence,
  onSelectHypothesis,
  onSelectAdjustment,
  onClearSelection,
  onLocateEvidence,
  onRetryContext,
  onRefreshStrategy,
  className,
}: {
  task: AgentTaskDetailDto | null;
  ctx: SpatialContextDto | null;
  ctxError: string | null;
  strategy: StrategyDetailDto | null;
  strategyLoading: boolean;
  strategyError: string | null;
  selection: PanelSelection;
  onSelectCandidate: (rank: number) => void;
  onSelectEvidence: (id: string) => void;
  onSelectHypothesis: (id: string) => void;
  onSelectAdjustment: (id: string) => void;
  onClearSelection: () => void;
  onLocateEvidence: (evidence: SpatialEvidenceDto) => void;
  onRetryContext: () => void;
  onRefreshStrategy: () => void;
  className?: string;
}) {
  const candidate = selection?.type === "candidate" ? ctx?.candidates.find((c) => c.rank === selection.rank) ?? null : null;
  const evidence = selection?.type === "evidence" ? ctx?.evidence.find((e) => e.id === selection.id) ?? null : null;
  const hypothesis = selection?.type === "hypothesis" ? strategy?.hypotheses.find((h) => h.id === selection.id) ?? null : null;
  const adjustment = selection?.type === "adjustment" ? strategy?.adjustments.find((a) => a.id === selection.id) ?? null : null;
  const mapObject = selection?.type === "object" ? selection.object : null;

  const candidateEvidence = useMemo(() => {
    if (!candidate || !ctx) return [];
    return ctx.evidence.filter((e) => e.candidateIds.includes(candidate.id) || candidate.evidenceIds.includes(e.id));
  }, [candidate, ctx]);

  const candidateHypothesisIds = useMemo(() => {
    const ids = new Set<string>();
    for (const e of candidateEvidence) for (const h of e.hypotheses) ids.add(h.hypothesisId);
    return [...ids];
  }, [candidateEvidence]);

  const candidateAdjustments = useMemo(() => {
    if (!strategy || candidateEvidence.length === 0) return [];
    const ids = new Set(candidateEvidence.map((e) => e.id));
    return strategy.adjustments.filter((a) => a.triggerEvidenceIds.some((id) => ids.has(id)));
  }, [strategy, candidateEvidence]);

  const hypothesisEvidence = useMemo(() => {
    if (!hypothesis || !ctx) return [];
    const ids = new Set([...hypothesis.supportingEvidenceIds, ...hypothesis.opposingEvidenceIds]);
    return ctx.evidence.filter((e) => ids.has(e.id) || e.hypotheses.some((r) => r.hypothesisId === hypothesis.id));
  }, [hypothesis, ctx]);

  const adjustmentEvidence = useMemo(() => {
    if (!adjustment || !ctx) return [];
    const ids = new Set(adjustment.triggerEvidenceIds);
    return ctx.evidence.filter((e) => ids.has(e.id) || e.adjustments.some((a) => a.adjustmentId === adjustment.id));
  }, [adjustment, ctx]);

  const mapObjectEvidence = useMemo(() => {
    if (!mapObject || !ctx) return [];
    if (mapObject.type === "candidate") {
      const c = ctx.candidates.find((x) => x.rank === mapObject.rank);
      if (!c) return [];
      return ctx.evidence.filter((e) => e.candidateIds.includes(c.id) || c.evidenceIds.includes(e.id));
    }
    if (mapObject.type === "opportunity" && ctx.analysis.opportunity?.resultId) {
      const resultId = ctx.analysis.opportunity.resultId;
      return ctx.evidence.filter((e) => e.sourceId === resultId);
    }
    if (mapObject.type === "blindspot" && ctx.analysis.blindspots?.resultId) {
      const resultId = ctx.analysis.blindspots.resultId;
      return ctx.evidence.filter((e) => e.sourceId === resultId);
    }
    return [];
  }, [mapObject, ctx]);

  const activeEvidenceId = evidence?.id ?? null;

  const header = (() => {
    if (candidate) return { icon: Target, title: `候选 #${candidate.rank} ${candidate.name}`, subtitle: candidate.districtName ?? "区县未记录", badge: `${candidate.grade} · 机会分 ${candidate.score}` };
    if (evidence) return { icon: FileSearch, title: evidence.label, subtitle: `证据 ${shortId(evidence.id)}`, badge: ATTRIBUTION_TEXT[evidence.attributionStatus] ?? evidence.attributionStatus };
    if (hypothesis) return { icon: FlaskConical, title: `${hypothesis.code} 假设`, subtitle: hypothesis.source === "model" ? "模型提出" : "规则提出", badge: HYPOTHESIS_TEXT[hypothesis.status] ?? hypothesis.status };
    if (adjustment) return { icon: GitBranch, title: "策略调整记录", subtitle: `第 ${adjustment.round} 轮 · ${adjustment.source === "model" ? "AI 建议" : adjustment.source === "rule" ? "规则触发" : "人工"}`, badge: ADJUSTMENT_TEXT[adjustment.status] ?? adjustment.status };
    if (mapObject) return { icon: Layers, title: mapObject.name, subtitle: mapObject.type === "charging" ? "充电站 POI" : mapObject.type === "demand" ? "需求 POI" : mapObject.type === "opportunity" ? "机会分析区域" : "空间盲区格网", badge: mapObject.type === "blindspot" ? mapObject.grade : "真实空间对象" };
    return { icon: MapPin, title: "空间智能工作台", subtitle: "点击地图对象、证据、假设或策略调整查看详情", badge: "证据驱动" };
  })();
  const HeaderIcon = header.icon;

  return (
    <aside className={cn("flex min-h-0 flex-col rounded-card border border-surface-border bg-white shadow-sm", className)}>
      <div className="flex items-start justify-between gap-2 border-b border-surface-border px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] text-ink-muted"><HeaderIcon className="h-3.5 w-3.5 text-brand-blue" /> 空间对象详情</div>
          <div className="mt-0.5 truncate text-sm font-semibold text-ink">{header.title}</div>
          <div className="truncate text-[10px] text-ink-muted">{header.subtitle}</div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Badge tone="blue">{header.badge}</Badge>
          {selection && (
            <button type="button" onClick={onClearSelection} className="flex items-center gap-0.5 text-[10px] text-ink-muted hover:text-brand-blue">
              <ArrowLeft className="h-3 w-3" /> 总览
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
        {!task && <p className="text-ink-muted">加载一个调查任务后，地图对象与证据会在这里联动。</p>}
        {task && !ctx && !ctxError && <div className="flex items-center gap-2 text-ink-muted"><Loader2 className="h-4 w-4 animate-spin" /> 加载当前任务空间上下文…</div>}
        {task && !ctx && ctxError && (
          <div className="rounded-md border border-red-200 bg-red-50 p-2 text-red-700">
            <div className="flex items-center gap-1.5 font-medium"><ShieldAlert className="h-3.5 w-3.5" /> 空间上下文加载失败</div>
            <p className="mt-1 text-[11px]">{ctxError}</p>
            <button type="button" className="mt-1 text-[11px] underline" onClick={onRetryContext}>重试数据</button>
          </div>
        )}

        {candidate && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-md bg-blue-50/60 p-2"><div className="text-[10px] text-ink-muted">机会分（非收益率）</div><div className="text-lg font-semibold text-primary-deep">{candidate.score}</div><div className="text-[10px] text-ink-muted">{candidate.grade} · {candidate.confidence}</div></div>
              <div className="rounded-md bg-slate-50 p-2"><div className="text-[10px] text-ink-muted">格网 / 最近站</div><div className="text-sm font-medium text-ink">{candidate.cellM}m</div><div className="text-[10px] text-ink-muted">最近 {fmtNumber(candidate.metrics.nearestFacilityM)}m</div></div>
            </div>
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-ink">真实空间指标</div>
              <dl className="grid grid-cols-2 gap-1.5 text-[11px]">
                <div className="rounded bg-slate-50 p-1.5"><dt className="text-[10px] text-ink-muted">需求代理</dt><dd className="font-medium">{renderValue(candidate.metrics.demandScore)}</dd></div>
                <div className="rounded bg-slate-50 p-1.5"><dt className="text-[10px] text-ink-muted">供给缺口</dt><dd className="font-medium">{renderValue(candidate.metrics.supplyGapScore)}</dd></div>
                <div className="rounded bg-slate-50 p-1.5"><dt className="text-[10px] text-ink-muted">竞争评分</dt><dd className="font-medium">{renderValue(candidate.metrics.competitionScore)}</dd></div>
                <div className="rounded bg-slate-50 p-1.5"><dt className="text-[10px] text-ink-muted">3km 竞争设施</dt><dd className="font-medium">{renderValue(candidate.metrics.facilityWithinRadius)}</dd></div>
                <div className="rounded bg-slate-50 p-1.5"><dt className="text-[10px] text-ink-muted">城市半径覆盖</dt><dd className="font-medium">{candidate.coverage?.cityRadiusCoverage1000m != null ? fmtPct(candidate.coverage.cityRadiusCoverage1000m) : "暂无数据"}</dd></div>
                <div className="rounded bg-slate-50 p-1.5"><dt className="text-[10px] text-ink-muted">数据完整度</dt><dd className="font-medium">{renderValue(candidate.metrics.completenessScore)}</dd></div>
              </dl>
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">优势（来自分析结果）</div>
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-ink-muted">{candidate.strengths.slice(0, 4).map((s) => <li key={s}>{s}</li>)}</ul>
              <div className="pt-1 text-[11px] font-medium text-ink">风险与限制</div>
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-amber-700">{candidate.risks.slice(0, 4).map((s) => <li key={s}>{s}</li>)}</ul>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between"><span className="text-[11px] font-medium text-ink">关联证据（{candidateEvidence.length}）</span><span className="text-[10px] text-ink-muted">点击可定位</span></div>
              {candidateEvidence.length === 0 ? <p className="text-[11px] text-ink-muted">当前候选尚未关联调查证据。</p> : candidateEvidence.map((e) => <EvidenceRow key={e.id} evidence={e} onSelect={onSelectEvidence} active={activeEvidenceId === e.id} />)}
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">关联假设（{candidateHypothesisIds.length}）</div>
              <LinkedHypotheses strategy={strategy} hypothesisIds={candidateHypothesisIds} onSelect={onSelectHypothesis} />
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">关联策略调整（{candidateAdjustments.length}）</div>
              {candidateAdjustments.length === 0 ? <p className="text-[11px] text-ink-muted">当前候选尚未关联策略调整记录。</p> : candidateAdjustments.map((a) => (
                <button key={a.id} type="button" onClick={() => onSelectAdjustment(a.id)} className="w-full rounded-md border border-slate-100 bg-white p-2 text-left text-[11px] hover:border-brand-blue/50">
                  <div className="flex items-center justify-between gap-2"><span className="font-medium text-ink">{TRIGGER_TEXT[a.trigger] ?? a.trigger}</span><Badge tone={a.status === "rejected" ? "red" : a.status === "executed" ? "teal" : "blue"}>{ADJUSTMENT_TEXT[a.status] ?? a.status}</Badge></div>
                  <p className="mt-0.5 line-clamp-2 text-ink-muted">{a.reason}</p>
                </button>
              ))}
            </div>
            {ctx && <QualityBlock ctx={ctx} />}
          </>
        )}

        {evidence && (
          <>
            <div className="flex flex-wrap gap-1">
              <Badge tone={evidence.attributionStatus === "attributed" ? "teal" : evidence.attributionStatus === "not_used" ? "gray" : "amber"}>{ATTRIBUTION_TEXT[evidence.attributionStatus] ?? evidence.attributionStatus}</Badge>
              <Badge tone="gray">{evidence.kind}</Badge>
              {evidence.spatial ? <Badge tone={evidence.spatial.type === "city" ? "amber" : "blue"}>{evidence.spatial.type === "city" ? "城市级 · 不定位" : "有真实空间关联"}</Badge> : <Badge tone="amber">无空间位置</Badge>}
            </div>
            <div className="space-y-1 rounded-md border border-slate-200 bg-slate-50/70 p-2 text-[11px]">
              <div className="grid grid-cols-2 gap-1.5">
                <div><div className="text-[10px] text-ink-muted">证据 ID</div><div className="break-all font-mono text-[10px] text-ink">{evidence.id}</div></div>
                <div><div className="text-[10px] text-ink-muted">来源类型</div><div className="text-ink">{evidence.source}</div></div>
                <div><div className="text-[10px] text-ink-muted">来源记录 ID</div><div className="break-all font-mono text-[10px] text-ink">{evidence.sourceId ?? "未记录"}</div></div>
                <div><div className="text-[10px] text-ink-muted">获取时间</div><div className="text-ink">{new Date(evidence.createdAt).toLocaleString("zh-CN")}</div></div>
                <div><div className="text-[10px] text-ink-muted">算法版本</div><div className="text-ink">{evidence.algorithmVersion ?? "未记录"}</div></div>
                <div><div className="text-[10px] text-ink-muted">数据版本</div><div className="text-ink">{evidence.datasetVersion ?? "未记录"}</div></div>
              </div>
              {evidence.attributionReason && <p className="text-[10px] text-amber-700">归属说明：{evidence.attributionReason}</p>}
            </div>
            {evidence.tool && (
              <div className="rounded-md border border-slate-200 p-2 text-[11px]">
                <div className="flex items-center gap-1 font-medium text-ink"><Wrench className="h-3.5 w-3.5 text-brand-blue" /> 工具调用</div>
                <div className="mt-1 flex flex-wrap items-center gap-1"><span className="font-mono text-[10px]">{evidence.tool.tool}</span><Badge tone={evidence.tool.status === "ok" ? "teal" : "red"}>{evidence.tool.status}</Badge><span className="text-[10px] text-ink-muted">{evidence.tool.durationMs}ms</span></div>
                <p className="mt-0.5 text-ink-muted">{evidence.tool.resultSummary}</p>
              </div>
            )}
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">证据摘要</div>
              <SummaryView value={evidence.summary} />
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">空间关联</div>
              {evidence.spatial ? (
                <div className="rounded-md border border-blue-100 bg-blue-50/50 p-2 text-[11px]">
                  <div className="font-medium text-primary-deep">{evidence.spatial.label}</div>
                  <p className="mt-0.5 text-ink-muted">{evidence.spatial.basis}</p>
                  {evidence.spatial.lng != null && evidence.spatial.lat != null && <div className="mt-1 text-[10px] text-ink-muted">坐标 {evidence.spatial.lng.toFixed(6)}, {evidence.spatial.lat.toFixed(6)}</div>}
                  <Button size="sm" variant="outline" className="mt-1 h-6 text-[10px]" onClick={() => onLocateEvidence(evidence)}>定位到地图</Button>
                </div>
              ) : (
                <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">该证据没有可用空间位置；不会根据标题或描述猜测坐标。</p>
              )}
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">关联假设（{evidence.hypotheses.length}）</div>
              <LinkedHypotheses strategy={strategy} hypothesisIds={evidence.hypotheses.map((h) => h.hypothesisId)} onSelect={onSelectHypothesis} />
              {evidence.hypotheses.length > 0 && <div className="space-y-0.5 text-[10px] text-ink-muted">{evidence.hypotheses.map((h) => <div key={h.hypothesisId}>{h.relationType}：{h.reason}</div>)}</div>}
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">关联策略调整（{evidence.adjustments.length}）</div>
              {evidence.adjustments.length === 0 ? <p className="text-[11px] text-ink-muted">没有策略调整直接引用该证据。</p> : evidence.adjustments.map((a) => (
                <button key={a.adjustmentId} type="button" onClick={() => onSelectAdjustment(a.adjustmentId)} className="w-full rounded-md border border-slate-100 bg-white p-2 text-left text-[11px] hover:border-brand-blue/50">
                  <div className="flex items-center justify-between gap-2"><span>{TRIGGER_TEXT[strategy?.adjustments.find((x) => x.id === a.adjustmentId)?.trigger ?? ""] ?? "策略调整"}</span><Badge tone={a.status === "rejected" ? "red" : a.status === "executed" ? "teal" : "blue"}>{ADJUSTMENT_TEXT[a.status] ?? a.status}</Badge></div>
                  <p className="mt-0.5 line-clamp-2 text-ink-muted">{a.reason}</p>
                </button>
              ))}
            </div>
            {ctx && <QualityBlock ctx={ctx} />}
          </>
        )}

        {hypothesis && (
          <>
            <div className="flex flex-wrap gap-1">
              <Badge tone={HYPOTHESIS_TONE[hypothesis.status] ?? "gray"}>{HYPOTHESIS_TEXT[hypothesis.status] ?? hypothesis.status}</Badge>
              <Badge tone="gray">置信度 {hypothesis.confidence}</Badge>
              <Badge tone={hypothesis.source === "model" ? "blue" : "gray"}>{hypothesis.source === "model" ? "模型提出" : "规则提出"}</Badge>
            </div>
            <p className="rounded-md bg-slate-50 p-2 text-[12px] leading-relaxed text-ink">{hypothesis.statement}</p>
            {hypothesis.rationale && <p className="text-[11px] text-ink-muted">提出理由：{hypothesis.rationale}</p>}
            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <div className="rounded bg-slate-50 p-1.5"><div className="text-[10px] text-ink-muted">验证标准</div><div>{hypothesis.verificationCriteria.join("；") || "未记录"}</div></div>
              <div className="rounded bg-slate-50 p-1.5"><div className="text-[10px] text-ink-muted">工具</div><div>{hypothesis.toolsExecuted.join("、") || hypothesis.toolsPlanned.join("、") || "未记录"}</div></div>
            </div>
            {hypothesis.conclusion && <div className="rounded-md border border-slate-200 p-2 text-[11px]"><span className="font-medium text-ink">验证结论：</span>{hypothesis.conclusion}</div>}
            {hypothesis.unresolved.length > 0 && <div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">未解决：{hypothesis.unresolved.join("；")}</div>}
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">关联证据（{hypothesisEvidence.length}）</div>
              {hypothesisEvidence.length === 0 ? <p className="text-[11px] text-ink-muted">该假设没有可展示的关联证据。</p> : hypothesisEvidence.map((e) => <EvidenceRow key={e.id} evidence={e} onSelect={onSelectEvidence} active={activeEvidenceId === e.id} />)}
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">证据关系</div>
              {hypothesis.supportingEvidenceIds.length + hypothesis.opposingEvidenceIds.length === 0 ? <p className="text-[11px] text-ink-muted">未记录支持/反对证据。</p> : (
                <>
                  {hypothesis.supportingEvidenceIds.map((id) => <div key={`s:${id}`} className="text-[10px] text-emerald-700">支持：{shortId(id)}</div>)}
                  {hypothesis.opposingEvidenceIds.map((id) => <div key={`o:${id}`} className="text-[10px] text-red-700">反对：{shortId(id)}</div>)}
                </>
              )}
            </div>
            {ctx && <QualityBlock ctx={ctx} />}
          </>
        )}

        {adjustment && (
          <>
            <div className="flex flex-wrap gap-1">
              <Badge tone={adjustment.source === "model" ? "blue" : "gray"}>{adjustment.source === "model" ? "AI 建议" : adjustment.source === "rule" ? "规则触发" : "人工"}</Badge>
              <Badge tone={adjustment.status === "rejected" ? "red" : adjustment.status === "executed" ? "teal" : "blue"}>{ADJUSTMENT_TEXT[adjustment.status] ?? adjustment.status}</Badge>
              <Badge tone="gray">第 {adjustment.round} 轮</Badge>
            </div>
            <div className="rounded-md bg-slate-50 p-2 text-[11px]"><span className="font-medium text-ink">触发原因：</span>{TRIGGER_TEXT[adjustment.trigger] ?? adjustment.trigger}</div>
            <p className="text-[12px] leading-relaxed text-ink">{adjustment.reason}</p>
            <div className="space-y-1 rounded-md border border-slate-200 p-2 text-[11px]">
              <div className="font-medium text-ink">调查方向变化</div>
              <div><span className="text-ink-muted">原方向：</span>{planTitles(adjustment.beforePlan).slice(0, 4).join("；") || "未记录"}</div>
              <div className="pt-1"><span className="text-ink-muted">调整后：</span>{planTitles(adjustment.afterPlan).slice(0, 4).join("；") || "未记录"}</div>
            </div>
            <div className="space-y-1 rounded-md border border-slate-200 p-2 text-[11px]">
              <div className="font-medium text-ink">服务端校验与执行</div>
              <div>校验：{renderValue(adjustment.validationResult)}</div>
              <div>执行：{adjustment.status === "executed" ? renderValue(adjustment.executionResult) : adjustment.status === "rejected" ? "服务端拒绝，未执行" : "尚未记录执行结果"}</div>
              {adjustment.eventType === "tool_invocation" && <p className="text-[10px] text-ink-muted">这是工具调用记录，不是策略方向调整。</p>}
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">触发证据（{adjustmentEvidence.length}）</div>
              {adjustmentEvidence.length === 0 ? <p className="text-[11px] text-ink-muted">没有可展示的触发证据。</p> : adjustmentEvidence.map((e) => <EvidenceRow key={e.id} evidence={e} onSelect={onSelectEvidence} active={activeEvidenceId === e.id} />)}
            </div>
            {ctx && <QualityBlock ctx={ctx} />}
          </>
        )}

        {mapObject && (
          <>
            <div className="flex flex-wrap gap-1">
              <Badge tone="blue">{header.badge}</Badge>
              {"lng" in mapObject && <Badge tone="gray">{mapObject.lng.toFixed(5)}, {mapObject.lat.toFixed(5)}</Badge>}
            </div>
            {mapObject.type === "charging" && <p className="rounded-md bg-amber-50 p-2 text-[11px] text-amber-800">类别：{mapObject.category} · 来源：{mapObject.source}。POI 记录不代表枪数、功率或可用率。</p>}
            {mapObject.type === "demand" && <p className="rounded-md bg-amber-50 p-2 text-[11px] text-amber-800">类别：{mapObject.category} · 来源：{mapObject.source}。需求 POI 是空间代理，不代表真实充电需求。</p>}
            {mapObject.type === "opportunity" && <p className="rounded-md bg-blue-50/60 p-2 text-[11px] text-primary-deep">机会分 {mapObject.score} · {mapObject.grade} · 置信度 {mapObject.confidence}。机会评分不是投资收益率。</p>}
            {mapObject.type === "blindspot" && <div className="rounded-md bg-slate-50 p-2 text-[11px]"><div className="font-medium text-ink">盲区等级 {mapObject.grade}</div>{mapObject.reasons.map((r) => <div key={r} className="mt-0.5 text-ink-muted">{r}</div>)}</div>}
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">关联证据（{mapObjectEvidence.length}）</div>
              {mapObjectEvidence.length === 0 ? <p className="rounded-md border border-dashed border-slate-200 p-2 text-[11px] text-ink-muted">当前空间对象尚未关联调查证据。</p> : mapObjectEvidence.map((e) => <EvidenceRow key={e.id} evidence={e} onSelect={onSelectEvidence} active={activeEvidenceId === e.id} />)}
            </div>
            <p className="text-[10px] leading-relaxed text-ink-muted">只展示数据库真实存在的关联；不会因为坐标接近自动建立证据关系。</p>
            {ctx && <QualityBlock ctx={ctx} />}
          </>
        )}

        {!selection && task && (
          <>
            <div className="rounded-md border border-blue-100 bg-blue-50/50 p-2 text-[11px] text-primary-deep">
              <div className="font-medium">当前任务 {shortId(task.id)} · V{task.revision}</div>
              <p className="mt-0.5 text-ink-muted">{task.requirement?.cityName ?? task.cityAdcode} · {task.status} · 调查进度 {task.progress}%</p>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-ink-muted">候选区域</div><div className="text-lg font-semibold text-ink">{ctx?.candidates.length ?? task.candidates.length}</div></div>
              <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-ink-muted">真实证据</div><div className="text-lg font-semibold text-ink">{ctx?.evidence.length ?? task.evidence.length}</div></div>
              <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-ink-muted">假设</div><div className="text-lg font-semibold text-ink">{strategy?.hypotheses.length ?? "—"}</div></div>
              <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-ink-muted">策略调整</div><div className="text-lg font-semibold text-ink">{strategy?.adjustments.length ?? "—"}</div></div>
            </div>
            {strategy?.decision && (
              <div className="rounded-md border border-slate-200 p-2 text-[11px]">
                <div className="flex items-center gap-1 font-medium text-ink"><BadgeCheck className="h-3.5 w-3.5 text-brand-teal" /> 最终决策</div>
                <div className="mt-1"><Badge tone="blue">{strategy.decision.decisionType}</Badge> <span className="text-ink-muted">置信度 {strategy.decision.confidence ?? "未记录"}</span></div>
                <p className="mt-1 text-ink-muted">{strategy.decision.rationale}</p>
              </div>
            )}
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-ink">快速查看</div>
              <div className="flex flex-wrap gap-1">
                {ctx?.candidates.map((c) => <button key={c.id} type="button" onClick={() => onSelectCandidate(c.rank)} className="rounded-full border border-slate-200 px-2 py-0.5 text-[10px] text-ink-muted hover:border-brand-blue hover:text-brand-blue">#{c.rank} {c.name}</button>)}
              </div>
            </div>
            {ctx && <QualityBlock ctx={ctx} />}
            <div className="rounded-md bg-slate-50 p-2 text-[10px] leading-relaxed text-ink-muted">
              点击地图上的候选、机会区域、盲区或 POI 查看对象详情；点击证据可验证它来自哪里、支持或反对什么假设、是否触发策略调整。
            </div>
          </>
        )}

        {strategyError && <div className="flex items-start gap-1 rounded-md border border-amber-200 bg-amber-50 p-2 text-[10px] text-amber-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> 策略快照读取失败：{strategyError}</div>}
        {strategyLoading && <div className="flex items-center gap-1 text-[10px] text-ink-muted"><Loader2 className="h-3 w-3 animate-spin" /> 刷新策略快照…</div>}
      </div>

      <div className="flex items-center justify-between border-t border-surface-border px-3 py-1.5 text-[10px] text-ink-muted">
        <span className="flex items-center gap-1"><ShieldAlert className="h-3 w-3" /> 不猜测坐标/关联</span>
        <button type="button" onClick={onRefreshStrategy} className="flex items-center gap-0.5 hover:text-brand-blue"><RefreshCw className="h-3 w-3" /> 刷新策略</button>
      </div>
    </aside>
  );
}
