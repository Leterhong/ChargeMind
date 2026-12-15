"use client";

import { CheckSquare, GitCompareArrows, Square } from "lucide-react";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AgentTaskDetailDto } from "@/lib/ai-agent/types";

type Candidate = AgentTaskDetailDto["candidates"][number];

export function SpatialCandidateRail({
  candidates,
  selectedRank,
  compareRanks,
  onSelect,
  onToggleCompare,
  onOpenCompare,
  versionLabel,
}: {
  candidates: Candidate[];
  selectedRank: number | null;
  compareRanks: number[];
  onSelect: (rank: number) => void;
  onToggleCompare: (rank: number) => void;
  onOpenCompare: () => void;
  versionLabel: string;
}) {
  if (candidates.length === 0) return null;
  return (
    <div className="rounded-card border border-surface-border bg-white p-2 shadow-sm">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 text-[11px]">
          <span className="font-medium text-ink">候选区域</span>
          <span className="text-ink-muted">{versionLabel} · 点击定位，勾选 2–3 个可同口径对比</span>
        </div>
        <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={onOpenCompare} disabled={compareRanks.length < 2}>
          <GitCompareArrows className="h-3 w-3" /> 对比已选 {compareRanks.length > 0 ? `(${compareRanks.length})` : ""}
        </Button>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {candidates.map((c) => {
          const active = c.rank === selectedRank;
          const checked = compareRanks.includes(c.rank);
          return (
            <div
              key={c.id}
              className={cn(
                "relative min-w-[180px] max-w-[220px] shrink-0 rounded-md border p-2 text-left text-[11px] transition-colors",
                active ? "border-brand-blue bg-blue-50/50" : "border-slate-100 bg-white hover:border-brand-blue/50",
              )}
            >
              <button
                type="button"
                onClick={() => onToggleCompare(c.rank)}
                className="absolute right-1.5 top-1.5 rounded p-0.5 text-ink-muted hover:text-brand-blue"
                title={checked ? "取消对比" : "加入对比"}
              >
                {checked ? <CheckSquare className="h-3.5 w-3.5 text-brand-blue" /> : <Square className="h-3.5 w-3.5" />}
              </button>
              <button type="button" onClick={() => onSelect(c.rank)} className="block w-full pr-5 text-left">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-medium text-ink">#{c.rank} {c.name}</span>
                  <Badge tone={c.grade === "A" ? "teal" : c.grade === "B" ? "blue" : "gray"}>{c.grade}</Badge>
                </div>
                <div className="mt-1 text-[10px] text-ink-muted">
                  机会分 {c.score} · {c.districtName ?? "区县未知"} · 格网 {c.cellM}m
                </div>
                <div className="mt-0.5 text-[10px] text-ink-muted">
                  需求 {String(c.metrics.demandScore ?? "—")} · 缺口 {String(c.metrics.supplyGapScore ?? "—")} · 竞争 {String(c.metrics.competitionScore ?? "—")}
                </div>
                <div className="mt-0.5 line-clamp-1 text-[10px] text-amber-700">风险：{c.risks[0] ?? "—"}</div>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
