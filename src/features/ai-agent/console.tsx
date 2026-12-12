"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bot, Play, Settings2 } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { useModelStore } from "@/stores/model-store";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { Badge, Label, Switch } from "@/components/ui/primitives";
import { Loading } from "@/components/ui/states";

interface AgentResult {
  task: string;
  steps: Array<{ step: string; status: "done" | "skipped"; summary: string }>;
  analysis: Record<string, unknown>;
  aiInterpretation: string | null;
}

export function AgentConsole({ candidates }: { candidates: Array<{ id: string; name: string }> }) {
  const { configs, activeConfigId, loaded, load, setActive } = useModelStore();
  const [task, setTask] = useState<"site_review" | "supply_summary">("site_review");
  const [candidateId, setCandidateId] = useState(candidates[0]?.id ?? "");
  const [withAi, setWithAi] = useState(false);
  const [result, setResult] = useState<AgentResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);

  const enabledConfigs = configs.filter((c) => c.enabled);

  async function run() {
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      const r = await api.post<AgentResult>("/api/agent/run", {
        task,
        candidateId: task === "site_review" ? candidateId : undefined,
        withAiInterpretation: withAi,
        configId: withAi ? (activeConfigId ?? undefined) : undefined,
      });
      setResult(r);
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "任务执行失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 p-5 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>任务编排</CardTitle>
          <CardDescription>
            取数与计算为确定性执行；AI 解读仅在您配置模型并显式开启时调用，未配置绝不发起模型请求。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="agent-task">任务类型</Label>
            <Select id="agent-task" value={task} onChange={(e) => setTask(e.target.value as typeof task)}>
              <option value="site_review">候选评审（取数 → 评分 → 可选解读）</option>
              <option value="supply_summary">供给汇总（读取快照 → 可选解读）</option>
            </Select>
          </div>
          {task === "site_review" && (
            <div className="space-y-1">
              <Label htmlFor="agent-cand">候选点</Label>
              <Select id="agent-cand" value={candidateId} onChange={(e) => setCandidateId(e.target.value)}>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            </div>
          )}

          <div className="rounded-lg border border-surface-border p-3">
            <div className="flex items-center gap-2">
              <Switch id="ai-switch" checked={withAi} onCheckedChange={setWithAi} aria-label="启用 AI 解读" />
              <Label htmlFor="ai-switch">启用 AI 解读（使用您配置的模型）</Label>
            </div>
            {!loaded ? (
              <Loading label="读取模型配置" />
            ) : enabledConfigs.length === 0 ? (
              <div className="mt-2 text-xs text-ink-muted">
                尚未配置模型。
                <Link href="/settings" className="text-primary underline">前往设置添加模型配置</Link>
                ；未配置时开关不生效，不会发起任何模型调用。
              </div>
            ) : (
              <div className="mt-2 space-y-1">
                <Label htmlFor="agent-model">模型配置</Label>
                <Select id="agent-model" value={activeConfigId ?? ""} onChange={(e) => setActive(e.target.value || null)}>
                  {enabledConfigs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName}（{c.modelName} · 密钥 {c.apiKeyHint}）
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>

          <Button onClick={run} disabled={busy || (task === "site_review" && !candidateId) || (withAi && !activeConfigId)}>
            <Play size={14} /> 执行任务
          </Button>
          {err && <div className="rounded-lg bg-red-50 p-2 text-xs text-danger">{err}</div>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>执行结果</CardTitle>
          <CardDescription>步骤状态与数据结论分离展示，AI 解读单独标注</CardDescription>
        </CardHeader>
        <CardContent>
          {!result ? (
            <div className="flex flex-col items-center gap-2 py-10 text-sm text-ink-muted">
              <Bot size={28} className="text-surface-border" />
              执行任务后在此查看步骤与结论
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                {result.steps.map((s) => (
                  <div key={s.step} className="flex items-center gap-2 text-[13px]">
                    <Badge tone={s.status === "done" ? "teal" : "gray"}>{s.status === "done" ? "完成" : "跳过"}</Badge>
                    <span className="font-medium">{s.step}</span>
                    <span className="text-xs text-ink-muted">{s.summary}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-lg bg-surface-muted p-3">
                <div className="mb-1 text-xs font-semibold text-primary-deep">数据结论（确定性计算）</div>
                <pre className="max-h-52 overflow-auto whitespace-pre-wrap text-xs leading-relaxed">{JSON.stringify(result.analysis, null, 1)}</pre>
              </div>
              {result.aiInterpretation && (
                <div className="rounded-lg bg-accent-soft p-3">
                  <div className="mb-1 flex items-center gap-1 text-xs font-semibold text-accent">
                    <Settings2 size={12} /> AI 解读（用户配置模型生成，仅供参考）
                  </div>
                  <div className="whitespace-pre-wrap text-[13px] leading-relaxed">{result.aiInterpretation}</div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}