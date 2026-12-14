"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, CircleDashed, GitBranch, Loader2, RefreshCw, ShieldAlert, Target } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { StrategyDetailDto } from "@/services/strategy-read";

const TASK_STATUS: Record<string, string> = {
  pending: "待执行",
  running: "执行中",
  completed: "已完成",
  failed: "失败",
  blocked: "受阻",
  skipped: "跳过",
};

const HYPOTHESIS_LABEL: Record<string, { text: string; tone: "teal" | "red" | "amber" | "gray" }> = {
  supported: { text: "成立", tone: "teal" },
  rejected: { text: "否定", tone: "red" },
  inconclusive: { text: "证据不足", tone: "amber" },
  pending: { text: "待验证", tone: "gray" },
};

const DECISION_LABEL: Record<string, string> = {
  recommended: "推荐（值得进一步考察）",
  conditional: "有条件推荐",
  further_investigation: "需补充调查",
  not_recommended: "不推荐",
  insufficient_data: "数据不足，无法判断",
};

const TABS = [
  { key: "plan", label: "策略面板" },
  { key: "ai", label: "AI 协作" },
  { key: "trace", label: "调查过程" },
  { key: "hypothesis", label: "假设验证" },
  { key: "risk", label: "风险研判" },
  { key: "decision", label: "最终决策" },
] as const;

const AI_PURPOSE: Record<string, string> = {
  strategy: "策略建议",
  hypothesis: "假设建议",
  adjustment: "调整建议",
  challenge: "反向复核",
  model_tool_step: "工具选择",
};

const ADJ_STATUS: Record<string, { text: string; tone: "teal" | "red" | "amber" | "blue" | "gray" }> = {
  approved: { text: "已批准", tone: "blue" },
  executed: { text: "已执行", tone: "teal" },
  rejected: { text: "已拒绝", tone: "red" },
  failed: { text: "执行失败", tone: "amber" },
};

type TabKey = (typeof TABS)[number]["key"];

function taskTone(status: string): "teal" | "red" | "amber" | "gray" | "blue" {
  if (status === "completed") return "teal";
  if (status === "failed") return "red";
  if (status === "running") return "blue";
  if (status === "blocked" || status === "skipped") return "amber";
  return "gray";
}

function severityTone(sev: string): "red" | "amber" | "gray" {
  if (sev === "high") return "red";
  if (sev === "medium") return "amber";
  return "gray";
}

