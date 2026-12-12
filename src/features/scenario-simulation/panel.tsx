"use client";

import { useMemo, useState } from "react";
import { Play, RotateCcw } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Badge, Label } from "@/components/ui/primitives";
import { EmptyState, Loading } from "@/components/ui/states";
import { cn } from "@/lib/utils";

/**
 * 多方案情景模拟面板（V2.1）。
 * 输入为库内真实候选与真实指标快照；情景差异仅来自权重策略与显式假设，
 * 假设项在结果区逐条列出并标记，绝不把推演说成观测。
 */

interface Preset {
  key: string;
  name: string;
  intent: string;
  weights: Record<string, number>;
}

interface MatrixCell {
  presetKey: string;
  presetName: string;
  candidateId: string;
  candidateName: string;
  total: number;
  evaluableWeight: number;
  rank: number;
  rankShiftVsBaseline: number;
  dimensions: Array<{ key: string; label: string; normalized: number | null; evaluable: boolean; evidence: string; missingReason?: string }>;
}

interface SensitivityRow {
  dimensionKey: string;
  dimensionLabel: string;
  baselineScore: number;
  perturbedScore: number;
  delta: number;
  rankingChanged: boolean;
}

interface Sensitivity {
  candidateId: string;
  candidateName: string;
  deltaPoints: number;
  presets: Array<{ presetKey: string; presetName: string; total: number }>;
  presetRange: number;
  rows: SensitivityRow[];
  mostSensitive: string | null;
  conclusion: string;
}

interface ScenarioRun {
  runId: string;
  modelVersion: string;
  candidateCount: number;
  presets: Preset[];
  adjustments: Array<{ type: string; detail: string; hypothetical: boolean }>;
  matrix: MatrixCell[];
  byPreset: Array<{ presetKey: string; presetName: string; rows: Array<{ candidateId: string; candidateName: string; total: number; evaluableWeight: number; rank: number }> }>;
  winnersByPreset: Array<{ presetKey: string; presetName: string; candidateId: string; candidateName: string; total: number }>;
  consistentWinner: { candidateId: string; name: string } | null;
  sensitivity: Sensitivity[];
  isSimulated: boolean;
  simulationNotice: string;
  createdAt: string;
}

interface Props {
  candidates: Array<{ id: string; name: string; hasMetrics: boolean }>;
  stations: Array<{ id: string; name: string; distanceHint?: number | null }>;
  presets: Preset[];
}

const DIM_LABELS: Record<string, string> = {
  demand: "需求",
  coverage: "缺口",
  competition: "竞争",
  accessibility: "可达性",
  commercial: "商业",
  feasibility: "可行性",
};

