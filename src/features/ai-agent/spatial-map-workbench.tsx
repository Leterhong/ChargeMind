"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, Expand, Layers, Loader2, MapPin, Minimize2, Palette, RotateCcw, X } from "lucide-react";
import { loadAmap, type AMapMap, type AMapNS } from "@/lib/amap-loader";
import { MapLayerManager } from "@/lib/map/layer-manager";
import { haversineM, isValidLngLat, parseAmapPolyline } from "@/lib/spatial-engine/geo";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AgentTaskDetailDto } from "@/lib/ai-agent/types";

interface MapPoint {
  id: string;
  name: string;
  lng: number;
  lat: number;
  source: string;
  category: string;
}

interface MapContext {
  taskId: string;
  investigationId: string | null;
  revision: number;
  cityAdcode: string;
  hasSpatialData: boolean;
  coordinateSystem: string;
  radiusM: number;
  bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number } | null;
  charging: MapPoint[];
  demand: MapPoint[];
  counts: { charging: number; demand: number; chargingLoaded: number; demandLoaded: number };
  truncated: boolean;
  quality: { level: string | null; notes: string[]; demandPoiCount: number | null; occupancy500m: number | null } | null;
  note: string;
}

type LayerId =
  | "aoi"
  | "district"
  | "candidates"
  | "charging"
  | "competition"
  | "demand"
  | "ring100"
  | "ring500"
  | "ring1000"
  | "ring3000"
  | "ringActual"
  | "coverage";

const LAYER_META: Array<{ id: LayerId; label: string; color: string; hint: string }> = [
  { id: "aoi", label: "调查范围 AOI", color: "#1668dc", hint: "由该版本候选范围推导，非原始报批边界" },
  { id: "district", label: "行政区边界", color: "#6b7686", hint: "高德行政区 polyline（GCJ02）" },
  { id: "candidates", label: "候选区域", color: "#0e9f8a", hint: "当前调查版本候选" },
  { id: "charging", label: "已有充电站", color: "#4b5563", hint: "库内高德 POI，非枪数" },
  { id: "competition", label: "同品类竞争设施", color: "#c07f13", hint: "选中候选 3km 内充电站" },
  { id: "demand", label: "需求 POI", color: "#0e9f8a", hint: "空间代理，不等于真实需求" },
  { id: "ring100", label: "100m 分析范围", color: "#1668dc", hint: "以选中候选为中心的距离环" },
  { id: "ring500", label: "500m 分析范围", color: "#1668dc", hint: "以选中候选为中心的距离环" },
  { id: "ring1000", label: "1km 分析范围", color: "#1668dc", hint: "以选中候选为中心的距离环" },
  { id: "ring3000", label: "3km 分析范围", color: "#1668dc", hint: "以选中候选为中心的距离环" },
  { id: "ringActual", label: "实际评分半径", color: "#0b3d6e", hint: "该版本需求 radiusM（米）" },
  { id: "coverage", label: "数据覆盖格网", color: "#7b5cd6", hint: "500m 有站格网（仅已加载站点）" },
];

const DEFAULT_VISIBLE: Record<LayerId, boolean> = {
  aoi: true,
  district: false,
  candidates: true,
  charging: true,
  competition: false,
  demand: false,
  ring100: false,
  ring500: true,
  ring1000: true,
  ring3000: false,
  ringActual: true,
  coverage: false,
};

