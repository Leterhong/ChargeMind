"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, Expand, Layers, Loader2, MapPin, Minimize2, Palette, RotateCcw, X } from "lucide-react";
import { loadAmap, type AMapMap, type AMapNS, type AMapOverlay } from "@/lib/amap-loader";
import { MapLayerManager } from "@/lib/map/layer-manager";
import { haversineM, isValidLngLat, parseAmapPolyline } from "@/lib/spatial-engine/geo";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AgentTaskDetailDto } from "@/lib/ai-agent/types";
import type {
  MapSelection,
  SpatialCandidateDto,
  SpatialContextDto,
  SpatialEvidenceDto,
} from "@/lib/ai-agent/spatial-context";

const COLORS = {
  blue: "#1f4bff",
  deep: "#0a1834",
  teal: "#00a889",
  amber: "#b4740a",
  red: "#cf443b",
  gray: "#5f6f87",
  slate: "#4b5563",
  coverage: "#5b7c99",
  violetFree: "#2f8f9d",
};

type LayerId =
  | "aoi"
  | "district"
  | "candidates"
  | "charging"
  | "competition"
  | "demand"
  | "opportunity"
  | "blindspots"
  | "coverage"
  | "density"
  | "ring500"
  | "ring1000"
  | "ringActual"
  | "selection";

const LAYER_META: Array<{ id: LayerId; label: string; color: string; hint: string; source: string }> = [
  { id: "aoi", label: "调查范围 AOI", color: COLORS.blue, hint: "由该版本候选范围推导，不是报批边界", source: "候选点凸包 / 缓冲区（前端推导）" },
  { id: "district", label: "行政区边界", color: COLORS.gray, hint: "高德行政区 polyline（GCJ02）", source: "/api/regions/boundary" },
  { id: "candidates", label: "候选区域", color: COLORS.teal, hint: "当前调查版本候选", source: "AgentCandidate（本任务）" },
  { id: "charging", label: "现有充电站", color: COLORS.slate, hint: "库内高德 POI，非枪数", source: "POI 表 / 高德" },
  { id: "demand", label: "需求 POI", color: COLORS.teal, hint: "空间代理，不等于真实需求", source: "POI 表 / 高德" },
  { id: "competition", label: "竞争分布", color: COLORS.amber, hint: "选中候选 3km 内充电站（真实子集）", source: "POI 表 + 选中候选距离" },
  { id: "opportunity", label: "机会区域", color: COLORS.teal, hint: "机会分析原始评分区域，不是收益率", source: "SpatialAnalysisResult.kind=opportunity" },
  { id: "blindspots", label: "空间盲区", color: COLORS.red, hint: "服务盲区分析格网；insufficient 是数据缺口，不是低需求", source: "SpatialAnalysisResult.kind=blindspots" },
  { id: "coverage", label: "站点覆盖格网（推导）", color: COLORS.coverage, hint: "按已加载站点生成的 500m 格网，不是覆盖分析结论", source: "已加载充电站 POI（前端推导）" },
  { id: "density", label: "需求密度热点", color: COLORS.teal, hint: "POI 需求代理热点，不是订单/车流", source: "SpatialAnalysisResult.kind=density.hotspots" },
  { id: "ring500", label: "500m 距离环", color: COLORS.blue, hint: "以选中候选为圆心", source: "选中候选 + 固定半径" },
  { id: "ring1000", label: "1km 距离环", color: COLORS.blue, hint: "以选中候选为圆心", source: "选中候选 + 固定半径" },
  { id: "ringActual", label: "实际评分半径", color: COLORS.deep, hint: "该版本需求 radiusM", source: "任务 requirement.radiusM" },
  { id: "selection", label: "选中高亮", color: COLORS.deep, hint: "当前对象/证据高亮，不可关闭", source: "当前选择" },
];

const TOGGLE_LAYERS = LAYER_META.filter((m) => m.id !== "selection");

const DEFAULT_VISIBLE: Record<LayerId, boolean> = {
  aoi: true,
  district: true,
  candidates: true,
  charging: true,
  competition: false,
  demand: false,
  opportunity: true,
  blindspots: false,
  coverage: false,
  density: false,
  ring500: false,
  ring1000: true,
  ringActual: true,
  selection: true,
};

function dotUrl(color: string, size = 10) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - 1}" fill="${color}" stroke="#ffffff" stroke-width="1"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function convexHull(points: Array<[number, number]>): Array<[number, number]> {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length <= 2) return pts;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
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

function gradeColor(grade: string): string {
  if (grade === "A") return COLORS.teal;
  if (grade === "B") return COLORS.blue;
  if (grade === "C") return COLORS.amber;
  return COLORS.gray;
}

function blindspotColor(grade: string): string {
  if (grade === "high" || grade === "blind") return COLORS.red;
  if (grade === "medium") return "#d97706";
  if (grade === "low") return "#eab308";
  return COLORS.gray;
}

