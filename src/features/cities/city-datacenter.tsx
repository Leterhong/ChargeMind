"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Database, MapPin, Search, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/primitives";

export interface CityDatasetView {
  cityAdcode: string;
  cityName: string;
  provinceName: string | null;
  status: "not_started" | "collecting" | "partial" | "completed" | "failed";
  recordCount: number;
  completeness: number;
  lastCollectedAt: string | null;
  qualityLevel: string | null;
  qualityUpdatedAt: string | null;
}

export interface CityTotals {
  totalCities: number;
  totalPoi: number;
  byStatus: Record<string, number>;
}

const STATUS_LABEL: Record<string, string> = {
  not_started: "未开始",
  collecting: "采集中",
  partial: "部分完成",
  completed: "已完成",
  failed: "采集失败",
};

const STATUS_TONE: Record<string, string> = {
  not_started: "bg-ink-muted/10 text-ink-muted",
  collecting: "bg-primary-soft text-primary-deep",
  partial: "bg-amber-100 text-warning",
  completed: "bg-teal-100 text-teal-700",
  failed: "bg-red-100 text-danger",
};

const PAGE_SIZE = 15;

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function CityDatacenter({ datasets, totals }: { datasets: CityDatasetView[]; totals: CityTotals }) {
  const router = useRouter();
  const [province, setProvince] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"poi" | "updated" | "name">("poi");
  const [quality, setQuality] = useState("all");
  const [page, setPage] = useState(1);

  const provinces = useMemo(() => {
    const set = new Set<string>();
    for (const d of datasets) if (d.provinceName) set.add(d.provinceName);
    return [...set].sort((a, b) => a.localeCompare(b, "zh"));
  }, [datasets]);

  const filtered = useMemo(() => {
    let rows = datasets.filter((d) => {
      if (province !== "all" && d.provinceName !== province) return false;
      if (status !== "all" && d.status !== status) return false;
      if (quality !== "all" && (d.qualityLevel ?? "none") !== quality) return false;
      if (q) {
        const kw = q.trim().toLowerCase();
        if (!d.cityName.toLowerCase().includes(kw) && !d.cityAdcode.startsWith(kw)) return false;
      }
      return true;
    });
    rows = [...rows].sort((a, b) => {
      if (sort === "name") return a.cityName.localeCompare(b.cityName, "zh");
      if (sort === "updated") return (b.lastCollectedAt ?? "").localeCompare(a.lastCollectedAt ?? "");
      return b.recordCount - a.recordCount;
    });
    return rows;
  }, [datasets, province, status, quality, q, sort]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [province, status, quality, q, sort]);

  const cards: Array<{ label: string; value: number; hint: string }> = [
    { label: "覆盖城市", value: totals.totalCities, hint: "可参与分析的地级市 + 直辖市" },
    { label: "已建数据集", value: totals.totalCities - (totals.byStatus.not_started ?? 0), hint: "有数据或曾采集" },
    { label: "采集中 / 失败", value: (totals.byStatus.collecting ?? 0) + (totals.byStatus.failed ?? 0), hint: "进行中与异常任务城市" },
    { label: "充电设施 POI", value: totals.totalPoi, hint: "全部城市库内真实记录" },
  ];

  return (
    <div className="space-y-4">
      {/* 全国概览 */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-card border border-surface-border bg-surface p-3">
            <div className="text-[11px] text-ink-muted">{c.label}</div>
            <div className="mt-1 text-2xl font-semibold text-ink">{c.value.toLocaleString()}</div>
            <div className="mt-0.5 text-[10.5px] text-ink-muted">{c.hint}</div>
          </div>
        ))}
      </div>

      {/* 筛选 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-muted" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索城市名 / 行政区划码"
            className="h-8 w-56 rounded-lg border border-surface-border bg-surface pl-8 pr-2 text-[13px] outline-none focus:border-primary"
          />
        </div>
        <select value={province} onChange={(e) => setProvince(e.target.value)} className="h-8 rounded-lg border border-surface-border bg-surface px-2 text-[13px]">
          <option value="all">全部省份</option>
          {provinces.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="h-8 rounded-lg border border-surface-border bg-surface px-2 text-[13px]">
          <option value="all">全部状态</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="h-8 rounded-lg border border-surface-border bg-surface px-2 text-[13px]">
          <option value="poi">按 POI 数量</option>
          <option value="updated">按更新时间</option>
          <option value="name">按城市名</option>
        </select>
        <select value={quality} onChange={(e) => setQuality(e.target.value)} className="h-8 rounded-lg border border-surface-border bg-surface px-2 text-[13px]">
          <option value="all">全部代表性</option>
          <option value="high">高</option>
          <option value="medium">中</option>
          <option value="low">低</option>
          <option value="none">未评估</option>
        </select>
        <span className="ml-auto text-[12px] text-ink-muted">
          共 {filtered.length} 个城市 · 第 {currentPage}/{totalPages} 页
        </span>
      </div>

      {/* 城市列表 */}
      <div className="overflow-hidden rounded-card border border-surface-border">
        <div className="max-h-[430px] overflow-y-auto">
        <table className="w-full text-[13px]">
          <thead className="sticky top-0 z-10 bg-surface">
            <tr className="border-b border-surface-border bg-surface text-left text-[11px] uppercase tracking-wide text-ink-muted">
              <th className="px-3 py-2">省份</th>
              <th className="px-3 py-2">城市</th>
              <th className="px-3 py-2">行政区划码</th>
              <th className="px-3 py-2">数据集状态</th>
              <th className="px-3 py-2 text-right">POI 数</th>
              <th className="px-3 py-2">完整度</th>
              <th className="px-3 py-2">最后采集</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((d) => (
              <tr
                key={d.cityAdcode}
                onClick={() => router.push(`/cities/${d.cityAdcode}`)}
                className="cursor-pointer border-b border-surface-border last:border-0 hover:bg-primary-soft/40"
              >
                <td className="px-3 py-2 text-ink-muted">{d.provinceName ?? "—"}</td>
                <td className="px-3 py-2 font-medium text-ink">{d.cityName}</td>
                <td className="px-3 py-2 text-ink-muted">{d.cityAdcode}</td>
                <td className="px-3 py-2">
                  <span className={cn("rounded px-1.5 py-0.5 text-[11px]", STATUS_TONE[d.status] ?? STATUS_TONE.not_started)}>{STATUS_LABEL[d.status] ?? d.status}</span>
                </td>
                <td className="px-3 py-2 text-right text-ink">{d.recordCount.toLocaleString()}</td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-ink-muted/15">
                      <div className={cn("h-full rounded-full", d.completeness >= 1 ? "bg-teal-500" : d.completeness > 0 ? "bg-amber-500" : "bg-ink-muted/30")} style={{ width: pct(d.completeness) }} />
                    </div>
                    <span className="text-[11px] text-ink-muted">{pct(d.completeness)}</span>
                  </div>
                </td>
                <td className="px-3 py-2 text-ink-muted">{d.lastCollectedAt ? new Date(d.lastCollectedAt).toLocaleString("zh-CN", { hour12: false }) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {filtered.length === 0 && (
          <div className="flex items-center gap-2 p-6 text-sm text-ink-muted">
            <AlertTriangle size={14} /> 没有匹配的城市（数据均来自真实数据库，未伪造）
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-border px-3 py-2 text-[11px] text-ink-muted">
          <span>每页 {PAGE_SIZE} 个；列表可滚动，下方还有全国行政区划地图</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, Math.min(totalPages, p) - 1))}
              disabled={currentPage <= 1}
              className="h-7 rounded-lg border border-surface-border px-2 disabled:cursor-not-allowed disabled:opacity-40"
            >
              上一页
            </button>
            <span className="min-w-[56px] text-center">{currentPage} / {totalPages}</span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage >= totalPages}
              className="h-7 rounded-lg border border-surface-border px-2 disabled:cursor-not-allowed disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
