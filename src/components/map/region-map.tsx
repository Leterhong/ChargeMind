"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { loadAmap, type AMapNS, type AMapMap, type AMapOverlay } from "@/lib/amap-loader";
import { Loading } from "@/components/ui/states";
import { Button } from "@/components/ui/button";

/**
 * 行政区划地图：标记 + 真实行政边界（高德 polyline，原样绘制，不自行简化国界）。
 *
 * 合规边界：
 * - 只绘制高德返回的省/市/区县 polyline，**不绘制中国国界**（country 级不画轮廓，
 *   仅展示省级标记）—— 国界与南海诸岛等涉及地图合规，本组件不自行处理。
 * - 名称一律使用高德原始名称（中国香港/中国澳门/中国台湾按数据源规范呈现）。
 */

export interface RegionMarker {
  adcode: string;
  name: string;
  lng: number;
  lat: number;
  level: string;
  isMunicipality?: boolean;
}

export interface RegionBoundaryView {
  polyline: string;
  available: boolean;
  loading: boolean;
  error: string | null;
  reason: string | null;
}

export interface RegionPoiMarker {
  id: string;
  name: string;
  lng: number;
  lat: number;
  address?: string | null;
  category?: string;
  color?: string;
}

interface Props {
  center: [number, number];
  zoom: number;
  markers: RegionMarker[];
  boundary: RegionBoundaryView | null;
  onMarkerClick: (adcode: string, level: string) => void;
  /** 城市详情页可选的 POI 点位（如充电站）；不传则只显示行政边界。 */
  poiMarkers?: RegionPoiMarker[];
  onPoiClick?: (poi: RegionPoiMarker) => void;
  jsapiKey: string;
  securityCode: string;
  className?: string;
}

/** 高德 polyline（lng,lat;lng,lat|...）→ 多环坐标数组（GCJ02，原样解析不做插值） */
export function parsePolyline(polyline: string): Array<Array<[number, number]>> {
  const rings: Array<Array<[number, number]>> = [];
  for (const seg of polyline.split("|")) {
    const pts: Array<[number, number]> = [];
    for (const pt of seg.split(";")) {
      const [lngRaw, latRaw] = pt.split(",");
      const lng = Number(lngRaw);
      const lat = Number(latRaw);
      if (Number.isFinite(lng) && Number.isFinite(lat)) pts.push([lng, lat]);
    }
    if (pts.length >= 3) rings.push(pts);
  }
  return rings;
}