export function SpatialMapWorkbench({
  task,
  ctx,
  ctxLoading,
  ctxError,
  onRetryContext,
  selectedRank,
  focusToken,
  onSelectRank,
  selection,
  onSelectObject,
  evidenceFocus,
  jsapiKey,
  securityCode,
  comparison,
  heightClass = "h-[min(68vh,760px)] min-h-[480px]",
}: {
  task: AgentTaskDetailDto;
  ctx: SpatialContextDto | null;
  ctxLoading: boolean;
  ctxError: string | null;
  onRetryContext: () => void;
  selectedRank: number | null;
  focusToken: number;
  onSelectRank: (rank: number) => void;
  selection: MapSelection | null;
  onSelectObject: (selection: MapSelection) => void;
  evidenceFocus: { evidence: SpatialEvidenceDto; token: number } | null;
  jsapiKey: string;
  securityCode: string;
  comparison?: { changes: Array<{ changeType: string; before: unknown }> } | null;
  heightClass?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<AMapMap | null>(null);
  const amapRef = useRef<AMapNS | null>(null);
  const managerRef = useRef<MapLayerManager | null>(null);
  const infoRef = useRef<{ open(m: AMapMap, pos: [number, number]): void; close(): void; setContent(html: string): void } | null>(null);
  const candidateOverlaysRef = useRef<AMapOverlay[]>([]);
  const blindspotOverlaysRef = useRef<AMapOverlay[]>([]);
  const dataRef = useRef<{
    ctx: SpatialContextDto | null;
    visible: Record<LayerId, boolean>;
    selection: MapSelection | null;
  }>({ ctx: null, visible: DEFAULT_VISIBLE, selection: null });
  const fittedTaskRef = useRef<string | null>(null);

  const [ready, setReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [visible, setVisible] = useState<Record<LayerId, boolean>>(DEFAULT_VISIBLE);
  const [layersOpen, setLayersOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [mapStyle, setMapStyle] = useState("amap://styles/whitesmoke");
  const [boundary, setBoundary] = useState<{ loading: boolean; rings: Array<Array<[number, number]>>; error: string | null; available: boolean }>({
    loading: false,
    rings: [],
    error: null,
    available: false,
  });
  const boundaryTriedRef = useRef(false);
  const [coverageCells, setCoverageCells] = useState<Array<{ lng: number; lat: number; count: number }>>([]);
  const [mapNotice, setMapNotice] = useState<string | null>(null);

  const candidates = useMemo(
    () => (ctx?.candidates.length ? ctx.candidates : task.candidates.filter((c) => isValidLngLat({ lng: c.centerLng, lat: c.centerLat }))),
    [ctx, task.candidates],
  );
  const eliminatedCandidates = useMemo(
    () =>
      (comparison?.changes ?? [])
        .filter((ch) => ch.changeType === "eliminated")
        .map((ch, i) => {
          const b = ch.before as { candidateKey?: string; name?: string; centerLng?: number; centerLat?: number; cellM?: number } | null;
          if (!b || !isValidLngLat({ lng: b.centerLng ?? NaN, lat: b.centerLat ?? NaN })) return null;
          return {
            id: `eliminated:${b.candidateKey ?? i}`,
            rank: -1 - i,
            name: b.name ?? "已淘汰候选",
            centerLng: b.centerLng!,
            centerLat: b.centerLat!,
            cellM: b.cellM ?? 500,
            lifecycle: "eliminated",
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x)),
    [comparison],
  );
  const displayCandidates = useMemo(() => [...candidates, ...eliminatedCandidates], [candidates, eliminatedCandidates]);
  const selected = candidates.find((c) => c.rank === selectedRank) ?? null;
  const selectedPoint = selected ? ([selected.centerLng, selected.centerLat] as [number, number]) : null;

  dataRef.current = { ctx, visible, selection };

  const showInfo = useCallback((title: string, lines: string[], pos: [number, number]) => {
    const info = infoRef.current;
    const map = mapRef.current;
    if (!info || !map) return;
    const div = document.createElement("div");
    div.style.cssText = "max-width:300px;font-size:12.5px;line-height:1.65;padding:3px 2px";
    const h = document.createElement("div");
    h.style.cssText = "font-weight:600;color:#0a1834";
    h.textContent = title;
    div.appendChild(h);
    for (const line of lines) {
      const d = document.createElement("div");
      d.style.color = "#5f6f87";
      d.textContent = line;
      div.appendChild(d);
    }
    info.setContent(div.outerHTML);
    info.open(map, pos);
  }, []);

  // 选中候选变化时收起上一条气泡，避免气泡与当前选择不一致
  useEffect(() => {
    infoRef.current?.close();
  }, [selectedRank]);

  // 初始化地图（只创建一次）
  useEffect(() => {
    if (!jsapiKey || !securityCode) return;
    let cancelled = false;
    setReady(false);
    setMapError(null);
    try {
      managerRef.current?.destroy();
      managerRef.current = null;
      infoRef.current?.close();
      mapRef.current?.destroy();
      mapRef.current = null;
    } catch {
      /* ignore */
    }
    loadAmap(jsapiKey, securityCode)
      .then((AMap) => {
        if (cancelled || !containerRef.current) return;
        amapRef.current = AMap;
        const center: [number, number] = selectedPoint ?? [114.05, 22.55];
        const map = new AMap.Map(containerRef.current, { viewMode: "2D", zoom: 12, center, mapStyle });
        mapRef.current = map;
        managerRef.current = new MapLayerManager(map);
        infoRef.current = new AMap.InfoWindow({ offset: [0, -8], isCustom: false });

        map.on("click", (e?: unknown) => {
          const ll = (e as { lnglat?: { getLng(): number; getLat(): number } })?.lnglat;
          if (!ll) return;
          const lng = ll.getLng();
          const lat = ll.getLat();
          const d = dataRef.current;
          const points: Array<{ p: SpatialCandidateDto; ds: number }> = [];
          for (const c of d.ctx?.candidates ?? []) points.push({ p: c, ds: haversineM({ lng, lat }, { lng: c.centerLng, lat: c.centerLat }) });
          points.sort((a, b) => a.ds - b.ds);
          if (points[0] && points[0].ds <= 80) {
            onSelectRank(points[0].p.rank);
            onSelectObject({ type: "candidate", id: points[0].p.id, rank: points[0].p.rank, name: points[0].p.name, lng: points[0].p.centerLng, lat: points[0].p.centerLat });
            return;
          }
          const facilities: Array<{ id: string; name: string; lng: number; lat: number; category: string; source: string; ds: number }> = [];
          if (d.visible.charging) {
            for (const p of d.ctx?.charging ?? []) facilities.push({ ...p, ds: haversineM({ lng, lat }, { lng: p.lng, lat: p.lat }) });
          }
          if (d.visible.demand) {
            for (const p of d.ctx?.demand ?? []) facilities.push({ ...p, ds: haversineM({ lng, lat }, { lng: p.lng, lat: p.lat }) });
          }
          facilities.sort((a, b) => a.ds - b.ds);
          const hit = facilities[0];
          if (hit && hit.ds <= 50) {
            onSelectObject({
              type: hit.category === "charging_station" ? "charging" : "demand",
              id: hit.id,
              name: hit.name,
              lng: hit.lng,
              lat: hit.lat,
              category: hit.category,
              source: hit.source,
            });
            showInfo(hit.name, [`类别：${hit.category}`, `来源：${hit.source}`, hit.category === "charging_station" ? "POI 记录口径，非枪数" : "需求 POI 为空间代理，不代表真实市场需求"], [hit.lng, hit.lat]);
          }
        });

        const containerEl = containerRef.current;
        const onContainerClick = (ev: MouseEvent) => {
          if (!containerEl || (ev.target as Element | null)?.closest?.(".amap-marker")) return;
          const rect = containerEl.getBoundingClientRect();
          const ll = map.containerToLngLat?.([ev.clientX - rect.left, ev.clientY - rect.top]);
          if (!ll) return;
          const lng = ll.getLng();
          const lat = ll.getLat();
          const d = dataRef.current;
          const points: Array<{ id: string; name: string; lng: number; lat: number; category: string; source: string; ds: number }> = [];
          if (d.visible.charging) for (const p of d.ctx?.charging ?? []) points.push({ ...p, ds: haversineM({ lng, lat }, { lng: p.lng, lat: p.lat }) });
          if (d.visible.demand) for (const p of d.ctx?.demand ?? []) points.push({ ...p, ds: haversineM({ lng, lat }, { lng: p.lng, lat: p.lat }) });
          points.sort((a, b) => a.ds - b.ds);
          const hit = points[0];
          if (hit && hit.ds <= 50) {
            onSelectObject({
              type: hit.category === "charging_station" ? "charging" : "demand",
              id: hit.id,
              name: hit.name,
              lng: hit.lng,
              lat: hit.lat,
              category: hit.category,
              source: hit.source,
            });
            showInfo(hit.name, [`类别：${hit.category}`, `来源：${hit.source}`, hit.category === "charging_station" ? "POI 记录口径，非枪数" : "需求 POI 为空间代理，不代表真实市场需求"], [hit.lng, hit.lat]);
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

  // 任务切换：清空旧图层，绝不残留上一任务数据
  useEffect(() => {
    fittedTaskRef.current = null;
    setMapNotice(null);
    candidateOverlaysRef.current = [];
    blindspotOverlaysRef.current = [];
    if (!ready || !managerRef.current) return;
    managerRef.current.clearAll();
  }, [ready, task.id]);

  // 新任务数据就绪后适配视野
  useEffect(() => {
    if (!ready || !ctx || fittedTaskRef.current === task.id) return;
    fittedTaskRef.current = task.id;
    if (!ctx.hasSpatialData) return;
    const t = setTimeout(() => {
      const candidateOverlays = candidateOverlaysRef.current;
      mapRef.current?.setFitView(candidateOverlays.length > 0 ? candidateOverlays : undefined, false, [56, 56, 56, 72]);
    }, 360);
    return () => clearTimeout(t);
  }, [ready, ctx, task.id]);

  // 选中候选（列表/证据联动）→ 定位
  useEffect(() => {
    if (!ready || !mapRef.current || !selectedPoint) return;
    mapRef.current.setZoomAndCenter(Math.max(14, mapRef.current.getZoom?.() ?? 13), selectedPoint);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focusToken]);

  // 证据→地图定位：只使用服务端返回的真实空间关联
  useEffect(() => {
    if (!ready || !mapRef.current || !evidenceFocus) return;
    const { evidence } = evidenceFocus;
    const spatial = evidence.spatial;
    if (!spatial) {
      setMapNotice(`证据「${evidence.label}」没有可用空间位置：${evidence.attributionReason ?? "数据库未记录可靠坐标关联"}`);
      return;
    }
    if (spatial.type === "city" || (spatial.lng == null && spatial.lat == null && spatial.type !== "candidates")) {
      setMapNotice(`证据「${evidence.label}」为${spatial.type === "city" ? "城市级" : "无单点"}证据，未执行地图定位。`);
      return;
    }
    setMapNotice(null);
    if (spatial.type === "candidates") {
      const overlays = candidateOverlaysRef.current;
      if (overlays.length > 0) {
        mapRef.current.setFitView(overlays, false, [56, 56, 56, 72]);
      }
      return;
    }
    if (spatial.type === "cells") {
      const overlays = blindspotOverlaysRef.current;
      if (overlays.length > 0) {
        mapRef.current.setFitView(overlays, false, [56, 56, 56, 72]);
      } else if (spatial.lng != null && spatial.lat != null) {
        mapRef.current.setZoomAndCenter(12, [spatial.lng, spatial.lat]);
      }
      return;
    }
    if (spatial.lng != null && spatial.lat != null) {
      mapRef.current.setZoomAndCenter(15, [spatial.lng, spatial.lat]);
      showInfo(evidence.label, [spatial.label, spatial.basis], [spatial.lng, spatial.lat]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, evidenceFocus?.token]);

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
  }, [ready, fullscreen, heightClass]);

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
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    const group = new AMap.OverlayGroup();
    const overlays: AMapOverlay[] = [];
    for (const c of displayCandidates) {
      const isSelected = c.rank === selectedRank;
      const lc = (c as { lifecycle?: string | null }).lifecycle;
      const color =
        lc === "eliminated" ? COLORS.red : lc === "changed" ? COLORS.amber : lc === "pending_review" ? COLORS.gray : lc === "reactivated" ? COLORS.violetFree : lc === "active" ? COLORS.blue : COLORS.teal;
      const marker = new AMap.Marker({
        position: [c.centerLng, c.centerLat],
        anchor: "bottom-center",
        bubble: true,
        cursor: "pointer",
        zIndex: 120,
        content: `<div style="display:flex;align-items:center;justify-content:center;width:${isSelected ? 32 : 25}px;height:${isSelected ? 32 : 25}px;border-radius:50%;background:${isSelected ? COLORS.deep : color};color:#fff;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 8px rgba(11,61,110,.35)">${c.rank < 0 ? "×" : c.rank}</div>`,
      });
      marker.on("click", () => {
        if (c.rank > 0) {
          infoRef.current?.close();
          onSelectRank(c.rank);
          onSelectObject({ type: "candidate", id: c.id, rank: c.rank, name: c.name, lng: c.centerLng, lat: c.centerLat });
        }
      });
      group.addOverlay(marker);
      overlays.push(marker);
    }
    candidateOverlaysRef.current = overlays;
    manager.set("candidates", group, displayCandidates.length, visible.candidates);
  }, [ready, candidates, displayCandidates, selectedRank, visible.candidates, onSelectRank, onSelectObject]);

  // AOI：由该版本候选点推导（明确标注“推导”）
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
      path = path.map(([lng, lat]) => [
        lng + (lng >= (Math.max(...lngs) + Math.min(...lngs)) / 2 ? padLng : -padLng),
        lat + (lat >= (Math.max(...lats) + Math.min(...lats)) / 2 ? padLat : -padLat),
      ]);
    }
    const polygon = new AMap.Polygon({
      path,
      strokeColor: COLORS.blue,
      strokeWeight: 2,
      strokeStyle: "dashed",
      strokeOpacity: 0.9,
      fillColor: COLORS.blue,
      fillOpacity: 0.045,
      bubble: false,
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
      group.addOverlay(new AMap.Polygon({ path: ring, strokeColor: COLORS.gray, strokeWeight: 1.2, strokeOpacity: 0.7, fillOpacity: 0, bubble: false, zIndex: 10 }));
    }
    manager.set("district", group, boundary.rings.length, visible.district);
  }, [ready, boundary.rings, visible.district]);

  // 充电站（MassMarks）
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
      style: { url: dotUrl(COLORS.slate, 9), size: [8, 8], anchor: [4, 4], zIndex: 70 },
      zIndex: 70,
    });
    mass.on("click", (e?: unknown) => {
      const d = (e as { data?: { id: string; name: string; lng: number; lat: number; category: string; source: string } })?.data;
      if (d) {
        onSelectObject({ type: "charging", id: d.id, name: d.name, lng: d.lng, lat: d.lat, category: d.category, source: d.source });
        showInfo(d.name, [`类别：${d.category}`, `来源：${d.source}`, "POI 记录口径，非枪数"], [d.lng, d.lat]);
      }
    });
    manager.set("charging", mass, ctx.charging.length, visible.charging);
  }, [ready, ctx, visible.charging, onSelectObject, showInfo]);

  // 需求 POI（MassMarks）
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
      style: { url: dotUrl(COLORS.teal, 8), size: [6, 6], anchor: [3, 3], zIndex: 60, opacity: 0.65 },
      zIndex: 60,
    });
    mass.on("click", (e?: unknown) => {
      const d = (e as { data?: { id: string; name: string; lng: number; lat: number; category: string; source: string } })?.data;
      if (d) {
        onSelectObject({ type: "demand", id: d.id, name: d.name, lng: d.lng, lat: d.lat, category: d.category, source: d.source });
        showInfo(d.name, [`类别：${d.category}`, `来源：${d.source}`, "需求 POI 为空间代理，不代表真实市场需求"], [d.lng, d.lat]);
      }
    });
    manager.set("demand", mass, ctx.demand.length, visible.demand);
  }, [ready, ctx, visible.demand, onSelectObject, showInfo]);

  // 竞争分布：选中候选 3km 内（真实子集）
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
      style: { url: dotUrl(COLORS.amber, 12), size: [10, 10], anchor: [5, 5], zIndex: 80 },
      zIndex: 80,
    });
    mass.on("click", (e?: unknown) => {
      const d = (e as { data?: { id: string; name: string; lng: number; lat: number; category: string; source: string } })?.data;
      if (d) {
        onSelectObject({ type: "charging", id: d.id, name: d.name, lng: d.lng, lat: d.lat, category: d.category, source: d.source });
        showInfo(d.name, ["距选中候选 ≤3km", `类别：${d.category}`, `来源：${d.source}`], [d.lng, d.lat]);
      }
    });
    manager.set("competition", mass, near.length, visible.competition);
  }, [ready, selected, ctx, visible.competition, onSelectObject, showInfo]);

  // 机会区域（真实 opportunity.areas）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    manager.clear("opportunity");
    const areas = ctx?.analysis.opportunity?.areas ?? [];
    if (areas.length === 0) return;
    const group = new AMap.OverlayGroup();
    for (let i = 0; i < areas.length; i += 1) {
      const area = areas[i]!;
      const color = gradeColor(area.grade);
      const polygon = new AMap.Polygon({
        path: squareAround(area.centerLng, area.centerLat, Math.max(150, area.cellM || 500)),
        strokeColor: color,
        strokeWeight: i === 0 ? 2 : 1.1,
        strokeOpacity: 0.8,
        fillColor: color,
        fillOpacity: i === 0 ? 0.16 : 0.07,
        bubble: false,
        zIndex: 40,
      });
      polygon.on("click", () => {
        onSelectObject({
          type: "opportunity",
          id: area.key,
          name: `机会区域 ${i + 1} · ${area.grade}`,
          lng: area.centerLng,
          lat: area.centerLat,
          score: area.score,
          grade: area.grade,
          confidence: area.confidence,
        });
        showInfo(`机会区域 ${i + 1} · ${area.grade}`, [`机会分 ${area.score}`, area.reasons[0] ?? "真实机会分析结果", "机会评分不是投资收益率"], [area.centerLng, area.centerLat]);
      });
      group.addOverlay(polygon);
    }
    manager.set("opportunity", group, areas.length, visible.opportunity);
  }, [ready, ctx?.analysis.opportunity, visible.opportunity, onSelectObject, showInfo]);

  // 空间盲区（真实 blindspots 格网）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    manager.clear("blindspots");
    blindspotOverlaysRef.current = [];
    const cells = ctx?.analysis.blindspots?.cells ?? [];
    if (cells.length === 0) return;
    const group = new AMap.OverlayGroup();
    const overlays: AMapOverlay[] = [];
    for (const cell of cells) {
      const color = blindspotColor(cell.grade);
      const polygon = new AMap.Polygon({
        path: squareAround(cell.lng, cell.lat, cell.cellM || 500),
        strokeColor: color,
        strokeWeight: 0.4,
        strokeOpacity: 0.45,
        fillColor: color,
        fillOpacity: cell.grade === "insufficient" ? 0.05 : 0.13,
        bubble: false,
        zIndex: 30,
      });
      polygon.on("click", () => {
        onSelectObject({
          type: "blindspot",
          id: `${cell.lng},${cell.lat}`,
          name: `空间盲区格网 · ${cell.grade}`,
          lng: cell.lng,
          lat: cell.lat,
          grade: cell.grade,
          reasons: cell.reasons,
        });
        showInfo(`空间盲区格网 · ${cell.grade}`, [cell.reasons[0] ?? "真实盲区分析结果", cell.grade === "insufficient" ? "数据缺口，不等于低需求" : "服务盲区等级来自盲区分析"], [cell.lng, cell.lat]);
      });
      group.addOverlay(polygon);
      overlays.push(polygon);
    }
    blindspotOverlaysRef.current = overlays;
    manager.set("blindspots", group, cells.length, visible.blindspots);
  }, [ready, ctx?.analysis.blindspots, visible.blindspots, onSelectObject, showInfo]);

  // 需求密度热点（真实 density.hotspots）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    manager.clear("density");
    const hotspots = ctx?.analysis.density?.hotspots ?? [];
    if (hotspots.length === 0) return;
    const group = new AMap.OverlayGroup();
    for (const h of hotspots) {
      const circle = new AMap.Circle({
        center: [h.lng, h.lat],
        radius: Math.max(180, h.cellM / 2),
        strokeColor: COLORS.teal,
        strokeWeight: 1,
        strokeOpacity: 0.5,
        fillColor: COLORS.teal,
        fillOpacity: 0.12,
        bubble: false,
        zIndex: 35,
      });
      circle.on("click", () => {
        showInfo("需求密度热点", [`需求代理指数 ${h.demandIndex}`, `POI ${h.totalCount} 个`, "POI 密度不是订单/车流"], [h.lng, h.lat]);
      });
      group.addOverlay(circle);
    }
    manager.set("density", group, hotspots.length, visible.density);
  }, [ready, ctx?.analysis.density, visible.density, showInfo]);

  // 距离环
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    const configs: Array<{ id: LayerId; radius: number; color: string }> = [
      { id: "ring500", radius: 500, color: COLORS.blue },
      { id: "ring1000", radius: 1000, color: COLORS.blue },
      { id: "ringActual", radius: ctx?.radiusM ?? 1000, color: COLORS.deep },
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
        fillOpacity: c.id === "ringActual" ? 0.025 : 0.012,
        bubble: false,
        zIndex: 10,
      });
      circle.on("click", () => showInfo(`${c.radius}m 分析范围`, ["以当前选中候选为圆心", "距离环用于空间阅读，不等同评分结果"], selectedPoint));
      manager.set(c.id, circle, 1, true);
    }
  }, [ready, selectedPoint, visible.ring500, visible.ring1000, visible.ringActual, ctx?.radiusM, showInfo]);

  // 站点覆盖格网（推导）：只使用已加载站点
  useEffect(() => {
    if (!ctx) {
      setCoverageCells([]);
      return;
    }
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
    for (const cell of coverageCells.slice(0, 600)) {
      group.addOverlay(
        new AMap.Polygon({
          path: squareAround(cell.lng, cell.lat, 500),
          strokeColor: COLORS.coverage,
          strokeWeight: 0.3,
          strokeOpacity: 0.25,
          fillColor: COLORS.coverage,
          fillOpacity: 0.09,
          bubble: false,
          zIndex: 5,
        }),
      );
    }
    manager.set("coverage", group, coverageCells.length, true);
  }, [ready, coverageCells, visible.coverage]);

  // 选中/证据高亮（独立层，避免叠加重建）
  useEffect(() => {
    const AMap = amapRef.current;
    const manager = managerRef.current;
    if (!ready || !AMap || !manager) return;
    manager.clear("selection");
    const group = new AMap.OverlayGroup();
    const addRing = (lng: number, lat: number, radius: number, color: string) => {
      group.addOverlay(
        new AMap.Circle({
          center: [lng, lat],
          radius: Math.max(40, radius),
          strokeColor: color,
          strokeWeight: 2.2,
          strokeStyle: "solid",
          strokeOpacity: 0.9,
          fillColor: color,
          fillOpacity: 0.04,
          bubble: false,
          zIndex: 140,
        }),
      );
    };
    if (selection?.type === "opportunity") addRing(selection.lng, selection.lat, 380, COLORS.teal);
    if (selection?.type === "blindspot") addRing(selection.lng, selection.lat, 380, COLORS.red);
    if (selection?.type === "charging" || selection?.type === "demand") addRing(selection.lng, selection.lat, 90, COLORS.deep);
    if (evidenceFocus) {
      const spatial = evidenceFocus.evidence.spatial;
      if (spatial?.type === "point" && spatial.lng != null && spatial.lat != null) addRing(spatial.lng, spatial.lat, spatial.radiusM ?? 160, COLORS.deep);
      if (spatial?.type === "area" && spatial.lng != null && spatial.lat != null) addRing(spatial.lng, spatial.lat, spatial.radiusM ?? 380, COLORS.deep);
      if (spatial?.type === "candidates") {
        for (const id of spatial.candidateIds) {
          const c = candidates.find((x) => x.id === id);
          if (c) addRing(c.centerLng, c.centerLat, Math.max(120, c.cellM / 2), COLORS.deep);
        }
      }
    }
    const count = group.getOverlays().length;
    if (count > 0) manager.set("selection", group, count, true);
  }, [ready, selection, evidenceFocus, candidates]);

  const layerCounts: Record<LayerId, number> = {
    aoi: candidates.length > 0 ? 1 : 0,
    district: boundary.rings.length,
    candidates: displayCandidates.length,
    charging: ctx?.counts.chargingLoaded ?? 0,
    competition: selected && ctx ? ctx.charging.filter((p) => haversineM({ lng: selected.centerLng, lat: selected.centerLat }, { lng: p.lng, lat: p.lat }) <= 3000).length : 0,
    demand: ctx?.counts.demandLoaded ?? 0,
    opportunity: ctx?.analysis.opportunity?.areas.length ?? 0,
    blindspots: ctx?.analysis.blindspots?.cells.length ?? 0,
    coverage: coverageCells.length,
    density: ctx?.analysis.density?.hotspots.length ?? 0,
    ring500: selected ? 1 : 0,
    ring1000: selected ? 1 : 0,
    ringActual: selected ? 1 : 0,
    selection: managerRef.current?.getCount("selection") ?? 0,
  };

  const layerStatus = (id: LayerId): { text: string; tone: "teal" | "gray" | "amber" | "red" } => {
    if (id === "district") {
      if (boundary.loading) return { text: "加载中", tone: "amber" };
      if (boundary.error) return { text: "失败", tone: "red" };
      return boundary.available ? { text: `已加载 ${boundary.rings.length}`, tone: "teal" } : { text: "无数据", tone: "gray" };
    }
    if (id === "charging" && ctx) {
      return ctx.counts.charging > ctx.counts.chargingLoaded
        ? { text: `加载 ${ctx.counts.chargingLoaded} / 总 ${ctx.counts.charging}`, tone: "amber" }
        : { text: `已加载 ${ctx.counts.chargingLoaded}`, tone: "teal" };
    }
    if (id === "demand" && ctx) {
      return ctx.counts.demand > ctx.counts.demandLoaded
        ? { text: `加载 ${ctx.counts.demandLoaded} / 总 ${ctx.counts.demand}`, tone: "amber" }
        : { text: `已加载 ${ctx.counts.demandLoaded}`, tone: "teal" };
    }
    if (id === "blindspots" && ctx?.analysis.blindspots) {
      const b = ctx.analysis.blindspots;
      return { text: `代表 ${b.cells.length} / 总 ${b.totalCells}`, tone: b.cells.length > 0 ? "teal" : "gray" };
    }
    const count = layerCounts[id];
    if (count > 0) return { text: `已加载 ${count}`, tone: "teal" };
    if (id === "opportunity" || id === "blindspots" || id === "density") return { text: "无结果", tone: "gray" };
    return { text: "无数据", tone: "gray" };
  };

  const fit = useCallback(() => {
    const candidateOverlays = candidateOverlaysRef.current;
    mapRef.current?.setFitView(candidateOverlays.length > 0 ? candidateOverlays : undefined, false, [56, 56, 56, 72]);
  }, []);
  const reset = useCallback(() => {
    if (!mapRef.current) return;
    mapRef.current.setZoomAndCenter(12, selectedPoint ?? [114.05, 22.55]);
  }, [selectedPoint]);

  if (!jsapiKey || !securityCode) {
    return (
      <div className="flex h-full min-h-[360px] items-center justify-center rounded-card border border-dashed border-surface-border bg-surface p-4 text-center text-xs text-ink-muted">
        地图未配置：请到系统设置填写高德 JSAPI Key 与安全密钥。
      </div>
    );
  }

  return (
    <div className={cn("relative overflow-hidden border border-surface-border bg-white", fullscreen ? "fixed inset-0 z-[80] rounded-none border-0 p-0" : cn("rounded-card", heightClass))}>
      <div ref={containerRef} className="h-full w-full" />

      {/* 顶部版本/图层控制 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2">
        <div className="pointer-events-auto max-w-[70%] rounded-md border border-white/80 bg-white/95 px-2 py-1 text-[11px] shadow-sm backdrop-blur">
          <div className="flex items-center gap-1.5 font-medium text-primary-deep">
            <MapPin className="h-3.5 w-3.5" /> 空间智能调查 · V{task.revision > 0 ? task.revision : "—"} · {ctx?.cityAdcode ?? task.cityAdcode}
          </div>
          <div className="truncate text-ink-muted">
            {ctx?.meta.taskDatasetVersion ? `任务数据版本 ${ctx.meta.taskDatasetVersion}` : "任务数据版本未记录"} · 城市数据集 {ctx?.dataset?.cityDatasetVersion ?? "未知"} · 算法 {ctx?.meta.algorithmVersions.join(" / ") || "未记录"}
          </div>
        </div>
        <div className="pointer-events-auto flex items-center gap-1">
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={() => setLayersOpen((v) => !v)} title="图层与数据来源">
            <Layers className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={fit} title="适配调查数据">
            <Crosshair className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={reset} title="恢复默认视角">
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant="outline"
            className="h-7 w-7 bg-white/95"
            onClick={() => {
              const next = mapStyle === "amap://styles/normal" ? "amap://styles/whitesmoke" : "amap://styles/normal";
              setMapStyle(next);
              mapRef.current?.setMapStyle?.(next);
            }}
            title={mapStyle === "amap://styles/normal" ? "切换浅色底图" : "切换彩色底图"}
          >
            <Palette className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="outline" className="h-7 w-7 bg-white/95" onClick={() => setFullscreen((v) => !v)} title={fullscreen ? "退出全屏" : "全屏"}>
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Expand className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      {/* 图层管理：每个图层显示真实数据来源与状态 */}
      {layersOpen && (
        <div className="absolute bottom-2 left-2 z-10 max-h-[72%] w-72 overflow-auto rounded-md border border-surface-border bg-white/97 p-2 text-[11px] shadow-pop backdrop-blur">
          <div className="mb-1 flex items-center justify-between font-medium text-primary-deep">
            <span>图层与数据来源</span>
            <button type="button" className="text-ink-muted" onClick={() => setLayersOpen(false)} aria-label="关闭图层面板">
              <X className="h-3 w-3" />
            </button>
          </div>
          {TOGGLE_LAYERS.map((m) => {
            const status = layerStatus(m.id);
            return (
              <label key={m.id} className={cn("mb-1 block cursor-pointer rounded px-1 py-1 hover:bg-surface-muted", !visible[m.id] && "opacity-65")} title={`${m.hint}\n来源：${m.source}`}>
                <span className="flex items-center gap-1.5">
                  <input type="checkbox" checked={visible[m.id]} onChange={(e) => setVisible((v) => ({ ...v, [m.id]: e.target.checked }))} className="h-3 w-3 accent-[#1f4bff]" />
                  <span className="h-2 w-2 rounded-full" style={{ background: m.color }} />
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">{m.label}</span>
                  <Badge tone={status.tone}>{status.text}</Badge>
                </span>
                <span className="mt-0.5 block pl-6 text-[10px] leading-snug text-ink-muted">{m.source}</span>
              </label>
            );
          })}
          {boundary.loading && <div className="mt-1 text-ink-muted">行政区边界加载中…</div>}
          {boundary.error && <div className="mt-1 text-amber-700">{boundary.error}</div>}
          <div className="mt-1 border-t border-surface-border pt-1 text-[10px] leading-relaxed text-ink-muted">
            图层失败或无数据时保持空图层并提示；不构造替代坐标。空间盲区的 insufficient 表示数据缺口，不是低需求。
          </div>
        </div>
      )}

      {/* 图例/质量提示 */}
      <details className="absolute bottom-2 left-2 z-10 max-w-[250px] rounded-md border border-surface-border bg-white/95 px-2 py-1 text-[10px] leading-relaxed text-ink-muted shadow-sm backdrop-blur">
        <summary className="cursor-pointer select-none font-medium text-ink">图例与数据口径</summary>
        <div className="pt-1">
          <div className="flex flex-wrap gap-x-2 gap-y-1">
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#00a889]" />候选 / 机会</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#1f4bff]" />持续 / 距离环</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#b4740a]" />竞争 / 变化</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#cf443b]" />盲区 / 淘汰</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#5b7c99]" />站点覆盖推导</span>
          </div>
          <div className="mt-1 border-t border-surface-border pt-1">
            需求 POI 是空间代理，不代表真实市场需求；灰色盲区格网不等于无需求。
            {ctx?.quality?.occupancy500m != null && <> 500m 格网占用 {(ctx.quality.occupancy500m * 100).toFixed(1)}%（{ctx.quality.level ?? "-"}）。</>}
          </div>
          {ctx?.truncated && <div className="mt-1 text-amber-700">点位已截断显示（每类最多 800 个最近点），计数为库内总数。</div>}
          {ctx?.analysis.blindspots?.truncated && <div className="mt-1 text-amber-700">盲区格网为代表性显示（{ctx.analysis.blindspots.cells.length} / {ctx.analysis.blindspots.totalCells}），不代表全部格网。</div>}
          {ctx?.analysis.coverage && <div className="mt-1">覆盖分析：{ctx.analysis.coverage.radii.map((r) => `${r.radiusM}m ${(r.coverageRatio * 100).toFixed(1)}%`).join(" · ")}（城市级汇总，不是本地结论）</div>}
        </div>
      </details>

      {/* 选中快捷信息 */}
      {selected && (
        <div className="absolute left-2 top-16 z-10 max-w-[250px] rounded-md border border-surface-border bg-white/95 p-2 text-[11px] shadow-sm backdrop-blur">
          <div className="font-medium text-primary-deep">#{selected.rank} {selected.name}</div>
          <div className="text-ink-muted">机会分 {selected.score}（{selected.grade}） · 格网 {selected.cellM}m</div>
          <div className="text-ink-muted">评分半径 {ctx?.radiusM ?? "—"}m · {selected.districtName ?? "区县未知"}</div>
        </div>
      )}

      {mapNotice && (
        <div className="absolute inset-x-3 top-16 z-10 rounded-md border border-amber-200 bg-amber-50/95 px-2 py-1.5 text-[11px] text-amber-800 shadow-sm">
          {mapNotice}
        </div>
      )}

      {ctxLoading && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/70">
          <span className="flex items-center gap-2 text-xs text-ink-muted"><Loader2 className="h-4 w-4 animate-spin" /> 加载当前版本空间数据与证据关联…</span>
        </div>
      )}
      {ctxError && (
        <div className="absolute inset-x-3 top-16 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">
          空间数据加载失败：{ctxError}
          <button type="button" className="ml-2 underline" onClick={onRetryContext}>重试数据</button>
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
