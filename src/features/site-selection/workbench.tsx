"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Crosshair, Layers, MapPin, Play, Plus, Route as RouteIcon, Search, X } from "lucide-react";
import type { PoiDto, CandidateDto } from "@/types";
import { api, ApiClientError } from "@/lib/api-client";
import { AmapView, type MapLayerDef, type MapLayerPoint, type MapClickEvent } from "@/components/map/amap-view";
import { loadAmap, loadPlugins, type PlaceSearchLike, type PlaceSearchResult } from "@/lib/amap-loader";
import { DEMAND_PROXY_WEIGHTS } from "@/lib/demand-proxy";
import type { DemandProxyHeatCell, DemandProxyNearby, DemandProxySummary } from "@/lib/demand-proxy";
import { CATEGORY_MAP, POI_CATEGORIES } from "@/config/poi-categories";
import { CITIES } from "@/config/cities";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, Label, Switch } from "@/components/ui/primitives";
import { EmptyState, Loading } from "@/components/ui/states";
import { cn } from "@/lib/utils";

/** 查询状态（与来源分开，V2.2 第六项） */
type QueryStatus = "success" | "empty" | "failed" | "not_queried" | "cached";
type QuerySource = "amap_webservice" | "amap_cache" | "db_sample" | "user_input";

interface NearbyCategory {
  key: string;
  label: string;
  caliber: string;
  pages: number;
  deduped: number;
  rings: Array<{ radiusM: number; records: number; subjects: number }>;
  pois: Array<{ id: string; name: string; lng: number; lat: number; distanceM: number }>;
  queried: boolean;
  queryError?: string;
  status: QueryStatus;
  source: QuerySource;
  fromCache: boolean;
  fetchedAt: string | null;
  count: number;
}

interface NearbyResult {
  center: { lng: number; lat: number };
  radii: number[];
  maxRadiusM: number;
  byCategory: NearbyCategory[];
  meta: { caliber: string; limitations: string[] };
  sourceMode?: string;
}

interface BlindSpotRing {
  serviceRadiusM: number;
  totalCells: number;
  coveredCells: number;
  blindCells: number;
  coverageRatio: number;
  avgNearestM: number | null;
  blindspots: Array<{ row: number; col: number; centerLng: number; centerLat: number; nearestM: number; gapScore: number }>;
}

interface CoverageResult {
  coverage: {
    grid: { spanM: number; cellM: number; n: number };
    cells: Array<{ centerLng: number; centerLat: number; nearestM: number; covered: boolean }>;
    coveredCount: number;
    totalCount: number;
    meta: { caliber: string; limitations: string[] };
  } | null;
  blindspots: {
    grid: { spanM: number; cellM: number; n: number; totalCells: number };
    rings: BlindSpotRing[];
    stationCount: number;
    stationSource: "provided" | "db_sample";
    meta: { caliber: string; limitations: string[] };
  } | null;
  emptyReason?: string | null;
  cityStatus?: { chargingStationCount: number };
}

interface SearchHit {
  id: string;
  name: string;
  address?: string | null;
  lng: number | null;
  lat: number | null;
  categoryKey: string;
  adcode?: string | null;
}

interface InputTip {
  id: string | null;
  name: string;
  district: string;
  adcode: string | null;
  location: string | null;
  address: string | null;
  typecode: string | null;
}

type RouteMode = "driving" | "walking" | "bicycling" | "transit";

const ROUTE_MODE_LABEL: Record<RouteMode, string> = {
  driving: "驾车",
  walking: "步行",
  bicycling: "骑行",
  transit: "公交",
};

interface ScoreResponse {
  model: string;
  ranking: Array<{
    candidateId: string;
    total: number;
    rank: number | null;
    dataCompleteness?: number;
    dataStatus?: string;
  }>;
}

interface Props {
  initialPois: PoiDto[];
  initialPoiCounts: Record<string, number>;
  initialCandidates: CandidateDto[];
  jsapiKey: string;
  securityCode: string;
  webserviceConfigured: boolean;
  cityKey: string;
  cityName: string;
  /** 城市中心与默认缩放（来自行政区划表；V2.3 起支持全国任一城市，不再读硬编码 3 城） */
  cityCenter: [number, number] | null;
  cityZoom: number;
  cityStatus: { hasData: boolean; missing: string[]; poiCount: number; candidateCount: number; chargingStationCount: number; centerVerified: boolean };
}

const BASE_COLORS: Record<string, string> = {
  charging_station: "#e45042", metro_station: "#1f4bff", industrial_park: "#00a889", searched: "#b4740a",
};

const STATUS_TONE: Record<QueryStatus, { label: string; cls: string }> = {
  success: { label: "成功", cls: "bg-accent-soft text-accent" },
  cached: { label: "缓存", cls: "bg-primary-soft text-primary-deep" },
  empty: { label: "成功·零结果", cls: "bg-surface-muted text-ink-muted" },
  failed: { label: "失败", cls: "bg-red-50 text-danger" },
  not_queried: { label: "未查询", cls: "bg-amber-50 text-warning" },
};

const SOURCE_LABEL: Record<QuerySource, string> = {
  amap_webservice: "高德实时",
  amap_cache: "高德缓存",
  db_sample: "库内样本",
  user_input: "用户录入",
};

/** 起终点过近的阈值：同一位置的"路线"没有意义 */
const MIN_ROUTE_DIST_M = 30;