export function RegionMap({ center, zoom, markers, boundary, onMarkerClick, poiMarkers, onPoiClick, jsapiKey, securityCode, className }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<AMapMap | null>(null);
  const amapRef = useRef<AMapNS | null>(null);
  const markerLayerRef = useRef<AMapOverlay[]>([]);
  const polygonRef = useRef<AMapOverlay[]>([]);
  const poiLayerRef = useRef<AMapOverlay[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error" | "unconfigured">(jsapiKey && securityCode ? "loading" : "unconfigured");
  const [errMsg, setErrMsg] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const onMarkerClickRef = useRef(onMarkerClick);
  onMarkerClickRef.current = onMarkerClick;
  const onPoiClickRef = useRef(onPoiClick);
  onPoiClickRef.current = onPoiClick;

  useEffect(() => {
    if (!jsapiKey || !securityCode) {
      setState("unconfigured");
      return;
    }
    let cancelled = false;
    setState("loading");
    loadAmap(jsapiKey, securityCode)
      .then((AMap) => {
        if (cancelled || !containerRef.current) return;
        amapRef.current = AMap;
        const map = new AMap.Map(containerRef.current, {
          viewMode: "2D",
          zoom,
          center,
          mapStyle: "amap://styles/whitesmoke",
        });
        mapRef.current = map;
        setState("ready");
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setErrMsg(e.message === "AMAP_LOAD_TIMEOUT" ? "地图脚本加载超时，请检查网络后重试" : "地图脚本加载失败，请检查网络与 Key 配置后重试");
        setState("error");
      });
    return () => {
      cancelled = true;
      markerLayerRef.current = [];
      polygonRef.current = [];
      poiLayerRef.current = [];
      mapRef.current?.destroy();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jsapiKey, securityCode, retryTick]);

  // 视野切换
  useEffect(() => {
    if (state === "ready" && mapRef.current) mapRef.current.setZoomAndCenter(zoom, center);
  }, [state, center, zoom]);

  // 标记层
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    if (state !== "ready" || !AMap || !map) return;
    for (const m of markerLayerRef.current) map.remove(m);
    markerLayerRef.current = [];
    for (const mk of markers) {
      const marker = new AMap.Marker({
        position: [mk.lng, mk.lat],
        anchor: "bottom-center",
        cursor: "pointer",
        title: mk.name,
        content: `<div style="padding:2px 8px;border-radius:999px;background:#0a1834;color:#fff;font-size:12px;box-shadow:0 1px 4px rgba(11,61,110,.35);white-space:nowrap">${mk.name.replace(/[<>"&]/g, "")}</div>`,
      });
      marker.on("click", () => onMarkerClickRef.current(mk.adcode, mk.level));
      map.add(marker);
      markerLayerRef.current.push(marker);
    }
  }, [state, markers]);

  // 充电站等 POI 点位层（城市详情页按需传入样本；不要在这里传入全城数万条）
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    if (state !== "ready" || !AMap || !map) return;
    for (const m of poiLayerRef.current) map.remove(m);
    poiLayerRef.current = [];
    for (const poi of poiMarkers ?? []) {
      const marker = new AMap.CircleMarker({
        center: [poi.lng, poi.lat],
        radius: 4.5,
        fillColor: poi.color ?? "#e45042",
        fillOpacity: 0.9,
        strokeColor: "#ffffff",
        strokeWeight: 1.2,
        bubble: true,
        cursor: "pointer",
      });
      marker.on("click", () => onPoiClickRef.current?.(poi));
      map.add(marker);
      poiLayerRef.current.push(marker);
    }
  }, [state, poiMarkers]);

  // 边界多边形
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    if (state !== "ready" || !AMap || !map) return;
    if (polygonRef.current.length > 0) {
      for (const p of polygonRef.current) map.remove(p);
      polygonRef.current = [];
    }
    if (boundary && boundary.available && boundary.polyline) {
      const rings = parsePolyline(boundary.polyline);
      if (rings.length > 0) {
        // 高德返回的 polyline 可能包含多段（主体 + 岛屿）：必须**每段一个 Polygon**。
        // 验收实测：把多段塞进一个 Polygon 的 path，只会画出其中一个小岛（丫仔山），
        // 主体边界会丢失，fitView 也会缩到小岛上。
        const polys = rings.map(
          (ring) =>
            new AMap.Polygon({
              path: ring,
              strokeColor: "#0a1834",
              strokeWeight: 1.5,
              strokeOpacity: 0.85,
              fillColor: "#1f4bff",
              fillOpacity: 0.06,
              bubble: true,
            }),
        );
        for (const p of polys) map.add(p);
        polygonRef.current = polys;
        // 城市/区县视图：自动缩放到完整边界（含主体与岛屿）
        try {
          map.setFitView(polys, false, [24, 24, 24, 24]);
        } catch {
          // 低版本 JSAPI 不支持 setFitView 时忽略，仍可正常显示地图
        }
      }
    }
  }, [state, boundary?.polyline, boundary?.available]);

  if (state === "unconfigured") {
    return (
      <div className={`flex items-center justify-center rounded-card border border-dashed border-surface-border bg-surface p-6 ${className ?? ""}`}>
        <div className="max-w-md text-center text-sm">
          <div className="font-semibold text-primary-deep">地图未配置</div>
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">请到「系统设置」页填写高德「Web端 JS API」Key 与配套安全密钥后刷新。</p>
        </div>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className={`flex items-center justify-center p-6 ${className ?? ""}`}>
        <div className="flex flex-col items-start gap-2 rounded-card border border-red-100 bg-red-50 p-4 text-sm" role="alert">
          <div className="font-medium text-danger">{errMsg}</div>
          <Button variant="outline" size="sm" onClick={() => setRetryTick((t) => t + 1)}>重试加载</Button>
        </div>
      </div>
    );
  }
  return (
    <div className={`relative ${className ?? ""}`}>
      <div ref={containerRef} className="h-full w-full rounded-card" />
      {state === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center rounded-card bg-surface">
          <Loading label="地图加载中" />
        </div>
      )}
      {state === "ready" && boundary?.loading && (
        <div className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-surface/90 px-2.5 py-1 text-[11px] text-ink-muted">
          <Loader2 size={12} className="animate-spin" /> 边界加载中
        </div>
      )}
      {state === "ready" && boundary && !boundary.available && boundary.error && (
        <div className="absolute right-2 top-2 rounded border border-red-100 bg-red-50 px-2.5 py-1 text-[11px] text-danger" role="alert">
          边界加载失败（非"无边界"）
        </div>
      )}
      {state === "ready" && boundary && !boundary.available && boundary.reason && !boundary.error && (
        <div className="absolute right-2 top-2 rounded border border-amber-100 bg-amber-50 px-2.5 py-1 text-[11px] text-warning">{boundary.reason}</div>
      )}
    </div>
  );
}
