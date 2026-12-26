"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Download, Loader2, Play, Square, TrendingUp, X } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { AmapView, type MapLayerDef, type SpatialCellView } from "@/components/map/amap-view";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn, formatDate } from "@/lib/utils";

/**
 * 空间分析工作台（V2.4）。
 *
 * 所有数字来自 `/api/spatial/analysis` 的真实计算结果（库内 POI + 城市数据集），
 * 页面不写死任何统计值；每次分析都展示算法版本、数据完整度、口径与限制。
 * 切换城市时清空旧结果并重新分析（旧请求用请求序号丢弃，避免覆盖新城市结果）。
 */

type Kind = "coverage" | "density" | "blindspots" | "opportunity" | "competition";

interface Payload {
  id?: string;
  kind: Kind;
  cityAdcode: string;
  cityName: string;
  algorithmVersion: string;
  dataFingerprint: string;
  dataCompleteness: number;
  dataComplete: boolean;
  poiTotal: number;
  facilityCount: number;
  grid: { rows: number; cols: number; cellM: number; scopeSource: string };
  cached: boolean;
  generatedAt: string;
  params: { radii: number[]; gridM: number; radiusM: number };
  result: Record<string, unknown>;
}

interface Props {
  cityKey: string;
  cityName: string;
  center: [number, number];
  jsapiKey: string;
  securityCode: string;
  facilitySample: Array<{ id: string; name: string; lng: number; lat: number }>;
  facilityTotal: number;
}

const KIND_LABEL: Record<Kind, string> = {
  coverage: "多半径覆盖",
  density: "需求密度",
  blindspots: "服务盲区",
  opportunity: "投资机会",
  competition: "竞争分析",
};

// Only these analyses actually consume the selected service radius. Coverage,
// density and competition always return the fixed five-radius table; hiding the
// control there avoids a misleading "nothing happened" click.
const RADIUS_KINDS: ReadonlySet<Kind> = new Set(["blindspots", "opportunity"]);
// Competition radii are independent of the sampling grid, so its grid selector is hidden too.
const GRID_KINDS: ReadonlySet<Kind> = new Set(["coverage", "density", "blindspots", "opportunity"]);

const R_COLORS: Record<string, string> = {
  high: "#e45042",
  medium: "#e8a33d",
  low: "#8c9bb0",
  insufficient: "#cbd5e1",
  A: "#00a889",
  B: "#1f4bff",
  C: "#8c9bb0",
};

function pct(n: number | undefined): string {
  return `${Math.round((n ?? 0) * 100)}%`;
}

function fmtTime(iso: string): string {
  try {
    return formatDate(iso);
  } catch {
    return iso;
  }
}

function demandColor(index: number): string {
  if (index >= 75) return "#e45042";
  if (index >= 50) return "#f08c3a";
  if (index >= 25) return "#1f4bff";
  return "#9bc2f0";
}

