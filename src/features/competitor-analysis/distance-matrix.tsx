"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";

export interface DistanceMatrixCandidate {
  id: string;
  name: string;
}

export interface DistanceMatrixRow {
  id: string;
  name: string;
  distances: number[];
}

const PAGE_SIZE = 10;

export function DistanceMatrix({
  competitorTotal,
  candidates,
  rows,
}: {
  competitorTotal: number;
  candidates: DistanceMatrixCandidate[];
  rows: DistanceMatrixRow[];
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const pageRows = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>候选 × 竞品距离矩阵（球面直线距离）</CardTitle>
            <CardDescription>
              同位置重复候选已合并展示；全城共 {competitorTotal} 个充电站；按名称排序展示前 {rows.length} 个样本与 {candidates.length} 个候选的距离（非全量）。
              默认折叠，展开后每页 {PAGE_SIZE} 个；全量空间关系请用下方「空间分析工作台」。
            </CardDescription>
          </div>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-surface-border px-2.5 text-[12px] text-ink-muted transition hover:border-primary/40 hover:text-primary-deep"
            aria-expanded={open}
          >
            {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            {open ? "折叠矩阵" : "展开矩阵"}
          </button>
        </div>
      </CardHeader>
      {open && (
        <CardContent className="space-y-3">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="min-w-[200px]">竞品站</th>
                  {candidates.map((c) => (
                    <th key={c.id}>{c.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    {row.distances.map((d, i) => (
                      <td key={candidates[i]?.id ?? i}>
                        <Badge tone={d <= 500 ? "red" : d <= 1000 ? "amber" : "teal"}>{d} m</Badge>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-border pt-2 text-[11px] text-ink-muted">
            <span>
              第 {current} / {totalPages} 页 · 共 {rows.length} 个竞品样本，每页 {PAGE_SIZE} 个
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, Math.min(totalPages, p) - 1))}
                disabled={current <= 1}
                className="h-7 rounded-lg border border-surface-border px-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={current >= totalPages}
                className="h-7 rounded-lg border border-surface-border px-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </div>
          <p className="text-xs text-ink-muted">红 ≤500m（直接竞争）· 黄 ≤1km · 绿 &gt;1km。距离阈值仅为演示口径。</p>
        </CardContent>
      )}
    </Card>
  );
}
