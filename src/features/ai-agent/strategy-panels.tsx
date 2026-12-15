"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, CircleDashed, GitBranch, Loader2, RefreshCw, ShieldAlert, Target, XCircle } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AdjustmentDto, StrategyDetailDto, StrategyEvidenceDto } from "@/services/strategy-read";

/**
 * 策略面板（参赛版阶段一）：
 * 只把数据库 / API 里真实存在的计划、假设、调整、质疑与决策翻译成可读卡片。
 * 不展示原始 JSON，不把 AI 建议显示成已执行动作。
 */

const PLAN_STATUS_LABEL: Record<string, string> = {
  pending: "待开始",
  running: "调查中",
  completed: "调查完成",
  blocked: "调查受阻",
  failed: "调查失败",
};

const GOAL_WORDS: Record<string, string> = {
  residential: "住宅",
  office: "办公",
  mall: "商业",
  mixed: "混合",
  transport: "交通枢纽",
  education: "教育",
  consumption: "消费",
};

function readableGoal(goal: string): string {
  return goal.replace(/\b(residential|office|mall|mixed|transport|education|consumption)\b/g, (word) => GOAL_WORDS[word] ?? word);
}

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

const AI_PURPOSE: Record<string, string> = {
  strategy: "策略建议",
  hypothesis: "假设建议",
  adjustment: "调整建议",
  challenge: "反向复核",
  model_tool_step: "工具选择",
};

const ADJ_STATUS: Record<string, { text: string; tone: "teal" | "red" | "amber" | "blue" | "gray" }> = {
  approved: { text: "服务端已批准", tone: "blue" },
  executed: { text: "已执行", tone: "teal" },
  rejected: { text: "服务端已拒绝", tone: "red" },
  failed: { text: "执行失败", tone: "amber" },
};

const RULE_LABEL: Record<string, string> = {
  strategy: "策略规则",
  spatial: "空间规则",
  evidence: "证据规则",
  requirement: "需求规则",
};

const PROFILE_LABEL: Record<string, string> = {
  strategy_investigation: "V2.9 策略调查",
  legacy_model_tools: "V2.6 模型工具（兼容）",
  deterministic_legacy: "历史确定性任务（兼容）",
};

