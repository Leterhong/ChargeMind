"use client";

import { useState } from "react";
import { RegionMap, type RegionPoiMarker } from "@/components/map/region-map";

/** 城市详情页地图：展示该行政区的真实边界（若已缓存则直接渲染，否则显示"边界未加载，可在全国地图页触发"）。 */
export function CityMapInline({
  jsapiKey,
  securityCode,
  name,
  center,
  boundary,
  poiMarkers = [],
  poiTotal = 0,
}: {
  jsapiKey: string;
  securityCode: string;
  name: string;
  center: [number, number];
  boundary: { polyline: string } | null;
  poiMarkers?: RegionPoiMarker[];
  poiTotal?: number;
}) {
  const [showPois, setShowPois] = useState(true);
  const [selectedPoi, setSelectedPoi] = useState<RegionPoiMarker | null>(null);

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
        poiMarkers={showPois ? poiMarkers : []}
        onPoiClick={setSelectedPoi}
        jsapiKey={jsapiKey}
        securityCode={securityCode}
        className="h-full min-h-[360px]"
      />
      {poiMarkers.length > 0 && (
        <div className="absolute left-3 top-3 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-surface-border bg-white/95 px-2.5 py-1.5 text-[11px] shadow-sm">
          <label className="flex cursor-pointer items-center gap-1.5 font-medium text-ink">
            <input type="checkbox" className="accent-primary" checked={showPois} onChange={(e) => { setShowPois(e.target.checked); if (!e.target.checked) setSelectedPoi(null); }} />
            显示充电站位置
          </label>
          <span className="text-ink-muted">
            地图样本 {poiMarkers.length} / {poiTotal.toLocaleString("zh-CN")} 个
          </span>
        </div>
      )}
      {selectedPoi && (
        <div className="absolute bottom-3 left-3 z-10 w-[calc(100%_-_24px)] max-w-[340px] rounded-lg border border-surface-border bg-white/95 px-3 py-2 text-[12px] shadow-lg">
          <button type="button" onClick={() => setSelectedPoi(null)} aria-label="关闭充电站信息" className="absolute right-2 top-1.5 text-ink-muted">×</button>
          <div className="pr-4 font-medium text-ink">{selectedPoi.name}</div>
          {selectedPoi.address && <div className="mt-0.5 text-[11px] text-ink-muted">{selectedPoi.address}</div>}
          <div className="mt-1 text-[10px] text-ink-muted">库内充电站样本 · {selectedPoi.lng.toFixed(5)}, {selectedPoi.lat.toFixed(5)}</div>
        </div>
      )}
    </div>
  );
}