export function StrategyPanels({ taskId, taskStatus }: { taskId: string; taskStatus: string }) {
  const [detail, setDetail] = useState<StrategyDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState<TabKey>("plan");
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get<StrategyDetailDto>(`/api/agent/tasks/${taskId}/strategy`);
      setDetail(data);
      setMissing(false);
      setError(null);
    } catch (e) {
      if (e instanceof ApiClientError && e.code === "NOT_FOUND") {
        setDetail(null);
        setMissing(true);
        setError(null);
      } else {
        setError(e instanceof Error ? e.message : "策略信息读取失败");
      }
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!["queued", "running"].includes(taskStatus)) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load, taskStatus]);

  const rerun = async () => {
    setRetrying(true);
    try {
      await api.post(`/api/agent/tasks/${taskId}/strategy`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "重新执行失败");
    } finally {
      setRetrying(false);
    }
  };

  if (missing) {
    return (
      <Card className="border-dashed">
        <CardContent className="flex items-center gap-2 py-4 text-xs text-ink-muted">
          <CircleDashed className="h-4 w-4" />
          策略计划尚未生成：任务开始执行后，服务端会创建策略任务与待验证假设。
        </CardContent>
      </Card>
    );
  }

  if (!detail) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-4 text-xs text-ink-muted">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <AlertTriangle className="h-4 w-4 text-amber-500" />}
          {error ?? "正在读取策略信息…"}
        </CardContent>
      </Card>
    );
  }

  const { plan, progress, tasks, hypotheses, adjustments, modelCalls, decision } = detail;
  const risk = decision?.riskAssessment ?? null;
  const strategyChanges = adjustments.filter((a) => a.eventType !== "tool_invocation");
  const toolInvocations = adjustments.filter((a) => a.eventType === "tool_invocation");
  const toolInvocationRounds = [...new Set(toolInvocations.map((a) => a.round))].sort((a, b) => a - b);

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Target className="h-4 w-4 text-primary" /> AI 策略决策轨迹
              <Badge tone={plan.status === "completed" ? "teal" : plan.status === "blocked" ? "amber" : plan.status === "failed" ? "red" : "blue"}>
                {plan.status}
              </Badge>
              <span className="text-[11px] font-normal text-ink-muted">
                {progress.completed}/{progress.total} 任务 · {progress.percent}%
              </span>
            </CardTitle>
            <CardDescription className="mt-1">{plan.goal}</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {["failed", "cancelled"].includes(taskStatus) && (
              <Button size="sm" variant="outline" onClick={() => void rerun()} disabled={retrying}>
                {retrying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} 重新生成策略
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-2 text-[11px] text-ink-muted md:grid-cols-5">
          <div className="rounded-md bg-surface-muted px-2 py-1.5">
            已完成 <span className="font-semibold text-ink">{progress.completed}</span>
          </div>
          <div className="rounded-md bg-surface-muted px-2 py-1.5">
            执行中 <span className="font-semibold text-primary">{progress.running}</span>
          </div>
          <div className="rounded-md bg-surface-muted px-2 py-1.5">
            待处理 <span className="font-semibold text-ink">{progress.pending}</span>
          </div>
          <div className="rounded-md bg-surface-muted px-2 py-1.5">
            跳过/受阻 <span className="font-semibold text-ink">{progress.skipped + progress.blocked}</span>
          </div>
          <div className="rounded-md bg-surface-muted px-2 py-1.5">
            失败 <span className="font-semibold text-danger">{progress.failed}</span>
          </div>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div className="h-full bg-primary transition-all" style={{ width: `${progress.percent}%` }} />
        </div>

        <div className="flex flex-wrap gap-1 border-b border-surface-border pb-2">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                "rounded-md px-2.5 py-1 text-[12px] transition-colors",
                tab === t.key ? "bg-primary-soft font-medium text-primary-deep" : "text-ink-muted hover:bg-surface-muted",
              )}
            >
              {t.label}
              {t.key === "hypothesis" ? ` (${hypotheses.length})` : t.key === "risk" ? ` (${risk?.candidates.length ?? 0})` : ""}
            </button>
          ))}
        </div>

        {tab === "plan" && (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-ink">调查任务</div>
              <ol className="space-y-1.5">
                {tasks.map((t) => (
                  <li key={t.id} className="rounded-md border border-border-soft px-2 py-1.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] text-ink-muted">{t.strategyId}</span>
                          <span className="truncate font-medium text-ink">{t.title}</span>
                          {t.proposedBy === "model" && <Badge tone="blue">AI 建议</Badge>}
                          {t.hypothesisCode && <span className="text-[10px] text-primary">{t.hypothesisCode}</span>}
                        </div>
                        <div className="mt-0.5 text-[11px] text-ink-muted">{t.objective}</div>
                        {t.rationale && <div className="mt-0.5 text-[10px] text-ink-muted">提出依据：{t.rationale}</div>}
                        {(t.summary || t.error) && <div className="mt-0.5 text-[11px] text-ink-muted">{t.summary ?? t.error}</div>}
                        {t.requiredTools.length > 0 && (
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {t.requiredTools.map((tool) => (
                              <span key={tool} className="rounded bg-surface-muted px-1 font-mono text-[9px] text-ink-muted">{tool}</span>
                            ))}
                          </div>
                        )}
                      </div>
                      <Badge tone={taskTone(t.status)}>{TASK_STATUS[t.status] ?? t.status}</Badge>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <div className="space-y-2 text-[11px] text-ink-muted">
              <div>
                <div className="font-medium text-ink">调查范围</div>
                <div className="mt-0.5">
                  {String(plan.scope.cityName ?? "")} · 半径 {String(plan.scope.radiusM ?? "-")}m · 格网 {String(plan.scope.gridM ?? "-")}m
                  {Array.isArray(plan.scope.districts) && plan.scope.districts.length > 0 ? ` · 区县 ${(plan.scope.districts as string[]).join("、")}` : ""}
                </div>
              </div>
              <div>
                <div className="font-medium text-ink">核心约束</div>
                <div className="mt-0.5">
                  预算 {String(plan.constraints.budgetWan ?? "未提供")} 万元 · 目标数量 {String(plan.constraints.targetCount ?? "未提供")}
                </div>
              </div>
              <div>
                <div className="font-medium text-ink">调查重点</div>
                <ul className="mt-0.5 list-disc pl-4">
                  {plan.focus.map((f) => <li key={f}>{f}</li>)}
                </ul>
              </div>
              <div>
                <div className="font-medium text-ink">停止条件</div>
                <ul className="mt-0.5 list-disc pl-4">
                  {plan.stopConditions.map((s) => <li key={s}>{s}</li>)}
                </ul>
              </div>
              <div>
                <div className="font-medium text-ink">预算使用</div>
                <div className="mt-0.5">轮次 {plan.round}/{plan.maxRounds} · 工具上限 {plan.maxToolCalls} 次 · 时长上限 {Math.round(plan.timeBudgetMs / 1000)}s</div>
                <div className="mt-0.5">
                  AI 调用 {plan.modelCalls.total} 次（策略 {plan.modelCalls.strategy}/{plan.modelBudgets.strategy} · 假设 {plan.modelCalls.hypothesis}/{plan.modelBudgets.hypothesis} · 调整 {plan.modelCalls.adjustment}/{plan.modelBudgets.adjustment} · 复核 {plan.modelCalls.challenge}/{plan.modelBudgets.challenge}）
                  · Token {plan.modelTokens.input}/{plan.modelTokens.output}
                </div>
              </div>
              {plan.blockedReason && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-800">终止原因：{plan.blockedReason}</div>
              )}
              {strategyChanges.length > 0 && (
                <div>
                  <div className="font-medium text-ink">策略调整（{strategyChanges.length}）</div>
                  <ul className="mt-0.5 space-y-1">
                    {strategyChanges.map((a) => (
                      <li key={a.id} className="rounded border border-border-soft px-2 py-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="font-mono text-[10px] text-primary">{a.trigger}</span>
                          <span>· 第 {a.round} 轮</span>
                          <Badge tone={a.source === "model" ? "blue" : "gray"}>{a.source === "model" ? "AI 建议" : a.source === "human" ? "人工" : "规则"}</Badge>
                          <Badge tone={ADJ_STATUS[a.status]?.tone ?? "gray"}>{ADJ_STATUS[a.status]?.text ?? a.status}</Badge>
                        </div>
                        <div>{a.reason}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "ai" && (
          <div className="space-y-3 text-xs">
            <div className="rounded-md border border-primary/20 bg-primary-soft/30 px-2.5 py-2 text-[11px] text-ink-muted">
              模型只提出建议；工具、参数、预算、证据归属、假设状态与最终决策类型均由服务端校验。
              {plan.driver === "model_tools" ? " 本任务由模型 Tool Calling 驱动；工具选择记录为“工具调用建议”，只有真正改变计划时才计为“策略调整”。" : " 本任务由确定性策略驱动，AI 建议仅在被采纳时进入计划。"}
            </div>

            <div>
              <div className="mb-1 font-medium text-ink">AI 建议与审核（{modelCalls.length}）</div>
              {modelCalls.length === 0 ? (
                <div className="text-[11px] text-ink-muted">没有模型调用记录（未配置模型或未触发 AI 建议）。</div>
              ) : (
                <ul className="space-y-1.5">
                  {modelCalls.map((m) => {
                    const errors = (m.validationResult as { errors?: string[] } | null)?.errors ?? [];
                    return (
                      <li key={m.id} className="rounded-md border border-border-soft px-2 py-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={m.accepted ? "teal" : m.status === "ok" ? "amber" : "red"}>
                            {m.accepted ? "已采纳" : m.status === "ok" ? "未采纳" : m.status === "timeout" ? "超时" : "失败"}
                          </Badge>
                          <span className="font-medium text-ink">{AI_PURPOSE[m.purpose] ?? m.purpose}</span>
                          <span className="text-[10px] text-ink-muted">第 {m.round} 轮 · {m.inputTokens}+{m.outputTokens} tokens · {m.latencyMs}ms</span>
                        </div>
                        {m.errorMessage && <div className="mt-0.5 text-[11px] text-danger">{m.errorMessage}</div>}
                        {errors.length > 0 && <div className="mt-0.5 text-[11px] text-amber-700">校验拒绝：{errors.slice(0, 4).join("；")}</div>}
                        {m.rawOutput && (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-[10px] text-ink-muted">查看模型原始输出</summary>
                            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface-muted p-1.5 text-[10px] text-ink-muted">{m.rawOutput}</pre>
                          </details>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div>
              <div className="mb-1 font-medium text-ink">策略调整记录（{strategyChanges.length}）</div>
              {strategyChanges.length === 0 ? (
                <div className="text-[11px] text-ink-muted">暂无策略调整；规则与 AI 都未改变当前计划。</div>
              ) : (
                <ul className="space-y-1.5">
                  {strategyChanges.map((a) => {
                    const v = a.validationResult as { errors?: string[]; decision?: string } | null;
                    return (
                      <li key={a.id} className="rounded-md border border-border-soft px-2 py-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={a.source === "model" ? "blue" : "gray"}>{a.source === "model" ? "AI 建议" : a.source === "human" ? "人工" : "规则"}</Badge>
                          <Badge tone={ADJ_STATUS[a.status]?.tone ?? "gray"}>{ADJ_STATUS[a.status]?.text ?? a.status}</Badge>
                          <span className="font-mono text-[10px] text-primary">{a.trigger}</span>
                          <span className="text-[10px] text-ink-muted">第 {a.round} 轮 · {new Date(a.createdAt).toLocaleTimeString("zh-CN")}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-ink">{a.reason}</div>
                        {v?.decision && <div className="mt-0.5 text-[10px] text-ink-muted">建议动作：{v.decision}</div>}
                        {v?.errors && v.errors.length > 0 && <div className="mt-0.5 text-[11px] text-danger">服务端拒绝：{v.errors.slice(0, 3).join("；")}</div>}
                        {a.triggerEvidenceIds.length > 0 && (
                          <div className="mt-0.5 flex flex-wrap gap-1 text-[10px] text-ink-muted">
                            触发证据：
                            {a.triggerEvidenceIds.slice(0, 4).map((id) => <span key={id} className="rounded bg-surface-muted px-1 font-mono">{id.slice(0, 8)}…</span>)}
                          </div>
                        )}
                        <details className="mt-1">
                          <summary className="cursor-pointer text-[10px] text-ink-muted">调整前后与执行结果</summary>
                          <pre className="mt-1 max-h-52 overflow-auto whitespace-pre-wrap rounded bg-surface-muted p-1.5 text-[10px] text-ink-muted">
{JSON.stringify({ before: a.beforePlan, after: a.afterPlan, validation: a.validationResult, execution: a.executionResult }, null, 2)}
                          </pre>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div>
              <div className="mb-1 flex flex-wrap items-center gap-1.5 font-medium text-ink">
                工具调用建议（{toolInvocations.length}）
                <span className="text-[10px] font-normal text-ink-muted">按调查轮次折叠；不等同于策略改变</span>
              </div>
              {toolInvocations.length === 0 ? (
                <div className="text-[11px] text-ink-muted">没有模型工具调用建议；规则任务不在此列。</div>
              ) : (
                <div className="space-y-1">
                  {toolInvocationRounds.map((round) => {
                    const rows = toolInvocations.filter((a) => a.round === round);
                    return (
                      <details key={round} className="rounded-md border border-border-soft px-2 py-1.5">
                        <summary className="cursor-pointer text-[11px] text-ink">
                          第 {round} 轮 · {rows.length} 次工具调用建议
                          <span className="ml-1 text-[10px] text-ink-muted">（批准 {rows.filter((a) => a.status !== "rejected").length} / 拒绝 {rows.filter((a) => a.status === "rejected").length}）</span>
                        </summary>
                        <ul className="mt-1 space-y-1">
                          {rows.map((a) => {
                            const v = a.validationResult as { errors?: string[]; tool?: string } | null;
                            return (
                              <li key={a.id} className="rounded bg-surface-muted/60 px-2 py-1">
                                <div className="flex flex-wrap items-center gap-1">
                                  <Badge tone={a.status === "rejected" ? "red" : "blue"}>{a.status === "rejected" ? "服务端拒绝" : "已批准工具建议"}</Badge>
                                  <span className="font-mono text-[10px] text-primary">{a.trigger}</span>
                                  {a.toolCallId && <span className="text-[10px] text-ink-muted">工具记录 {a.toolCallId.slice(0, 8)}…</span>}
                                </div>
                                <div className="mt-0.5 text-[11px] text-ink">{a.reason}</div>
                                {v?.errors && v.errors.length > 0 && <div className="mt-0.5 text-[10px] text-danger">{v.errors.slice(0, 2).join("；")}</div>}
                                <details className="mt-0.5">
                                  <summary className="cursor-pointer text-[10px] text-ink-muted">查看参数校验与执行结果</summary>
                                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface p-1.5 text-[10px] text-ink-muted">
{JSON.stringify({ validation: a.validationResult, execution: a.executionResult }, null, 2)}
                                  </pre>
                                </details>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "trace" && (
          <ol className="max-h-[420px] space-y-2 overflow-auto pr-1">
            {detail.trace.map((ev, i) => (
              <li key={`${ev.at}-${i}`} className="flex gap-2 text-xs">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/60" />
                <div className="min-w-0 flex-1 border-b border-surface-border pb-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] text-ink-muted">{new Date(ev.at).toLocaleTimeString("zh-CN")}</span>
                    <span className="font-medium text-ink">{ev.title}</span>
                    {ev.status && <Badge tone={taskTone(ev.status)}>{ev.status}</Badge>}
                  </div>
                  <div className="mt-0.5 line-clamp-3 text-[11px] text-ink-muted">{ev.detail}</div>
                </div>
              </li>
            ))}
            {detail.trace.length === 0 && <li className="text-xs text-ink-muted">暂无轨迹。</li>}
          </ol>
        )}

        {tab === "hypothesis" && (
          <div className="space-y-2">
            {hypotheses.map((h) => {
              const label = HYPOTHESIS_LABEL[h.status] ?? HYPOTHESIS_LABEL.pending!;
              return (
                <div key={h.id} className="rounded-md border border-border-soft px-2.5 py-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] text-primary">{h.code}</span>
                      {h.source === "model" && <Badge tone="blue">AI 提出</Badge>}
                      <span className="font-medium text-ink">{h.statement}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Badge tone={label.tone}>{label.text}</Badge>
                      <span className="text-[10px] text-ink-muted">可信度 {h.confidence}</span>
                    </div>
                  </div>
                  <div className="mt-1 text-[11px] text-ink-muted">{h.conclusion ?? "尚未验证。"}</div>
                  {h.rationale && <div className="mt-0.5 text-[10px] text-ink-muted">提出理由：{h.rationale}</div>}
                  <div className="mt-1 flex flex-wrap gap-2 text-[10px] text-ink-muted">
                    <span>验证条件：{h.verificationCriteria.join("；")}</span>
                    <span>支持证据 {h.supportingEvidenceIds.length} / 反对证据 {h.opposingEvidenceIds.length}</span>
                    {h.toolsExecuted.length > 0 && <span>已执行：{h.toolsExecuted.join("、")}</span>}
                  </div>
                  {h.unresolved.length > 0 && (
                    <div className="mt-1 text-[10px] text-amber-700">未解决：{h.unresolved.join("；")}</div>
                  )}
                </div>
              );
            })}
            {hypotheses.length === 0 && <div className="text-xs text-ink-muted">暂无假设。</div>}
          </div>
        )}

        {tab === "risk" && (
          <div className="space-y-2 text-xs">
            {!risk ? (
              <div className="text-ink-muted">风险研判尚未生成（策略任务完成后产生）。</div>
            ) : (
              <>
                <div className="rounded-md border border-border-soft px-2.5 py-2">
                  <div className="flex items-center gap-1.5 font-medium text-ink">
                    <ShieldAlert className="h-3.5 w-3.5 text-amber-600" /> 整体风险
                  </div>
                  <ul className="mt-1 space-y-0.5 text-[11px] text-ink-muted">
                    {risk.overallRisks.map((r) => (
                      <li key={r.code} className="flex items-start gap-1.5">
                        <Badge tone={severityTone(r.severity)}>{r.severity}</Badge>
                        <span>{r.label}：{r.detail}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-1 text-[10px] text-ink-muted">数据缺口：{risk.dataGaps.join("；") || "未记录"}</div>
                </div>
                {risk.candidates.map((c) => (
                  <div key={c.candidateId} className="rounded-md border border-border-soft px-2.5 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-medium text-ink">#{c.rank} {c.name}</span>
                      <span className="text-[10px] text-ink-muted">高风险 {c.risks.filter((r) => r.severity === "high").length} 项</span>
                    </div>
                    <div className="mt-1 grid gap-1 md:grid-cols-2">
                      <div>
                        <div className="text-[11px] font-medium text-ink">主要优势</div>
                        <div className="text-[11px] text-ink-muted">{c.strengths.join("；") || "无高置信优势"}</div>
                      </div>
                      <div>
                        <div className="text-[11px] font-medium text-ink">主要劣势</div>
                        <div className="text-[11px] text-ink-muted">{c.weaknesses.join("；") || "—"}</div>
                      </div>
                    </div>
                    <ul className="mt-1 space-y-0.5">
                      {c.risks.map((r) => (
                        <li key={r.code + r.label} className="flex items-start gap-1.5 text-[11px] text-ink-muted">
                          <Badge tone={severityTone(r.severity)}>{r.severity}</Badge>
                          <span>{r.label}：{r.detail}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="mt-1 text-[10px] text-amber-700">未验证：{c.unverified.join("；")}</div>
                  </div>
                ))}
                <div className="rounded-md bg-surface-muted px-2.5 py-2">
                  <div className="font-medium text-ink">反向质疑</div>
                  <ul className="mt-0.5 list-disc pl-4 text-[11px] text-ink-muted">
                    {risk.counterQuestions.map((q) => <li key={q}>{q}</li>)}
                  </ul>
                </div>
              </>
            )}
          </div>
        )}

        {tab === "decision" && (
          <div className="space-y-2 text-xs">
            {!decision ? (
              <div className="text-ink-muted">决策尚未生成。</div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={decision.decisionType === "insufficient_data" ? "amber" : decision.decisionType === "not_recommended" ? "red" : decision.decisionType === "recommended" ? "teal" : "blue"}>
                    {DECISION_LABEL[decision.decisionType] ?? decision.decisionType}
                  </Badge>
                  <span className="text-[10px] text-ink-muted">置信度 {decision.confidence ?? "-"}</span>
                  {decision.recommendedCandidateId && <span className="font-mono text-[10px] text-ink-muted">candidate {decision.recommendedCandidateId.slice(0, 8)}…</span>}
                </div>
                <p className="text-[12px] leading-relaxed text-ink">{decision.rationale}</p>
                {decision.conditions.length > 0 && (
                  <div>
                    <div className="flex items-center gap-1 text-[11px] font-medium text-ink"><ArrowRight className="h-3 w-3" /> 前置条件</div>
                    <ul className="mt-0.5 list-disc pl-4 text-[11px] text-ink-muted">
                      {decision.conditions.map((c) => <li key={c}>{c}</li>)}
                    </ul>
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-1 text-[11px] font-medium text-ink"><GitBranch className="h-3 w-3" /> 后续行动</div>
                  <ul className="mt-0.5 list-disc pl-4 text-[11px] text-ink-muted">
                    {decision.nextActions.map((a) => <li key={a}>{a}</li>)}
                  </ul>
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[10px] text-ink-muted">
                  <CheckCircle2 className="h-3 w-3 text-emerald-600" /> 关联证据 {decision.evidenceIds.length} 条（服务端校验归属）
                  {decision.evidenceIds.slice(0, 3).map((id) => (
                    <span key={id} className="rounded bg-surface-muted px-1 font-mono">{id.slice(0, 8)}…</span>
                  ))}
                </div>
                {decision.modelNarrative && (
                  <div className="rounded-md bg-primary-soft/40 px-2.5 py-2 text-[11px] text-ink">
                    <div className="font-medium">模型研判摘要（仅解释，不新增数据）</div>
                    <div className="mt-0.5 whitespace-pre-wrap text-ink-muted">{decision.modelNarrative}</div>
                  </div>
                )}
                {decision.challengeReview && (
                  <div className="rounded-md border border-amber-200 bg-amber-50/60 px-2.5 py-2 text-[11px]">
                    <div className="flex items-center gap-1 font-medium text-amber-800">
                      <ShieldAlert className="h-3.5 w-3.5" /> AI 反向复核（{decision.challengeReview.items.length} 条，高风险 {decision.challengeReview.highSeverityCount}）
                    </div>
                    <div className="mt-0.5 text-amber-800">{decision.challengeReview.summary}</div>
                    <ul className="mt-1 space-y-1">
                      {decision.challengeReview.items.map((c, i) => (
                        <li key={`${c.challenge}-${i}`} className="rounded border border-amber-200/70 bg-white/70 px-1.5 py-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge tone={severityTone(c.severity)}>{c.severity}</Badge>
                            <span className="text-ink">{c.challenge}</span>
                          </div>
                          <div className="mt-0.5 text-[10px] text-amber-800">建议：{c.suggestedAction}</div>
                          <div className="mt-0.5 flex flex-wrap gap-1 text-[10px] text-ink-muted">
                            {c.relatedHypothesisCodes.map((code) => <span key={code} className="rounded bg-surface-muted px-1">{code}</span>)}
                            证据 {c.validSupportingEvidenceIds.length + c.validOpposingEvidenceIds.length} 条
                            {c.missingEvidence.length > 0 && <span>缺失：{c.missingEvidence.join("；")}</span>}
                          </div>
                        </li>
                      ))}
                    </ul>
                    {decision.challengeReview.rejected.length > 0 && (
                      <div className="mt-1 text-[10px] text-red-700">被拒绝的挑战（伪造/不属于本任务证据）：{decision.challengeReview.rejected.length} 条</div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