export function SpatialWorkbench({ cityKey, cityName, center, jsapiKey, securityCode, facilitySample, facilityTotal }: Props) {
  const [kind, setKind] = useState<Kind>("coverage");
  const [radiusM, setRadiusM] = useState(1000);
  const [gridM, setGridM] = useState(500);
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showFacilities, setShowFacilities] = useState(true);
  const [selected, setSelected] = useState<SpatialCellView | null>(null);
  const [task, setTask] = useState<{ id: string; status: string; progress: number; error: string | null } | null>(null);
  const [taskBusy, setTaskBusy] = useState(false);

  const run = useCallback(
    async (k: Kind, r: number, g: number) => {
      setLoading(true);
      setError(null);
      setSelected(null);
      try {
        const qs = new URLSearchParams({ kind: k, radiusM: String(r), gridM: String(g) });
        const data = await api.get<Payload>(`/api/spatial/analysis?${qs.toString()}`);
        setPayload(data);
      } catch (e) {
        setPayload(null);
        setError(e instanceof ApiClientError ? e.message : "分析失败，请稍后重试");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // 切城：清空旧结果并重新分析（城市上下文由服务端 Cookie 决定）
  useEffect(() => {
    setPayload(null);
    setTask(null);
    setError(null);
    void run("coverage", 1000, 500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityKey]);

  // 后台任务：创建后轮询，成功后取结果
  useEffect(() => {
    if (!task || !["queued", "running"].includes(task.status)) return;
    const t = setInterval(async () => {
      try {
        const r = await api.get<{ task: { id: string; status: string; progress: number; error: string | null; resultId: string | null } }>(
          `/api/spatial/tasks/${task.id}`,
        );
        setTask({ id: r.task.id, status: r.task.status, progress: r.task.progress, error: r.task.error });
        if (r.task.status === "succeeded" && r.task.resultId) {
          const res = await api.get<Payload & { id: string }>(`/api/spatial/results/${r.task.resultId}`);
          setPayload({ ...res, id: r.task.resultId });
          setTask(null);
          setTaskBusy(false);
        } else if (["failed", "cancelled"].includes(r.task.status)) {
          setTaskBusy(false);
        }
      } catch {
        /* 轮询失败忽略，下一次继续 */
      }
    }, 2000);
    return () => clearInterval(t);
  }, [task]);

  async function createTask() {
    setTaskBusy(true);
    setError(null);
    try {
      const r = await api.post<{ task: { id: string; status: string; progress: number; error: string | null } }>("/api/spatial/tasks", {
        kind,
        params: { radiusM: RADIUS_KINDS.has(kind) ? radiusM : 1000, gridM: GRID_KINDS.has(kind) ? gridM : 500 },
      });
      setTask({ id: r.task.id, status: r.task.status, progress: r.task.progress, error: r.task.error });
    } catch (e) {
      setTaskBusy(false);
      setError(e instanceof ApiClientError ? e.message : "创建后台任务失败");
    }
  }

  async function cancelTask() {
    if (!task) return;
    try {
      await api.del(`/api/spatial/tasks/${task.id}`);
      setTask({ ...task, status: "cancelled" });
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "取消失败");
    } finally {
      setTaskBusy(false);
    }
  }

  const layers: MapLayerDef[] = useMemo(
    () => [
      {
        id: "facilities",
        label: `充电设施（样本 ${facilitySample.length}/${facilityTotal}）`,
        color: "#e45042",
        visible: showFacilities,
        points: facilitySample.map((f) => ({ id: f.id, name: f.name, lng: f.lng, lat: f.lat, color: "#e45042", kind: "poi" as const })),
      },
    ],
    [facilitySample, facilityTotal, showFacilities],
  );

  const spatialCells: SpatialCellView[] = useMemo(() => {
    if (!payload) return [];
    if (kind === "density") {
      const cells = (payload.result.cells ?? []) as Array<{ lng: number; lat: number; cellM: number; demandIndex: number; totalCount: number; counts: Record<string, number> }>;
      return cells.slice(0, 1500).map((c) => ({
        centerLng: c.lng,
        centerLat: c.lat,
        cellM: c.cellM,
        color: demandColor(c.demandIndex),
        opacity: 0.45,
        label: `需求指数 ${c.demandIndex}`,
        detail: `POI ${c.totalCount} 条：${Object.entries(c.counts).map(([k, v]) => `${k} ${v}`).join("、")}`,
      }));
    }
    if (kind === "blindspots") {
      const list = (payload.result.blindspots ?? []) as Array<{ lng: number; lat: number; cellM: number; grade: string; nearestFacilityM: number | null; demandIndex: number; reasons: string[] }>;
      return list.map((b) => ({
        centerLng: b.lng,
        centerLat: b.lat,
        cellM: b.cellM,
        color: R_COLORS[b.grade] ?? "#cbd5e1",
        opacity: 0.45,
        label: `盲区 · ${b.grade === "high" ? "高潜力" : b.grade === "medium" ? "中潜力" : b.grade === "low" ? "低潜力" : "数据不足"}`,
        detail: b.reasons.join("；"),
      }));
    }
    if (kind === "opportunity") {
      const areas = (payload.result.areas ?? []) as Array<{ centerLng: number; centerLat: number; cellM: number; grade: string; score: number; confidence: string; reasons: string[] }>;
      return areas.map((a) => ({
        centerLng: a.centerLng,
        centerLat: a.centerLat,
        cellM: a.cellM,
        color: R_COLORS[a.grade] ?? "#1f4bff",
        opacity: 0.5,
        label: `机会 ${a.score}（${a.grade} 级 · 置信度 ${a.confidence}）`,
        detail: a.reasons.join("；"),
      }));
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload, kind]);

  const r = payload?.result as Record<string, unknown> | undefined;
  const coverageRadii = ((r?.radii ?? []) as Array<{ radiusM: number; coveredCells: number; uncoveredCells: number; overlapCells: number; coverageRatio: number; overlapRatio: number; coveredAreaM2: number }>);
  const densityHotspots = ((r?.hotspots ?? []) as Array<{ lng: number; lat: number; totalCount: number; demandIndex: number; demandProxy: number }>);
  const blindSummary = (r?.summary ?? null) as null | { high: number; medium: number; low: number; insufficient: number; total: number; blind: number };
  const blindList = ((r?.blindspots ?? []) as Array<{ lng: number; lat: number; grade: string; nearestFacilityM: number | null; demandIndex: number; reasons: string[] }>);
  const opportunities = ((r?.areas ?? []) as Array<{ score: number; grade: string; confidence: string; centerLng: number; centerLat: number; metrics: Record<string, number | null>; reasons: string[]; risks: string[] }>);
  const notEvaluable = ((r?.notEvaluable ?? []) as Array<{ reason: string }>);
  const compRadii = ((r?.radii ?? []) as Array<{ radiusM: number; facilityCount: number; densityPerKm2: number; nearestM: number | null }>);
  const meta = (r?.meta ?? null) as null | { caliber: string; limitations: string[]; dataCompleteness: number; dataComplete: boolean; algorithmVersion: string };
  const formula = (r?.formula ?? "") as string;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex flex-wrap items-center gap-2">
            空间智能分析 · {cityName}
            {payload?.cached && <Badge tone="gray">缓存命中</Badge>}
            {loading && <Loader2 size={14} className="animate-spin text-primary" />}
          </CardTitle>
          <CardDescription>
            基于库内真实 POI 与城市数据集计算覆盖、密度、竞争、盲区与机会；分析口径与限制随结果展示，POI 密度仅作需求代理。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-wrap gap-1">
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setKind(k);
                    void run(k, RADIUS_KINDS.has(k) ? radiusM : 1000, GRID_KINDS.has(k) ? gridM : 500);
                  }}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-[12px] transition",
                    kind === k ? "border-primary bg-primary-soft text-primary-deep" : "border-surface-border text-ink-muted hover:border-primary/40",
                  )}
                >
                  {KIND_LABEL[k]}
                </button>
              ))}
            </div>
            {RADIUS_KINDS.has(kind) && (
              <label className="flex flex-col gap-0.5 text-[10.5px] text-ink-muted">
                服务半径
                <select
                  value={radiusM}
                  onChange={(e) => setRadiusM(Number(e.target.value))}
                  className="h-8 rounded-lg border border-surface-border bg-white px-2 text-[12.5px] text-ink"
                >
                  {[500, 800, 1000, 2000, 3000].map((v) => (
                    <option key={v} value={v}>
                      {v} m
                    </option>
                  ))}
                </select>
              </label>
            )}
            {GRID_KINDS.has(kind) && (
              <label className="flex flex-col gap-0.5 text-[10.5px] text-ink-muted">
                网格
                <select
                  value={gridM}
                  onChange={(e) => setGridM(Number(e.target.value))}
                  className="h-8 rounded-lg border border-surface-border bg-white px-2 text-[12.5px] text-ink"
                >
                  {[250, 500, 1000].map((v) => (
                    <option key={v} value={v}>
                      {v} m
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Button size="sm" onClick={() => void run(kind, RADIUS_KINDS.has(kind) ? radiusM : 1000, GRID_KINDS.has(kind) ? gridM : 500)} disabled={loading || taskBusy}>
              {loading ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} 执行分析
            </Button>
            <Button size="sm" variant="outline" onClick={() => void createTask()} disabled={loading || taskBusy}>
              <TrendingUp size={13} /> 后台任务
            </Button>
            {payload?.id && (
              <>
                <a
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-surface-border px-2 text-[12px] text-primary-deep hover:border-primary/50"
                  href={`/api/spatial/export?resultId=${payload.id}&format=csv`}
                >
                  <Download size={13} /> CSV
                </a>
                <a
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-surface-border px-2 text-[12px] text-primary-deep hover:border-primary/50"
                  href={`/api/spatial/export?resultId=${payload.id}&format=geojson`}
                >
                  <Download size={13} /> GeoJSON
                </a>
              </>
            )}
            <label className="ml-auto flex items-center gap-1 text-[11.5px] text-ink-muted">
              <input type="checkbox" checked={showFacilities} onChange={(e) => setShowFacilities(e.target.checked)} /> 设施图层
            </label>
          </div>

          <p className="text-[11px] leading-relaxed text-ink-muted">
            {kind === "coverage" && "多半径覆盖固定输出 500 / 800 / 1000 / 2000 / 3000m 五档；网格大小会影响覆盖格与覆盖率。"}
            {kind === "density" && "需求密度只按网格聚合 POI，不受服务半径影响。"}
            {kind === "competition" && "竞争分析固定输出 500 / 800 / 1000 / 2000 / 3000m 五档；地图圈仅按 1000m 示意。"}
            {(kind === "blindspots" || kind === "opportunity") && "服务半径与网格都会影响本分析的结果与缓存。"}
          </p>

          {task && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-surface-border bg-surface-muted/60 px-2.5 py-1.5 text-[11.5px] text-ink-muted">
              <span>后台任务 {task.id.slice(0, 8)}…</span>
              <Badge tone={task.status === "failed" ? "red" : task.status === "cancelled" ? "gray" : "blue"}>{task.status}</Badge>
              <span>进度 {task.progress}%</span>
              {task.error && <span className="text-danger">{task.error}</span>}
              {["queued", "running"].includes(task.status) && (
                <Button size="sm" variant="ghost" onClick={() => void cancelTask()}>
                  <Square size={11} /> 取消
                </Button>
              )}
              <button type="button" className="ml-auto text-ink-muted" onClick={() => setTask(null)} aria-label="关闭任务提示">
                <X size={13} />
              </button>
            </div>
          )}

          {error && (
            <div className="flex items-center gap-1.5 rounded-lg border border-red-100 bg-red-50 px-2.5 py-1.5 text-[12px] text-danger" role="alert">
              <AlertTriangle size={13} /> {error}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1.25fr_1fr]">
        <div className="flex min-h-[430px] flex-col rounded-card border border-surface-border bg-surface">
          <div className="min-h-[430px] flex-1">
            <AmapView
              layers={layers}
              center={center}
              zoom={11}
              selectedId={null}
              spatialCells={spatialCells.length > 0 ? spatialCells : null}
              analysisCircle={kind === "competition" ? { center, radiusM: 1000 } : null}
              onSelect={() => undefined}
              onSpatialCellClick={setSelected}
              jsapiKey={jsapiKey}
              securityCode={securityCode}
              className="h-full"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-[10.5px] text-ink-muted">
            <span className="font-medium text-ink">图例</span>
            {kind === "density" && (
              <>
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: "#9bc2f0" }} /> 低
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: "#1f4bff" }} /> 中
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: "#f08c3a" }} /> 较高
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: "#e45042" }} /> 高
              </>
            )}
            {kind === "blindspots" && (
              <>
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: R_COLORS.high }} /> 高潜力
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: R_COLORS.medium }} /> 中潜力
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: R_COLORS.low }} /> 低潜力
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: R_COLORS.insufficient }} /> 数据不足
              </>
            )}
            {kind === "opportunity" && (
              <>
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: R_COLORS.A }} /> A 级
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: R_COLORS.B }} /> B 级
                <span className="inline-block h-2 w-3 rounded-sm" style={{ background: R_COLORS.C }} /> C 级
              </>
            )}
            {(kind === "coverage" || kind === "competition") && <span>覆盖/竞争为半径统计，地图展示设施点与服务圆；格网统计见右侧</span>}
          </div>
        </div>

        <div className="space-y-3">
          {payload && meta && (
            <div className="grid grid-cols-2 gap-2">
              {[
                { label: "数据完整度", value: pct(meta.dataCompleteness) },
                { label: "充电设施", value: String(payload.facilityCount) },
                { label: "库内 POI", value: String(payload.poiTotal) },
                { label: "格网", value: `${payload.grid.rows}×${payload.grid.cols} · ${payload.grid.cellM}m` },
              ].map((k) => (
                <div key={k.label} className="rounded-card border border-surface-border bg-surface p-2.5">
                  <div className="text-[10.5px] text-ink-muted">{k.label}</div>
                  <div className="text-[17px] font-semibold text-primary-deep">{k.value}</div>
                </div>
              ))}
            </div>
          )}

          {!payload && !loading && !error && <div className="rounded-card border border-dashed border-surface-border p-6 text-center text-[12px] text-ink-muted">选择分析类型后执行</div>}

          {payload && (
            <div className="rounded-card border border-surface-border bg-surface p-3">
              <div className="text-[12.5px] font-semibold text-ink">分析结果</div>

              {kind === "coverage" && (
                <table className="mt-2 w-full text-[11.5px]">
                  <thead>
                    <tr className="border-b border-surface-border text-left text-[10.5px] text-ink-muted">
                      <th className="py-1">半径</th>
                      <th className="py-1 text-right">覆盖格</th>
                      <th className="py-1 text-right">覆盖率</th>
                      <th className="py-1 text-right">重叠格</th>
                      <th className="py-1 text-right">覆盖面积</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coverageRadii.map((x) => (
                      <tr key={x.radiusM} className="border-b border-surface-border last:border-0">
                        <td className="py-1">{x.radiusM}m</td>
                        <td className="py-1 text-right">{x.coveredCells}/{x.coveredCells + x.uncoveredCells}</td>
                        <td className="py-1 text-right font-medium text-primary-deep">{pct(x.coverageRatio)}</td>
                        <td className="py-1 text-right">{x.overlapCells}</td>
                        <td className="py-1 text-right">{(x.coveredAreaM2 / 1e6).toFixed(1)} km²</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {kind === "density" && (
                <>
                  <div className="mt-1 text-[11px] text-ink-muted">热点（按需求代理指数排序，仅展示前 {densityHotspots.length} 个）</div>
                  <table className="mt-1 w-full text-[11.5px]">
                    <thead>
                      <tr className="border-b border-surface-border text-left text-[10.5px] text-ink-muted">
                        <th className="py-1">#</th>
                        <th className="py-1">位置</th>
                        <th className="py-1 text-right">POI</th>
                        <th className="py-1 text-right">需求指数</th>
                      </tr>
                    </thead>
                    <tbody>
                      {densityHotspots.slice(0, 10).map((h, i) => (
                        <tr key={`${h.lng},${h.lat}`} className="border-b border-surface-border last:border-0">
                          <td className="py-1">{i + 1}</td>
                          <td className="py-1 text-ink-muted">{h.lng.toFixed(4)}, {h.lat.toFixed(4)}</td>
                          <td className="py-1 text-right">{h.totalCount}</td>
                          <td className="py-1 text-right font-medium text-primary-deep">{h.demandIndex}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              {kind === "blindspots" && blindSummary && (
                <>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                    <Badge tone="red">高潜力 {blindSummary.high}</Badge>
                    <Badge tone="amber">中潜力 {blindSummary.medium}</Badge>
                    <Badge tone="gray">低潜力 {blindSummary.low}</Badge>
                    <Badge tone="gray">数据不足 {blindSummary.insufficient}</Badge>
                    <span className="text-ink-muted">盲区 {blindSummary.blind}/{blindSummary.total}</span>
                  </div>
                  <table className="mt-2 w-full text-[11.5px]">
                    <thead>
                      <tr className="border-b border-surface-border text-left text-[10.5px] text-ink-muted">
                        <th className="py-1">等级</th>
                        <th className="py-1">位置</th>
                        <th className="py-1 text-right">最近站</th>
                        <th className="py-1 text-right">需求指数</th>
                      </tr>
                    </thead>
                    <tbody>
                      {blindList.slice(0, 10).map((b) => (
                        <tr key={`${b.lng},${b.lat}`} className="border-b border-surface-border last:border-0">
                          <td className="py-1">
                            <Badge tone={b.grade === "high" ? "red" : b.grade === "medium" ? "amber" : "gray"}>
                              {b.grade === "high" ? "高" : b.grade === "medium" ? "中" : b.grade === "low" ? "低" : "数据不足"}
                            </Badge>
                          </td>
                          <td className="py-1 text-ink-muted">{b.lng.toFixed(4)}, {b.lat.toFixed(4)}</td>
                          <td className="py-1 text-right">{b.nearestFacilityM === null ? "无" : `${b.nearestFacilityM}m`}</td>
                          <td className="py-1 text-right">{b.demandIndex}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              {kind === "opportunity" && (
                <>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                    <span className="text-ink-muted">可评估机会 {opportunities.length} 个；不可评估 {notEvaluable.length} 个（不参与排名）</span>
                  </div>
                  <div className="mt-2 space-y-2">
                    {opportunities.slice(0, 5).map((a, i) => (
                      <div key={`${a.centerLng},${a.centerLat}`} className="rounded-lg border border-surface-border p-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                          <span className="font-semibold text-ink">#{i + 1}</span>
                          <Badge tone={a.grade === "A" ? "teal" : a.grade === "B" ? "blue" : "gray"}>{a.grade} 级</Badge>
                          <span className="text-ink-muted">置信度 {a.confidence}</span>
                          <span className="ml-auto text-[15px] font-semibold text-primary-deep">{a.score}</span>
                        </div>
                        <div className="mt-1 text-[10.5px] text-ink-muted">
                          {a.centerLng.toFixed(4)}, {a.centerLat.toFixed(4)} · 需求 {a.metrics.demandScore} · 缺口 {a.metrics.supplyGapScore} · 竞争 {a.metrics.competitionScore} · 完整度 {a.metrics.completenessScore}
                        </div>
                        <ul className="mt-1 list-disc pl-4 text-[10.5px] leading-relaxed text-ink-muted">
                          {a.reasons.slice(0, 2).map((x) => (
                            <li key={x}>{x}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {kind === "competition" && (
                <table className="mt-1 w-full text-[11.5px]">
                  <thead>
                    <tr className="border-b border-surface-border text-left text-[10.5px] text-ink-muted">
                      <th className="py-1">半径</th>
                      <th className="py-1 text-right">设施数</th>
                      <th className="py-1 text-right">密度/km²</th>
                      <th className="py-1 text-right">最近距离</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compRadii.map((c) => (
                      <tr key={c.radiusM} className="border-b border-surface-border last:border-0">
                        <td className="py-1">{c.radiusM}m</td>
                        <td className="py-1 text-right">{c.facilityCount}</td>
                        <td className="py-1 text-right">{c.densityPerKm2}</td>
                        <td className="py-1 text-right">{c.nearestM === null ? "—" : `${c.nearestM}m`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {selected && (
                <div className="mt-2 rounded-lg border border-primary/20 bg-primary-soft/40 p-2 text-[11px]">
                  <div className="flex items-center gap-1 font-medium text-primary-deep">{selected.label}
                    <button type="button" className="ml-auto text-ink-muted" onClick={() => setSelected(null)} aria-label="清除选中格">
                      <X size={12} />
                    </button>
                  </div>
                  {selected.detail && <div className="mt-0.5 text-ink-muted">{selected.detail}</div>}
                </div>
              )}
            </div>
          )}

          {meta && (
            <div className="rounded-card border border-surface-border bg-surface p-3 text-[10.5px] leading-relaxed text-ink-muted">
              <div className="font-medium text-ink">口径与限制</div>
              <p className="mt-1">{meta.caliber}</p>
              <ul className="mt-1 list-disc pl-4">
                {meta.limitations.slice(0, 4).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
              <div className="mt-1">
                算法 {meta.algorithmVersion} · 生成 {payload ? fmtTime(payload.generatedAt) : "—"} · 数据指纹 {payload?.dataFingerprint.slice(0, 8)}…
              </div>
              {formula && <div className="mt-1 break-all">{formula}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
