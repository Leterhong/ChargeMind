"use client";

import { useState } from "react";
import { Play } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Badge, Label } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { cn } from "@/lib/utils";

interface Props {
  candidates: Array<{ id: string; name: string }>;
  competitors: Array<{ id: string; name: string }>;
  history: Array<{ id: string; candidateName: string; params: Record<string, unknown>; result: Record<string, unknown>; createdAt: string }>;
}

interface SimResult {
  id: string;
  candidateId: string;
  total: number;
  metrics: { within500: number; nearestM: number | null };
  weights: Record<string, number>;
  caliber: string;
}

export function SimulationPanel({ candidates, competitors, history }: Props) {
  const [candidateId, setCandidateId] = useState(candidates[0]?.id ?? "");
  const [excluded, setExcluded] = useState<string[]>([]);
  const [wComp, setWComp] = useState("0.6");
  const [wDist, setWDist] = useState("0.4");
  const [result, setResult] = useState<SimResult | null>(null);
  const [runs, setRuns] = useState(history);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<SimResult>("/api/simulation", {
        candidateId,
        excludeCompetitorIds: excluded,
        weights: { competition: Number(wComp), nearestDistance: Number(wDist) },
      });
      setResult(r);
      setRuns((h) => [
        {
          id: r.id,
          candidateName: candidates.find((c) => c.id === candidateId)?.name ?? candidateId,
          params: { excludeCompetitorIds: excluded, weights: r.weights },
          result: { total: r.total, metrics: r.metrics },
          createdAt: new Date().toISOString(),
        },
        ...h,
      ]);
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "模拟失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 p-5 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>反事实参数</CardTitle>
          <CardDescription>
            在真实竞品样本上假设移除部分站点 / 调整权重后重算；演示口径，未经业务验证。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="sim-cand">候选点</Label>
            <Select id="sim-cand" value={candidateId} onChange={(e) => setCandidateId(e.target.value)}>
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label>假设移除的竞品（可多选）</Label>
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-surface-border p-2">
              {competitors.map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={excluded.includes(p.id)}
                    onChange={(e) =>
                      setExcluded((x) => (e.target.checked ? [...x, p.id] : x.filter((i) => i !== p.id)))
                    }
                  />
                  {p.name}
                </label>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="w-comp">竞争权重</Label>
              <Input id="w-comp" type="number" step="0.1" min="0" max="1" value={wComp} onChange={(e) => setWComp(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="w-dist">距离权重</Label>
              <Input id="w-dist" type="number" step="0.1" min="0" max="1" value={wDist} onChange={(e) => setWDist(e.target.value)} />
            </div>
          </div>
          <Button onClick={run} disabled={busy || !candidateId}>
            <Play size={14} /> 运行模拟
          </Button>
          {err && <div className="rounded-lg bg-red-50 p-2 text-xs text-danger">{err}</div>}
          {result && (
            <div className="rounded-lg bg-primary-soft p-3 text-sm">
              <div className="font-semibold text-primary-deep">模拟结果：{result.total} 分</div>
              <div className="mt-1 text-xs text-ink-muted">
                500m 内竞品 {result.metrics.within500} 站 · 最近 {result.metrics.nearestM ?? "—"} m · 口径 {result.caliber}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>模拟历史（{runs.length}）</CardTitle>
          <CardDescription>参数与结果快照已落库，可复核</CardDescription>
        </CardHeader>
        <CardContent>
          {runs.length === 0 ? (
            <EmptyState title="暂无模拟记录" hint="设置参数后运行第一次模拟" />
          ) : (
            <div className="max-h-[480px] space-y-2 overflow-y-auto">
              {runs.map((s) => (
                <div key={s.id} className="rounded-lg border border-surface-border p-2.5 text-[13px]">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{s.candidateName}</span>
                    <Badge tone="blue" className="ml-auto">{String((s.result as { total?: number }).total ?? "—")} 分</Badge>
                  </div>
                  <div className={cn("mt-1 text-xs text-ink-muted")}>
                    移除 {Array.isArray((s.params as { excludeCompetitorIds?: string[] }).excludeCompetitorIds) ? (s.params as { excludeCompetitorIds: string[] }).excludeCompetitorIds.length : 0} 站 · 权重 {JSON.stringify((s.params as { weights?: unknown }).weights ?? {})}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}