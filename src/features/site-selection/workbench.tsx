"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, Layers, MapPin, Play, Plus, Search, Route as RouteIcon } from "lucide-react";
import type { PoiDto, CandidateDto } from "@/types";
import { api, ApiClientError } from "@/lib/api-client";
import { AmapView, type MapLayerDef, type MapLayerPoint } from "@/components/map/amap-view";
import { loadAmap, loadPlugins, type PlaceSearchLike, type PlaceSearchResult, type DrivingLike, type DrivingRouteResult } from "@/lib/amap-loader";
import { CATEGORY_MAP } from "@/config/poi-categories";
import { CITIES } from "@/config/cities";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Label, Switch } from "@/components/ui/primitives";
import { Loading } from "@/components/ui/states";
import { cn } from "@/lib/utils";

interface NearbyResult {
  center: { lng: number; lat: number };
  radii: number[];
  maxRadiusM: number;
  byCategory: Array<{
    key: string; label: string; caliber: string; pages: number; deduped: number;
    rings: Array<{ radiusM: number; records: number; subjects: number }>;
    pois: Array<{ id: string; name: string; lng: number; lat: number; distanceM: number }>;
  }>;
  meta: { caliber: string; limitations: string[] };
}

interface CoverageResult {
  distribution: { pois: Array<{ id: string; name: string; lng: number; lat: number; source: string }>; meta: { caliber: string; limitations: string[] } };
  coverage: {
    grid: { spanM: number; cellM: number; n: number };
    cells: Array<{ centerLng: number; centerLat: number; nearestM: number; covered: boolean }>;
    coveredCount: number; totalCount: number;
    meta: { caliber: string; limitations: string[] };
  } | null;
}

interface Props {
  initialPois: PoiDto[];
  initialCandidates: CandidateDto[];
  jsapiKey: string;
  securityCode: string;
  webserviceConfigured: boolean;
}

const BASE_COLORS: Record<string, string> = {
  charging_station: "#e02b2b", metro_station: "#1668dc", industrial_park: "#0e9f8a", searched: "#c07f13",
};

