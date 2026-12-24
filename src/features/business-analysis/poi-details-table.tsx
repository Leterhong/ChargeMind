"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, LoaderCircle, Search } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { CATEGORY_LABELS } from "@/features/business-analysis/category-chart";
import type { PoiPageData } from "@/features/business-analysis/poi-query";
import { api, ApiClientError } from "@/lib/api-client";

interface PoiFilters {
  q: string;
  category: string;
  source: string;
}

const EMPTY_FILTERS: PoiFilters = { q: "", category: "all", source: "all" };

// 来源是 POI 的采集/入库渠道，不是充电品牌或运营商。
const SOURCE_LABELS: Record<string, string> = {
  amap_webservice: "高德实时",
  amap_cache: "高德缓存",
  stage0_verified_sample: "阶段0核对样本",
  db_sample: "库内样本",
  user_input: "用户录入",
};
const SOURCE_ORDER = ["amap_webservice", "amap_cache", "stage0_verified_sample", "db_sample", "user_input"];

function sourceLabel(source: string) {
  return SOURCE_LABELS[source] ?? "其他来源";
}

function sourceRank(source: string) {
  const index = SOURCE_ORDER.indexOf(source);
  return index < 0 ? SOURCE_ORDER.length : index;
}

export function PoiDetailsTable({
  initial,
  categories,
  sources,
}: {
  initial: PoiPageData;
  categories: string[];
  sources: string[];
}) {
  const [open, setOpen] = useState(true);
  const [keyword, setKeyword] = useState("");
  const [filters, setFilters] = useState<PoiFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(initial.page);
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const cacheRef = useRef(new Map<string, PoiPageData>());
  const orderedSources = [...sources].sort((a, b) => sourceRank(a) - sourceRank(b));

  // Debounce text search; select filters apply immediately.
  useEffect(() => {
    const nextQ = keyword.trim();
    if (nextQ === filters.q) return;
    const timer = window.setTimeout(() => {
      setFilters((prev) => ({ ...prev, q: nextQ }));
      setPage(1);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [keyword, filters.q]);

  useEffect(() => {
    const initialQuery = page === initial.page && filters.q === "" && filters.category === "all" && filters.source === "all";
    if (initialQuery) {
      setData(initial);
      setLoading(false);
      setError(null);
      return;
    }
    const params = new URLSearchParams({ page: String(page) });
    if (filters.q) params.set("q", filters.q);
    if (filters.category !== "all") params.set("category", filters.category);
    if (filters.source !== "all") params.set("source", filters.source);
    const queryKey = params.toString();
    const cached = cacheRef.current.get(queryKey);
    if (cached) {
      setData(cached);
      setLoading(false);
      setError(null);
      return;
    }
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .get<PoiPageData>(`/api/business-analysis/pois?${queryKey}`, { signal: controller.signal })
      .then((next) => {
        if (!active) return;
        cacheRef.current.set(queryKey, next);
        setData(next);
        if (next.page !== page) setPage(next.page);
      })
      .catch((e) => {
        if (!active) return;
        setError(e instanceof ApiClientError ? e.message : "POI 列表加载失败，请重试");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [filters, page, initial, retry]);

  function changeSelect(name: "category" | "source", value: string) {
    setFilters((prev) => ({ ...prev, [name]: value }));
    setPage(1);
    setError(null);
  }

  const hasFilters = Boolean(filters.q) || filters.category !== "all" || filters.source !== "all";
  const emptyCity = data.totalAll === 0;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>POI 明细（{data.totalAll.toLocaleString()} 条）</CardTitle>
            <CardDescription>
              {emptyCity
                ? "当前城市暂无 POI 数据；完成需求采集后，可按名称、类别、数据来源与地址筛选，每页 20 条。"
                : "全部来自真实调用结果；坐标 GCJ02，地址由高德逆地理编码补全。支持按名称、类别、数据来源、地址筛选；默认展开，每页 20 条，使用上一页 / 下一页翻页。"}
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
        <CardContent className="space-y-3" aria-busy={loading}>
          {emptyCity ? (
            <div role="status" className="flex min-h-[150px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-surface-border bg-surface-muted/30 px-4 text-center">
              <p className="text-sm font-medium text-ink">该城市暂无 POI 数据</p>
              <p className="max-w-md text-xs leading-relaxed text-ink-muted">
                先到「全国城市」发起需求采集；完成后，这里会显示 POI 明细，并支持搜索、筛选与翻页。
              </p>
              <Link
                href="/cities"
                className="mt-1 inline-flex h-8 items-center rounded-lg border border-surface-border bg-white px-3 text-[12px] font-medium text-primary-deep transition hover:border-primary/40"
              >
                前往全国城市采集
              </Link>
            </div>
          ) : (
            <>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-[200px] flex-1 flex-col gap-0.5 text-[10.5px] text-ink-muted">
              搜索名称 / 行政区
              <span className="relative">
                <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-ink-muted" />
                <input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="输入 POI 名称、地址或 6 位行政区代码"
                  className="h-8 w-full rounded-lg border border-surface-border bg-white pl-7 pr-2 text-[12px] text-ink outline-none focus:border-primary"
                />
              </span>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-ink-muted">
              类别
              <select
                value={filters.category}
                onChange={(e) => changeSelect("category", e.target.value)}
                className="h-8 rounded-lg border border-surface-border bg-white px-2 text-[12px] text-ink"
              >
                <option value="all">全部类别</option>
                {categories.map((c) => (
                  <option key={c} value={c}>{CATEGORY_LABELS[c] ?? "其他"}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-ink-muted">
              数据来源
              <select
                value={filters.source}
                onChange={(e) => changeSelect("source", e.target.value)}
                className="h-8 rounded-lg border border-surface-border bg-white px-2 text-[12px] text-ink"
              >
                <option value="all">全部来源</option>
                {orderedSources.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}
              </select>
            </label>
            <span className="pb-1.5 text-[11px] text-ink-muted" role="status" aria-live="polite">
              {loading ? "正在更新…" : `筛选后 ${data.total.toLocaleString()} 条`}
            </span>
          </div>

          {error && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
              <span>{error}</span>
              <button type="button" onClick={() => setRetry((v) => v + 1)} className="shrink-0 font-medium underline underline-offset-2">
                重试
              </button>
            </div>
          )}

          <div className={loading ? "overflow-x-auto opacity-60 transition-opacity" : "overflow-x-auto transition-opacity"}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>名称</th>
                  <th>地址</th>
                  <th>类别</th>
                  <th>行政区</th>
                  <th>数据来源</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td className="max-w-[260px] truncate text-[11px] text-ink-muted">{p.address ?? "—"}</td>
                    <td>
                      <Badge tone={p.category === "charging_station" ? "red" : p.category === "metro_station" ? "blue" : "teal"}>
                        {CATEGORY_LABELS[p.category] ?? "其他"}
                      </Badge>
                    </td>
                    <td>{p.adcode ?? "—"}</td>
                    <td className="text-xs text-ink-muted" title={p.source}>{sourceLabel(p.source)}</td>
                  </tr>
                ))}
                {data.items.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[12px] text-ink-muted">
                      {emptyCity ? "当前城市暂无 POI 数据，完成采集后会在这里显示。" : "没有匹配的 POI，请调整筛选条件"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink-muted">
            <span>
              第 {data.page} / {data.totalPages.toLocaleString()} 页 · 每页 {data.pageSize} 条
              {loading && (
                <span className="ml-2 inline-flex items-center gap-1 align-middle text-ink-muted">
                  <LoaderCircle size={12} className="animate-spin" aria-hidden="true" />
                  正在更新…
                </span>
              )}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={loading || data.page <= 1}
                onClick={() => { setError(null); setPage(Math.max(1, data.page - 1)); }}
                className="h-7 rounded-lg border border-surface-border px-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={loading || data.page >= data.totalPages}
                onClick={() => { setError(null); setPage(Math.min(data.totalPages, data.page + 1)); }}
                className="h-7 rounded-lg border border-surface-border px-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </div>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setKeyword("");
                setFilters(EMPTY_FILTERS);
                setPage(1);
                setError(null);
              }}
              className="text-[11px] text-ink-muted underline underline-offset-2 hover:text-primary-deep"
            >
              清除筛选
            </button>
          )}
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}