function dotUrl(color: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="4" fill="${color}" stroke="#ffffff" stroke-width="1"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function convexHull(points: Array<[number, number]>): Array<[number, number]> {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length <= 2) return pts;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Array<[number, number]> = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Array<[number, number]> = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function squareAround(lng: number, lat: number, meters: number): Array<[number, number]> {
  const dLat = meters / 111320;
  const dLng = meters / (111320 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  return [
    [lng - dLng, lat - dLat],
    [lng + dLng, lat - dLat],
    [lng + dLng, lat + dLat],
    [lng - dLng, lat + dLat],
  ];
}

export function SpatialMapWorkbench({
  task,
  selectedRank,
  focusToken,
  onSelectRank,
  comparison,
  jsapiKey,
  securityCode,
}: {
  task: AgentTaskDetailDto;
  selectedRank: number | null;
  focusToken: number;
  onSelectRank: (rank: number) => void;
  comparison?: { changes: Array<{ changeType: string; before: unknown }> } | null;
  jsapiKey: string;
  securityCode: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<AMapMap | null>(null);
  const amapRef = useRef<AMapNS | null>(null);
  const managerRef = useRef<MapLayerManager | null>(null);
  const infoRef = useRef<{ open(m: AMapMap, pos: [number, number]): void; close(): void; setContent(html: string): void } | null>(null);
  const dataRef = useRef<{ ctx: MapContext | null; selected: { centerLng: number; centerLat: number; name: string; rank: number } | null; visible: Record<LayerId, boolean> }>({ ctx: null, selected: null, visible: DEFAULT_VISIBLE });
  const [ready, setReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [ctx, setCtx] = useState<MapContext | null>(null);
  const [ctxLoading, setCtxLoading] = useState(true);
  const [ctxError, setCtxError] = useState<string | null>(null);
  const [ctxRetry, setCtxRetry] = useState(0);
  const [visible, setVisible] = useState<Record<LayerId, boolean>>(DEFAULT_VISIBLE);
  const [layersOpen, setLayersOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [mapStyle, setMapStyle] = useState("amap://styles/whitesmoke");
  const [boundary, setBoundary] = useState<{ loading: boolean; rings: Array<Array<[number, number]>>; error: string | null; available: boolean }>({ loading: false, rings: [], error: null, available: false });
  const boundaryTriedRef = useRef(false);
  const [coverageCells, setCoverageCells] = useState<Array<{ lng: number; lat: number; count: number }>>([]);

  const candidates = useMemo(
    () => task.candidates.filter((c) => isValidLngLat({ lng: c.centerLng, lat: c.centerLat })),
    [task.candidates],
  );
  const eliminatedCandidates = useMemo(
    () =>
      (comparison?.changes ?? [])
        .filter((ch) => ch.changeType === "eliminated")
        .map((ch, i) => {
          const b = ch.before as { candidateKey?: string; name?: string; centerLng?: number; centerLat?: number; cellM?: number } | null;
          if (!b || !isValidLngLat({ lng: b.centerLng ?? NaN, lat: b.centerLat ?? NaN })) return null;
          return { id: `eliminated:${b.candidateKey ?? i}`, rank: -1 - i, name: b.name ?? "已淘汰候选", centerLng: b.centerLng!, centerLat: b.centerLat!, cellM: b.cellM ?? 500, lifecycle: "eliminated" };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x)),
    [comparison],
  );
  const displayCandidates = useMemo(() => [...candidates, ...eliminatedCandidates], [candidates, eliminatedCandidates]);
  const selected = candidates.find((c) => c.rank === selectedRank) ?? null;
  const selectedPoint = selected ? ([selected.centerLng, selected.centerLat] as [number, number]) : null;
  dataRef.current = { ctx, selected, visible };

  const showInfo = useCallback((title: string, lines: string[], pos: [number, number]) => {
    const info = infoRef.current;
    const map = mapRef.current;
    if (!info || !map) return;
    const div = document.createElement("div");
    div.style.cssText = "max-width:280px;font-size:12.5px;line-height:1.65;padding:3px 2px";
    const h = document.createElement("div");
    h.style.cssText = "font-weight:600;color:#0b3d6e";
    h.textContent = title;
    div.appendChild(h);
    for (const line of lines) {
      const d = document.createElement("div");
      d.style.color = "#6b7686";
      d.textContent = line;
      div.appendChild(d);
    }
    info.setContent(div.outerHTML);
    info.open(map, pos);
  }, []);

  // 地图上下文：严格按 taskId 取数，切换版本时中止旧请求
  useEffect(() => {
    const ctrl = new AbortController();
    setCtx(null);
    setCoverageCells([]);
    setCtxLoading(true);
    setCtxError(null);
    fetch(`/api/map/context?taskId=${encodeURIComponent(task.id)}`, { signal: ctrl.signal })
      .then(async (r) => {
        const j = (await r.json()) as { ok: boolean; data?: MapContext; error?: { message: string } };
        if (!j.ok || !j.data) throw new Error(j.error?.message ?? "地图数据加载失败");
        return j.data;
      })
      .then((data) => {
        setCtx(data);
        setCtxLoading(false);
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        setCtxError(e instanceof Error ? e.message : "地图数据加载失败");
        setCtxLoading(false);
      });
    return () => ctrl.abort();
  }, [task.id, ctxRetry]);

  // 初始化地图（只创建一次）
  useEffect(() => {
    if (!jsapiKey || !securityCode) return;
    let cancelled = false;
    setReady(false);
    setMapError(null);
    // 重试时先销毁旧实例，避免同一容器重复挂载
    try {
      managerRef.current?.destroy();
      managerRef.current = null;
      infoRef.current?.close();
      mapRef.current?.destroy();
      mapRef.current = null;
    } catch { /* ignore */ }
    loadAmap(jsapiKey, securityCode)
      .then((AMap) => {
        if (cancelled || !containerRef.current) return;
        amapRef.current = AMap;
        const center: [number, number] = selectedPoint ?? [114.05, 22.55];
        const map = new AMap.Map(containerRef.current, {
          viewMode: "2D",
          zoom: 12,
          center,
          mapStyle,
        });
        mapRef.current = map;
        managerRef.current = new MapLayerManager(map);
        infoRef.current = new AMap.InfoWindow({ offset: [0, -8], isCustom: false });
        map.on("click", (e?: unknown) => {
          const ll = (e as { lnglat?: { getLng(): number; getLat(): number } })?.lnglat;
          if (!ll) return;
          const lng = ll.getLng();
          const lat = ll.getLat();
          const d = dataRef.current;
          const candidates: Array<{ p: MapPoint; ds: number; kind: string }> = [];
          if (d.visible.charging) for (const p of d.ctx?.charging ?? []) candidates.push({ p, ds: haversineM({ lng, lat }, { lng: p.lng, lat: p.lat }), kind: "充电站" });
          if (d.visible.demand) for (const p of d.ctx?.demand ?? []) candidates.push({ p, ds: haversineM({ lng, lat }, { lng: p.lng, lat: p.lat }), kind: "需求 POI" });
          candidates.sort((a, b) => a.ds - b.ds);
          const hit = candidates[0];
          if (hit && hit.ds <= 60) {
            showInfo(hit.p.name, [`类别：${hit.p.category}`, `来源：${hit.p.source}`, hit.kind === "需求 POI" ? "需求 POI 为空间代理，不代表真实市场需求" : "POI 记录口径，非枪数"], [hit.p.lng, hit.p.lat]);
            return;
          }
          if (d.selected) {
            const ds = haversineM({ lng, lat }, { lng: d.selected.centerLng, lat: d.selected.centerLat });
            for (const r of [100, 500, 1000, 3000, d.ctx?.radiusM ?? 1000]) {
              if (Math.abs(ds - r) <= 45) {
                showInfo(`${r}m 分析范围`, ["以当前选中候选为圆心", "距离环用于空间阅读，不等同评分结果"], [d.selected.centerLng, d.selected.centerLat]);
                break;
              }
            }
          }
        });
        // DOM 兜底：高德几何覆盖物会拦截 canvas 点位点击，这里按像素换算最近的设施/需求点。
        const containerEl = containerRef.current;
        const onContainerClick = (ev: MouseEvent) => {
          if (!containerEl || (ev.target as Element | null)?.closest?.(".amap-marker")) return;
          const rect = containerEl.getBoundingClientRect();
          const ll = map.containerToLngLat?.([ev.clientX - rect.left, ev.clientY - rect.top]);
          if (!ll) return;
          const lng = ll.getLng();
          const lat = ll.getLat();
          const d = dataRef.current;
          const points: Array<{ p: MapPoint; ds: number; kind: string }> = [];
          if (d.visible.charging) for (const p of d.ctx?.charging ?? []) points.push({ p, ds: haversineM({ lng, lat }, { lng: p.lng, lat: p.lat }), kind: "充电站" });
          if (d.visible.demand) for (const p of d.ctx?.demand ?? []) points.push({ p, ds: haversineM({ lng, lat }, { lng: p.lng, lat: p.lat }), kind: "需求 POI" });
          points.sort((a, b) => a.ds - b.ds);
          const hit = points[0];
          if (hit && hit.ds <= 60) {
            showInfo(hit.p.name, [`类别：${hit.p.category}`, `来源：${hit.p.source}`, hit.kind === "需求 POI" ? "需求 POI 为空间代理，不代表真实市场需求" : "POI 记录口径，非枪数"], [hit.p.lng, hit.p.lat]);
          }
        };
        containerEl.addEventListener("click", onContainerClick);
        (map as unknown as { __cmClickCleanup?: () => void }).__cmClickCleanup = () => containerEl.removeEventListener("click", onContainerClick);
        setReady(true);
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setMapError(e.message === "AMAP_LOAD_TIMEOUT" ? "地图加载超时" : "地图加载失败，请检查 Key / 白名单配置");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jsapiKey, securityCode, retryTick]);

  // 卸载：销毁图层、信息窗、地图
  useEffect(() => {
    return () => {
      infoRef.current?.close();
      (mapRef.current as unknown as { __cmClickCleanup?: () => void } | null)?.__cmClickCleanup?.();
      managerRef.current?.destroy();
      managerRef.current = null;
      mapRef.current?.destroy();
      mapRef.current = null;
      amapRef.current = null;
    };
  }, []);

  // 版本/候选变化：清空旧图层并适配视野，避免 V1/V2 混用
  useEffect(() => {
    if (!ready || !managerRef.current || !mapRef.current) return;
    managerRef.current.clearAll();
    if (candidates.length > 0) {
      mapRef.current.setFitView(undefined, false, [40, 40, 40, 60]);
    }
  }, [ready, task.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 新版本图层就绪后适配当前版本数据范围（等图层渲染完）
  useEffect(() => {
    if (!ready || candidates.length === 0) return;
    const t = setTimeout(() => mapRef.current?.setFitView(undefined, false, [40, 40, 40, 60]), 220);
    return () => clearTimeout(t);
  }, [ready, task.id, candidates.length]);

  // 选中候选（列表点击 token）→ 定位
  useEffect(() => {
    if (!ready || !mapRef.current || !selectedPoint) return;
    mapRef.current.setZoomAndCenter(Math.max(14, mapRef.current.getZoom?.() ?? 13), selectedPoint);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focusToken]);

  // 全屏/布局变化后 resize + 容器尺寸监听
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => mapRef.current?.resize?.(), 80);
    const el = containerRef.current;
    const ro = el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => mapRef.current?.resize?.()) : null;
    if (el && ro) ro.observe(el);
    return () => {
      clearTimeout(t);
      ro?.disconnect();
    };
  }, [ready, fullscreen]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  // 行政区边界按需加载
  useEffect(() => {
    if (!visible.district || boundary.loading || boundary.available || boundary.rings.length > 0 || boundaryTriedRef.current) return;
    boundaryTriedRef.current = true;
    setBoundary((b) => ({ ...b, loading: true }));
    fetch(`/api/regions/boundary?adcode=${encodeURIComponent(task.cityAdcode)}`)
      .then(async (r) => (await r.json()) as { ok: boolean; data?: { polyline?: string | null; available?: boolean; error?: string | null; reason?: string | null } })
      .then((j) => {
        if (!j.ok || !j.data) throw new Error("行政区边界加载失败");
        const rings = j.data.polyline ? parseAmapPolyline(j.data.polyline) : [];
        setBoundary({ loading: false, rings, available: Boolean(j.data.available) && rings.length > 0, error: j.data.error ?? j.data.reason ?? null });
      })
      .catch((e) => setBoundary({ loading: false, rings: [], available: false, error: e instanceof Error ? e.message : "边界加载失败" }));
  }, [visible.district, boundary, task.cityAdcode]);

  // 候选图层
  useEffect(() => {
    const AMap = amapRef.current;
    const map = mapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !map || !manager) return;
    const group = new AMap.OverlayGroup();
    for (const c of displayCandidates) {
      const isSelected = c.rank === selectedRank;
      const lc = (c as { lifecycle?: string | null }).lifecycle;
      const color = lc === "eliminated" ? "#d64545" : lc === "changed" ? "#c07f13" : lc === "pending_review" ? "#6b7686" : lc === "reactivated" ? "#7b5cd6" : lc === "active" ? "#1668dc" : "#0e9f8a";
      const marker = new AMap.Marker({
        position: [c.centerLng, c.centerLat],
        anchor: "bottom-center",
        bubble: true,
        cursor: "pointer",
        zIndex: 120,
        content: `<div style="display:flex;align-items:center;justify-content:center;width:${isSelected ? 30 : 24}px;height:${isSelected ? 30 : 24}px;border-radius:50%;background:${isSelected ? "#0b3d6e" : color};color:#fff;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 8px rgba(11,61,110,.35)">${c.rank < 0 ? "×" : c.rank}</div>`,
      });
      marker.on("click", () => {
        if (c.rank > 0) onSelectRank(c.rank);
        showInfo(
          lc === "eliminated" ? `已淘汰候选 ${c.name}` : `候选 #${c.rank} ${c.name}`,
          lc === "eliminated"
            ? ["上一版本存在，本版本未匹配或不再满足条件", `格网 ${c.cellM}m`]
            : [`机会分 ${(c as { score?: number }).score ?? "-"}（${(c as { grade?: string }).grade ?? "-"}）`, `格网 ${c.cellM}m`, `坐标 ${c.centerLng.toFixed(6)}, ${c.centerLat.toFixed(6)}`],
          [c.centerLng, c.centerLat],
        );
      });
      group.addOverlay(marker);
    }
    manager.set("candidates", group, displayCandidates.length, visible.candidates);
  }, [ready, candidates, displayCandidates, selectedRank, visible.candidates, onSelectRank, showInfo]);

  // AOI：由该版本候选点推导（没有原始报批边界时明确标注“推导”）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    if (candidates.length === 0) {
      manager.clear("aoi");
      return;
    }
    const pts = candidates.map((c) => [c.centerLng, c.centerLat] as [number, number]);
    let path = convexHull(pts);
    if (path.length < 3) path = squareAround(pts[0]![0], pts[0]![1], Math.max(500, candidates[0]!.cellM * 2));
    else {
      const lngs = path.map((p) => p[0]);
      const lats = path.map((p) => p[1]);
      const padLng = (Math.max(...lngs) - Math.min(...lngs)) * 0.08 + 0.002;
      const padLat = (Math.max(...lats) - Math.min(...lats)) * 0.08 + 0.002;
      path = path.map(([lng, lat]) => [lng + (lng >= (Math.max(...lngs) + Math.min(...lngs)) / 2 ? padLng : -padLng), lat + (lat >= (Math.max(...lats) + Math.min(...lats)) / 2 ? padLat : -padLat)]);
    }
    const polygon = new AMap.Polygon({
      path,
      strokeColor: "#1668dc",
      strokeWeight: 2,
      strokeStyle: "dashed",
      strokeOpacity: 0.9,
      fillColor: "#1668dc",
      fillOpacity: 0.055,
      bubble: true,
      zIndex: 20,
    });
    polygon.on("click", () => showInfo("调查范围 AOI（推导）", ["由该版本候选点凸包/缓冲区推导", "不是原始报批红线，不可用于合规结论"], [path[0]![0], path[0]![1]]));
    manager.set("aoi", polygon, 1, visible.aoi);
  }, [ready, candidates, visible.aoi, showInfo]);

  // 行政区边界
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    if (boundary.rings.length === 0) {
      manager.clear("district");
      return;
    }
    const group = new AMap.OverlayGroup();
    for (const ring of boundary.rings) {
      group.addOverlay(new AMap.Polygon({ path: ring, strokeColor: "#6b7686", strokeWeight: 1.2, strokeOpacity: 0.7, fillOpacity: 0, bubble: false, zIndex: 10 }));
    }
    manager.set("district", group, boundary.rings.length, visible.district);
  }, [ready, boundary.rings, visible.district]);

  // 充电站（大量点用 MassMarks；点击显示设施信息）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager || !ctx) return;
    if (ctx.charging.length === 0) {
      manager.clear("charging");
      return;
    }
    const data = ctx.charging.map((p) => ({ lnglat: [p.lng, p.lat], ...p }));
    const mass = new AMap.MassMarks({
      data,
      style: { url: dotUrl("#4b5563"), size: [7, 7], anchor: [3.5, 3.5], zIndex: 70 },
      zIndex: 70,
    });
    mass.on("click", (e?: unknown) => {
      const d = (e as { data?: MapPoint })?.data;
      if (d) showInfo(d.name, [`类别：${d.category}`, `来源：${d.source}`, "POI 记录口径，非枪数"], [d.lng, d.lat]);
    });
    manager.set("charging", mass, ctx.charging.length, visible.charging);
  }, [ready, ctx, visible.charging, showInfo]);

  // 需求 POI（MassMarks，避免 2000+ Marker；明确代理口径）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager || !ctx) return;
    if (ctx.demand.length === 0) {
      manager.clear("demand");
      return;
    }
    const data = ctx.demand.map((p) => ({ lnglat: [p.lng, p.lat], ...p }));
    const mass = new AMap.MassMarks({
      data,
      style: { url: dotUrl("#0e9f8a"), size: [5, 5], anchor: [2.5, 2.5], zIndex: 60, opacity: 0.65 },
      zIndex: 60,
    });
    mass.on("click", (e?: unknown) => {
      const d = (e as { data?: MapPoint })?.data;
      if (d) showInfo(d.name, [`类别：${d.category}`, `来源：${d.source}`, "需求 POI 为空间代理，不代表真实市场需求"], [d.lng, d.lat]);
    });
    manager.set("demand", mass, ctx.demand.length, visible.demand);
  }, [ready, ctx, visible.demand, showInfo]);

  // 同品类竞争设施：选中候选 3km 内（真实子集）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    manager.clear("competition");
    if (!selected || !ctx) return;
    const near = ctx.charging.filter((p) => haversineM({ lng: selected.centerLng, lat: selected.centerLat }, { lng: p.lng, lat: p.lat }) <= 3000);
    if (near.length === 0) return;
    const data = near.map((p) => ({ lnglat: [p.lng, p.lat], ...p }));
    const mass = new AMap.MassMarks({
      data,
      style: { url: dotUrl("#c07f13"), size: [9, 9], anchor: [4.5, 4.5], zIndex: 80 },
      zIndex: 80,
    });
    mass.on("click", (e?: unknown) => {
      const d = (e as { data?: MapPoint })?.data;
      if (d) showInfo(d.name, [`距选中候选 ≤3km`, `类别：${d.category}`, `来源：${d.source}`], [d.lng, d.lat]);
    });
    manager.set("competition", mass, near.length, visible.competition);
  }, [ready, selected, ctx, visible.competition, showInfo]);

  // 米制分析圆（100/500/1000/3000 + 实际评分半径）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    const configs: Array<{ id: LayerId; radius: number; color: string }> = [
      { id: "ring100", radius: 100, color: "#1668dc" },
      { id: "ring500", radius: 500, color: "#1668dc" },
      { id: "ring1000", radius: 1000, color: "#1668dc" },
      { id: "ring3000", radius: 3000, color: "#1668dc" },
      { id: "ringActual", radius: ctx?.radiusM ?? 1000, color: "#0b3d6e" },
    ];
    for (const c of configs) {
      manager.clear(c.id);
      if (!selectedPoint || !visible[c.id]) continue;
      const circle = new AMap.Circle({
        center: selectedPoint,
        radius: c.radius,
        strokeColor: c.color,
        strokeWeight: c.id === "ringActual" ? 2 : 1.2,
        strokeStyle: c.id === "ringActual" ? "solid" : "dashed",
        fillColor: c.color,
        fillOpacity: c.id === "ringActual" ? 0.03 : 0.015,
        bubble: true,
        zIndex: 10,
      });
      circle.on("click", () => showInfo(`${c.radius}m 分析范围`, ["以当前选中候选为圆心", "距离环用于空间阅读，不等同评分结果"], selectedPoint));
      manager.set(c.id, circle, 1, true);
    }
  }, [ready, selectedPoint, visible.ring100, visible.ring500, visible.ring1000, visible.ring3000, visible.ringActual, ctx?.radiusM, showInfo]);

  // 数据覆盖：500m 有站格网（仅已加载充电站；不代表全城覆盖）
  useEffect(() => {
    if (!ctx) return;
    const cells = new Map<string, { lng: number; lat: number; count: number }>();
    for (const p of ctx.charging) {
      const latKey = Math.floor(p.lat / (500 / 111320));
      const lngKey = Math.floor(p.lng / (500 / (111320 * Math.cos((p.lat * Math.PI) / 180))));
      const key = `${lngKey}:${latKey}`;
      const lat = latKey * (500 / 111320) + 250 / 111320;
      const lng = lngKey * (500 / (111320 * Math.cos((p.lat * Math.PI) / 180))) + 250 / (111320 * Math.cos((p.lat * Math.PI) / 180));
      const cur = cells.get(key);
      if (cur) cur.count += 1;
      else cells.set(key, { lng, lat, count: 1 });
    }
    setCoverageCells([...cells.values()]);
  }, [ctx]);

  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    if (!visible.coverage || coverageCells.length === 0) {
      manager.clear("coverage");
      return;
    }
    const group = new AMap.OverlayGroup();
    for (const cell of coverageCells) {
      group.addOverlay(new AMap.Polygon({
        path: squareAround(cell.lng, cell.lat, 500),
        strokeColor: "#7b5cd6",
        strokeWeight: 0.3,
        strokeOpacity: 0.25,
        fillColor: "#7b5cd6",
        fillOpacity: 0.10,
        bubble: true,
        zIndex: 5,
      }));
    }
    manager.set("coverage", group, coverageCells.length, true);
  }, [ready, coverageCells, visible.coverage]);

  const layerCounts: Record<LayerId, number> = {
    aoi: candidates.length > 0 ? 1 : 0,
    district: boundary.rings.length,
    candidates: displayCandidates.length,
    charging: ctx?.counts.charging ?? 0,
    competition: selected && ctx ? ctx.charging.filter((p) => haversineM({ lng: selected.centerLng, lat: selected.centerLat }, { lng: p.lng, lat: p.lat }) <= 3000).length : 0,
    demand: ctx?.counts.demand ?? 0,
    ring100: selected ? 1 : 0,
    ring500: selected ? 1 : 0,
    ring1000: selected ? 1 : 0,
    ring3000: selected ? 1 : 0,
    ringActual: selected ? 1 : 0,
    coverage: coverageCells.length,
  };

  const fit = useCallback(() => {
    mapRef.current?.setFitView(undefined, false, [40, 40, 40, 60]);
  }, []);
  const reset = useCallback(() => {
    if (!mapRef.current) return;
    const center: [number, number] = selectedPoint ?? [114.05, 22.55];
    mapRef.current.setZoomAndCenter(12, center);
  }, [selectedPoint]);

  if (!jsapiKey || !securityCode) {
    return <div className="flex h-72 items-center justify-center rounded-card border border-dashed border-surface-border bg-surface p-4 text-xs text-ink-muted">地图未配置：请到系统设置填写高德 JSAPI Key 与安全密钥。</div>;
  }

  return (
    <div className={cn("relative overflow-hidden rounded-card border border-surface-border bg-white", fullscreen ? "fixed inset-0 z-[80] rounded-none border-0 p-0" : "h-[420px]")}>
      <div ref={containerRef} className="h-full w-full" />

      {/* 顶部版本/图层控制 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2">
        <div className="pointer-events-auto rounded-md border border-white/80 bg-white/95 px-2 py-1 text-[11px] shadow-sm">
          <div className="flex items-center gap-1.5 font-medium text-primary-deep">
            <MapPin className="h-3.5 w-3.5" /> 地图 · 调查 {task.investigationId ? task.investigationId.slice(0, 8) : "legacy"} · V{task.revision > 0 ? task.revision : "—"}
          </div>
          <div className="text-ink-muted">GCJ02 · 当前版本数据，不与其它版本混用</div>
        </div>
        <div className="pointer-events-auto flex items-center gap-1">
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={() => setLayersOpen((v) => !v)} title="图层">
            <Layers className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={fit} title="适配调查数据">
            <Crosshair className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={reset} title="恢复默认视角">
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={() => { const next = mapStyle === "amap://styles/normal" ? "amap://styles/whitesmoke" : "amap://styles/normal"; setMapStyle(next); mapRef.current?.setMapStyle?.(next); }} title={mapStyle === "amap://styles/normal" ? "切换浅色底图" : "切换彩色底图"}>
            <Palette className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={() => setFullscreen((v) => !v)} title={fullscreen ? "退出全屏" : "全屏"}>
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Expand className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      {/* 图层管理 */}
      {layersOpen && (
        <div className="absolute bottom-2 left-2 z-10 max-h-[70%] w-52 overflow-auto rounded-md border border-surface-border bg-white/95 p-2 text-[11px] shadow-pop">
          <div className="mb-1 flex items-center justify-between font-medium text-primary-deep">
            <span>图层</span>
            <button type="button" className="text-ink-muted" onClick={() => setLayersOpen(false)} aria-label="关闭图层面板"><X className="h-3 w-3" /></button>
          </div>
          {LAYER_META.map((m) => {
            const count = layerCounts[m.id];
            return (
              <label key={m.id} className={cn("flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-surface-muted", !visible[m.id] && "opacity-60")} title={m.hint}>
                <input type="checkbox" checked={visible[m.id]} onChange={(e) => setVisible((v) => ({ ...v, [m.id]: e.target.checked }))} className="h-3 w-3 accent-[#1668dc]" />
                <span className="h-2 w-2 rounded-full" style={{ background: m.color }} />
                <span className="min-w-0 flex-1 truncate">{m.label}</span>
                <span className="text-ink-muted">{count}</span>
              </label>
            );
          })}
          {boundary.loading && <div className="mt-1 text-ink-muted">行政区边界加载中…</div>}
          {boundary.error && <div className="mt-1 text-amber-700">{boundary.error}</div>}
        </div>
      )}

      {/* 图例/质量提示 */}
      <div className="pointer-events-none absolute bottom-2 right-2 z-10 max-w-[250px] rounded-md border border-surface-border bg-white/95 p-2 text-[10px] leading-relaxed text-ink-muted shadow-sm">
        <div className="flex flex-wrap gap-x-2 gap-y-1">
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#0e9f8a]" />新增</span>
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#1668dc]" />持续</span>
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#c07f13]" />变化</span>
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#d64545]" />淘汰</span>
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#6b7686]" />待确认</span>
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#4b5563]" />充电站</span>
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#c07f13]" />竞争</span>
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#0e9f8a] opacity-60" />需求代理</span>
        </div>
        <div className="mt-1 border-t border-surface-border pt-1">
          需求 POI 是空间代理，不代表真实市场需求；灰色未覆盖不等于无需求。
          {ctx?.quality?.occupancy500m != null && <> 500m 格网占用 {(ctx.quality.occupancy500m * 100).toFixed(1)}%（{ctx.quality.level ?? "-"}）。</>}
        </div>
        {ctx?.truncated && <div className="mt-1 text-amber-700">点位已截断显示（每类最多 800 个最近点），计数为库内总数。</div>}
      </div>

      {/* 选中候选快捷信息 */}
      {selected && (
        <div className="absolute left-2 top-16 z-10 max-w-[230px] rounded-md border border-surface-border bg-white/95 p-2 text-[11px] shadow-sm">
          <div className="font-medium text-primary-deep">#{selected.rank} {selected.name}</div>
          <div className="text-ink-muted">机会分 {selected.score}（{selected.grade}） · 格网 {selected.cellM}m</div>
          <div className="text-ink-muted">评分半径 {ctx?.radiusM ?? "—"}m</div>
        </div>
      )}

      {ctxLoading && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/70">
          <span className="flex items-center gap-2 text-xs text-ink-muted"><Loader2 className="h-4 w-4 animate-spin" /> 加载当前版本空间数据…</span>
        </div>
      )}
      {ctxError && (
        <div className="absolute inset-x-3 top-16 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">
          地图数据加载失败：{ctxError}
          <button type="button" className="ml-2 underline" onClick={() => setCtxRetry((t) => t + 1)}>重试数据</button>
        </div>
      )}
      {!ctxLoading && ctx && !ctx.hasSpatialData && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/85 p-6">
          <div className="max-w-sm text-center text-xs text-ink-muted">
            <div className="font-medium text-ink">该版本没有保存候选空间结果</div>
            <p className="mt-1">不会使用当前版本数据替代历史版本。可切换有候选的版本，或重新运行调查。</p>
          </div>
        </div>
      )}
      {mapError && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/90 p-4 text-center">
          <div>
            <div className="text-sm text-danger">{mapError}</div>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => setRetryTick((t) => t + 1)}>重试加载</Button>
          </div>
        </div>
      )}
      {fullscreen && (
        <div className="absolute right-3 top-14 z-10">
          <Badge tone="blue">全屏 · Esc 退出</Badge>
        </div>
      )}
    </div>
  );
}