export function SelectionWorkbench({ initialPois, initialCandidates, jsapiKey, securityCode, webserviceConfigured }: Props) {
  const [cityKey, setCityKey] = useState("shenzhen");
  const city = CITIES.find((c) => c.key === cityKey) ?? CITIES[0]!;
  const [pois, setPois] = useState(initialPois);
  const [candidates, setCandidates] = useState(initialCandidates);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ lng: number; lat: number } | null>(null);
  const [pickMode, setPickMode] = useState(false);
  const [layerVisible, setLayerVisible] = useState<Record<string, boolean>>({});
  const [nearby, setNearby] = useState<NearbyResult | null>(null);
  const [nearbyVisible, setNearbyVisible] = useState<Record<string, boolean>>({});
  const [coverage, setCoverage] = useState<CoverageResult | null>(null);
  const [showCoverage, setShowCoverage] = useState(false);
  const [searchKw, setSearchKw] = useState("");
  const [searchResults, setSearchResults] = useState<Array<{ id: string; name: string; lng: number | null; lat: number | null; categoryKey: string }>>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);
  const [routeInfo, setRouteInfo] = useState<{ distanceM: number; durationS: number } | null>(null);
  const placeSearchRef = useRef<PlaceSearchLike | null>(null);
  const drivingRef = useRef<DrivingLike | null>(null);

  const mapConfigured = Boolean(jsapiKey && securityCode);

  // 初始化 JSAPI 插件通路（PlaceSearch/Driving）
  useEffect(() => {
    if (!mapConfigured) return;
    let cancelled = false;
    loadAmap(jsapiKey, securityCode)
      .then((AMap) => loadPlugins(AMap, ["AMap.PlaceSearch", "AMap.Driving"]).then(() => AMap))
      .then((AMap) => {
        if (cancelled) return;
        if (AMap.PlaceSearch) {
          const ps = new AMap.PlaceSearch({ city: city.name, citylimit: true, pageSize: 10, pageIndex: 1, extensions: "base" });
          placeSearchRef.current = ps;
        }
        if (AMap.Driving) {
          drivingRef.current = new AMap.Driving({ policy: 0, extensions: "base" });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapConfigured, jsapiKey, securityCode]);

  const flash = useCallback((tone: "ok" | "err" | "info", text: string) => setMsg({ tone, text }), []);

  // ===== 搜索：服务端优先，JSAPI 插件兜底 =====
  async function runSearch() {
    if (!searchKw.trim()) return;
    setBusy("search");
    setMsg(null);
    try {
      if (webserviceConfigured) {
        const r = await api.post<{ count: number; pois: Array<{ id: string; name: string; lng: number | null; lat: number | null; categoryKey: string }> }>(
          "/api/spatial/search",
          { keywords: searchKw.trim(), city: city.name },
        );
        setSearchResults(r.pois);
        flash("ok", `服务端检索返回 ${r.count} 条（真实数据，调用已记录）`);
      } else if (placeSearchRef.current) {
        const ps = placeSearchRef.current;
        const result = await new Promise<PlaceSearchResult>((resolve, reject) => {
          ps.search(searchKw.trim(), (status, res) => {
            if (status === "complete" && res.poiList) resolve(res);
            else reject(new Error(res.info || "搜索无结果"));
          });
        });
        const rows = (result.poiList?.pois ?? []).map((p) => ({
          id: p.id, name: p.name, lng: p.location.getLng(), lat: p.location.getLat(), categoryKey: "searched",
        }));
        setSearchResults(rows);
        flash("ok", `JSAPI 插件检索返回 ${rows.length} 条（真实数据，前端通路）`);
      } else {
        flash("err", "搜索不可用：需配置 Web 服务 Key 或 JSAPI Key");
      }
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : e instanceof Error ? e.message : "搜索失败");
    } finally {
      setBusy(null);
    }
  }

  async function saveSearchPoi(p: { id: string; name: string; lng: number | null; lat: number | null; categoryKey: string }) {
    if (p.lng === null || p.lat === null) return;
    try {
      await api.put("/api/spatial/search", { id: p.id, name: p.name, lng: p.lng, lat: p.lat, categoryKey: p.categoryKey });
      const dto: PoiDto = { id: p.id, name: p.name, category: p.categoryKey, lng: p.lng, lat: p.lat, adcode: null, source: "amap_webservice" };
      setPois((ps) => (ps.some((x) => x.id === p.id) ? ps : [...ps, dto]));
      flash("ok", `已入库：${p.name}`);
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : "入库失败");
    }
  }

  // ===== 选点 → 周边分析（核心链路） =====
  async function runNearby(center: { lng: number; lat: number }) {
    setBusy("nearby");
    setMsg(null);
    try {
      const r = await api.post<NearbyResult>("/api/spatial/nearby", { lng: center.lng, lat: center.lat, radii: [500, 1000, 2000] });
      setNearby(r);
      const total = r.byCategory.reduce((s, c) => s + c.pois.length, 0);
      flash("ok", `周边分析完成：7 类共 ${total} 条真实记录（每类≤100条上限，口径见结果面板）`);
    } catch (e) {
      setNearby(null);
      flash("err", e instanceof ApiClientError ? `${e.message}（不伪造数据）` : "周边分析失败");
    } finally {
      setBusy(null);
    }
  }

  async function loadCoverage() {
    setBusy("coverage");
    try {
      const c = city.focusArea?.center ?? city.center;
      const r = await api.get<CoverageResult>(`/api/spatial/coverage?lng=${c[0]}&lat=${c[1]}`);
      setCoverage(r);
      setShowCoverage(true);
      if (r.coverage) flash("ok", `覆盖分析：${r.coverage.coveredCount}/${r.coverage.totalCount} 格网覆盖（样本口径，为下限）`);
      else flash("info", "库内无充电站样本，覆盖格网不可计算");
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : "覆盖分析失败");
    } finally {
      setBusy(null);
    }
  }

  // ===== 路径（JSAPI 插件通路：选点→选中候选） =====
  async function runRoute() {
    const cand = candidates.find((c) => c.id === selectedId);
    if (!cand || !picked) {
      flash("info", "先地图选点，再选中一个候选，然后执行路径");
      return;
    }
    if (!drivingRef.current) {
      flash("err", "路径服务不可用：需 JSAPI Key（插件通路）或配置 Web 服务 Key");
      return;
    }
    setBusy("route");
    try {
      const d = drivingRef.current;
      const result = await new Promise<DrivingRouteResult>((resolve, reject) => {
        d.search([picked.lng, picked.lat], [cand.lng, cand.lat], (status, res) => {
          if (status === "complete" && res.routes?.length) resolve(res);
          else reject(new Error(res.info || "路径规划无结果"));
        });
      });
      const first = result.routes![0]!;
      setRouteInfo({ distanceM: first.distance, durationS: first.time });
      flash("ok", `驾车路径（JSAPI 插件）：${first.distance}m / 约 ${Math.round(first.time / 60)} 分钟`);
    } catch (e) {
      flash("err", e instanceof Error ? e.message : "路径规划失败");
    } finally {
      setBusy(null);
    }
  }

  async function createCandidateFromPick() {
    if (!picked) return;
    setBusy("create");
    try {
      const c = await api.post<CandidateDto>("/api/candidates", {
        name: `选点候选 ${candidates.length + 1}（${city.name}）`,
        lng: picked.lng,
        lat: picked.lat,
        note: "地图选点创建",
      });
      setCandidates((cs) => [...cs, c]);
      setSelectedId(c.id);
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
      arr.push({ id: p.id, name: p.name, lng: p.lng, lat: p.lat, color: BASE_COLORS[p.category] ?? CATEGORY_MAP.get(p.category)?.color ?? "#8a94a6", kind: "poi", detail: `库内真实样本 · ${p.source === "stage0_verified_sample" ? "阶段0平台核对" : p.source}` });
      baseByCat.set(p.category, arr);
    }
    const ls: MapLayerDef[] = [...baseByCat.entries()].map(([cat, points]) => ({
      id: `base:${cat}`,
      label: `库内·${CATEGORY_MAP.get(cat)?.label ?? (cat === "metro_station" ? "地铁站" : cat === "industrial_park" ? "产业园区" : cat)}`,
      color: BASE_COLORS[cat] ?? "#8a94a6",
      points,
      visible: layerVisible[`base:${cat}`] !== false,
    }));
    ls.push({
      id: "candidates", label: "选址候选", color: "#1668dc",
      points: candidates.map((c) => ({ id: c.id, name: c.name, lng: c.lng, lat: c.lat, color: "#1668dc", kind: "candidate" as const, detail: c.note ?? undefined })),
      visible: layerVisible["candidates"] !== false,
    });
    if (nearby) {
      for (const cat of nearby.byCategory) {
        if (cat.pois.length === 0) continue;
        const def = CATEGORY_MAP.get(cat.key);
        ls.push({
          id: `nearby:${cat.key}`,
          label: `周边·${cat.label}（${cat.pois.length}）`,
          color: def?.color ?? "#8a94a6",
          points: cat.pois.map((p) => ({ id: `nb:${p.id}`, name: p.name, lng: p.lng, lat: p.lat, color: def?.color ?? "#8a94a6", kind: "poi" as const, detail: `实时真实数据 · 距选点 ${p.distanceM}m` })),
          visible: nearbyVisible[cat.key] !== false,
        });
      }
    }
    if (picked) {
      ls.push({
        id: "picked", label: "当前选点", color: "#0b3d6e",
        points: [{ id: "picked-point", name: "分析选点", lng: picked.lng, lat: picked.lat, color: "#0b3d6e", kind: "picked", detail: nearby ? "已执行周边分析" : "点击「周边分析」触发真实查询" }],
        visible: true,
      });
    }
    return ls;
  }, [pois, candidates, nearby, picked, layerVisible, nearbyVisible]);

  const selectedCandidate = candidates.find((c) => c.id === selectedId) ?? null;
  const analysisCircle = nearby ? { center: [nearby.center.lng, nearby.center.lat] as [number, number], radiusM: nearby.maxRadiusM } : null;
  const coverageCells = showCoverage && coverage?.coverage
    ? coverage.coverage.cells.map((c) => ({ centerLng: c.centerLng, centerLat: c.centerLat, cellM: coverage.coverage!.grid.cellM, covered: c.covered }))
    : null;

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 p-4">
        <AmapView
          layers={layers}
          center={city.center}
          zoom={city.zoom}
          selectedId={selectedId ?? (picked ? "picked-point" : null)}
          analysisCircle={analysisCircle}
          coverageCells={coverageCells}
          onSelect={(id) => setSelectedId(id && id !== "picked-point" ? id.replace(/^nb:/, "") && id : null)}
          onMapClick={(e) => {
            if (pickMode) {
              setPicked(e);
              setNearby(null);
              flash("info", "已选点。点击「周边分析」触发真实数据查询");
            }
          }}
          jsapiKey={jsapiKey}
          securityCode={securityCode}
          className="h-full"
        />
      </div>

      <div className="w-[360px] shrink-0 space-y-3 overflow-y-auto p-4 pl-0">
        {/* 城市与搜索 */}
        <Card>
          <CardHeader>
            <CardTitle>城市与搜索</CardTitle>
            <CardDescription>{city.centerVerified ? "中心坐标已验证" : "中心为示意坐标，以搜索结果定位为准"}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Select value={cityKey} onChange={(e) => { setCityKey(e.target.value); setNearby(null); setCoverage(null); setPicked(null); }} aria-label="切换城市">
              {CITIES.map((c) => (
                <option key={c.key} value={c.key}>{c.name}{c.centerVerified ? "" : "（示意中心）"}</option>
              ))}
            </Select>
            <div className="flex gap-1.5">
              <Input placeholder={`在${city.name}搜索地点…`} value={searchKw} onChange={(e) => setSearchKw(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void runSearch()} />
              <Button size="sm" onClick={() => void runSearch()} disabled={busy === "search"}><Search size={14} /></Button>
            </div>
            {busy === "search" && <Loading label="检索中" />}
            {searchResults.length > 0 && (
              <div className="max-h-40 space-y-1 overflow-y-auto">
                {searchResults.map((p) => (
                  <div key={p.id} className="flex items-center gap-1.5 rounded-lg border border-surface-border p-1.5 text-xs">
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <Button variant="ghost" size="sm" onClick={() => void saveSearchPoi(p)} disabled={p.lng === null}>入库</Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* 选点与分析 */}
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
                <Button size="sm" onClick={() => void runNearby(picked)} disabled={busy === "nearby"}><Play size={13} /> 周边分析</Button>
                <Button size="sm" variant="outline" onClick={() => void createCandidateFromPick()} disabled={busy === "create"}><Plus size={13} /> 建为候选</Button>
              </div>
            )}
            {busy === "nearby" && <Loading label="七类设施真实取数中" />}
            <Button size="sm" variant="outline" onClick={() => void loadCoverage()} disabled={busy === "coverage"}>
              <MapPin size={13} /> 区域覆盖分析（{city.focusArea?.name ?? city.name}）
            </Button>
            {coverage?.coverage && (
              <div className="flex items-center gap-2 text-xs">
                <Switch id="cov-show" checked={showCoverage} onCheckedChange={setShowCoverage} aria-label="显示覆盖网格" />
                <Label htmlFor="cov-show">覆盖网格 {coverage.coverage.coveredCount}/{coverage.coverage.totalCount}（样本口径·下限）</Label>
              </div>
            )}
          </CardContent>
        </Card>

        {/* 周边统计结果 */}
        {nearby && (
          <Card>
            <CardHeader>
              <CardTitle>周边设施统计（真实数据）</CardTitle>
              <CardDescription>{nearby.meta.caliber}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>类别</th>
                    {nearby.radii.map((r) => <th key={r}>{r}m</th>)}
                    <th>图层</th>
                  </tr>
                </thead>
                <tbody>
                  {nearby.byCategory.map((c) => (
                    <tr key={c.key}>
                      <td className="whitespace-nowrap text-xs">{c.label}</td>
                      {c.rings.map((ring) => (
                        <td key={ring.radiusM} className="text-xs">{ring.records}<span className="text-ink-muted">/{ring.subjects}主体</span></td>
                      ))}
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
                  ))}
                </tbody>
              </table>
              <details className="text-xs text-ink-muted">
                <summary className="cursor-pointer font-medium">计算口径与局限（必读）</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {nearby.meta.limitations.map((l) => <li key={l}>{l}</li>)}
                </ul>
              </details>
            </CardContent>
          </Card>
        )}

        {/* 图层管理 */}
        <Card>
          <CardHeader>
            <CardTitle><Layers size={14} className="mr-1 inline" />图层管理</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            {layers.map((l) => (
              <div key={l.id} className="flex items-center gap-2 text-[13px]">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: l.color }} />
                <span className="min-w-0 flex-1 truncate">{l.label}</span>
                <span className="text-xs text-ink-muted">{l.points.length}</span>
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={l.visible}
                  onChange={(e) => setLayerVisible((v) => ({ ...v, [l.id]: e.target.checked }))}
                  aria-label={`显示${l.label}`}
                />
              </div>
            ))}
          </CardContent>
        </Card>

        {/* 候选与路径 */}
        <Card>
          <CardHeader>
            <CardTitle>候选与可达性</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {candidates.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedId(c.id)}
                  className={cn(
                    "w-full rounded-lg border p-1.5 text-left text-xs transition-colors",
                    c.id === selectedId ? "border-primary bg-primary-soft" : "border-surface-border hover:bg-surface-muted",
                  )}
                >
                  {c.name}
                </button>
              ))}
            </div>
            {selectedCandidate && (
              <div className="flex gap-1.5">
                <Button size="sm" variant="outline" onClick={() => void runRoute()} disabled={busy === "route"}><RouteIcon size={12} /> 选点→候选驾车</Button>
                <Button size="sm" variant="outline" onClick={() => void runNearby({ lng: selectedCandidate.lng, lat: selectedCandidate.lat })} disabled={busy === "nearby"}><Play size={12} /> 候选周边</Button>
              </div>
            )}
            {routeInfo && <div className="rounded-lg bg-accent-soft p-2 text-xs text-accent">驾车 {routeInfo.distanceM}m · 约 {Math.round(routeInfo.durationS / 60)} 分钟（速度优先策略，当前路况）</div>}
          </CardContent>
        </Card>

        {!webserviceConfigured && (
          <div className="rounded-card border border-amber-200 bg-amber-50 p-3 text-[11.5px] leading-relaxed text-warning">
            服务端 Web 服务 Key 未配置：周边分类统计不可用（返回明确错误，不伪造数据）。搜索与路径当前走 JSAPI 插件通路。配置方法见设置页。
          </div>
        )}

        {msg && (
          <div className={cn("rounded-lg p-2.5 text-xs", msg.tone === "ok" ? "bg-accent-soft text-accent" : msg.tone === "err" ? "bg-red-50 text-danger" : "bg-primary-soft text-primary-deep")} role="status">
            {msg.text}
          </div>
        )}
      </div>
    </div>
  );
}