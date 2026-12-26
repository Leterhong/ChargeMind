"use client";

import { RegionMap } from "@/components/map/region-map";

/** 城市详情页地图：展示该行政区的真实边界（若已缓存则直接渲染，否则显示"边界未加载，可在全国地图页触发"）。 */
export function CityMapInline({
  jsapiKey,
  securityCode,
  name,
  center,
  boundary,
}: {
  jsapiKey: string;
  securityCode: string;
  name: string;
  center: [number, number];
  boundary: { polyline: string } | null;
}) {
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
        jsapiKey={jsapiKey}
        securityCode={securityCode}
        className="h-full min-h-[360px]"
      />
    </div>
  );
}