const TABS = [
  { key: "plan", label: "调查计划" },
  { key: "adjustment", label: "策略调整" },
  { key: "hypothesis", label: "假设验证" },
  { key: "risk", label: "风险质疑" },
  { key: "decision", label: "最终决策" },
  { key: "ai", label: "AI 参与" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

interface SnapshotTask {
  strategyId?: string;
  title?: string;
  status?: string;
  priority?: number;
  proposedBy?: string;
}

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

function shortId(id: string | null): string {
  if (!id) return "—";
  return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}

function snapshotTasks(value: unknown): SnapshotTask[] {
  if (!Array.isArray(value)) return [];
  return value.filter((x): x is SnapshotTask => Boolean(x) && typeof x === "object");
}

function planDiff(before: unknown, after: unknown) {
  const b = new Map(snapshotTasks(before).map((t) => [t.strategyId ?? t.title ?? "", t]));
  const a = new Map(snapshotTasks(after).map((t) => [t.strategyId ?? t.title ?? "", t]));
  const added = [...a.entries()].filter(([k]) => !b.has(k)).map(([, t]) => t);
  const removed = [...b.entries()].filter(([k]) => !a.has(k)).map(([, t]) => t);
  const priorityChanged = [...a.entries()]
    .filter(([k, t]) => b.has(k) && b.get(k)!.priority !== undefined && t.priority !== undefined && b.get(k)!.priority !== t.priority)
    .map(([, t]) => t);
  const skipped = [...a.entries()]
    .filter(([k, t]) => t.status === "skipped" && b.get(k)?.status !== "skipped")
    .map(([, t]) => t);
  return { added, removed, priorityChanged, skipped };
}

function validationErrors(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const errors = (value as { errors?: unknown }).errors;
  return Array.isArray(errors) ? errors.filter((x): x is string => typeof x === "string") : [];
}

function validationDecision(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const decision = (value as { decision?: unknown }).decision;
  return typeof decision === "string" ? decision : null;
}

function executionText(a: AdjustmentDto): { text: string; tone: "teal" | "amber" | "red" | "gray" } {
  if (a.status === "rejected") return { text: "未执行：服务端拒绝，计划未改变", tone: "red" };
  const state = a.executionResult && typeof a.executionResult === "object" ? (a.executionResult as { state?: unknown }).state : null;
  if (state === "applied") return { text: "已写入计划：后续调查按新方向执行", tone: "teal" };
  if (state === "pending") return { text: "已批准：等待后续轮次执行", tone: "amber" };
  if (a.toolCallId) return { text: `工具已实际执行（记录 ${shortId(a.toolCallId)}）`, tone: "teal" };
  if (a.status === "executed") return { text: "已执行", tone: "teal" };
  return { text: "已批准；未记录进一步执行结果", tone: "gray" };
}

function evidenceLabel(map: Map<string, StrategyEvidenceDto>, id: string): string {
  const e = map.get(id);
  return e ? e.label : `证据记录 ${shortId(id)}`;
}

function renderUncertainty(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === "string");
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${k}：${typeof v === "string" ? v : JSON.stringify(v)}`);
  }
  return [String(value)];
}

const SUGGESTION_ACTION: Record<string, string> = {
  continue: "继续按现计划调查",
  stop: "建议停止调查",
  insert_task: "建议增加调查步骤",
  skip_task: "建议跳过步骤",
  adjust_priority: "建议调整优先级",
  replan: "建议重排计划",
};

function suggestionOf(value: unknown): { action: string; rationale: string | null } | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { action?: unknown; rationale?: unknown; reason?: unknown };
  if (typeof v.action !== "string") return null;
  const rationale = typeof v.rationale === "string" ? v.rationale : typeof v.reason === "string" ? v.reason : null;
  return { action: SUGGESTION_ACTION[v.action] ?? v.action, rationale };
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

  const evidenceById = useMemo(() => {
    const map = new Map<string, StrategyEvidenceDto>();
    for (const e of detail?.evidence ?? []) map.set(e.id, e);
    return map;
  }, [detail]);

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
  const linkedModelCallIds = new Set(adjustments.map((a) => a.modelCallId).filter((id): id is string => Boolean(id)));
  const unappliedSuggestions = modelCalls.filter((m) => m.purpose === "adjustment" && m.accepted && !linkedModelCallIds.has(m.id));
  const ruleVersions = plan.ruleVersions;

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Target className="h-4 w-4 text-primary" /> 策略决策轨迹
              <Badge tone={plan.status === "completed" ? "teal" : plan.status === "blocked" ? "amber" : plan.status === "failed" ? "red" : "blue"}>
                {PLAN_STATUS_LABEL[plan.status] ?? plan.status}
              </Badge>
              <span className="text-[11px] font-normal text-ink-muted">
                {progress.completed}/{progress.total} 任务 · {progress.percent}%
              </span>
            </CardTitle>
            <CardDescription className="mt-1">{readableGoal(plan.goal)}</CardDescription>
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
        <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px] text-ink-muted">
          <Badge tone="gray">{PROFILE_LABEL[ruleVersions?.profile ?? ""] ?? "历史任务（无规则版本记录）"}</Badge>
          {ruleVersions ? (
            ["strategy", "spatial", "evidence", "requirement"].map((key) => (
              <span key={key} className="rounded bg-surface-muted px-1.5 py-0.5 font-mono">
                {RULE_LABEL[key]} {ruleVersions[key as keyof typeof ruleVersions] as string}
              </span>
            ))
          ) : (
            <span>该计划创建于规则版本登记之前，未记录版本，不做推断。</span>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-2 text-[11px] text-ink-muted md:grid-cols-5">
          <div className="rounded-md bg-surface-muted px-2 py-1.5">已完成 <span className="font-semibold text-ink">{progress.completed}</span></div>
          <div className="rounded-md bg-surface-muted px-2 py-1.5">执行中 <span className="font-semibold text-primary">{progress.running}</span></div>
          <div className="rounded-md bg-surface-muted px-2 py-1.5">待处理 <span className="font-semibold text-ink">{progress.pending}</span></div>
          <div className="rounded-md bg-surface-muted px-2 py-1.5">跳过/受阻 <span className="font-semibold text-ink">{progress.skipped + progress.blocked}</span></div>
          <div className="rounded-md bg-surface-muted px-2 py-1.5">失败 <span className="font-semibold text-danger">{progress.failed}</span></div>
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
              {t.key === "hypothesis" ? ` (${hypotheses.length})` : t.key === "adjustment" ? ` (${strategyChanges.length})` : ""}
            </button>
          ))}
        </div>

        {tab === "plan" && (
          <div className="grid gap-3 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-ink">调查任务（由服务端生成并按依赖调度）</div>
              <ol className="space-y-1.5">
                {tasks.map((t) => (
                  <li key={t.id} className="rounded-md border border-border-soft px-2 py-1.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-ink-muted">{t.strategyId}</span>
                          <span className="truncate font-medium text-ink">{t.title}</span>
                          {t.proposedBy === "model" ? <Badge tone="blue">AI 建议</Badge> : <Badge tone="gray">规则</Badge>}
                          {t.hypothesisCode && <span className="text-[10px] text-primary">{t.hypothesisCode}</span>}
                        </div>
                        <div className="mt-0.5 text-[11px] text-ink-muted">{t.objective}</div>
                        {t.rationale && <div className="mt-0.5 text-[10px] text-ink-muted">提出依据：{t.rationale}</div>}
                        {(t.summary || t.error) && <div className="mt-0.5 text-[11px] text-ink-muted">{t.summary ?? t.error}</div>}
                        <div className="mt-0.5 flex flex-wrap items-center gap-1">
                          {t.requiredTools.map((tool) => (
                            <span key={tool} className="rounded bg-surface-muted px-1 font-mono text-[9px] text-ink-muted">{tool}</span>
                          ))}
                          {t.evidenceIds.length > 0 && <span className="text-[9px] text-emerald-700">证据 {t.evidenceIds.length} 条</span>}
                        </div>
                      </div>
                      <Badge tone={taskTone(t.status)} className="shrink-0 whitespace-nowrap">{TASK_STATUS[t.status] ?? t.status}</Badge>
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
                <div className="mt-0.5">预算 {String(plan.constraints.budgetWan ?? "未提供")} 万元 · 目标数量 {String(plan.constraints.targetCount ?? "未提供")}</div>
              </div>
              <div>
                <div className="font-medium text-ink">调查重点</div>
                <ul className="mt-0.5 list-disc pl-4">{plan.focus.map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
              <div>
                <div className="font-medium text-ink">停止条件</div>
                <ul className="mt-0.5 list-disc pl-4">{plan.stopConditions.map((s) => <li key={s}>{s}</li>)}</ul>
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
            </div>
          </div>
        )}

        {tab === "adjustment" && (
          <div className="space-y-2 text-xs">
            <div className="rounded-md border border-primary/20 bg-primary-soft/30 px-2.5 py-2 text-[11px] text-ink-muted">
              模型只提出建议；“服务端已批准 / 已拒绝 / 已写入计划”以 StrategyAdjustment 记录为准。提议不等于执行。
            </div>
            {strategyChanges.length === 0 ? (
              <div className="text-[11px] text-ink-muted">暂无策略调整：规则与 AI 都未改变当前调查计划。</div>
            ) : (
              strategyChanges.map((a) => {
                const diff = planDiff(a.beforePlan, a.afterPlan);
                const errors = validationErrors(a.validationResult);
                const decisionAction = validationDecision(a.validationResult);
                const exec = executionText(a);
                return (
                  <div key={a.id} className="rounded-md border border-border-soft p-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={a.source === "model" ? "blue" : "gray"}>{a.source === "model" ? "AI 建议" : a.source === "human" ? "人工" : "规则触发"}</Badge>
                      <Badge tone={ADJ_STATUS[a.status]?.tone ?? "gray"}>{ADJ_STATUS[a.status]?.text ?? a.status}</Badge>
                      <span className="font-mono text-[10px] text-primary">{a.trigger}</span>
                      <span className="text-[10px] text-ink-muted">第 {a.round} 轮 · {new Date(a.createdAt).toLocaleString("zh-CN")}</span>
                    </div>

                    <div className="mt-1.5 grid gap-2 md:grid-cols-2">
                      <div>
                        <div className="text-[10px] font-medium text-ink-muted">为什么调整</div>
                        <div className="text-[11px] text-ink">{a.reason}</div>
                      </div>
                      <div>
                        <div className="text-[10px] font-medium text-ink-muted">触发证据</div>
                        {a.triggerEvidenceIds.length === 0 ? (
                          <div className="text-[11px] text-ink-muted">未引用证据（规则触发或模型未给出证据）</div>
                        ) : (
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {a.triggerEvidenceIds.slice(0, 6).map((id) => (
                              <span key={id} className="rounded bg-emerald-50 px-1 py-0.5 text-[10px] text-emerald-700">{evidenceLabel(evidenceById, id)}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="mt-2">
                      <div className="text-[10px] font-medium text-ink-muted">调查方向变化</div>
                      {diff.added.length + diff.removed.length + diff.priorityChanged.length + diff.skipped.length === 0 ? (
                        <div className="text-[11px] text-ink-muted">计划结构未变化（仅记录建议或校验结果）。</div>
                      ) : (
                        <ul className="mt-0.5 space-y-0.5 text-[11px] text-ink">
                          {diff.added.map((t) => (
                            <li key={`add-${t.strategyId ?? t.title}`} className="flex items-start gap-1">
                              <ArrowRight className="mt-0.5 h-3 w-3 text-emerald-600" />
                              新增调查步骤：{t.strategyId ? `${t.strategyId} ` : ""}{t.title ?? "未命名"}
                            </li>
                          ))}
                          {diff.priorityChanged.map((t) => (
                            <li key={`pri-${t.strategyId ?? t.title}`} className="flex items-start gap-1">
                              <ArrowRight className="mt-0.5 h-3 w-3 text-primary" />
                              调整优先级：{t.strategyId ? `${t.strategyId} ` : ""}{t.title ?? "未命名"} → {t.priority}
                            </li>
                          ))}
                          {diff.skipped.map((t) => (
                            <li key={`skip-${t.strategyId ?? t.title}`} className="flex items-start gap-1">
                              <ArrowRight className="mt-0.5 h-3 w-3 text-amber-600" />
                              跳过步骤：{t.strategyId ? `${t.strategyId} ` : ""}{t.title ?? "未命名"}
                            </li>
                          ))}
                          {diff.removed.map((t) => (
                            <li key={`rm-${t.strategyId ?? t.title}`} className="flex items-start gap-1">
                              <ArrowRight className="mt-0.5 h-3 w-3 text-red-600" />
                              移除步骤：{t.strategyId ? `${t.strategyId} ` : ""}{t.title ?? "未命名"}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div className="mt-2 grid gap-2 md:grid-cols-2">
                      <div>
                        <div className="text-[10px] font-medium text-ink-muted">服务端校验</div>
                        {a.status === "rejected" ? (
                          <div className="flex items-start gap-1 text-[11px] text-red-700">
                            <XCircle className="mt-0.5 h-3 w-3 shrink-0" />
                            <span>{errors.slice(0, 3).join("；") || "未通过服务端校验"}</span>
                          </div>
                        ) : (
                          <div className="flex items-start gap-1 text-[11px] text-emerald-700">
                            <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" />
                            <span>已通过服务端校验{decisionAction ? `（动作 ${decisionAction}）` : ""}</span>
                          </div>
                        )}
                      </div>
                      <div>
                        <div className="text-[10px] font-medium text-ink-muted">实际执行结果</div>
                        <Badge tone={exec.tone}>{exec.text}</Badge>
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            {unappliedSuggestions.length > 0 && (
              <div className="space-y-2 border-t border-surface-border pt-2">
                <div className="text-[11px] font-medium text-ink">AI 建议（通过服务端校验，但未生成计划调整记录）</div>
                {unappliedSuggestions.map((m) => {
                  const suggestion = suggestionOf(m.parsedOutput);
                  return (
                    <div key={m.id} className="rounded-md border border-dashed border-primary/30 bg-primary-soft/20 p-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="blue">AI 建议</Badge>
                        <Badge tone="teal">通过校验，未执行</Badge>
                        <span className="text-[10px] text-ink-muted">第 {m.round} 轮 · {m.inputTokens + m.outputTokens} tokens</span>
                      </div>
                      <div className="mt-1 text-[11px] text-ink">模型建议：{suggestion?.action ?? "建议通过校验，未解析出具体动作"}</div>
                      {suggestion?.rationale && <div className="mt-0.5 text-[11px] text-ink-muted">理由：{suggestion.rationale}</div>}
                      <div className="mt-0.5 text-[10px] text-ink-muted">服务端未据此写入策略调整（例如建议继续或停止），因此不显示为已执行动作。</div>
                    </div>
                  );
                })}
              </div>
            )}

            {toolInvocations.length > 0 && (
              <div className="border-t border-surface-border pt-2">
                <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-ink">
                  工具调用建议（{toolInvocations.length}）
                  <span className="text-[10px] font-normal text-ink-muted">模型驱动旧任务（V2.6 兼容）；不等同于策略改变</span>
                </div>
                <div className="space-y-1">
                  {toolInvocations.slice(-6).map((a) => (
                    <div key={a.id} className="rounded bg-surface-muted/60 px-2 py-1 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge tone={a.status === "rejected" ? "red" : "blue"}>{a.status === "rejected" ? "服务端拒绝" : "已批准建议"}</Badge>
                        <span className="font-mono text-[10px] text-primary">{a.trigger}</span>
                        {a.toolCallId && <span className="text-[10px] text-ink-muted">工具记录 {shortId(a.toolCallId)}</span>}
                      </div>
                      <div className="mt-0.5 text-ink-muted">{a.reason}</div>
                    </div>
                  ))}
                  {toolInvocations.length > 6 && <div className="text-[10px] text-ink-muted">仅显示最近 6 条；完整记录保留在数据库。</div>}
                </div>
              </div>
            )}
          </div>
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
                  {h.unresolved.length > 0 && <div className="mt-1 text-[10px] text-amber-700">未解决：{h.unresolved.join("；")}</div>}
                </div>
              );
            })}
            {hypotheses.length === 0 && <div className="text-xs text-ink-muted">暂无假设。</div>}
          </div>
        )}

        {tab === "risk" && (
          <div className="space-y-2 text-xs">
            {decision?.challengeReview && (
              <div className="rounded-md border border-amber-200 bg-amber-50/60 px-2.5 py-2 text-[11px]">
                <div className="flex items-center gap-1 font-medium text-amber-800">
                  <ShieldAlert className="h-3.5 w-3.5" /> AI 反向质疑（{decision.challengeReview.items.length} 条，高风险 {decision.challengeReview.highSeverityCount}）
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
                  <div className="mt-1 text-[10px] text-red-700">被拒绝的质疑（伪造/不属于本任务证据）：{decision.challengeReview.rejected.length} 条</div>
                )}
              </div>
            )}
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
                  <div className="font-medium text-ink">反向问题（决策时保留）</div>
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
                  {decision.recommendedCandidateId && <span className="font-mono text-[10px] text-ink-muted">candidate {shortId(decision.recommendedCandidateId)}</span>}
                </div>
                <p className="text-[12px] leading-relaxed text-ink">{decision.rationale}</p>
                {decision.conditions.length > 0 && (
                  <div>
                    <div className="flex items-center gap-1 text-[11px] font-medium text-ink"><ArrowRight className="h-3 w-3" /> 前置条件</div>
                    <ul className="mt-0.5 list-disc pl-4 text-[11px] text-ink-muted">{decision.conditions.map((c) => <li key={c}>{c}</li>)}</ul>
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-1 text-[11px] font-medium text-ink"><GitBranch className="h-3 w-3" /> 后续行动</div>
                  <ul className="mt-0.5 list-disc pl-4 text-[11px] text-ink-muted">{decision.nextActions.map((a) => <li key={a}>{a}</li>)}</ul>
                </div>
                {renderUncertainty(decision.uncertainty).length > 0 && (
                  <div className="rounded-md border border-amber-200 bg-amber-50/60 px-2.5 py-2">
                    <div className="flex items-center gap-1 text-[11px] font-medium text-amber-800"><AlertTriangle className="h-3 w-3" /> 不确定性说明</div>
                    <ul className="mt-0.5 list-disc pl-4 text-[11px] text-amber-800">
                      {renderUncertainty(decision.uncertainty).map((u) => <li key={u}>{u}</li>)}
                    </ul>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-1 text-[10px] text-ink-muted">
                  <CheckCircle2 className="h-3 w-3 text-emerald-600" /> 关联证据 {decision.evidenceIds.length} 条（服务端校验归属）
                  {decision.evidenceIds.slice(0, 4).map((id) => (
                    <span key={id} className="rounded bg-emerald-50 px-1 text-emerald-700">{evidenceLabel(evidenceById, id)}</span>
                  ))}
                </div>
                {decision.modelNarrative && (
                  <div className="rounded-md bg-primary-soft/40 px-2.5 py-2 text-[11px] text-ink">
                    <div className="font-medium">模型研判摘要（仅解释，不新增数据）</div>
                    <div className="mt-0.5 whitespace-pre-wrap text-ink-muted">{decision.modelNarrative}</div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {tab === "ai" && (
          <div className="space-y-2 text-xs">
            <div className="rounded-md border border-primary/20 bg-primary-soft/30 px-2.5 py-2 text-[11px] text-ink-muted">
              模型只提出建议；工具、参数、预算、证据归属、假设状态与最终决策类型均由服务端校验。被拒绝的建议同样保留记录。
            </div>
            <div className="text-[11px] font-medium text-ink">AI 调用与审核（{modelCalls.length}）</div>
            {modelCalls.length === 0 ? (
              <div className="text-[11px] text-ink-muted">没有模型调用记录（未配置模型或未触发 AI 建议）。</div>
            ) : (
              <ul className="space-y-1.5">
                {modelCalls.map((m) => {
                  const errors = validationErrors(m.validationResult);
                  return (
                    <li key={m.id} className="rounded-md border border-border-soft px-2 py-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={m.accepted ? "teal" : m.status === "ok" ? "amber" : "red"}>
                          {m.accepted ? "建议通过校验" : m.status === "ok" ? "建议未通过校验" : m.status === "timeout" ? "超时" : "失败"}
                        </Badge>
                        <span className="font-medium text-ink">{AI_PURPOSE[m.purpose] ?? m.purpose}</span>
                        <span className="text-[10px] text-ink-muted">第 {m.round} 轮 · {m.inputTokens}+{m.outputTokens} tokens · {m.latencyMs}ms</span>
                      </div>
                      {m.errorMessage && <div className="mt-0.5 text-[11px] text-danger">{m.errorMessage}</div>}
                      {errors.length > 0 && <div className="mt-0.5 text-[11px] text-amber-700">服务端拒绝原因：{errors.slice(0, 4).join("；")}</div>}
                      {!m.accepted && errors.length === 0 && m.status === "ok" && (
                        <div className="mt-0.5 text-[10px] text-ink-muted">模型建议未改变计划（例如 continue 或与现有任务重复）。</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="rounded-md bg-surface-muted px-2 py-1.5 text-[10px] text-ink-muted">
              “通过校验”只表示建议合法；是否改变调查方向、是否实际执行，以“策略调整”页的 StrategyAdjustment 与工具调用记录为准。
              模型原始输出与校验细节保存在 StrategyModelCall，工作台只展示结论，不展示大段 JSON。
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
