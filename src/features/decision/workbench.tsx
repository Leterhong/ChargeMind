"use client";

import { useCallback, useEffect, useState } from "react";
import { Play, RefreshCw, Scale, Sparkles } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Badge, Label, Switch } from "@/components/ui/primitives";
import { EmptyState, Loading } from "@/components/ui/states";
import { EChart } from "@/components/charts/echart";
import { cn } from "@/lib/utils";

type Weights = Record<string, number>;

interface DimResult {
  key: string; label: string;
  raw: Record<string, number | null>;
  normalized: number | null;
  evaluable: boolean;
  evidence: string;
  missingReason?: string | null;
}

interface RankRow {
  candidateId: string; candidateName: string; total: number; rank: number;
  evaluableWeight: number; dimensions: DimResult[]; reason: string | null; scoreId: string;
}

interface ScoreResponse {
  batchId: string; weights: Weights; model: string; caliberNote: string;
  ranking: RankRow[];
  recommended: { candidateId: string; name: string; note: string } | null;
}

interface CompareColumn {
  candidateId: string; name: string; total: number | null; rank: number | null;
  evaluableWeight: number | null;
  dimensions: Array<{ key: string; label: string; normalized: number | null; evaluable: boolean; evidence: string; missingReason: string | null }>;
  facilities1km: Record<string, { records: number; subjects: number }> | null;
  competition: { nearestM: number | null; within500: number; within1000: number; caliber: string };
  accessibility: string;
  completeness: number;
  advantages: string[]; risks: string[];
}

interface ScenarioResponse {
  scenario: { key: string; name: string; description: string };
  isSimulated: boolean; simulationNotice: string; weights: Weights;
  results: Array<{ name: string; total: number; rank: number; evaluableWeight: number; dimensions: DimResult[] }>;
}

interface CandidateInfo {
  id: string; name: string; hasMetrics: boolean;
  feasibility: { powerCapacityOk: boolean | null; landLeaseYears: number | null; fireCompliant: boolean | null } | null;
}

interface Props {
  candidates: CandidateInfo[];
  dimensions: Array<{ key: string; label: string }>;
  defaultWeights: Weights;
}

const FACILITY_LABELS: Record<string, string> = {
  charging_station: "充电站", mall: "商场", residential: "住宅", office: "写字楼", parking: "停车场", transit_hub: "枢纽", consumption: "消费",
};

