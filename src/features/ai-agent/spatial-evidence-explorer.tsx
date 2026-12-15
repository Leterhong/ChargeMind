"use client";

import { useMemo, useState } from "react";
import { ChevronRight, FileSearch, Filter } from "lucide-react";
import { Badge } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import type { SpatialContextDto } from "@/lib/ai-agent/spatial-context";
import type { StrategyDetailDto } from "@/services/strategy-read";

const ATTRIBUTION_TEXT: Record<string, string> = {
  attributed: "已归属",
  not_used: "未使用",
  inconclusive: "证据不足",
  unattributable: "无法归属",
  pending: "待归属",
  legacy_unknown: "历史未知",
};

const FILTERS = [
  { key: "all", label: "全部" },
  { key: "spatial", label: "有空间关联" },
  { key: "candidate", label: "候选相关" },
  { key: "quality", label: "数据质量" },
  { key: "unlinked", label: "无坐标/未关联" },
] as const;

type FilterKey = (typeof FILTERS)[number]["key"];

export function SpatialEvidenceExplorer({
  ctx,
  strategy,
  onSelectEvidence,
  onSelectHypothesis,
  onSelectAdjustment,
}: {
  ctx: SpatialContextDto | null;
  strategy: StrategyDetailDto | null;
  onSelectEvidence: (id: string) => void;
  onSelectHypothesis: (id: string) => void;
  onSelectAdjustment: (id: string) => void;
}) {
  const [filter, setFilter] = useState<FilterKey>("all");
  const evidence = useMemo(() => {
    if (!ctx) return [];
    return ctx.evidence.filter((e) => {
      if (filter === "spatial") return Boolean(e.spatial && e.spatial.type !== "city");
      if (filter === "candidate") return e.candidateIds.length > 0 || e.kind === "candidates" || e.kind === "candidate_risks";
      if (filter === "quality") return e.kind === "data_quality" || e.kind === "dataset";
      if (filter === "unlinked") return !e.spatial || e.spatial.type === "city";
      return true;
    });
  }, [ctx, filter]);

  if (!ctx) return <p className="p-3 text-xs text-ink-muted">空间证据加载中…</p>;

  return (
    <div className="space-y-2 p-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          <span className="flex items-center gap-1 font-medium text-ink"><FileSearch className="h-3.5 w-3.5 text-brand-blue" /> 证据总览</span>
          <Badge tone="teal">{ctx.evidence.length} 条真实证据</Badge>
          <Badge tone="blue">{ctx.evidence.filter((e) => e.spatial && e.spatial.type !== "city").length} 条可定位</Badge>
          <Badge tone="gray">{ctx.evidence.filter((e) => !e.spatial || e.spatial.type === "city").length} 条无单点/城市级</Badge>
        </div>
        <div className="flex flex-wrap gap-1">
          <Filter className="mt-0.5 h-3 w-3 text-ink-muted" />
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={cn("rounded px-1.5 py-0.5 text-[10px]", filter === f.key ? "bg-brand-blue text-white" : "bg-slate-100 text-ink-muted hover:bg-slate-200")}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>
      <div className="max-h-[330px] space-y-1 overflow-auto pr-1">
        {evidence.length === 0 && <p className="rounded-md border border-dashed border-slate-200 p-3 text-xs text-ink-muted">当前筛选下没有证据记录。</p>}
        {evidence.map((e) => {
          const hypotheses = strategy?.hypotheses.filter((h) => e.hypotheses.some((r) => r.hypothesisId === h.id)) ?? [];
          const adjustments = strategy?.adjustments.filter((a) => e.adjustments.some((x) => x.adjustmentId === a.id)) ?? [];
          return (
            <div key={e.id} className="rounded-md border border-slate-100 bg-white p-2 text-[11px]">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <button type="button" onClick={() => onSelectEvidence(e.id)} className="min-w-0 flex-1 text-left">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="font-medium text-ink">{e.label}</span>
                    <Badge tone={e.attributionStatus === "attributed" ? "teal" : e.attributionStatus === "not_used" ? "gray" : "amber"}>{ATTRIBUTION_TEXT[e.attributionStatus] ?? e.attributionStatus}</Badge>
                    <Badge tone={e.spatial && e.spatial.type !== "city" ? "blue" : "gray"}>{e.spatial ? (e.spatial.type === "city" ? "城市级" : "可定位") : "无坐标"}</Badge>
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-ink-muted">
                    {e.source} · {e.sourceId ? `${e.sourceId.slice(0, 10)}…` : "无来源 ID"} · {e.algorithmVersion ?? "算法版本未记录"}
                  </div>
                  {e.spatial && <div className="mt-0.5 line-clamp-1 text-[10px] text-ink-muted">空间：{e.spatial.label}</div>}
                </button>
                <button type="button" onClick={() => onSelectEvidence(e.id)} className="mt-1 text-ink-muted hover:text-brand-blue" title="查看详情并定位">
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
              {(hypotheses.length > 0 || adjustments.length > 0) && (
                <div className="mt-1 flex flex-wrap gap-1 border-t border-slate-100 pt-1">
                  {hypotheses.map((h) => (
                    <button key={h.id} type="button" onClick={() => onSelectHypothesis(h.id)} className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-800 hover:bg-amber-100">{h.code} · {h.status}</button>
                  ))}
                  {adjustments.map((a) => (
                    <button key={a.id} type="button" onClick={() => onSelectAdjustment(a.id)} className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-800 hover:bg-blue-100">调整 · {a.status}</button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[10px] text-ink-muted">点击证据会定位真实空间关联并打开右侧详情；城市级/无坐标证据不会伪造地图位置。</p>
    </div>
  );
}
