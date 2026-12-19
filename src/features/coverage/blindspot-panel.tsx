"use client";

import { useCallback, useEffect, useState } from "react";
import { Radar } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, Label } from "@/components/ui/primitives";
import { EmptyState, Loading } from "@/components/ui/states";
import { cn } from "@/lib/utils";

/**
 * 空间覆盖盲区面板。
 * 口径强制展示：直线距离 ≠ 驾车可达；站点为样本时覆盖率为下限、盲区为上限。
 */

interface BlindSpotCell {
  row: number;
  col: number;
  centerLng: number;
  centerLat: number;
  nearestM: number;
  gapScore: number;
}

interface BlindSpotRing {
  serviceRadiusM: number;
  totalCells: number;
  coveredCells: number;
  blindCells: number;
  coverageRatio: number;
  avgNearestM: number | null;
  blindspots: BlindSpotCell[];
}

interface CoverageResponse {
  coverage: { coveredCount: number; totalCount: number; meta: { caliber: string; limitations: string[] } } | null;
  blindspots: {
    grid: { spanM: number; cellM: number; n: number; totalCells: number };
    rings: BlindSpotRing[];
    stationCount: number;
    stationSource: "provided" | "db_sample";
    meta: { caliber: string; limitations: string[] };
  } | null;
}

interface Props {
  defaultLng: number;
  defaultLat: number;
}

export function BlindspotPanel({ defaultLng, defaultLat }: Props) {
  const [lng, setLng] = useState(String(defaultLng));
  const [lat, setLat] = useState(String(defaultLat));
  const [span, setSpan] = useState("3000");
  const [cell, setCell] = useState("500");
  const [radii, setRadii] = useState("500,1000,3000");
  const [data, setData] = useState<CoverageResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setErr(null);
    try {
      const q = new URLSearchParams({ lng, lat, spanM: span, cellM: cell, radii, includeDistribution: "0" });
      const r = await api.get<CoverageResponse>(`/api/spatial/coverage?${q.toString()}`);
      setData(r);
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "覆盖分析失败");
    } finally {
      setBusy(false);
    }
  }, [lng, lat, span, cell, radii]);

  useEffect(() => {
    void load();
    // 首次自动加载一次，之后由用户点按钮触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Radar size={14} className="mr-1 inline" />
          空间覆盖盲区识别（多服务半径口径）
        </CardTitle>
        <CardDescription>
          以格网中心到最近充电站的直线距离判定覆盖；500m/1km/3km 三档分别统计，避免用单一阈值下结论。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="bs-lng" className="text-xs">中心经度</Label>
            <Input id="bs-lng" value={lng} onChange={(e) => setLng(e.target.value)} className="h-8 w-[110px] text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="bs-lat" className="text-xs">中心纬度</Label>
            <Input id="bs-lat" value={lat} onChange={(e) => setLat(e.target.value)} className="h-8 w-[110px] text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="bs-span" className="text-xs">范围(m)</Label>
            <Input id="bs-span" value={span} onChange={(e) => setSpan(e.target.value)} className="h-8 w-[86px] text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="bs-cell" className="text-xs">格网(m)</Label>
            <Input id="bs-cell" value={cell} onChange={(e) => setCell(e.target.value)} className="h-8 w-[86px] text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="bs-radii" className="text-xs">服务半径(m)</Label>
            <Input id="bs-radii" value={radii} onChange={(e) => setRadii(e.target.value)} className="h-8 w-[140px] text-xs" />
          </div>
          <Button size="sm" onClick={() => void load()} disabled={busy}>重新计算</Button>
        </div>

        {busy && <Loading label="格网计算中" />}
        {err && <div className="rounded-lg bg-red-50 p-2 text-xs text-danger">{err}</div>}

        {!busy && data && !data.blindspots && (
          <EmptyState title="暂无充电站样本" hint="需先在库内存在 charging_station 记录的 POI 才能计算覆盖" />
        )}

        {data?.blindspots && (
          <>
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>服务半径</th>
                    <th className="text-right">覆盖率</th>
                    <th className="text-right">盲区格网</th>
                    <th className="text-right">格网总数</th>
                    <th className="text-right">平均最近站距</th>
                    <th className="text-right">最深缺口</th>
                  </tr>
                </thead>
                <tbody>
                  {data.blindspots.rings.map((r) => {
                    const worst = r.blindspots[0]?.nearestM ?? null;
                    return (
                      <tr key={r.serviceRadiusM}>
                        <td className="font-medium">{r.serviceRadiusM} m</td>
                        <td className="text-right">
                          <Badge tone={r.coverageRatio >= 0.8 ? "teal" : r.coverageRatio >= 0.5 ? "amber" : "red"}>
                            {Math.round(r.coverageRatio * 1000) / 10}%
                          </Badge>
                        </td>
                        <td className="text-right">{r.blindCells}</td>
                        <td className="text-right text-ink-muted">{r.totalCells}</td>
                        <td className="text-right">{r.avgNearestM ?? "—"} m</td>
                        <td className="text-right">{worst ?? "—"} m</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-surface-border p-2.5">
              <div className="mb-1.5 text-xs font-medium text-ink">
                盲区格网 TOP（按缺口深度，{data.blindspots.grid.n}×{data.blindspots.grid.n} 网格 / {data.blindspots.grid.cellM}m）
              </div>
              <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                {data.blindspots.rings[0]?.blindspots.slice(0, 9).map((c) => (
                  <div key={`${c.row}-${c.col}`} className="flex items-center gap-1.5 rounded bg-surface-muted px-2 py-1 text-[11.5px]">
                    <span className="text-ink-muted">({c.row},{c.col})</span>
                    <span className="font-medium">距站 {c.nearestM}m</span>
                    <span className="ml-auto text-ink-muted">缺口分 {c.gapScore}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className={cn("space-y-1 rounded-lg bg-primary-soft p-2.5 text-[11px] leading-relaxed text-primary-deep")}>
              <div className="font-medium">计算口径</div>
              <div>{data.blindspots.meta.caliber}</div>
              <ul className="list-disc pl-4">
                {data.blindspots.meta.limitations.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
              <div className="text-ink-muted">站点来源：{data.blindspots.stationSource === "db_sample" ? "库内真实样本" : "调用方传入"} · 参与计算站点 {data.blindspots.stationCount} 个</div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
