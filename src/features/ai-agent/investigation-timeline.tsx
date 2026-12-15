"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CircleDashed, FileSearch, FlaskConical, Gavel, GitBranch, Loader2, RefreshCw, ShieldAlert, Target, Wrench } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { StrategyDetailDto, StrategyTraceEventDto } from "@/services/strategy-read";

/**
 * 统一调查时间线：只渲染服务端真实记录（需求 / 计划 / 任务 / 工具 / 证据 / 假设 / 调整 / 质疑 / 决策）。
 * 前端不构造任何事件；没有记录就不显示。
 */

const KIND_META: Record<StrategyTraceEventDto["kind"], { label: string; icon: typeof Target; tone: string }> = {
  requirement: { label: "需求", icon: Target, tone: "bg-slate-400" },
  plan: { label: "计划", icon: GitBranch, tone: "bg-primary" },
  task: { label: "任务", icon: GitBranch, tone: "bg-primary/70" },
  tool: { label: "工具", icon: Wrench, tone: "bg-accent" },
  evidence: { label: "证据", icon: FileSearch, tone: "bg-emerald-500" },
  hypothesis: { label: "假设", icon: FlaskConical, tone: "bg-amber-500" },
  adjustment: { label: "调整", icon: GitBranch, tone: "bg-blue-500" },
  challenge: { label: "质疑", icon: ShieldAlert, tone: "bg-amber-600" },
  decision: { label: "决策", icon: Gavel, tone: "bg-slate-800" },
};

const FILTERS = [
  { key: "all", label: "全部" },
  { key: "plan", label: "计划 / 任务" },
  { key: "tool", label: "工具 / 证据" },
  { key: "hypothesis", label: "假设" },
  { key: "adjustment", label: "策略调整" },
  { key: "decision", label: "质疑 / 决策" },
] as const;

type FilterKey = (typeof FILTERS)[number]["key"];

const STATUS_TEXT: Record<string, string> = {
  completed: "已完成",
  running: "执行中",
  pending: "待执行",
  failed: "失败",
  blocked: "受阻",
  skipped: "跳过",
  ok: "成功",
  error: "错误",
  attributed: "已归属",
  not_used: "未使用",
  inconclusive: "证据不足",
  unattributable: "无法归属",
  supported: "成立",
  rejected: "拒绝",
  approved: "已批准",
  executed: "已执行",
  recommended: "推荐",
  conditional: "有条件推荐",
  further_investigation: "需补充调查",
  not_recommended: "不推荐",
  insufficient_data: "数据不足",
  confirmed: "已确认",
  reviewed: "已复核",
  high_severity: "高风险",
  legacy_unknown: "历史未知",
};

function statusTone(status: string | null): "teal" | "red" | "amber" | "blue" | "gray" {  if (!status) return "gray";
  if (["completed", "ok", "attributed", "supported", "approved", "executed", "recommended", "confirmed"].includes(status)) return "teal";
  if (["failed", "error", "rejected", "not_recommended"].includes(status)) return "red";
  if (["running", "pending", "inconclusive", "blocked", "skipped", "further_investigation"].includes(status)) return "amber";
  if (["decision", "reviewed", "high_severity"].includes(status)) return "blue";
  return "gray";
}

function statusText(kind: StrategyTraceEventDto["kind"], status: string): string {
  if (kind === "hypothesis") {
    if (status === "pending") return "待验证";
    if (status === "rejected") return "否定";
    if (status === "supported") return "成立";
    if (status === "inconclusive") return "证据不足";
  }
  if (kind === "adjustment" && status === "rejected") return "已拒绝";
  if (kind === "tool" && status === "ok") return "成功";
  return STATUS_TEXT[status] ?? status;
}

function matches(filter: FilterKey, kind: StrategyTraceEventDto["kind"]): boolean {
  if (filter === "all") return true;
  if (filter === "plan") return kind === "plan" || kind === "task" || kind === "requirement";
  if (filter === "tool") return kind === "tool" || kind === "evidence";
  if (filter === "hypothesis") return kind === "hypothesis";
  if (filter === "adjustment") return kind === "adjustment";
  return kind === "challenge" || kind === "decision";
}

function shortId(id: string | null): string {
  if (!id) return "—";
  return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}