export function SimulationPanel({ candidates, stations, presets }: Props) {
  const [selected, setSelected] = useState<string[]>(candidates.slice(0, 3).map((c) => c.id));
  const [presetKeys, setPresetKeys] = useState<string[]>(presets.map((p) => p.key));
  const [excluded, setExcluded] = useState<string[]>([]);
  const [addLng, setAddLng] = useState("");
  const [addLat, setAddLat] = useState("");
  const [delta, setDelta] = useState("10");
  const [run, setRun] = useState<ScenarioRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const canRun = selected.length >= 2 && presetKeys.length > 0 && !busy;

  const matrixView = useMemo(() => {
    if (!run) return null;
    const candidateIds = [...new Set(run.matrix.map((m) => m.candidateId))];
    const rows = candidateIds.map((cid) => {
      const cells = run.presets.map((p) => run.matrix.find((m) => m.presetKey === p.key && m.candidateId === cid) ?? null);
      return {
        candidateId: cid,
        candidateName: cells.find((c) => c)?.candidateName ?? cid,
        cells,
      };
    });
    return { presets: run.presets, rows };
  }, [run]);

  async function execute() {
    setBusy(true);
    setErr(null);
    try {
      const adjustments: Record<string, unknown> = {};
      if (excluded.length > 0) adjustments.excludeCompetitorIds = excluded;
      if (addLng.trim() && addLat.trim()) {
        const lng = Number(addLng);
        const lat = Number(addLat);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw new Error("新增竞品坐标需为数字");
        adjustments.addCompetitors = [{ lng, lat, label: "假设新增竞品" }];
      }
      const r = await api.post<ScenarioRun>("/api/decision/scenario", {
        candidateIds: selected,
        presetKeys,
        adjustments: Object.keys(adjustments).length > 0 ? adjustments : undefined,
        sensitivityDeltaPoints: Number(delta) || 10,
      });
      setRun(r);
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : e instanceof Error ? e.message : "情景模拟失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 p-5">
      <Card>
        <CardHeader>
          <CardTitle>情景设置</CardTitle>
          <CardDescription>
            选择候选与权重策略；如需推演「竞品退出 / 对手抢先建站」，在下方的假设区显式声明——所有假设都会在结果里逐条标注。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-1.5">
            <Label>候选点（2~6 个）</Label>
            <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-surface-border p-2">
              {candidates.length === 0 && <div className="text-xs text-ink-muted">暂无候选点，请先在智能选址页生成</div>}
              {candidates.map((c) => (
                <label key={c.id} className="flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={selected.includes(c.id)}
                    onChange={(e) => setSelected((s) => (e.target.checked ? [...s, c.id] : s.filter((x) => x !== c.id)))}
                  />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  {!c.hasMetrics && <Badge tone="amber">未取数</Badge>}
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>权重策略</Label>
            <div className="space-y-1 rounded-lg border border-surface-border p-2">
              {presets.map((p) => (
                <label key={p.key} className="flex cursor-pointer items-start gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-primary"
                    checked={presetKeys.includes(p.key)}
                    onChange={(e) => setPresetKeys((s) => (e.target.checked ? [...s, p.key] : s.filter((x) => x !== p.key)))}
                  />
                  <span className="min-w-0">
                    <span className="font-medium">{p.name}</span>
                    <span className="block text-[11px] leading-snug text-ink-muted">{p.intent}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <Label htmlFor="sens-delta" className="shrink-0 text-xs">敏感性扰动 ±</Label>
              <Input
                id="sens-delta"
                type="number"
                min={1}
                max={30}
                value={delta}
                onChange={(e) => setDelta(e.target.value)}
                className="h-7 w-20 text-xs"
              />
              <span className="text-xs text-ink-muted">pp（权重百分点）</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>假设调整（可选，仅影响本次推演）</Label>
            <div className="max-h-32 space-y-1 overflow-y-auto rounded-lg border border-surface-border p-2">
              {stations.length === 0 && <div className="text-xs text-ink-muted">库里暂无竞品样本</div>}
              {stations.map((s) => (
                <label key={s.id} className="flex cursor-pointer items-center gap-2 text-[12.5px]">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={excluded.includes(s.id)}
                    onChange={(e) => setExcluded((x) => (e.target.checked ? [...x, s.id] : x.filter((i) => i !== s.id)))}
                  />
                  <span className="min-w-0 flex-1 truncate" title={s.name}>{s.name}</span>
                </label>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 text-xs text-ink-muted">假设新增竞品</span>
              <Input placeholder="经度" value={addLng} onChange={(e) => setAddLng(e.target.value)} className="h-7 w-[86px] text-xs" aria-label="新增竞品经度" />
              <Input placeholder="纬度" value={addLat} onChange={(e) => setAddLat(e.target.value)} className="h-7 w-[86px] text-xs" aria-label="新增竞品纬度" />
            </div>
            <div className="flex gap-1.5 pt-1">
              <Button size="sm" onClick={() => void execute()} disabled={!canRun}>
                <Play size={13} /> 运行情景模拟
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => { setExcluded([]); setAddLng(""); setAddLat(""); setRun(null); setErr(null); }}
              >
                <RotateCcw size={12} /> 清空假设
              </Button>
            </div>
            {selected.length < 2 && <div className="text-[11px] text-warning">情景模拟至少需要 2 个候选才能比较排序差异</div>}
          </div>
        </CardContent>
      </Card>

      {busy && <Card><CardContent><Loading label="按各策略重算六维评分与敏感性" /></CardContent></Card>}
      {err && <div className="rounded-lg bg-red-50 p-2.5 text-xs text-danger">{err}</div>}

      {run && matrixView && (
        <>
          <div className={cn("rounded-lg border p-2.5 text-xs font-medium", run.isSimulated ? "border-amber-200 bg-amber-50 text-warning" : "border-accent/30 bg-accent-soft text-accent")}>
            {run.simulationNotice}
          </div>

          <Card>
            <CardHeader>
              <CardTitle>候选 × 策略 评分矩阵</CardTitle>
              <CardDescription>
                模型 {run.modelVersion}；共 {run.candidateCount} 个候选、{run.presets.length} 套策略；同一候选跨策略分差越大，说明结论越依赖策略选择
              </CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="min-w-[180px]">候选点</th>
                    {matrixView.presets.map((p) => (
                      <th key={p.key} className="min-w-[130px]">{p.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrixView.rows.map((row) => (
                    <tr key={row.candidateId}>
                      <td className="font-medium">{row.candidateName}</td>
                      {row.cells.map((cell, i) => (
                        <td key={`${row.candidateId}-${i}`}>
                          {cell && cell.evaluableWeight > 0 ? (
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="text-base font-bold text-primary-deep">{cell.total}</span>
                                <Badge tone={cell.rank === 1 ? "teal" : "blue"}>#{cell.rank}</Badge>
                                {cell.rankShiftVsBaseline !== 0 && (
                                  <span className={cn("text-[11px]", cell.rankShiftVsBaseline > 0 ? "text-danger" : "text-accent")}>
                                    {cell.rankShiftVsBaseline > 0 ? `↓${cell.rankShiftVsBaseline}` : `↑${-cell.rankShiftVsBaseline}`}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10.5px] text-ink-muted">完整度 {Math.round(cell.evaluableWeight * 100)}%</div>
                            </div>
                          ) : (
                            <span className="text-[11px] text-warning">无指标快照·不可评估</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>各策略第一名</CardTitle>
                <CardDescription>
                  {run.consistentWinner
                    ? `结论稳健：四套策略下第一名一致（${run.consistentWinner.name}）`
                    : "换策略后第一名发生变化——说明结论对权重敏感，需结合敏感性分析判断"}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-1.5">
                {run.winnersByPreset.map((w) => (
                  <div key={w.presetKey} className="flex items-center gap-2 rounded-lg border border-surface-border px-2.5 py-1.5 text-[13px]">
                    <span className="min-w-0 flex-1 truncate text-ink-muted">{w.presetName}</span>
                    <span className="min-w-0 max-w-[46%] truncate font-medium">{w.candidateName}</span>
                    <Badge tone="teal">{w.total}</Badge>
                  </div>
                ))}
                {run.adjustments.length > 0 && (
                  <div className="mt-2 space-y-1 rounded-lg bg-amber-50 p-2 text-[11px] leading-relaxed text-warning">
                    <div className="font-medium">本次假设项（非观测数据）</div>
                    {run.adjustments.map((a, i) => (
                      <div key={i}>· {a.detail}</div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {run.sensitivity.map((s) => (
              <Card key={s.candidateId}>
                <CardHeader>
                  <CardTitle>敏感性：{s.candidateName}</CardTitle>
                  <CardDescription>{s.conclusion}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {s.presets.map((p) => (
                      <span key={p.presetKey} className="rounded bg-primary-soft px-1.5 py-0.5 text-primary-deep">
                        {p.presetName.replace(/^方案[A-D]·/, "")} {p.total}
                      </span>
                    ))}
                    <span className={cn("rounded px-1.5 py-0.5", s.presetRange > 5 ? "bg-amber-50 text-warning" : "bg-accent-soft text-accent")}>
                      跨策略极差 {s.presetRange} 分
                    </span>
                  </div>
                  <table className="data-table text-[12px]">
                    <thead>
                      <tr>
                        <th>维度权重 ±{s.deltaPoints}pp</th>
                        <th className="text-right">总分变化</th>
                        <th className="text-right">名次改变</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.rows.map((r) => (
                        <tr key={r.dimensionKey}>
                          <td>{r.dimensionLabel}</td>
                          <td className={cn("text-right", r.delta > 0 ? "text-accent" : r.delta < 0 ? "text-danger" : "")}>
                            {r.delta > 0 ? "+" : ""}{r.delta}
                          </td>
                          <td className="text-right">{r.rankingChanged ? <span className="text-warning">是</span> : "否"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {s.mostSensitive && <div className="text-[11px] text-ink-muted">最敏感维度：{s.mostSensitive}</div>}
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}

      {!run && !busy && (
        <Card>
          <CardContent>
            <EmptyState title="尚未运行情景模拟" hint="选择至少 2 个候选与策略后点击「运行情景模拟」" />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
