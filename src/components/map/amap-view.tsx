"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadAmap, type AMapNS, type AMapMap, type AMapOverlay, type AMapGroup, type AMapInfoWindow } from "@/lib/amap-loader";
import { Loading } from "@/components/ui/states";
import { Button } from "@/components/ui/button";

export interface MapLayerPoint {
  id: string;
  name: string;
  lng: number;
  lat: number;
  color: string;
  kind: "poi" | "candidate" | "picked";
  detail?: string;
}

export interface MapLayerDef {
  id: string;
  label: string;
  color: string;
  points: MapLayerPoint[];
  /** 可选：图层真实总数（地图点可能只是抽样展示）。 */
  count?: number;
  visible: boolean;
}

export interface MapClickEvent {
  lng: number;
  lat: number;
}

export interface SpatialCellView {
  centerLng: number;
  centerLat: number;
  cellM: number;
  color: string;
  opacity?: number;
  label?: string;
  detail?: string;
}

interface Props {
  layers: MapLayerDef[];
  center: [number, number];
  zoom: number;
  selectedId: string | null;
  analysisCircle?: { center: [number, number]; radiusM: number } | null;
  coverageCells?: Array<{ centerLng: number; centerLat: number; cellM: number; covered: boolean }> | null;
  /** V2.4 空间分析色阶格网（密度/盲区/机会热力） */
  spatialCells?: SpatialCellView[] | null;
  onSpatialCellClick?: (cell: SpatialCellView) => void;
  routeLine?: Array<[number, number]> | null;
  /** 外部触发的地图定位（token 变化即生效，避免 city 变化时被覆盖） */
  focusPoint?: { lng: number; lat: number; token: number } | null;
  onSelect: (id: string | null, kind: MapLayerPoint["kind"]) => void;
  onMapClick?: (e: MapClickEvent) => void;
  jsapiKey: string;
  securityCode: string;
  /** 底图样式：默认专业浅色；可切到 amap://styles/normal 查看彩色底图 */
  mapStyle?: string;
  /** 是否在右上角显示底图切换按钮 */
  styleToggle?: boolean;
  className?: string;
}

/**
 * 通用业务地图：多图层注册与显隐、点击选点、信息窗口、分析圆、覆盖网格、路线。
 * 所有点位来自真实数据；覆盖网格为真实计算结果的可视化（口径由调用方标注）。
 */