export function InvestigationTimeline({
  taskId,
  taskStatus,
  onOpenEvent,
}: {
  taskId: string;
  taskStatus: string;
  onOpenEvent?: (event: StrategyTraceEventDto) => void;
}) {
  const [detail, setDetail] = useState<StrategyDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [filter, setFilter] = useState<FilterKey>("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get<StrategyDetailDto>(`/api/agent/tasks/${taskId}/strategy`);
      setDetail(data);
      setMissing(false);
      setError(null);
    } catch (e) {
      if (e instanceof ApiClientError && e.code === "NOT_FOUND") {
        setDetail(null);
        setMissing(true);
        setError(null);
      } else {
        setError(e instanceof Error ? e.message : "调查时间线读取失败");
      }
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!["queued", "running"].includes(taskStatus)) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load, taskStatus]);

  const evidenceById = useMemo(() => {
    const map = new Map<string, { label: string; source: string }>();
    for (const e of detail?.evidence ?? []) map.set(e.id, { label: e.label, source: e.source });
    return map;
  }, [detail]);

  const events = useMemo(() => (detail?.trace ?? []).filter((ev) => matches(filter, ev.kind)), [detail, filter]);

  if (missing) {
    return (
      <Card className="border-dashed">
        <CardContent className="flex items-center gap-2 py-4 text-xs text-ink-muted">
          <CircleDashed className="h-4 w-4" />
          调查时间线尚未生成：任务开始执行后，服务端会写入计划、工具、证据与决策记录。
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <GitBranch className="h-4 w-4 text-primary" /> 调查时间线
              <Badge tone="teal">真实记录</Badge>
              <span className="text-[11px] font-normal text-ink-muted">{detail?.trace.length ?? 0} 条事件</span>
            </CardTitle>
            <div className="mt-1 text-[11px] text-ink-muted">
              需求 → 计划 → 假设 → 工具 → 证据 → 调整 → 质疑 → 决策；AI 建议与已执行动作分开展示。
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={cn(
                "rounded-md px-2 py-0.5 text-[11px] transition-colors",
                filter === f.key ? "bg-primary-soft font-medium text-primary-deep" : "text-ink-muted hover:bg-surface-muted",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800">
            <AlertTriangle className="h-3.5 w-3.5" /> {error}
          </div>
        )}

        <ol className="relative max-h-[460px] space-y-1 overflow-auto pr-1">
          <span className="absolute bottom-2 left-[7px] top-2 w-px bg-slate-200" aria-hidden />
          {events.map((ev) => {
            const meta = KIND_META[ev.kind];
            const Icon = meta.icon;
            const evidenceChips = ev.evidenceIds.slice(0, 3).map((id) => evidenceById.get(id)?.label ?? `证据 ${shortId(id)}`);
            return (
              <li key={ev.id} className="relative flex gap-2 pl-0 text-xs">
                <span className={cn("relative z-10 mt-1.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full text-white", meta.tone)}>
                  <Icon className="h-2.5 w-2.5" />
                </span>
                <button
                  type="button"
                  onClick={() => onOpenEvent?.(ev)}
                  disabled={!onOpenEvent}
                  className={cn("min-w-0 flex-1 rounded-md border border-transparent px-1.5 py-1 text-left hover:border-surface-border hover:bg-surface-muted/50", !onOpenEvent && "cursor-default")}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] tabular-nums text-ink-muted">{new Date(ev.at).toLocaleTimeString("zh-CN")}</span>
                    <span className="rounded bg-surface-muted px-1 text-[9px] text-ink-muted">{meta.label}</span>
                    <span className="font-medium text-ink">{ev.title}</span>
                    {ev.status && <Badge tone={statusTone(ev.status)}>{statusText(ev.kind, ev.status)}</Badge>}
                  </div>
                  <div className="mt-0.5 line-clamp-3 text-[11px] text-ink-muted">{ev.detail}</div>
                  {(ev.refId || evidenceChips.length > 0) && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[9px] text-ink-muted">
                      {ev.refId && <span className="rounded bg-slate-100 px-1 font-mono">{ev.refType} {shortId(ev.refId)}</span>}
                      {evidenceChips.map((label, i) => (
                        <span key={`${ev.id}-ev-${i}`} className="rounded bg-emerald-50 px-1 text-emerald-700">{label}</span>
                      ))}
                    </div>
                  )}
                </button>
              </li>
            );
          })}
          {events.length === 0 && <li className="pl-5 text-xs text-ink-muted">当前筛选下没有真实记录。</li>}
        </ol>

        <div className="rounded-md bg-surface-muted px-2 py-1.5 text-[10px] text-ink-muted">
          “AI 建议”只代表模型提出；“已批准 / 已执行”以服务端 StrategyAdjustment 与 AgentToolCall 记录为准。未产生的阶段不会显示。
        </div>
      </CardContent>
    </Card>
  );
}
