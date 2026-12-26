"use client";

import { useMemo, useState } from "react";
import { RegionMap, type RegionPoiMarker } from "@/components/map/region-map";
import { CATEGORY_MAP } from "@/config/poi-categories";

/**
 * 城市详情页地图：真实行政边界 + 库内全部 POI 类别的地图抽样。
 * 每类最多约 120 个点，防止一次创建数万个地图覆盖物；侧栏与筛选标签显示的是全量真实总数。
 */
export function CityMapInline({
  jsapiKey,
  securityCode,
  name,
  center,
  boundary,
  poiMarkers = [],
  poiCounts = {},
  poiTotal = 0,
}: {
  jsapiKey: string;
  securityCode: string;
  name: string;
  center: [number, number];
  boundary: { polyline: string } | null;
  poiMarkers?: RegionPoiMarker[];
  poiCounts?: Record<string, number>;
  poiTotal?: number;
}) {
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [selectedPoi, setSelectedPoi] = useState<RegionPoiMarker | null>(null);

  const categories = useMemo(() => {
    const seen = new Map<string, { key: string; label: string; color: string; count: number }>();
    for (const p of poiMarkers) {
      const key = p.category ?? "other";
      if (seen.has(key)) continue;
      seen.set(key, {
        key,
        label: CATEGORY_MAP.get(key)?.label ?? key,
        color: p.color ?? CATEGORY_MAP.get(key)?.color ?? "#e45042",
        count: poiCounts[key] ?? poiMarkers.filter((x) => (x.category ?? "other") === key).length,
      });
    }
    return [...seen.values()];
  }, [poiMarkers, poiCounts]);

  const visibleMarkers = poiMarkers.filter((p) => !hidden[p.category ?? "other"]);
  const visibleCount = visibleMarkers.length;

  function toggleCategory(key: string) {
    setSelectedPoi((current) => (current && (current.category ?? "other") === key && !hidden[key] ? null : current));
    setHidden((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = true;
      return next;
    });
  }

  const selectedLabel = selectedPoi?.category ? CATEGORY_MAP.get(selectedPoi.category)?.label ?? selectedPoi.category : null;

  return (
    <div className="relative h-full">
      <RegionMap
        center={center}
        zoom={11}
        markers={[]}
        boundary={
          boundary
            ? { polyline: boundary.polyline, available: true, loading: false, error: null, reason: null }
            : { polyline: "", available: false, loading: false, error: null, reason: `${name}：边界尚未加载（可到全国地图页浏览以触发按需拉取）` }
        }
        onMarkerClick={() => undefined}
        poiMarkers={visibleMarkers.map((p) => ({ ...p, color: p.color ?? CATEGORY_MAP.get(p.category ?? "")?.color ?? "#e45042" }))}
        onPoiClick={setSelectedPoi}
        jsapiKey={jsapiKey}
        securityCode={securityCode}
        className="h-full min-h-[360px]"
      />
      {categories.length > 0 && (
        <div className="absolute left-3 top-3 z-10 flex max-w-[calc(100%_-_24px)] flex-wrap items-center gap-1 rounded-lg border border-surface-border bg-white/95 p-1.5 text-[11px] shadow-sm">
          {categories.map((c) => {
            const off = Boolean(hidden[c.key]);
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => toggleCategory(c.key)}
                aria-pressed={!off}
                title={`点击${off ? "显示" : "隐藏"}${c.label}点位`}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition ${
                  off ? "border-surface-border bg-white text-ink-muted opacity-60" : "border-primary bg-primary-soft text-primary-deep"
                }`}
              >
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: c.color }} />
                {c.label}
                <span className="text-[10px] text-ink-muted">{c.count.toLocaleString("zh-CN")}</span>
              </button>
            );
          })}
          <span className="px-1 text-[10px] text-ink-muted">
            地图样本 {visibleCount.toLocaleString("zh-CN")} / {poiTotal.toLocaleString("zh-CN")}
          </span>
        </div>
      )}
      {selectedPoi && (
        <div className="absolute bottom-3 left-3 z-10 w-[calc(100%_-_24px)] max-w-[340px] rounded-lg border border-surface-border bg-white/95 px-3 py-2 text-[12px] shadow-lg">
          <button type="button" onClick={() => setSelectedPoi(null)} aria-label="关闭 POI 信息" className="absolute right-2 top-1.5 text-ink-muted">×</button>
          <div className="pr-4 font-medium text-ink">{selectedPoi.name}</div>
          {selectedLabel && (
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-muted">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: selectedPoi.color ?? CATEGORY_MAP.get(selectedPoi.category ?? "")?.color ?? "#e45042" }} />
              {selectedLabel}
            </div>
          )}
          {selectedPoi.address && <div className="mt-0.5 text-[11px] text-ink-muted">{selectedPoi.address}</div>}
          <div className="mt-1 text-[10px] text-ink-muted">库内 POI 样本 · {selectedPoi.lng.toFixed(5)}, {selectedPoi.lat.toFixed(5)}</div>
        </div>
      )}
    </div>
  );
}