export function AmapView({
  layers, center, zoom, selectedId, analysisCircle, coverageCells, spatialCells, onSpatialCellClick, routeLine, focusPoint,
  onSelect, onMapClick, jsapiKey, securityCode, mapStyle = "amap://styles/whitesmoke", styleToggle = false, className,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<AMapMap | null>(null);
  const amapRef = useRef<AMapNS | null>(null);
  const groupsRef = useRef<Map<string, AMapGroup>>(new Map());
  const contextRef = useRef<{ circle: AMapOverlay | null; cells: AMapGroup | null; spatial: AMapGroup | null; route: AMapOverlay | null }>({ circle: null, cells: null, spatial: null, route: null });
  const infoRef = useRef<AMapInfoWindow | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "unconfigured">(jsapiKey && securityCode ? "loading" : "unconfigured");
  const [errMsg, setErrMsg] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const [currentStyle, setCurrentStyle] = useState(mapStyle);
  const styleRef = useRef(currentStyle);
  styleRef.current = currentStyle;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  const onSpatialCellClickRef = useRef(onSpatialCellClick);
  onSpatialCellClickRef.current = onSpatialCellClick;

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
          mapStyle: styleRef.current,
        });
        mapRef.current = map;
        infoRef.current = new AMap.InfoWindow({ offset: [0, -8], isCustom: false });
        map.on("click", (e?: unknown) => {
          const ev = e as { lnglat?: { getLng(): number; getLat(): number } };
          if (ev?.lnglat && onMapClickRef.current) {
            onMapClickRef.current({ lng: ev.lnglat.getLng(), lat: ev.lnglat.getLat() });
          }
        });
        setState("ready");
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setErrMsg(e.message === "AMAP_LOAD_TIMEOUT" ? "地图脚本加载超时，请检查网络后重试" : "地图脚本加载失败，请检查网络与 Key 配置后重试");
        setState("error");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jsapiKey, securityCode, retryTick]);

  useEffect(() => {
    return () => {
      groupsRef.current.clear();
      contextRef.current = { circle: null, cells: null, spatial: null, route: null };
      infoRef.current?.close();
      mapRef.current?.destroy();
      mapRef.current = null;
    };
  }, []);

  // 底图样式切换（不重建地图）
  useEffect(() => {
    if (state === "ready") mapRef.current?.setMapStyle?.(currentStyle);
  }, [state, currentStyle]);

  // 城市/视野切换
  useEffect(() => {
    if (state === "ready" && mapRef.current) mapRef.current.setZoomAndCenter(zoom, center);
  }, [state, center, zoom]);

  // 搜索结果/候选定位：token 变化才移动视野，避免每次渲染都重置
  useEffect(() => {
    if (state !== "ready" || !focusPoint || !mapRef.current) return;
    mapRef.current.setZoomAndCenter(Math.max(zoom, 15), [focusPoint.lng, focusPoint.lat]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, focusPoint?.token]);

  const openInfo = useCallback((p: MapLayerPoint) => {
    const map = mapRef.current;
    const info = infoRef.current;
    if (!map || !info) return;
    const div = document.createElement("div");
    div.style.cssText = "max-width:260px;font-size:12.5px;line-height:1.6;padding:4px 2px";
    const title = document.createElement("div");
    title.style.cssText = "font-weight:600;color:#0a1834";
    title.textContent = p.name;
    div.appendChild(title);
    if (p.detail) {
      const d = document.createElement("div");
      d.style.color = "#5f6f87";
      d.textContent = p.detail;
      div.appendChild(d);
    }
    info.setContent(div.outerHTML);
    info.open(map, [p.lng, p.lat]);
  }, []);

  // 图层同步（数据量小，全量重建；显隐由 visible 驱动）
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    if (state !== "ready" || !AMap || !map) return;

    for (const g of groupsRef.current.values()) {
      for (const o of g.getOverlays()) g.removeOverlay(o);
      map.remove(g);
    }
    groupsRef.current.clear();
    infoRef.current?.close();

    let anyVisible = false;
    for (const layer of layers) {
      const group = new AMap.OverlayGroup();
      for (const p of layer.points) {
        const selected = p.id === selectedId;
        let overlay: AMapOverlay;
        if (p.kind === "candidate" || p.kind === "picked") {
          overlay = new AMap.Marker({
            position: [p.lng, p.lat],
            anchor: "bottom-center",
            bubble: true,
            cursor: "pointer",
            content: `<div style="width:20px;height:20px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${selected ? "#0a1834" : p.color};border:2px solid #fff;box-shadow:0 2px 6px rgba(11,61,110,.4)"></div>`,
          });
        } else {
          overlay = new AMap.CircleMarker({
            center: [p.lng, p.lat],
            radius: selected ? 9 : 6,
            fillColor: p.color,
            fillOpacity: 0.9,
            strokeColor: selected ? "#0a1834" : "#ffffff",
            strokeWeight: selected ? 3 : 1.5,
            bubble: true,
            cursor: "pointer",
          });
        }
        overlay.on("click", () => {
          onSelectRef.current(p.id, p.kind);
          openInfo(p);
        });
        group.addOverlay(overlay);
      }
      map.add(group);
      if (!layer.visible) {
        for (const o of group.getOverlays()) o.hide();
      } else if (layer.points.length > 0) {
        anyVisible = true;
      }
      groupsRef.current.set(layer.id, group);
    }
    if (anyVisible && !selectedId) map.setFitView(undefined, true, [60, 60, 60, 340]);
  }, [state, layers, selectedId, openInfo]);

  // 分析圆
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    if (state !== "ready" || !AMap || !map) return;
    if (contextRef.current.circle) {
      map.remove(contextRef.current.circle);
      contextRef.current.circle = null;
    }
    if (analysisCircle) {
      const circle = new AMap.Circle({
        center: analysisCircle.center,
        radius: analysisCircle.radiusM,
        strokeColor: "#1f4bff",
        strokeWeight: 1.5,
        strokeStyle: "dashed",
        fillColor: "#1f4bff",
        fillOpacity: 0.05,
        bubble: true,
      });
      map.add(circle);
      contextRef.current.circle = circle;
    }
  }, [state, analysisCircle]);

  // 覆盖网格（真实计算结果可视化）
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    if (state !== "ready" || !AMap || !map) return;
    if (contextRef.current.cells) {
      map.remove(contextRef.current.cells);
      contextRef.current.cells = null;
    }
    if (coverageCells && coverageCells.length > 0) {
      const group = new AMap.OverlayGroup();
      const mPerDegLat = 111320;
      for (const cell of coverageCells) {
        const halfLat = cell.cellM / 2 / mPerDegLat;
        const halfLng = cell.cellM / 2 / (111320 * Math.cos((cell.centerLat * Math.PI) / 180));
        const [[w, s], [e, n]] = [
          [cell.centerLng - halfLng, cell.centerLat - halfLat],
          [cell.centerLng + halfLng, cell.centerLat + halfLat],
        ];
        if (![w, s, e, n].every((v) => Number.isFinite(v))) continue;
        const rect = new AMap.Polygon({
          path: [
            [w, s],
            [e, s],
            [e, n],
            [w, n],
          ],
          strokeColor: cell.covered ? "#00a889" : "#e45042",
          strokeWeight: 0.5,
          strokeOpacity: 0.5,
          fillColor: cell.covered ? "#00a889" : "#e45042",
          fillOpacity: 0.14,
          bubble: true,
        });
        group.addOverlay(rect);
      }
      map.add(group);
      contextRef.current.cells = group;
    }
  }, [state, coverageCells]);

  // 空间分析色阶格网（V2.4：密度热力 / 盲区等级 / 机会区域）
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    if (state !== "ready" || !AMap || !map) return;
    if (contextRef.current.spatial) {
      map.remove(contextRef.current.spatial);
      contextRef.current.spatial = null;
    }
    if (spatialCells && spatialCells.length > 0) {
      const group = new AMap.OverlayGroup();
      const mPerDegLat = 111320;
      for (const cell of spatialCells) {
        if (!Number.isFinite(cell.centerLng) || !Number.isFinite(cell.centerLat) || !Number.isFinite(cell.cellM)) {
          // 防御：任何非有限坐标都会让 AMap 抛 "Invalid Object: LngLat(..., NaN)" 并整页崩溃
          console.error("[amap-view] invalid spatial cell skipped", cell);
          continue;
        }
        const halfLat = cell.cellM / 2 / mPerDegLat;
        const halfLng = cell.cellM / 2 / (111320 * Math.cos((cell.centerLat * Math.PI) / 180));
        const bounds: [[number, number], [number, number]] = [
          [cell.centerLng - halfLng, cell.centerLat - halfLat],
          [cell.centerLng + halfLng, cell.centerLat + halfLat],
        ];
        if (!bounds.flat().every((v) => Number.isFinite(v))) {
          console.error("[amap-view] non-finite bounds skipped", JSON.stringify({ cell, bounds }));
          continue;
        }
        // 用 Polygon 画格网（4 个角点）。JSAPI 2.0 的 AMap.Rectangle 在本项目实测会抛
        // "Invalid Object: LngLat(lng, NaN)"（同参数的 Polygon 正常），故避开 Rectangle。
        const [[w, s], [e, n]] = bounds;
        const rect = new AMap.Polygon({
          path: [
            [w, s],
            [e, s],
            [e, n],
            [w, n],
          ],
          strokeWeight: 0.4,
          strokeColor: cell.color,
          strokeOpacity: 0.35,
          fillColor: cell.color,
          fillOpacity: cell.opacity ?? 0.4,
          bubble: true,
        });
        rect.on("click", () => {
          const info = infoRef.current;
          if (info && mapRef.current) {
            const div = document.createElement("div");
            div.style.cssText = "max-width:260px;font-size:12.5px;line-height:1.6;padding:4px 2px";
            const title = document.createElement("div");
            title.style.cssText = "font-weight:600;color:#0a1834";
            title.textContent = cell.label ?? "分析格网";
            div.appendChild(title);
            if (cell.detail) {
              const d = document.createElement("div");
              d.style.color = "#5f6f87";
              d.textContent = cell.detail;
              div.appendChild(d);
            }
            info.setContent(div.outerHTML);
            info.open(mapRef.current, [cell.centerLng, cell.centerLat]);
          }
          onSpatialCellClickRef.current?.(cell);
        });
        group.addOverlay(rect);
      }
      try {
        map.add(group);
        contextRef.current.spatial = group;
      } catch (e) {
        console.error("[amap-view] add spatial group failed", String(e));
        try { map.remove(group); } catch { /* ignore */ }
      }
    }
  }, [state, spatialCells]);

  // 路线
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    if (state !== "ready" || !AMap || !map) return;
    if (contextRef.current.route) {
      map.remove(contextRef.current.route);
      contextRef.current.route = null;
    }
    if (routeLine && routeLine.length >= 2) {
      const line = new AMap.Polyline({
        path: routeLine,
        strokeColor: "#0a1834",
        strokeWeight: 4,
        strokeOpacity: 0.85,
        bubble: true,
      });
      map.add(line);
      contextRef.current.route = line;
    }
  }, [state, routeLine]);

  if (state === "unconfigured") {
    return (
      <div className={`flex items-center justify-center rounded-card border border-dashed border-surface-border bg-surface p-6 ${className ?? ""}`}>
        <div className="max-w-md text-center text-sm">
          <div className="font-semibold text-primary-deep">地图未配置</div>
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">
            请到「系统设置」页填写高德「Web端 JS API」类型的 Key 与配套安全密钥，保存后刷新本页即可生效。服务端 Web 服务 Key 与 JSAPI Key 是不同类型，需分别申请。其余数据功能不受影响。
          </p>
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
      {styleToggle && state === "ready" && (
        <button
          type="button"
          onClick={() => setCurrentStyle((s) => (s === "amap://styles/normal" ? "amap://styles/whitesmoke" : "amap://styles/normal"))}
          className="absolute right-2 top-2 z-10 rounded-md border border-surface-border bg-white/95 px-2 py-1 text-[11px] text-ink shadow-sm hover:bg-surface-muted"
          title="切换底图样式"
        >
          {currentStyle === "amap://styles/normal" ? "彩色底图" : "浅色底图"}
        </button>
      )}
      {state === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center rounded-card bg-surface">
          <Loading label="地图加载中" />
        </div>
      )}
    </div>
  );
}