export function DecisionWorkbench({ candidates, dimensions, defaultWeights }: Props) {
  const [selected, setSelected] = useState<string[]>(candidates.slice(0, 2).map((c) => c.id));
  const [weights, setWeights] = useState<Weights>({ ...defaultWeights });
  const [refreshMetrics, setRefreshMetrics] = useState(false);
  const [score, setScore] = useState<ScoreResponse | null>(null);
  const [compare, setCompare] = useState<CompareColumn[] | null>(null);
  const [scenarioKey, setScenarioKey] = useState("commercial_center");
  const [scenario, setScenario] = useState<ScenarioResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);
  // 台账回填表单
  const [feasCid, setFeasCid] = useState(candidates[0]?.id ?? "");
  const [feasPower, setFeasPower] = useState<string>("unknown");
  const [feasLease, setFeasLease] = useState<string>("");
  const [feasFire, setFeasFire] = useState<string>("unknown");

  const flash = useCallback((tone: "ok" | "err" | "info", text: string) => setMsg({ tone, text }), []);
  const weightSum = Object.values(weights).reduce((s, w) => s + w, 0);

  async function runScore() {
    if (selected.length === 0) return flash("info", "请先选择候选");
    setBusy("score");
    setMsg(null);
    try {
      const r = await api.post<ScoreResponse>("/api/decision/score", { candidateIds: selected, weights, refreshMetrics });
      setScore(r);
      setCompare(null);
      flash("ok", `评分完成（批次 ${r.batchId.slice(0, 8)}…）：${r.ranking.length} 个候选已排名`);
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : "评分失败");
    } finally {
      setBusy(null);
    }
  }

  async function runCompare() {
    if (selected.length < 2) return flash("info", "对比需选择至少 2 个候选");
    setBusy("compare");
    try {
      const r = await api.post<{ columns: CompareColumn[]; caliberNote: string }>("/api/decision/compare", { candidateIds: selected.slice(0, 4) });
      setCompare(r.columns);
      flash("ok", "对比矩阵已生成（数据来自最近评分与指标快照）");
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : "对比失败");
    } finally {
      setBusy(null);
    }
  }

  async function runScenario() {
    setBusy("scenario");
    try {
      const r = await api.post<ScenarioResponse>("/api/decision/scenario", { scenario: scenarioKey });
      setScenario(r);
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : "推演失败");
    } finally {
      setBusy(null);
    }
  }

  async function saveFeasibility() {
    setBusy("feas");
    try {
      await api.put("/api/decision/feasibility", {
        candidateId: feasCid,
        powerCapacityOk: feasPower === "unknown" ? null : feasPower === "yes",
        landLeaseYears: feasLease === "" ? null : Number(feasLease),
        fireCompliant: feasFire === "unknown" ? null : feasFire === "yes",
      });
      flash("ok", "台账已回填；重新评分后可行性维度参与计算");
    } catch (e) {
      flash("err", e instanceof ApiClientError ? e.message : "回填失败");
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    // 初始加载最近批次（若有）
    api.get<{ batch: Array<{ candidateId: string }> | null }>("/api/decision/score").catch(() => null);
  }, []);

  const radarOption = score
    ? {
        tooltip: {},
        legend: { bottom: 0, textStyle: { fontSize: 11, color: "#6b7686" } },
        radar: {
          indicator: dimensions.map((d) => ({ name: d.label, max: 100 })),
          radius: "62%",
          axisName: { color: "#1d2733", fontSize: 11 },
        },
        series: [
          {
            type: "radar",
            data: score.ranking.slice(0, 4).map((r) => ({
              name: r.candidateName,
              value: dimensions.map((d) => {
                const dim = r.dimensions.find((x) => x.key === d.key);
                return dim?.evaluable && dim.normalized !== null ? dim.normalized : 0;
              }),
            })),
          },
        ],
      }
    : null;

  return (
    <div className="space-y-4 p-5">
      <div className="grid gap-4 xl:grid-cols-3">
        {/* 左：候选与权重 */}
        <Card>
          <CardHeader>
            <CardTitle>候选与权重</CardTitle>
            <CardDescription>勾选候选（≤10评分/≤4对比）；拖动权重后重新评分即重排</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {candidates.map((c) => (
                <label key={c.id} className="flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox" className="accent-primary"
                    checked={selected.includes(c.id)}
                    onChange={(e) => setSelected((s) => e.target.checked ? [...s, c.id] : s.filter((x) => x !== c.id))}
                  />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  {!c.hasMetrics && <Badge tone="amber">未取数</Badge>}
                </label>
              ))}
            </div>
            <div className="space-y-2 border-t border-surface-border pt-2">
              {dimensions.map((d) => (
                <div key={d.key} className="flex items-center gap-2 text-[13px]">
                  <span className="w-24 shrink-0">{d.label}</span>
                  <input
                    type="range" min={0} max={0.5} step={0.05}
                    value={weights[d.key] ?? 0}
                    onChange={(e) => setWeights((w) => ({ ...w, [d.key]: Number(e.target.value) }))}
                    className="flex-1 accent-primary"
                    aria-label={`${d.label}权重`}
                  />
                  <span className="w-10 text-right text-xs text-ink-muted">{(weights[d.key] ?? 0).toFixed(2)}</span>
                </div>
              ))}
              <div className="flex items-center justify-between text-xs text-ink-muted">
                <span>权重和 {weightSum.toFixed(2)}（引擎自动归一）</span>
                <Button variant="ghost" size="sm" onClick={() => setWeights({ ...defaultWeights })}><RefreshCw size={12} /> 重置</Button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="refresh-m" checked={refreshMetrics} onCheckedChange={setRefreshMetrics} aria-label="重新取数" />
              <Label htmlFor="refresh-m">强制重新取数（需 Web 服务 Key）</Label>
            </div>
            <div className="flex gap-1.5">
              <Button size="sm" onClick={() => void runScore()} disabled={busy === "score"}><Play size={13} /> 评分并排名</Button>
              <Button size="sm" variant="outline" onClick={() => void runCompare()} disabled={busy === "compare"}><Scale size={13} /> 对比方案</Button>
            </div>
          </CardContent>
        </Card>

        {/* 中：排名与归因 */}
        <Card>
          <CardHeader>
            <CardTitle>排名与变化归因</CardTitle>
            <CardDescription>{score ? score.caliberNote : "执行评分后显示确定性排名"}</CardDescription>
          </CardHeader>
          <CardContent>
            {busy === "score" && <Loading label="取数与六维计算中" />}
            {!score && busy !== "score" && <EmptyState title="暂无评分批次" hint="选择候选后点击「评分并排名」" />}
            {score && (
              <div className="space-y-2">
                {score.recommended && (
                  <div className="rounded-lg bg-accent-soft p-2 text-xs text-accent">
                    ★ 推荐优先评估：{score.recommended.name}（{score.recommended.note}）
                  </div>
                )}
                {score.ranking.map((r) => (
                  <div key={r.scoreId} className="rounded-lg border border-surface-border p-2.5">
                    <div className="flex items-center gap-2 text-[13px]">
                      <Badge tone={r.rank === 1 ? "teal" : "blue"}>#{r.rank}</Badge>
                      <span className="min-w-0 flex-1 truncate font-medium">{r.candidateName}</span>
                      <span className="text-lg font-bold text-primary-deep">{r.total}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {r.dimensions.map((d) => (
                        <span key={d.key} title={d.evaluable ? d.evidence : d.missingReason ?? "缺失"} className={cn("rounded px-1.5 py-0.5 text-[10.5px]", d.evaluable ? "bg-primary-soft text-primary-deep" : "bg-amber-50 text-warning")}>
                          {d.label} {d.evaluable ? d.normalized : "缺失"}
                        </span>
                      ))}
                    </div>
                    <div className="mt-1 text-[11px] text-ink-muted">数据完整度 {Math.round(r.evaluableWeight * 100)}%（缺失维度不计分，权重已归一）</div>
                    {r.reason && <div className="mt-1 rounded bg-surface-muted p-1.5 text-[11px] leading-relaxed text-ink">{r.reason}</div>}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* 右：雷达图与台账 */}
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>六维雷达（缺失维度显示为0并标注）</CardTitle>
            </CardHeader>
            <CardContent>
              {radarOption ? <EChart option={radarOption} className="h-64 w-full" /> : <EmptyState title="评分后生成雷达图" />}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>建设可行性台账回填</CardTitle>
              <CardDescription>未回填 = 不可评估（不默认满分）；硬约束不满足记0分</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <Select value={feasCid} onChange={(e) => setFeasCid(e.target.value)} aria-label="选择候选">
                {candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
              <div className="grid grid-cols-3 gap-1.5">
                <div className="space-y-1">
                  <Label htmlFor="f-power" className="text-xs">电力容量</Label>
                  <Select id="f-power" value={feasPower} onChange={(e) => setFeasPower(e.target.value)}>
                    <option value="unknown">未核实</option><option value="yes">满足</option><option value="no">不满足</option>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="f-lease" className="text-xs">租期(年)</Label>
                  <Input id="f-lease" type="number" min={0} max={50} placeholder="未核实" value={feasLease} onChange={(e) => setFeasLease(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="f-fire" className="text-xs">消防</Label>
                  <Select id="f-fire" value={feasFire} onChange={(e) => setFeasFire(e.target.value)}>
                    <option value="unknown">未核实</option><option value="yes">合规</option><option value="no">不合规</option>
                  </Select>
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={() => void saveFeasibility()} disabled={busy === "feas"}>保存台账</Button>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* 对比矩阵 */}
      {compare && (
        <Card>
          <CardHeader>
            <CardTitle>多方案对比矩阵</CardTitle>
            <CardDescription>七项对比全部来自库内评分与指标快照；优势/风险由规则推导，非 AI 编造</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="min-w-[110px]">对比项</th>
                  {compare.map((c) => <th key={c.candidateId} className="min-w-[200px]">{c.name}</th>)}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="font-medium">综合评分</td>
                  {compare.map((c) => <td key={c.candidateId}><span className="text-lg font-bold text-primary-deep">{c.total ?? "未评分"}</span>{c.rank !== null && <Badge tone="blue" className="ml-1">#{c.rank}</Badge>}</td>)}
                </tr>
                <tr>
                  <td className="font-medium">周边设施(1km主体)</td>
                  {compare.map((c) => (
                    <td key={c.candidateId} className="text-xs">
                      {c.facilities1km ? Object.entries(c.facilities1km).map(([k, v]) => `${FACILITY_LABELS[k] ?? k} ${v.subjects}`).join(" · ") : "未取数"}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="font-medium">竞争设施</td>
                  {compare.map((c) => <td key={c.candidateId} className="text-xs">最近 {c.competition.nearestM ?? "—"}m · 500m内 {c.competition.within500} 站 · 1km内 {c.competition.within1000} 站</td>)}
                </tr>
                <tr>
                  <td className="font-medium">道路可达性</td>
                  {compare.map((c) => <td key={c.candidateId} className="text-xs">{c.accessibility}</td>)}
                </tr>
                <tr>
                  <td className="font-medium">数据完整程度</td>
                  {compare.map((c) => <td key={c.candidateId}><Badge tone={c.completeness >= 0.8 ? "teal" : c.completeness >= 0.5 ? "amber" : "red"}>{Math.round(c.completeness * 100)}%</Badge></td>)}
                </tr>
                <tr>
                  <td className="font-medium">选址优势</td>
                  {compare.map((c) => <td key={c.candidateId} className="text-xs text-accent">{c.advantages.length ? c.advantages.join("；") : "暂无高分维度"}</td>)}
                </tr>
                <tr>
                  <td className="font-medium">潜在风险</td>
                  {compare.map((c) => <td key={c.candidateId} className="text-xs text-danger">{c.risks.length ? c.risks.join("；") : "规则未命中风险项（不代表无风险）"}</td>)}
                </tr>
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* 业务推演 */}
      <Card>
        <CardHeader>
          <CardTitle><Sparkles size={14} className="mr-1 inline" />业务推演（模拟数据）</CardTitle>
          <CardDescription>三个示例场景使用构造输入演示引擎行为，全部强制标注模拟；评分逻辑与真实链路一致</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-1.5">
            <Select value={scenarioKey} onChange={(e) => setScenarioKey(e.target.value)} className="max-w-xs" aria-label="选择推演场景">
              <option value="commercial_center">商业中心充电站布局</option>
              <option value="residential_supplement">居住区充电设施补充</option>
              <option value="transit_hub">城市交通枢纽充电设施布局</option>
            </Select>
            <Button size="sm" onClick={() => void runScenario()} disabled={busy === "scenario"}><Play size={13} /> 运行推演</Button>
          </div>
          {scenario && (
            <div className="space-y-2">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs font-medium text-warning">{scenario.simulationNotice}</div>
              <p className="text-xs text-ink-muted">{scenario.scenario.description}</p>
              <div className="grid gap-2 md:grid-cols-2">
                {scenario.results.map((r) => (
                  <div key={r.name} className="rounded-lg border border-surface-border p-2.5">
                    <div className="flex items-center gap-2 text-[13px]">
                      <Badge tone="gray">模拟 #{r.rank}</Badge>
                      <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
                      <span className="text-lg font-bold text-primary-deep">{r.total}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {r.dimensions.map((d) => (
                        <span key={d.key} title={d.evaluable ? d.evidence : d.missingReason ?? ""} className={cn("rounded px-1.5 py-0.5 text-[10.5px]", d.evaluable ? "bg-primary-soft text-primary-deep" : "bg-amber-50 text-warning")}>
                          {d.label} {d.evaluable ? d.normalized : "缺失"}
                        </span>
                      ))}
                    </div>
                    <div className="mt-1 text-[11px] text-ink-muted">完整度 {Math.round(r.evaluableWeight * 100)}%</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {msg && (
        <div className={cn("rounded-lg p-2.5 text-xs", msg.tone === "ok" ? "bg-accent-soft text-accent" : msg.tone === "err" ? "bg-red-50 text-danger" : "bg-primary-soft text-primary-deep")} role="status">
          {msg.text}
        </div>
      )}
    </div>
  );
}