function distM(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
  const R = 6371008.8;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function proxyHeatColor(index: number): string {
  if (index >= 75) return "#e45042";
  if (index >= 50) return "#f08c3a";
  if (index >= 25) return "#1f4bff";
  return "#9bc2f0";
}

function proxyCategorySummary(counts: Record<string, number>): string {
  const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (rows.length === 0) return "1km 内库内需求 POI 为 0（不代表没有真实需求）";
  return rows.map(([key, count]) => `${CATEGORY_MAP.get(key)?.label ?? key} ${count}`).join(" · ");
}

export function SelectionWorkbench({
  initialPois,
  initialPoiCounts,
  initialCandidates,
  jsapiKey,
  securityCode,
  webserviceConfigured,
  cityKey,
  cityName,
  cityCenter,
  cityZoom,
  cityStatus,
}: Props) {
  // 中心/缩放优先用服务端行政区划表给出的真实坐标与层级缩放；
  // CITIES 只保留"阶段0已验证焦点区"这一演示增强，未命中时不再回落到深圳。
  const demo = CITIES.find((c) => c.adcode === cityKey);
  const center: [number, number] = cityCenter ?? demo?.center ?? [113.9535, 22.5355];
  const zoom = cityZoom || demo?.zoom || 11;
  const focusAreaName = demo?.focusArea?.name ?? `${cityName}中心`;
  const focusAreaCenter: [number, number] = demo?.focusArea?.center ?? center;
  const [pois, setPois] = useState(initialPois);
  const [poiCounts, setPoiCounts] = useState(initialPoiCounts);
  const [trafficProxy, setTrafficProxy] = useState<{
    current: { summary: DemandProxySummary; index: number };
    neighbors: Array<DemandProxyNearby & { summary: DemandProxySummary; index: number }>;
  } | null>(null);
  const [trafficHeat, setTrafficHeat] = useState<DemandProxyHeatCell[] | null>(null);
  const [proxyLoading, setProxyLoading] = useState(false);
  const [candidates, setCandidates] = useState(initialCandidates);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ lng: number; lat: number } | null>(null);
  const [pickMode, setPickMode] = useState(false);
  const [layerVisible, setLayerVisible] = useState<Record<string, boolean>>({});
  const [nearby, setNearby] = useState<NearbyResult | null>(null);
  const [nearbyLabel, setNearbyLabel] = useState("");
  const [nearbyVisible, setNearbyVisible] = useState<Record<string, boolean>>({});
  const [trafficFocus, setTrafficFocus] = useState<{ lng: number; lat: number; label: string; address?: string | null } | null>(null);
  const [showTrafficProxy, setShowTrafficProxy] = useState(true);
  const [coverage, setCoverage] = useState<CoverageResult | null>(null);
  const [coverageRadius, setCoverageRadius] = useState(500);
  const [showCoverage, setShowCoverage] = useState(false);
  const [searchKw, setSearchKw] = useState("");
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);
  const [inputTips, setInputTips] = useState<InputTip[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);
  const [routeMode, setRouteMode] = useState<RouteMode>("driving");
  const [routeInfo, setRouteInfo] = useState<{ distanceM: number; durationS: number; mode: RouteMode; fromCache?: boolean } | null>(null);
  const [routeLine, setRouteLine] = useState<Array<[number, number]> | null>(null);
  const [focus, setFocus] = useState<{ lng: number; lat: number; token: number } | null>(null);

  const placeSearchRef = useRef<PlaceSearchLike | null>(null);
  // 搜索竞态保护：只有最后一次请求的结果才会写状态
  const searchSeqRef = useRef(0);
  const tipSeqRef = useRef(0);
  const skipTipFetchRef = useRef(false);
  const coverageSeqRef = useRef(0);
  const coverageAbortRef = useRef<AbortController | null>(null);

  const mapConfigured = Boolean(jsapiKey && securityCode);

  const flash = useCallback((tone: "ok" | "err" | "info", text: string) => setMsg({ tone, text }), []);
  const clearRoute = useCallback(() => {
    setRouteLine(null);
    setRouteInfo(null);
  }, []);

  // 城市切换：服务端重新取数后 props 变化，这里必须重置全部本地状态，
  // 否则会残留上一个城市的候选/选点/分析结果（V2.2 C5）
  useEffect(() => {
    setPois(initialPois);
    setPoiCounts(initialPoiCounts);
    setCandidates(initialCandidates);
    setSelectedId(null);
    setPicked(null);
    setNearby(null);
    setNearbyLabel("");
    setTrafficFocus(null);
    setCoverage(null);
    setSearchResults([]);
    setInputTips([]);
    setSearchKw("");
    clearRoute();
    setFocus({ lng: center[0], lat: center[1], token: Date.now() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityKey, center[0], center[1]]);

  // 覆盖分析目标变化后，旧目标对应的覆盖/盲区结果不能继续挂在地图上。
  useEffect(() => {
    coverageAbortRef.current?.abort();
    coverageAbortRef.current = null;
    coverageSeqRef.current += 1;
    setCoverage(null);
    setShowCoverage(false);
    setMsg((m) => (m && m.text.startsWith("覆盖分析") ? null : m));
    setBusy((b) => (b === "coverage" ? null : b));
    return () => {
      coverageAbortRef.current?.abort();
    };
  }, [selectedId, picked?.lng, picked?.lat]);

  // 初始化 JSAPI 插件（城市变化时重建 PlaceSearch，避免继续用旧城市检索 —— M3）
  useEffect(() => {
    if (!mapConfigured) return;
    let cancelled = false;
    loadAmap(jsapiKey, securityCode)
      .then((AMap) => loadPlugins(AMap, ["AMap.PlaceSearch"]).then(() => AMap))
      .then((AMap) => {
        if (cancelled) return;
        if (AMap.PlaceSearch) {
          placeSearchRef.current = new AMap.PlaceSearch({ city: cityName, citylimit: true, pageSize: 10, pageIndex: 1, extensions: "base" });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [mapConfigured, jsapiKey, securityCode, cityName]);

  // 地址输入提示：2 个字以上触发，短延迟防抖；选中提示后不再次自动弹出。
  useEffect(() => {
    if (skipTipFetchRef.current) {
      skipTipFetchRef.current = false;
      setInputTips([]);
      return;
    }
    const kw = searchKw.trim();
    const seq = ++tipSeqRef.current;
    if (kw.length < 2) {
      setInputTips([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void api.post<{ tips: InputTip[] }>("/api/spatial/inputtips", { keywords: kw, city: cityName })
        .then((r) => {
          if (seq === tipSeqRef.current) setInputTips(r.tips.slice(0, 8));
        })
        .catch(() => {
          if (seq === tipSeqRef.current) setInputTips([]);
        });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchKw, cityName]);

  // ===== 搜索：服务端优先，JSAPI 兜底；带竞态保护 =====
  async function runSearch() {
    const kw = searchKw.trim();
    if (!kw) return;
    const seq = ++searchSeqRef.current;
    tipSeqRef.current += 1;
    setInputTips([]);
    setBusy("search");
    setMsg(null);
    setSearchResults([]); // 新搜索先清旧结果（M2）
    try {
      let fallbackNote = "";
      if (webserviceConfigured) {
        try {
          const r = await api.post<{ count: number; pois: SearchHit[]; notice?: string }>("/api/spatial/search", { keywords: kw, city: cityName });
          if (seq !== searchSeqRef.current) return; // 已有更新的搜索，丢弃本次结果
          setSearchResults(r.pois);
          flash("ok", r.notice ? `${r.notice}（${r.count} 条，点击可在地图定位）` : `服务端检索返回 ${r.count} 条（真实数据；点击可在地图定位）`);
          return;
        } catch (e) {
          if (seq !== searchSeqRef.current) return;
          // Web 服务 Key 配额耗尽或上游暂时失败时，继续用已加载的 JSAPI PlaceSearch 插件兜底。
          if (!placeSearchRef.current) throw e;
          fallbackNote = e instanceof ApiClientError ? e.message : "服务端检索暂不可用";
        }
      }
      const ps = placeSearchRef.current;
      if (ps) {
        const result = await new Promise<PlaceSearchResult>((resolve, reject) => {
          ps.search(kw, (status, res) => {
            if (status === "complete" && res.poiList) resolve(res);
            else reject(new Error(res.info || "搜索无结果"));
          });
        });
        if (seq !== searchSeqRef.current) return;
        const rows: SearchHit[] = (result.poiList?.pois ?? []).map((p) => ({
          id: p.id,
          name: p.name,
          address: (p as { address?: string }).address ?? null,
          lng: p.location.getLng(),
          lat: p.location.getLat(),
          categoryKey: "searched",
          adcode: null,
        }));
        setSearchResults(rows);
        flash(
          "ok",
          fallbackNote
            ? `${fallbackNote}；已切换 JSAPI 插件检索返回 ${rows.length} 条（真实数据，点击可在地图定位）`
            : `JSAPI 插件检索返回 ${rows.length} 条（真实数据，前端通路）`,
        );
      } else {
        flash("err", "搜索不可用：需配置 Web 服务 Key 或 JSAPI Key");
      }
    } catch (e) {
      if (seq !== searchSeqRef.current) return;
      flash("err", e instanceof ApiClientError ? e.message : e instanceof Error ? e.message : "搜索失败");
    } finally {
      if (seq === searchSeqRef.current) setBusy(null);
    }
  }

  function focusOn(hit: SearchHit) {
    if (hit.lng === null || hit.lat === null) return;
    setFocus({ lng: hit.lng, lat: hit.lat, token: Date.now() });
    setTrafficFocus({ lng: hit.lng, lat: hit.lat, label: hit.name, address: hit.address ?? null });
    setNearby(null);
    setNearbyLabel("");
  }

  function chooseTip(tip: InputTip) {
    if (!tip.location) return;
    const [lngRaw, latRaw] = tip.location.split(",");
    const lng = Number(lngRaw);
    const lat = Number(latRaw);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    if (tip.name !== searchKw) skipTipFetchRef.current = true;
    setSearchKw(tip.name);
    setInputTips([]);
    focusOn({
      id: tip.id ?? `tip:${tip.name}:${tip.location}`,
      name: tip.name,
      address: tip.address,
      lng,
      lat,
      categoryKey: "searched",
      adcode: tip.adcode,
    });
  }

  async function saveSearchPoi(p: SearchHit) {
    if (p.lng === null || p.lat === null) return;
    try {
      const r = await api.put<{ cityKey: string; adcode: string | null }>("/api/spatial/search", {
        id: p.id,
        name: p.name,
        lng: p.lng,
        lat: p.lat,
        categoryKey: p.categoryKey,
        adcode: p.adcode ?? null,
      });
      if (r.cityKey !== cityKey) {
        flash("err", `该地点属于其他城市（${r.cityKey}），未加入当前城市图层`);
        return;
      }
      const dto: PoiDto = {
        id: p.id, name: p.name, category: p.categoryKey, lng: p.lng, lat: p.lat,
        adcode: r.adcode, cityKey: r.cityKey, source: "amap_webservice",
      };
      if (!pois.some((x) => x.id === p.id)) {
        setPois((ps) => [...ps, dto]);
        setPoiCounts((counts) => ({ ...counts, [dto.category]: (counts[dto.category] ?? 0) + 1 }));
      }
      flash("ok", `已入库并加入图层：${p.name}`);
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : "入库失败");
    }
  }

  async function runNearby(center: { lng: number; lat: number }, label = "周边分析中心", address?: string | null) {
    setBusy("nearby");
    setMsg(null);
    clearRoute();
    try {
      const r = await api.post<NearbyResult>("/api/spatial/nearby", { lng: center.lng, lat: center.lat, radii: [500, 1000, 2000] });
      setNearby(r);
      setNearbyLabel(label);
      setTrafficFocus({ lng: center.lng, lat: center.lat, label, address: address ?? null });
      const okCount = r.byCategory.filter((c) => c.queried).length;
      const failed = r.byCategory.filter((c) => c.status === "failed").length;
      flash(
        failed > 0 ? "info" : "ok",
        `周边分析完成：${r.byCategory.length} 类中 ${okCount} 类取数成功${failed > 0 ? `，${failed} 类失败（已标注，不计为 0）` : ""}`,
      );
    } catch (e) {
      setNearby(null);
      flash("err", e instanceof ApiClientError ? `${e.message}（不伪造数据）` : "周边分析失败");
    } finally {
      setBusy(null);
    }
  }

  async function loadCoverage() {
    const controller = new AbortController();
    coverageAbortRef.current?.abort();
    coverageAbortRef.current = controller;
    const seq = ++coverageSeqRef.current;
    setBusy("coverage");
    try {
      const c = coverageTarget.center;
      const r = await api.get<CoverageResult>(
        `/api/spatial/coverage?lng=${c[0]}&lat=${c[1]}&radii=500,1000,3000&includeDistribution=0`,
        { signal: controller.signal },
      );
      if (seq !== coverageSeqRef.current || controller.signal.aborted) return;
      setCoverage(r);
      setShowCoverage(true);
      setFocus({ lng: c[0], lat: c[1], token: Date.now() });
      if (r.emptyReason) flash("info", `覆盖分析（${coverageTarget.badge}）：${r.emptyReason}`);
      else if (r.blindspots) {
        const ring = r.blindspots.rings.find((x) => x.serviceRadiusM === coverageRadius) ?? r.blindspots.rings[0];
        flash("ok", `覆盖分析（${coverageTarget.badge}）：${ring?.serviceRadiusM ?? "-"}m 档覆盖率 ${Math.round((ring?.coverageRatio ?? 0) * 100)}%（样本口径下限）`);
      }
    } catch (e) {
      if (seq !== coverageSeqRef.current) return;
      setCoverage(null);
      flash("err", e instanceof ApiClientError ? e.message : "覆盖分析失败（不是“没有盲区”）");
    } finally {
      if (seq === coverageSeqRef.current) {
        setBusy(null);
        if (coverageAbortRef.current === controller) coverageAbortRef.current = null;
      }
    }
  }

  // ===== 路径：必须绘制真实路网坐标（M1）=====
  async function runRoute() {
    const cand = candidates.find((c) => c.id === selectedId);
    if (!cand || !picked) {
      flash("info", "先地图选点，再选中一个候选，然后执行路径");
      return;
    }
    const straight = distM(picked, { lng: cand.lng, lat: cand.lat });
    if (straight < MIN_ROUTE_DIST_M) {
      flash("info", `起点与终点仅相距 ${Math.round(straight)}m，属同一位置，已阻止无效路径规划`);
      clearRoute();
      return;
    }
    setBusy("route");
    try {
      const result = await api.post<{ distanceM: number; durationS: number; path: Array<[number, number]>; mode: RouteMode }>("/api/spatial/route", {
        mode: routeMode,
        origin: `${picked.lng},${picked.lat}`,
        destination: `${cand.lng},${cand.lat}`,
        city: cityName,
      });
      if (result.path.length < 2) {
        clearRoute();
        flash("err", "高德未返回路线坐标，无法绘制路径（不自行生成）");
        return;
      }
      setRouteLine(result.path);
      setRouteInfo({ distanceM: result.distanceM, durationS: result.durationS, mode: result.mode });
      flash("ok", `${ROUTE_MODE_LABEL[result.mode]}路径已绘制：${result.distanceM}m / 约 ${Math.round(result.durationS / 60)} 分钟（真实路网坐标 ${result.path.length} 点）`);
    } catch (e) {
      clearRoute();
      flash("err", e instanceof Error ? e.message : "路径规划失败");
    } finally {
      setBusy(null);
    }
  }

  // ===== 手动六维评分（默认权重；缺失维度不按满分计）=====
  async function scoreCandidate() {
    if (!selectedCandidate) return;
    setBusy("score");
    setMsg(null);
    try {
      const r = await api.post<ScoreResponse>("/api/decision/score", {
        candidateIds: [selectedCandidate.id],
      });
      const row = r.ranking.find((x) => x.candidateId === selectedCandidate.id);
      if (!row) throw new Error("评分接口未返回该候选结果");
      setCandidates((prev) =>
        prev.map((c) =>
          c.id === selectedCandidate.id
            ? {
                ...c,
                latestScore: { total: row.total, rank: row.rank, model: r.model, createdAt: new Date().toISOString() },
                dataCompleteness: row.dataCompleteness ?? c.dataCompleteness ?? null,
                metricsComputedAt: new Date().toISOString(),
              }
            : c,
        ),
      );
      flash(
        row.dataStatus === "insufficient" ? "info" : "ok",
        `六维评分完成：${row.total} 分 · 数据完整度 ${Math.round((row.dataCompleteness ?? 0) * 100)}%${row.rank == null ? "（数据不足，不参与正式排名）" : ""}`,
      );
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : e instanceof Error ? e.message : "评分失败");
    } finally {
      setBusy(null);
    }
  }

  async function createCandidateFromPick() {
    if (!picked) return;
    setBusy("create");
    try {
      const c = await api.post<CandidateDto & { duplicated?: boolean; message?: string }>("/api/candidates", {
        name: `选点候选（${cityName}）`,
        lng: picked.lng,
        lat: picked.lat,
        note: "地图选点创建",
      });
      if (c.duplicated) {
        flash("info", c.message ?? "同城已有相近候选，已复用");
        setSelectedId(c.id);
        setTrafficFocus({ lng: c.lng, lat: c.lat, label: c.name, address: c.address ?? null });
        return;
      }
      setCandidates((cs) => [...cs, c]);
      setSelectedId(c.id);
      setTrafficFocus({ lng: c.lng, lat: c.lat, label: c.name, address: c.address ?? null });
      flash("ok", "候选已创建，可执行周边分析与评分");
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : "创建失败");
    } finally {
      setBusy(null);
    }
  }

  // ===== 图层组装 =====
  const layers: MapLayerDef[] = useMemo(() => {
    const baseByCat = new Map<string, MapLayerPoint[]>();
    for (const p of pois) {
      const arr = baseByCat.get(p.category) ?? [];
      arr.push({
        id: p.id, name: p.name, lng: p.lng, lat: p.lat,
        color: BASE_COLORS[p.category] ?? CATEGORY_MAP.get(p.category)?.color ?? "#8a94a6",
        kind: "poi",
        detail: `库内样本 · ${p.source === "stage0_verified_sample" ? "阶段0平台核对" : p.source}`,
      });
      baseByCat.set(p.category, arr);
    }
    const ls: MapLayerDef[] = [...baseByCat.entries()].map(([cat, points]) => {
      const total = poiCounts[cat] ?? points.length;
      const label = `库内·${CATEGORY_MAP.get(cat)?.label ?? (cat === "metro_station" ? "地铁站" : cat === "industrial_park" ? "产业园区" : cat)}`;
      return {
        id: `base:${cat}`,
        label: total > points.length ? `${label}（抽样 ${points.length}/${total}）` : label,
        count: total,
        color: BASE_COLORS[cat] ?? "#8a94a6",
        points,
        visible: layerVisible[`base:${cat}`] !== false,
      };
    });
    ls.push({
      id: "candidates", label: "选址候选", color: "#1f4bff",
        points: candidates.map((c) => ({ id: c.id, name: c.displayName ?? c.name, lng: c.lng, lat: c.lat, color: "#1f4bff", kind: "candidate" as const, detail: c.note ?? undefined })),
      visible: layerVisible["candidates"] !== false,
    });
    if (searchResults.length > 0) {
      ls.push({
        id: "search", label: `搜索结果（${searchResults.length}）`, color: "#b4740a",
        points: searchResults
          .filter((p) => p.lng !== null && p.lat !== null)
          .map((p) => ({ id: `sr:${p.id}`, name: p.name, lng: p.lng!, lat: p.lat!, color: "#b4740a", kind: "poi" as const, detail: p.address ?? "搜索结果" })),
        visible: layerVisible["search"] !== false,
      });
    }
    if (nearby) {
      for (const cat of nearby.byCategory) {
        if (cat.pois.length === 0) continue;
        const def = CATEGORY_MAP.get(cat.key);
        ls.push({
          id: `nearby:${cat.key}`,
          label: `周边·${cat.label}（${cat.pois.length}）`,
          color: def?.color ?? "#8a94a6",
          points: cat.pois.map((p) => ({
            id: `nb:${p.id}`, name: p.name, lng: p.lng, lat: p.lat,
            color: def?.color ?? "#8a94a6", kind: "poi" as const,
            detail: `${cat.status === "cached" ? "缓存数据" : "实时数据"} · 距选点 ${p.distanceM}m`,
          })),
          visible: nearbyVisible[cat.key] !== false,
        });
      }
    }
    if (picked) {
      ls.push({
        id: "picked", label: "当前选点", color: "#0a1834",
        points: [{ id: "picked-point", name: "分析选点", lng: picked.lng, lat: picked.lat, color: "#0a1834", kind: "picked", detail: nearby ? "已执行周边分析" : "点击「周边分析」触发真实查询" }],
        visible: true,
      });
    }
    return ls;
  }, [pois, poiCounts, candidates, nearby, picked, layerVisible, nearbyVisible, searchResults]);

  const selectedCandidate = candidates.find((c) => c.id === selectedId) ?? null;
  const coverageTarget = selectedCandidate
    ? {
        center: [selectedCandidate.lng, selectedCandidate.lat] as [number, number],
        badge: "当前候选",
        label: selectedCandidate.displayName ?? selectedCandidate.name,
      }
    : picked
      ? {
          center: [picked.lng, picked.lat] as [number, number],
          badge: "当前选点",
          label: `地图选点（${picked.lng.toFixed(4)}, ${picked.lat.toFixed(4)}）`,
        }
      : {
          center: focusAreaCenter,
          badge: focusAreaName,
          label: focusAreaName,
        };
  const analysisCircle = nearby ? { center: [nearby.center.lng, nearby.center.lat] as [number, number], radiusM: nearby.maxRadiusM } : null;

  // 客流代理改为按点请求服务端全量计算：首屏不再下发数万条 POI，也不让浏览器做大量 haversine 循环。
  useEffect(() => {
    if (!trafficFocus) {
      setTrafficProxy(null);
      setTrafficHeat(null);
      setProxyLoading(false);
      return;
    }
    let active = true;
    setProxyLoading(true);
    setTrafficProxy(null);
    setTrafficHeat(null);
    const qs = new URLSearchParams({ lng: String(trafficFocus.lng), lat: String(trafficFocus.lat) });
    api
      .get<{
        proxy: {
          current: { summary: DemandProxySummary; index: number };
          neighbors: Array<DemandProxyNearby & { summary: DemandProxySummary; index: number }>;
        };
        heat: DemandProxyHeatCell[];
      }>(`/api/site-selection/demand-proxy?${qs.toString()}`)
      .then((r) => {
        if (!active) return;
        setTrafficProxy(r.proxy);
        setTrafficHeat(r.heat);
      })
      .catch(() => {
        if (!active) return;
        setTrafficProxy(null);
        setTrafficHeat(null);
      })
      .finally(() => {
        if (active) setProxyLoading(false);
      });
    return () => {
      active = false;
    };
  }, [trafficFocus]);

  const trafficHeatCells = useMemo(() => {
    if (!showTrafficProxy || !trafficHeat) return null;
    return trafficHeat.map((cell) => ({
      centerLng: cell.centerLng,
      centerLat: cell.centerLat,
      cellM: cell.cellM,
      color: proxyHeatColor(cell.index),
      opacity: 0.18 + (cell.index / 100) * 0.28,
      label: `客流代理 ${cell.index}（本次格网相对值）`,
      detail: `库内需求 POI 加权 ${cell.weightedCount.toFixed(1)}；代理指标，不是实际客流`,
    }));
  }, [showTrafficProxy, trafficHeat]);

  // 覆盖格网：与盲区统计使用**同一** cell 与同一半径口径（M4）
  const activeRing = coverage?.blindspots?.rings.find((r) => r.serviceRadiusM === coverageRadius) ?? coverage?.blindspots?.rings[0] ?? null;
  const coverageCells =
    showCoverage && coverage?.coverage
      ? coverage.coverage.cells.map((c) => ({
          centerLng: c.centerLng,
          centerLat: c.centerLat,
          cellM: coverage.coverage!.grid.cellM,
          covered: c.nearestM <= coverageRadius,
        }))
      : null;

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      <div className="min-h-[320px] flex-1 p-4 lg:min-h-0">
        <AmapView
          layers={layers}
          center={center}
          zoom={zoom}
          selectedId={selectedId ?? (picked ? "picked-point" : null)}
          analysisCircle={analysisCircle}
          coverageCells={coverageCells}
          spatialCells={trafficHeatCells}
          routeLine={routeLine}
          focusPoint={focus}
          onSelect={(id, kind) => {
            if (kind === "candidate" && id) {
              setSelectedId(id);
              const candidate = candidates.find((c) => c.id === id);
              if (candidate) setTrafficFocus({ lng: candidate.lng, lat: candidate.lat, label: candidate.name, address: candidate.address ?? null });
            }
            // 切换选中对象时清理旧路线，避免"看起来还是上一个候选的路径"
            if (kind !== "candidate") clearRoute();
          }}
          onMapClick={(e: MapClickEvent) => {
            if (pickMode) {
              setPicked(e);
              setNearby(null);
              setNearbyLabel("");
              setTrafficFocus({ lng: e.lng, lat: e.lat, label: "地图选点", address: null });
              clearRoute();
              flash("info", "已选点。点击「周边分析」触发真实数据查询");
            }
          }}
          jsapiKey={jsapiKey}
          securityCode={securityCode}
          mapStyle="amap://styles/normal"
          styleToggle
          className="h-full"
        />
      </div>

      <div className="w-full shrink-0 space-y-3 overflow-y-auto p-4 lg:w-[380px] lg:pl-0">
        <Card>
          <CardHeader>
            <CardTitle>城市与搜索</CardTitle>
            <CardDescription>
              {cityStatus.centerVerified ? "中心坐标已验证" : "中心为示意坐标，以搜索结果定位为准"}
              {cityStatus.hasData ? "" : " · 该城市尚无数据"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            
            {!cityStatus.hasData && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] leading-relaxed text-warning">
                {cityName}尚未建立数据（不会调用其他城市数据代替）：
                <ul className="mt-1 list-disc pl-4">
                  {cityStatus.missing.map((m) => <li key={m}>{m}</li>)}
                </ul>
              </div>
            )}
            <div className="flex gap-1.5">
              <Input
                placeholder={`在${cityName}搜索地点…`}
                value={searchKw}
                onChange={(e) => setSearchKw(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void runSearch()}
              />
              <Button size="sm" onClick={() => void runSearch()} disabled={busy === "search"} aria-label="搜索">
                <Search size={14} />
              </Button>
            </div>
            {inputTips.length > 0 && (
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-surface-border bg-white p-1">
                {inputTips.map((tip, i) => (
                  <button
                    key={`${tip.id ?? tip.name}-${i}`}
                    type="button"
                    onClick={() => chooseTip(tip)}
                    disabled={!tip.location}
                    className="block w-full rounded p-1 text-left text-xs transition-colors hover:bg-surface-muted disabled:cursor-default disabled:opacity-50"
                  >
                    <div className="truncate font-medium">{tip.name}</div>
                    <div className="truncate text-[10px] text-ink-muted">{tip.address || tip.district || "—"}</div>
                  </button>
                ))}
              </div>
            )}
            {busy === "search" && <Loading label="检索中" />}
            {searchResults.length > 0 && (
              <div className="max-h-48 space-y-1 overflow-y-auto">
                {searchResults.map((p) => (
                  <div key={p.id} className="rounded-lg border border-surface-border p-1.5 text-xs">
                    <button type="button" onClick={() => focusOn(p)} className="w-full text-left">
                      <div className="truncate font-medium">{p.name}</div>
                      <div className="truncate text-[11px] text-ink-muted">{p.address || "无地址信息"}</div>
                    </button>
                    <div className="mt-1 flex gap-1">
                      <Button variant="ghost" size="sm" onClick={() => focusOn(p)} disabled={p.lng === null}>定位</Button>
                      <Button variant="ghost" size="sm" onClick={() => void saveSearchPoi(p)} disabled={p.lng === null}>加入图层</Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>选点分析</CardTitle>
            <CardDescription>开启选点后点击地图任意位置，触发真实周边查询</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="flex items-center gap-2">
              <Switch id="pick-mode" checked={pickMode} onCheckedChange={setPickMode} aria-label="地图选点模式" />
              <Label htmlFor="pick-mode"><Crosshair size={13} className="mr-1 inline" />地图选点模式</Label>
            </div>
            {picked && (
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" onClick={() => void runNearby(picked, "地图选点")} disabled={busy === "nearby"}><Play size={13} /> 周边分析</Button>
                <Button size="sm" variant="outline" onClick={() => void createCandidateFromPick()} disabled={busy === "create"}><Plus size={13} /> 建为候选</Button>
              </div>
            )}
            {busy === "nearby" && <Loading label={`${POI_CATEGORIES.length} 类设施真实取数中`} />}
            <Button size="sm" variant="outline" onClick={() => void loadCoverage()} disabled={busy === "coverage"}>
              <MapPin size={13} /> 覆盖与盲区分析（{coverageTarget.badge}）
            </Button>
            <div className="truncate text-[11px] text-ink-muted" title={coverageTarget.label}>
              分析中心：{coverageTarget.label}
            </div>

            {coverage && (
              <div className="space-y-1.5 rounded-lg border border-surface-border p-2">
                {coverage.emptyReason || !coverage.blindspots ? (
                  <div className="text-[11px] leading-relaxed text-warning">
                    {coverage.emptyReason ?? "覆盖分析不可用"}（不显示为“无盲区”）
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-2 text-xs">
                      <Switch id="cov-show" checked={showCoverage} onCheckedChange={setShowCoverage} aria-label="显示覆盖网格" />
                      <Label htmlFor="cov-show">地图显示覆盖/盲区格网</Label>
                    </div>
                    <div className="flex gap-1">
                      {coverage.blindspots.rings.map((r) => (
                        <button
                          key={r.serviceRadiusM}
                          type="button"
                          onClick={() => setCoverageRadius(r.serviceRadiusM)}
                          className={cn(
                            "flex-1 rounded border px-1 py-0.5 text-[11px]",
                            coverageRadius === r.serviceRadiusM ? "border-primary bg-primary-soft text-primary-deep" : "border-surface-border text-ink-muted",
                          )}
                        >
                          {r.serviceRadiusM}m
                        </button>
                      ))}
                    </div>
                    {activeRing && (
                      <div className="space-y-1 text-[11px] text-ink">
                        <div>
                          覆盖率 <b>{Math.round(activeRing.coverageRatio * 100)}%</b>（{activeRing.coveredCells}/{activeRing.totalCells} 格）·
                          盲区 <b>{activeRing.blindCells}</b> 格 · 平均最近站距 {activeRing.avgNearestM ?? "—"}m
                        </div>
                        <div className="text-ink-muted">
                          最深缺口 {activeRing.blindspots[0]?.nearestM ?? "—"}m；站点来源 {coverage.blindspots.stationSource === "db_sample" ? "库内本城样本（覆盖下限）" : "传入站点"}
                        </div>
                        <details className="text-[10.5px] text-ink-muted">
                          <summary className="cursor-pointer">口径与局限</summary>
                          <ul className="mt-1 list-disc pl-4">
                            {coverage.blindspots.meta.limitations.map((l) => <li key={l}>{l}</li>)}
                          </ul>
                        </details>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {nearby && (
          <Card>
            <CardHeader>
              <CardTitle>周边设施（{nearby.byCategory.length} 类）</CardTitle>
              <CardDescription>{nearbyLabel ? `分析地址：${nearbyLabel} · ` : ""}{nearby.meta.caliber}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="overflow-x-auto">
                <table className="data-table text-[11px]">
                  <thead>
                    <tr>
                      <th>类别</th>
                      <th>状态</th>
                      {nearby.radii.map((r) => <th key={r}>{r}m</th>)}
                      <th>来源</th>
                      <th>采集时间</th>
                      <th>图层</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nearby.byCategory.map((c) => {
                      const tone = STATUS_TONE[c.status] ?? STATUS_TONE.not_queried;
                      return (
                        <tr key={c.key}>
                          <td className="whitespace-nowrap">{c.label}</td>
                          <td>
                            <span className={cn("rounded px-1 py-0.5 text-[10px]", tone.cls)}>{tone.label}</span>
                            {c.status === "failed" && c.queryError && (
                              <div className="mt-0.5 text-[10px] text-danger">{c.queryError}</div>
                            )}
                          </td>
                          {c.rings.length > 0
                            ? c.rings.map((ring) => (
                                <td key={ring.radiusM}>{ring.records}<span className="text-ink-muted">/{ring.subjects}</span></td>
                              ))
                            : nearby.radii.map((r) => <td key={r} className="text-ink-muted">—</td>)}
                          <td className="whitespace-nowrap text-[10px]">{SOURCE_LABEL[c.source]}</td>
                          <td className="whitespace-nowrap text-[10px] text-ink-muted">
                            {c.fetchedAt ? c.fetchedAt.slice(5, 16).replace("T", " ") : "—"}
                          </td>
                          <td>
                            <input
                              type="checkbox"
                              className="accent-primary"
                              checked={nearbyVisible[c.key] !== false}
                              onChange={(e) => setNearbyVisible((v) => ({ ...v, [c.key]: e.target.checked }))}
                              aria-label={`显示${c.label}图层`}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="text-[10.5px] leading-relaxed text-ink-muted">
                说明：「成功·零结果」表示查询成功但该范围确实没有此类设施；「失败/未查询」不计为 0，也不参与评分。
                缓存数据一律标注「缓存」，不会显示为实时。
              </div>
              <details className="text-xs text-ink-muted">
                <summary className="cursor-pointer font-medium">计算口径与局限（必读）</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {nearby.meta.limitations.map((l) => <li key={l}>{l}</li>)}
                </ul>
              </details>
            </CardContent>
          </Card>
        )}

        {trafficFocus && (
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <CardTitle>客流代理（POI 需求指数）</CardTitle>
                  <CardDescription>
                    分析地址：{trafficFocus.label}{trafficFocus.address ? ` · ${trafficFocus.address}` : ""}（{trafficFocus.lng.toFixed(5)}, {trafficFocus.lat.toFixed(5)}）。
                    按库内需求 POI 的类别权重求和并归一；这是代理指标，不是实际客流。
                  </CardDescription>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch id="traffic-proxy-show" checked={showTrafficProxy} onCheckedChange={setShowTrafficProxy} aria-label="显示客流代理" />
                  <Label htmlFor="traffic-proxy-show" className="text-[11px]">显示</Label>
                </div>
              </div>
            </CardHeader>
            {showTrafficProxy && trafficFocus && proxyLoading && (
              <CardContent>
                <div className="text-[11px] text-ink-muted">正在按全量需求 POI 计算客流代理…</div>
              </CardContent>
            )}
            {showTrafficProxy && trafficFocus && !proxyLoading && !trafficProxy && (
              <CardContent>
                <div className="text-[11px] text-warning">客流代理暂时不可用，请稍后重新选择地址。</div>
              </CardContent>
            )}
            {showTrafficProxy && trafficProxy && (
              <CardContent className="space-y-2">
                <div className="rounded-lg border border-surface-border bg-surface-muted/30 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-ink-muted">当前地址 · {trafficFocus.label}</span>
                    <Badge tone="amber">代理</Badge>
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
                    <span className="text-2xl font-semibold text-primary-deep">{trafficProxy.current.index}</span>
                    <span className="text-[11px] text-ink-muted">
                      / 100（本卡片相对值）· 1km 加权需求 POI {trafficProxy.current.summary.weightedCount.toFixed(1)}
                    </span>
                  </div>
                  <div className="mt-1 text-[10.5px] leading-relaxed text-ink-muted">
                    POI 构成（未加权）：{proxyCategorySummary(trafficProxy.current.summary.counts)}
                  </div>
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-medium">
                    附近地址（2km 内最近 {trafficProxy.neighbors.length} 个需求点）
                  </div>
                  {trafficProxy.neighbors.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="data-table text-[11px]">
                        <thead>
                          <tr>
                            <th>地址 / POI</th>
                            <th>类别</th>
                            <th>距离</th>
                            <th>1km 代理</th>
                          </tr>
                        </thead>
                        <tbody>
                          {trafficProxy.neighbors.map((n) => (
                            <tr key={n.point.id}>
                              <td className="min-w-[150px]">
                                <div className="font-medium">{n.point.name}</div>
                                {n.point.address && <div className="text-[10px] text-ink-muted">{n.point.address}</div>}
                              </td>
                              <td className="whitespace-nowrap">{CATEGORY_MAP.get(n.point.category)?.label ?? n.point.category}</td>
                              <td className="whitespace-nowrap">{Math.round(n.distanceM)}m</td>
                              <td className="whitespace-nowrap font-medium text-primary-deep">{n.index}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="text-[11px] text-warning">
                      2km 内没有库内需求 POI，无法列出附近地址（不代表没有需求）。
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-ink-muted">
                  <span className="font-medium">地图格网色阶：</span>
                  <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: "#9bc2f0" }} /> &lt;25</span>
                  <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: "#1f4bff" }} /> 25-49</span>
                  <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: "#f08c3a" }} /> 50-74</span>
                  <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: "#e45042" }} /> ≥75</span>
                </div>

                <details className="text-[10.5px] leading-relaxed text-ink-muted">
                  <summary className="cursor-pointer font-medium">代理口径与局限（必读）</summary>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    <li>
                      代理指数 = 1km 内需求 POI 按类别权重（{Object.entries(DEMAND_PROXY_WEIGHTS).map(([key, weight]) => `${CATEGORY_MAP.get(key)?.label ?? key} ${weight}`).join("、")}）求和，
                      再按本卡片地址集合的最大值归一为 0~100；
                    </li>
                    <li>地图格网为地址周边 500m 格网，按本次格网最大值归一；空白格表示库内没有该类需求 POI，不代表没有真实客流；</li>
                    <li>这是库内 POI 驻留需求的代理指标，不是实际客流、车流或消费订单，不能作为投资回报预测。</li>
                  </ul>
                </details>
              </CardContent>
            )}
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle><Layers size={14} className="mr-1 inline" />图层管理</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            {layers.map((l) => (
              <div key={l.id} className="flex items-center gap-2 text-[13px]">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: l.color }} />
                <span className="min-w-0 flex-1 truncate">{l.label}</span>
                <span className="text-xs text-ink-muted" title={l.count && l.count > l.points.length ? `地图抽样展示 ${l.points.length} 个点，库内共 ${l.count} 条` : undefined}>
                  {l.count ?? l.points.length}
                </span>
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={l.visible}
                  onChange={(e) => setLayerVisible((v) => ({ ...v, [l.id]: e.target.checked }))}
                  aria-label={`显示${l.label}`}
                />
              </div>
            ))}
            {layers.some((l) => l.count !== undefined && l.count > l.points.length) && (
              <p className="pt-1 text-[10.5px] leading-relaxed text-ink-muted">
                地图按类别均匀抽样展示最多 200 个点，数字为库内真实总数；客流代理仍按全量需求 POI 计算。
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>候选与可达性</CardTitle>
            <CardDescription>同位置重复候选已合并展示；同名不同点位以坐标后缀区分。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="max-h-48 space-y-1 overflow-y-auto">
              {candidates.length === 0 && <EmptyState title="本城暂无候选" hint="在地图选点后点击「建为候选」" />}
              {candidates.map((c) => {
                const completeness: number | null = c.dataCompleteness ?? null;
                const status = completeness === null ? "unknown" : completeness >= 0.85 ? "complete" : completeness >= 0.5 ? "partial" : "insufficient";
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(c.id);
                      setTrafficFocus({ lng: c.lng, lat: c.lat, label: c.name, address: c.address ?? null });
                      clearRoute();
                      setFocus({ lng: c.lng, lat: c.lat, token: Date.now() });
                    }}
                    className={cn(
                      "w-full rounded-lg border p-1.5 text-left text-xs transition-colors",
                      c.id === selectedId ? "border-primary bg-primary-soft" : "border-surface-border hover:bg-surface-muted",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate font-medium">{c.displayName ?? c.name}</span>
                      {c.latestScore ? <Badge tone="teal">{c.latestScore.total}</Badge> : <Badge tone="gray">未评分</Badge>}
                    </div>
                    {c.address && <div className="mt-0.5 truncate text-[10px] text-ink-muted">{c.address}</div>}
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-ink-muted">
                      <span>完整度 {completeness === null ? "未取数" : `${Math.round(completeness * 100)}%`}</span>
                      {status === "partial" && <span className="text-warning">· 部分完整</span>}
                      {status === "insufficient" && <span className="text-danger">· 数据严重不足</span>}
                    </div>
                  </button>
                );
              })}
            </div>
            {selectedCandidate && (
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                  出行方式
                  <select
                    value={routeMode}
                    onChange={(e) => {
                      setRouteMode(e.target.value as RouteMode);
                      clearRoute();
                    }}
                    className="h-8 rounded-lg border border-surface-border bg-white px-2 text-[12px] text-ink"
                    aria-label="出行方式"
                  >
                    {(Object.keys(ROUTE_MODE_LABEL) as RouteMode[]).map((mode) => (
                      <option key={mode} value={mode}>{ROUTE_MODE_LABEL[mode]}</option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => void runRoute()} disabled={busy === "route" || !picked}>
                    <RouteIcon size={12} /> 选点→候选{ROUTE_MODE_LABEL[routeMode]}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void scoreCandidate()} disabled={busy === "score"} title="使用默认权重；缺失维度不会按满分计">
                    六维评分
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void runNearby({ lng: selectedCandidate.lng, lat: selectedCandidate.lat }, selectedCandidate.name, selectedCandidate.address ?? null)} disabled={busy === "nearby"}>
                    <Play size={12} /> 候选周边
                  </Button>
                  {(routeLine || routeInfo) && (
                    <Button size="sm" variant="ghost" onClick={clearRoute}><X size={12} /> 清除路线</Button>
                  )}
                </div>
              </div>
            )}
            {!picked && selectedCandidate && (
              <div className="text-[11px] text-ink-muted">需先在地图选点作为起点（终点为选中候选）</div>
            )}
            {routeInfo && (
              <div className="rounded-lg bg-accent-soft p-2 text-xs text-accent">
                {ROUTE_MODE_LABEL[routeInfo.mode]} {routeInfo.distanceM}m · 约 {Math.round(routeInfo.durationS / 60)} 分钟
                {routeInfo.mode === "driving" ? "（速度优先策略，当前路况）" : ""}
                {routeLine ? ` · 已按真实路网绘制 ${routeLine.length} 个坐标点` : ""}
              </div>
            )}
          </CardContent>
        </Card>

        {!webserviceConfigured && (
          <div className="rounded-card border border-amber-200 bg-amber-50 p-3 text-[11.5px] leading-relaxed text-warning">
            <AlertTriangle size={12} className="mr-1 inline" />
            服务端 Web 服务 Key 未配置：周边分类统计不可用（返回明确错误，不伪造数据）。搜索与路径当前走 JSAPI 插件通路。配置方法见设置页。
          </div>
        )}

        {msg && (
          <div
            className={cn("rounded-lg p-2.5 text-xs", msg.tone === "ok" ? "bg-accent-soft text-accent" : msg.tone === "err" ? "bg-red-50 text-danger" : "bg-primary-soft text-primary-deep")}
            role="status"
          >
            {msg.text}
          </div>
        )}
      </div>
    </div>
  );
}
