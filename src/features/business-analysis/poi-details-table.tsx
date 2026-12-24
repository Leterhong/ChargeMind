"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Search } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { CATEGORY_LABELS } from "@/features/business-analysis/category-chart";

export interface PoiDetailRow {
  id: string;
  name: string;
  category: string;
  adcode: string | null;
  address?: string | null;
  source: string;
}

const PAGE_SIZE = 20;

export function PoiDetailsTable({ pois }: { pois: PoiDetailRow[] }) {
  const [open, setOpen] = useState(true);
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("all");
  const [source, setSource] = useState("all");
  const [page, setPage] = useState(1);

  const categories = useMemo(() => [...new Set(pois.map((p) => p.category))].sort(), [pois]);
  const sources = useMemo(() => [...new Set(pois.map((p) => p.source))].sort(), [pois]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return pois.filter((p) => {
      if (category !== "all" && p.category !== category) return false;
      if (source !== "all" && p.source !== source) return false;
      if (kw && !p.name.toLowerCase().includes(kw) && !(p.adcode ?? "").includes(kw) && !(p.address ?? "").toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [pois, q, category, source]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const rows = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  function updateFilter(fn: () => void) {
    fn();
    setPage(1);
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>POI 明细（{pois.length.toLocaleString()} 条）</CardTitle>
            <CardDescription>
              全部来自真实调用结果；坐标 GCJ02，地址由高德逆地理编码补全。支持按名称、类别、来源、地址筛选；默认展开，每页 20 条，使用上一页 / 下一页翻页。
            </CardDescription>
          </div>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-surface-border px-2.5 text-[12px] text-ink-muted transition hover:border-primary/40 hover:text-primary-deep"
            aria-expanded={open}
          >
            {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            {open ? "折叠明细" : "展开明细"}
          </button>
        </div>
      </CardHeader>
      {open && (
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-[200px] flex-1 flex-col gap-0.5 text-[10.5px] text-ink-muted">
              搜索名称 / 行政区
              <span className="relative">
                <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-ink-muted" />
                <input
                  value={q}
                  onChange={(e) => updateFilter(() => setQ(e.target.value))}
                   placeholder="输入 POI 名称、地址或 6 位行政区代码"
                  className="h-8 w-full rounded-lg border border-surface-border bg-white pl-7 pr-2 text-[12px] text-ink outline-none focus:border-primary"
                />
              </span>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-ink-muted">
              类别
              <select
                value={category}
                onChange={(e) => updateFilter(() => setCategory(e.target.value))}
                className="h-8 rounded-lg border border-surface-border bg-white px-2 text-[12px] text-ink"
              >
                <option value="all">全部类别</option>
                {categories.map((c) => (
                  <option key={c} value={c}>{CATEGORY_LABELS[c] ?? "其他"}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-ink-muted">
              来源
              <select
                value={source}
                onChange={(e) => updateFilter(() => setSource(e.target.value))}
                className="h-8 rounded-lg border border-surface-border bg-white px-2 text-[12px] text-ink"
              >
                <option value="all">全部来源</option>
                {sources.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <span className="pb-1.5 text-[11px] text-ink-muted">筛选后 {filtered.length.toLocaleString()} 条</span>
          </div>

          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>名称</th>
                  <th>地址</th>
                  <th>类别</th>
                  <th>行政区</th>
                  <th>来源</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td className="max-w-[260px] truncate text-[11px] text-ink-muted">{p.address ?? "—"}</td>
                    <td>
                      <Badge tone={p.category === "charging_station" ? "red" : p.category === "metro_station" ? "blue" : "teal"}>
                        {CATEGORY_LABELS[p.category] ?? "其他"}
                      </Badge>
                    </td>
                    <td>{p.adcode ?? "—"}</td>
                    <td className="text-xs text-ink-muted">{p.source}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[12px] text-ink-muted">没有匹配的 POI，请调整筛选条件</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink-muted">
            <span>
              第 {current} / {totalPages} 页 · 每页 {PAGE_SIZE} 条
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={current <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-7 rounded-lg border border-surface-border px-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={current >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-7 rounded-lg border border-surface-border px-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </div>
        </CardContent>
      )}
    </Card>
  );
}
