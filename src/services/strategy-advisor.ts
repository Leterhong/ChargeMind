import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { chatWithTools, type LlmMessage } from "@/lib/ai-agent/llm";
import { TOOL_DEFS, listToolCatalog, type ToolName } from "@/lib/ai-agent/tools";
import { validateEvidenceIds } from "@/services/strategy-evidence";
import type { AgentRequirement, DataQualityAssessment } from "@/lib/ai-agent/types";
import { advisorJsonFailure, extractJsonObject } from "@/lib/ai-agent/strategy-output";

/**
 * V2.9 Phase 2：AI 策略顾问（受约束）。
 *
 * 职责边界：
 * - 模型只产出**建议**（策略/假设/调整/反向复核），全部经过 Zod + 语义校验；
 * - 只有本服务（服务端）会写数据库；模型永远拿不到数据库、SQL、Shell 或未注册工具；
 * - 每次调用记录在 StrategyModelCall：原始输出、解析结果、校验结果、是否采纳、token、耗时；
 * - 分项预算（策略/假设/调整/复核）与 Token 预算由服务端检查，模型无法绕过。
 */

const TOOL_NAMES = Object.keys(TOOL_DEFS) as [ToolName, ...ToolName[]];
const toolNameSchema = z.enum(TOOL_NAMES);

export const HYPOTHESIS_PROPOSAL = z.object({
  statement: z.string().min(5).max(300),
  rationale: z.string().min(5).max(500),
  requiredEvidence: z.array(z.string().min(1).max(120)).min(1).max(6),
  validationCriteria: z.array(z.string().min(1).max(160)).min(1).max(6),
  relatedHypothesisCodes: z.array(z.string().min(1).max(8)).max(4).default([]),
  priority: z.number().int().min(1).max(100).default(50),
  uncertainty: z.string().max(300).default(""),
});

export type HypothesisProposal = z.infer<typeof HYPOTHESIS_PROPOSAL>;

const newTaskSchema = z.object({
  title: z.string().min(2).max(80),
  objective: z.string().min(5).max(300),
  requiredTools: z.array(toolNameSchema).min(1).max(3),
  dependencies: z.array(z.string().min(1).max(12)).max(5).default([]),
  priority: z.number().int().min(1).max(100).default(60),
  successCriteria: z.array(z.string().min(1).max(160)).min(1).max(5),
  stopConditions: z.array(z.string().min(1).max(160)).max(4).default([]),
  expectedEvidence: z.array(z.string().min(1).max(160)).max(4).default([]),
});

export const STRATEGY_PROPOSAL = z.object({
  goal: z.string().min(5).max(240),
  focus: z.array(z.string().min(1).max(120)).min(1).max(8),
  hypotheses: z.array(HYPOTHESIS_PROPOSAL).max(4).default([]),
  tasks: z.array(newTaskSchema).max(5).default([]),
  priorities: z.array(z.object({ strategyId: z.string().min(1).max(12), priority: z.number().int().min(1).max(100) })).max(10).default([]),
  stopConditions: z.array(z.string().min(1).max(160)).max(8).default([]),
  uncertainties: z.array(z.string().min(1).max(200)).max(8).default([]),
});

export type StrategyProposal = z.infer<typeof STRATEGY_PROPOSAL>;

export const ADJUSTMENT_PROPOSAL = z.object({
  decision: z.enum(["continue", "prioritize_hypothesis", "insert_task", "reprioritize", "skip_task", "request_data", "terminate"]),
  reason: z.string().min(5).max(600),
  triggerEvidenceIds: z.array(z.string().min(4).max(64)).max(8).default([]),
  hypothesisCode: z.string().min(1).max(8).optional(),
  targetStrategyId: z.string().min(1).max(12).optional(),
  priority: z.number().int().min(1).max(100).optional(),
  newTask: newTaskSchema.optional(),
  missingData: z.array(z.string().min(1).max(160)).max(6).default([]),
  uncertainties: z.array(z.string().min(1).max(200)).max(6).default([]),
});

export type AdjustmentProposal = z.infer<typeof ADJUSTMENT_PROPOSAL>;

export const CHALLENGE_PROPOSAL = z.object({
  summary: z.string().min(5).max(800),
  challenges: z
    .array(
      z.object({
        challenge: z.string().min(5).max(400),
        relatedHypothesisCodes: z.array(z.string().min(1).max(8)).max(5).default([]),
        supportingEvidenceIds: z.array(z.string().min(4).max(64)).max(6).default([]),
        opposingEvidenceIds: z.array(z.string().min(4).max(64)).max(6).default([]),
        missingEvidence: z.array(z.string().min(1).max(160)).max(6).default([]),
        severity: z.enum(["high", "medium", "low"]),
        suggestedAction: z.string().min(2).max(240),
      }),
    )
    .min(1)
    .max(6),
});

export type ChallengeProposal = z.infer<typeof CHALLENGE_PROPOSAL>;
export type ChallengeItem = z.infer<typeof CHALLENGE_PROPOSAL>["challenges"][number];

export interface AdvisorPlanState {
  id: string;
  taskId: string;
  cityAdcode: string;
  modelConfigId: string | null;
  modelTimeoutMs: number;
  modelInputTokens: number;
  maxStrategyCalls: number;
  maxHypothesisCalls: number;
  maxAdjustmentCalls: number;
  maxChallengeCalls: number;
  strategyCalls: number;
  hypothesisCalls: number;
  adjustmentCalls: number;
  challengeCalls: number;
  maxRounds: number;
  round: number;
}

export interface AdvisorRuntime {
  plan: AdvisorPlanState;
  requirement: AgentRequirement;
  cityName: string;
  quality?: DataQualityAssessment | null;
  dataset?: { completeness?: number; recordCount?: number; lastCollectedAt?: string | null } | null;
  latestEvidence: Array<{ id: string; kind: string; label: string; summary: string }>;
  failedTools: Array<{ tool: string; error: string }>;
  inputTokenBudget: number;
  /** 仅测试注入；生产不传，走真实模型。 */
  chat?: typeof chatWithTools;
}

interface ModelCallResult {
  ok: boolean;
  raw: string;
  parsed: unknown | null;
  error: string | null;
  callId: string | null;
  tokensIn: number;
  tokensOut: number;
  finishReason: string | null;
  truncated: boolean;
  maxTokens: number;
}

function timeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}（超时 ${ms}ms）`)), Math.max(1000, ms));
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 300) : "模型调用失败";
}

const SYSTEM_STRATEGY = `你是 ChargeMind 的 AI 策略顾问，服务对象是充电设施投资者。
你的任务是**建议**调查策略，不是执行工具，也不是写数据库。服务端会审核你的建议，只有合法部分才会被采纳。

硬性约束：
1. 只能从给定 tools 列表选择工具，禁止发明工具；不得请求 SQL/Shell/文件/其他城市/未提供的数据（车流、订单、收益、回本）。
2. 所有结论必须可以追溯到真实证据；不得编造数字、POI、设施、评分或证据 ID。
3. 机会评分只是空间代理指标，不是收益预测；缺少运营数据时不得承诺回报。
4. 需求 POI 存在空间偏置；数据不足时不得建议生成候选或推荐。
5. 只输出一个 JSON 对象，不要 Markdown/解释。
6. 最多建议 2 个新增假设、2 个新增任务；每个任务的 requiredTools 最多 3 个，且必须来自给定 tools。
7. 输出必须紧凑，避免在有限输出 Token 内被截断：goal/focus 最多 3 项；priorities 最多 3 项；stopConditions、uncertainties 各最多 2 项；每个假设的 requiredEvidence、validationCriteria 只给 1~2 条（每条 ≤60 字），rationale ≤120 字；每个任务只保留 title、objective、requiredTools、priority、1 条 successCriteria（其余可选项可省略）；不要重复任务，不要展开解释。`;

const SYSTEM_HYPOTHESIS = `你是 ChargeMind 的调查假设评审顾问。基于真实证据与已有假设，提出**新的可验证假设**或指出验证重点。
禁止编造证据 ID、数字或工具；不得声称任何假设已经成立（状态只能由服务端根据真实工具结果判定）。
只输出一个 JSON：{"hypotheses":[...],"focusNotes":[...]}。不要 Markdown 代码围栏，不要额外说明。`;

const SYSTEM_ADJUSTMENT = `你是 ChargeMind 的调查策略调整顾问。基于当前策略、假设状态与最新真实证据，判断是否需要调整调查。
你可以建议：继续、优先验证某假设、插入新调查任务、调整优先级、跳过任务、要求补充数据、终止调查。
禁止编造证据 ID、工具或数字；不得超出原始需求范围；不得重复创建已存在/已完成任务；不得造成循环调查。
如果模型新提出的假设还没有对应的验证任务，且现有任务无法覆盖该假设，必须建议 insert_task，并使用允许的工具为该假设安排至少一个可执行验证任务；不得只用 reprioritize/prioritize_hypothesis 代替。
insert_task 的 requiredTools 最多 3 个，且只能从给定工具清单选择。
服务端会审核你的建议，非法建议会被拒绝。只输出一个 JSON 对象。`;

const SYSTEM_CHALLENGE = `你是 ChargeMind 的反方策略评审。你的职责是质疑当前结论，而不是附和。
只能引用给定证据 ID 与假设编号；不得编造事实、数字或证据。
最多输出 5 条挑战，每条 challenge/missingEvidence/suggestedAction 各不超过 80 字，避免长篇展开。
只输出一个 JSON 对象，不要 Markdown 代码围栏，不要额外说明。`;

async function loadPlan(planId: string): Promise<AdvisorPlanState> {
  const p = await prisma.strategyPlan.findUnique({ where: { id: planId } });
  if (!p) throw new Error("策略计划不存在");
  return {
    id: p.id,
    taskId: p.taskId,
    cityAdcode: p.cityAdcode,
    modelConfigId: p.modelConfigId,
    modelTimeoutMs: p.modelTimeoutMs,
    modelInputTokens: p.modelInputTokens,
    maxStrategyCalls: p.maxStrategyCalls,
    maxHypothesisCalls: p.maxHypothesisCalls,
    maxAdjustmentCalls: p.maxAdjustmentCalls,
    maxChallengeCalls: p.maxChallengeCalls,
    strategyCalls: p.strategyCalls,
    hypothesisCalls: p.hypothesisCalls,
    adjustmentCalls: p.adjustmentCalls,
    challengeCalls: p.challengeCalls,
    maxRounds: p.maxRounds,
    round: p.round,
  };
}

async function callAdvisor(opts: {
  runtime: AdvisorRuntime;
  purpose: "strategy" | "hypothesis" | "adjustment" | "challenge";
  system: string;
  payload: unknown;
  round: number;
  maxTokens: number;
}): Promise<ModelCallResult> {
  const { plan } = opts.runtime;
  const cfg = await prisma.modelConfig.findUnique({ where: { id: plan.modelConfigId ?? "" } });
  if (!cfg || !cfg.enabled || cfg.protocol !== "openai_chat_completions") {
    return { ok: false, raw: "", parsed: null, error: "模型配置不可用", callId: null, tokensIn: 0, tokensOut: 0, finishReason: null, truncated: false, maxTokens: 0 };
  }
  const countField =
    opts.purpose === "strategy" ? "strategyCalls" : opts.purpose === "hypothesis" ? "hypothesisCalls" : opts.purpose === "challenge" ? "challengeCalls" : "adjustmentCalls";
  const maxField =
    opts.purpose === "strategy" ? "maxStrategyCalls" : opts.purpose === "hypothesis" ? "maxHypothesisCalls" : opts.purpose === "challenge" ? "maxChallengeCalls" : "maxAdjustmentCalls";
  if (plan[countField] >= plan[maxField]) {
    return { ok: false, raw: "", parsed: null, error: `模型调用预算耗尽（${opts.purpose}）`, callId: null, tokensIn: 0, tokensOut: 0, finishReason: null, truncated: false, maxTokens: 0 };
  }
  if (plan.modelInputTokens >= opts.runtime.inputTokenBudget) {
    return { ok: false, raw: "", parsed: null, error: "模型输入 Token 预算耗尽", callId: null, tokensIn: 0, tokensOut: 0, finishReason: null, truncated: false, maxTokens: 0 };
  }

  // 先计数（尝试即消耗），防止失败重试绕过预算
  if (opts.purpose === "strategy") await prisma.strategyPlan.update({ where: { id: plan.id }, data: { strategyCalls: { increment: 1 } } });
  else if (opts.purpose === "hypothesis") await prisma.strategyPlan.update({ where: { id: plan.id }, data: { hypothesisCalls: { increment: 1 } } });
  else if (opts.purpose === "challenge") await prisma.strategyPlan.update({ where: { id: plan.id }, data: { challengeCalls: { increment: 1 } } });
  else await prisma.strategyPlan.update({ where: { id: plan.id }, data: { adjustmentCalls: { increment: 1 } } });
  plan[countField] += 1;

  const messages: LlmMessage[] = [
    { role: "system", content: opts.system },
    { role: "user", content: JSON.stringify(opts.payload).slice(0, 24000) },
  ];
  const started = Date.now();
  const callTimeout = Math.min(cfg.timeoutMs || 30000, plan.modelTimeoutMs || 45000, 60000);
  let raw = "";
  let parsed: unknown | null = null;
  let tokensIn = 0;
  let tokensOut = 0;
  let status: "ok" | "invalid" | "error" = "ok";
  let error: string | null = null;
  let finishReason: string | null = null;
  let truncated = false;
  const effectiveMaxTokens = Math.min(opts.maxTokens, cfg.maxTokens || 4096);

  try {
    const resp = await timeout(
      (opts.runtime.chat ?? chatWithTools)(cfg.id, messages, [], {
        temperature: 0.2,
        maxTokens: effectiveMaxTokens,
        timeoutMs: callTimeout,
      }),
      callTimeout + 3000,
      "AI 策略推理",
    );
    raw = resp.content ?? "";
    tokensIn = resp.usage?.promptTokens ?? 0;
    tokensOut = resp.usage?.completionTokens ?? 0;
    finishReason = resp.finishReason ?? null;
    parsed = extractJsonObject(raw);
    const failure = advisorJsonFailure({ finishReason, outputTokens: tokensOut, maxTokens: effectiveMaxTokens, parsed });
    if (failure) {
      status = "invalid";
      error = failure.message;
      truncated = failure.code === "truncated";
    }
  } catch (e) {
    status = "error";
    error = errorText(e);
  }

  const row = await prisma.strategyModelCall.create({
    data: {
      planId: plan.id,
      taskId: plan.taskId,
      purpose: opts.purpose,
      round: opts.round,
      modelConfigId: cfg.id,
      inputSummary: {
        cityAdcode: plan.cityAdcode,
        goalHint: typeof opts.payload === "object" ? Object.keys(opts.payload as object).slice(0, 12) : [],
        tasks: (opts.payload as { tasks?: unknown[] })?.tasks?.length ?? null,
        hypotheses: (opts.payload as { hypotheses?: unknown[] })?.hypotheses?.length ?? null,
        evidence: opts.runtime.latestEvidence.length,
      } as unknown as object,
      rawOutput: raw.slice(0, 20000),
      parsedOutput: (parsed ?? undefined) as unknown as object | undefined,
      validationResult: { ok: false, errors: error ? [error] : [], warnings: [], finishReason, maxTokens: effectiveMaxTokens, truncated } as unknown as object,
      status,
      accepted: false,
      errorMessage: error,
      inputTokens: tokensIn,
      outputTokens: tokensOut,
      latencyMs: Date.now() - started,
      timeoutMs: callTimeout,
    },
  });

  await prisma.strategyPlan.update({
    where: { id: plan.id },
    data: {
      modelInputTokens: { increment: tokensIn },
      modelOutputTokens: { increment: tokensOut },
    },
  });
  plan.modelInputTokens += tokensIn;

  return { ok: status === "ok" && parsed !== null, raw, parsed, error, callId: row.id, tokensIn, tokensOut, finishReason, truncated, maxTokens: effectiveMaxTokens };
}

function callOutputMeta(res: ModelCallResult) {
  return res.finishReason || res.truncated || res.maxTokens
    ? { finishReason: res.finishReason, truncated: res.truncated, maxTokens: res.maxTokens }
    : {};
}

async function markCall(callId: string | null, data: { accepted: boolean; status?: string; validationResult: unknown }): Promise<void> {
  if (!callId) return;
  await prisma.strategyModelCall.update({
    where: { id: callId },
    data: {
      accepted: data.accepted,
      status: data.status ?? (data.accepted ? "ok" : "invalid"),
      validationResult: data.validationResult as unknown as object,
    },
  });
}

function normalize(s: string): string {
  return s.replace(/\s+/g, "").toLowerCase();
}

async function planState(planId: string) {
  const [tasks, hypotheses, adjustments] = await Promise.all([
    prisma.strategyTask.findMany({ where: { planId }, orderBy: { orderIndex: "asc" } }),
    prisma.investigationHypothesis.findMany({ where: { planId }, orderBy: { code: "asc" } }),
    prisma.strategyAdjustment.findMany({ where: { planId }, orderBy: { createdAt: "desc" }, take: 10 }),
  ]);
  return { tasks, hypotheses, adjustments };
}

function taskSnapshot(tasks: Array<{ strategyId: string; title: string; status: string; priority: number; proposedBy: string }>) {
  return tasks.map((t) => ({ strategyId: t.strategyId, title: t.title, status: t.status, priority: t.priority, proposedBy: t.proposedBy }));
}

/** 建议策略（能力一）。合法部分写入 StrategyPlan；返回应用摘要。 */
export async function adviseStrategy(runtime: AdvisorRuntime): Promise<{
  status: "skipped" | "rejected" | "accepted";
  reason?: string;
  applied?: { hypotheses: string[]; tasks: string[]; priorities: number };
  callId?: string | null;
}> {
  const { plan } = runtime;
  const { tasks, hypotheses } = await planState(plan.id);
  const catalog = listToolCatalog();
  const payload = {
    city: runtime.cityName,
    requirement: {
      budgetWan: runtime.requirement.budgetWan,
      targetCount: runtime.requirement.targetCount,
      categories: runtime.requirement.categories,
      districts: runtime.requirement.districts,
      radiusM: runtime.requirement.radiusM,
      gridM: runtime.requirement.gridM,
      notes: runtime.requirement.notes,
    },
    dataStatus: {
      datasetCompleteness: runtime.dataset?.completeness ?? 0,
      recordCount: runtime.dataset?.recordCount ?? 0,
      lastCollectedAt: runtime.dataset?.lastCollectedAt ?? null,
      quality: runtime.quality
        ? {
            level: runtime.quality.level,
            sufficient: runtime.quality.sufficient,
            facilityCount: runtime.quality.facilityCount,
            demandPoiCount: runtime.quality.demandPoiCount,
            occupancy500m: runtime.quality.occupancy500m,
            topGridShare: runtime.quality.topGridShare,
            districtsCovered: runtime.quality.districtsCovered,
          }
        : null,
    },
    currentPlan: {
      goal: (await prisma.strategyPlan.findUnique({ where: { id: plan.id }, select: { goal: true } }))?.goal,
      tasks: tasks.map((t) => ({ strategyId: t.strategyId, title: t.title, status: t.status, tools: t.requiredTools, dependencies: t.dependencies, priority: t.priority })),
      hypotheses: hypotheses.map((h) => ({ code: h.code, statement: h.statement, status: h.status })),
    },
    tools: catalog,
    budget: { maxNewTasks: 2, maxNewHypotheses: 2, maxRounds: plan.maxRounds, round: plan.round },
    outputBudget: "输出必须紧凑以适应有限的输出 Token：最多 2 个新增假设、2 个新增任务；省略非必要可选项。",
    outputContract: {
      goal: "string（≤60字）",
      focus: ["string（最多 3 项）"],
      hypotheses: [{ statement: "string（≤80字）", rationale: "string（≤120字）", requiredEvidence: ["string（1条，≤60字）"], validationCriteria: ["string（1条，≤60字）"], priority: 50 }],
      tasks: [{ title: "string（≤40字）", objective: "string（≤80字）", requiredTools: ["<tools 中的 name，1~3 个>"], priority: 60, successCriteria: ["string（1条，≤60字）"] }],
      priorities: [{ strategyId: "S2", priority: 90 }],
      stopConditions: ["string（最多 2 项，可省略）"],
      uncertainties: ["string（最多 2 项，可省略）"],
    },
  };

  const res = await callAdvisor({ runtime, purpose: "strategy", system: SYSTEM_STRATEGY, payload, round: plan.round, maxTokens: 4096 });
  if (!res.ok) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: [res.error ?? "模型不可用"], warnings: [], ...callOutputMeta(res) } });
    return { status: "rejected", reason: res.error ?? "模型不可用", callId: res.callId };
  }
  const parsed = STRATEGY_PROPOSAL.safeParse(res.parsed);
  if (!parsed.success) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 12), warnings: [] } });
    return { status: "rejected", reason: "输出不符合策略结构", callId: res.callId };
  }
  const proposal = parsed.data;
  const existingIds = new Set(tasks.map((t) => t.strategyId));
  const errors: string[] = [];
  const warnings: string[] = [];

  const existingHypothesisStatements = new Set(hypotheses.map((h) => normalize(h.statement)));
  const newHypotheses = proposal.hypotheses.filter((h) => {
    if (existingHypothesisStatements.has(normalize(h.statement))) {
      warnings.push(`重复假设已忽略：${h.statement.slice(0, 40)}`);
      return false;
    }
    return true;
  });
  if (newHypotheses.length > 2) errors.push("新增假设超过 2 条");

  const existingTaskKeys = new Set(tasks.map((t) => `${normalize(t.title)}|${((t.requiredTools as string[] | null) ?? []).join(",")}`));
  const existingTaskList = tasks.map((t) => ({
    strategyId: t.strategyId,
    title: normalize(t.title),
    tools: (t.requiredTools as string[] | null) ?? [],
    dependencies: (t.dependencies as string[] | null) ?? [],
  }));
  const newTasks: typeof proposal.tasks = [];
  for (const t of proposal.tasks) {
    const key = `${normalize(t.title)}|${t.requiredTools.join(",")}`;
    if (existingTaskKeys.has(key)) {
      warnings.push(`重复任务已忽略：${t.title}`);
      continue;
    }
    if (existingTaskList.some((x) => x.title === normalize(t.title))) {
      warnings.push(`同标题任务已存在，忽略重复建议：${t.title}`);
      continue;
    }
    // 初始策略中，若新任务的工具完全被某个既有任务覆盖，且依赖有交集，视为重复调查覆盖，避免耗尽工具预算。
    const newToolSet = new Set<string>(t.requiredTools);
    const redundant = existingTaskList.some((x) =>
      x.tools.length > 0 &&
      x.tools.every((tool) => newToolSet.has(tool)) &&
      (t.dependencies.includes(x.strategyId) || t.dependencies.some((d) => x.dependencies.includes(d))),
    );
    if (redundant) {
      warnings.push(`工具覆盖重复，忽略重复任务：${t.title}`);
      continue;
    }
    for (const dep of t.dependencies) {
      if (!existingIds.has(dep)) errors.push(`任务「${t.title}」依赖不存在：${dep}`);
    }
    if (runtime.quality && !runtime.quality.sufficient && t.requiredTools.includes("search_candidate_areas")) {
      errors.push(`数据不足时不得建议候选筛选任务：${t.title}`);
    }
    newTasks.push(t);
  }
  if (newTasks.length > 2) errors.push("新增任务超过 2 条");
  if (tasks.length + newTasks.length > 18) errors.push("策略任务总数超过上限 18");

  const validPriorities = proposal.priorities.filter((p) => existingIds.has(p.strategyId));
  if (validPriorities.length !== proposal.priorities.length) {
    const bad = proposal.priorities.filter((p) => !existingIds.has(p.strategyId)).map((p) => p.strategyId);
    errors.push(`优先级目标不存在：${bad.join(",")}`);
  }

  if (errors.length > 0) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors, warnings } });
    return { status: "rejected", reason: errors[0], callId: res.callId };
  }

  // ===== 应用（服务端写库）=====
  const baseCode = hypotheses.reduce((max, h) => Math.max(max, Number(h.code.replace(/\D/g, "")) || 0), 0);
  const addedHypotheses: string[] = [];
  for (let i = 0; i < newHypotheses.length; i += 1) {
    const h = newHypotheses[i]!;
    const code = `H${baseCode + i + 1}`;
    await prisma.investigationHypothesis.create({
      data: {
        planId: plan.id,
        taskId: plan.taskId,
        code,
        statement: h.statement,
        source: "model",
        rationale: h.rationale,
        verificationCriteria: h.validationCriteria as unknown as object,
        relatedHypothesisIds: h.relatedHypothesisCodes as unknown as object,
        toolsPlanned: [] as unknown as object,
        priority: h.priority,
        modelCallId: res.callId,
      },
    });
    addedHypotheses.push(code);
  }

  const maxOrder = tasks.reduce((m, t) => Math.max(m, t.orderIndex), 0);
  const addedTasks: string[] = [];
  for (let i = 0; i < newTasks.length; i += 1) {
    const t = newTasks[i]!;
    let strategyId = `T${i + 1}`;
    let suffix = i + 1;
    while (existingIds.has(strategyId)) {
      suffix += 1;
      strategyId = `T${suffix}`;
    }
    existingIds.add(strategyId);
    await prisma.strategyTask.create({
      data: {
        planId: plan.id,
        taskId: plan.taskId,
        strategyId,
        taskType: t.requiredTools.length > 0 ? "investigation" : "synthesis",
        title: t.title,
        objective: t.objective,
        hypothesisCode: null,
        requiredTools: t.requiredTools as unknown as object,
        dependencies: t.dependencies as unknown as object,
        priority: t.priority,
        status: "pending",
        successCriteria: t.successCriteria as unknown as object,
        stopConditions: t.stopConditions as unknown as object,
        proposedBy: "model",
        rationale: t.expectedEvidence.join("；").slice(0, 500) || t.objective,
        modelCallId: res.callId,
        round: plan.round,
        orderIndex: maxOrder + i + 1,
      },
    });
    addedTasks.push(strategyId);
  }

  for (const p of validPriorities) {
    await prisma.strategyTask.updateMany({ where: { planId: plan.id, strategyId: p.strategyId }, data: { priority: p.priority } });
  }

  const currentPlan = await prisma.strategyPlan.findUnique({ where: { id: plan.id }, select: { focus: true, stopConditions: true, goal: true } });
  const focus = [...new Set([...((currentPlan?.focus as string[]) ?? []), ...proposal.focus])].slice(0, 12);
  const stops = [...new Set([...((currentPlan?.stopConditions as string[]) ?? []), ...proposal.stopConditions])].slice(0, 12);
  await prisma.strategyPlan.update({
    where: { id: plan.id },
    data: {
      source: "model_assisted",
      modelConfigId: plan.modelConfigId,
      goal: proposal.goal.slice(0, 240),
      focus: focus as unknown as object,
      stopConditions: stops as unknown as object,
    },
  });

  await markCall(res.callId, {
    accepted: true,
    validationResult: { ok: true, errors: [], warnings, applied: { hypotheses: addedHypotheses, tasks: addedTasks, priorities: validPriorities.length, uncertainties: proposal.uncertainties } },
  });
  return { status: "accepted", applied: { hypotheses: addedHypotheses, tasks: addedTasks, priorities: validPriorities.length }, callId: res.callId };
}

/** 提出新假设（能力二）。不修改已有假设状态。 */
export async function adviseHypotheses(runtime: AdvisorRuntime): Promise<{ status: "skipped" | "rejected" | "accepted"; reason?: string; added?: string[]; callId?: string | null }> {
  const { plan } = runtime;
  const { tasks, hypotheses } = await planState(plan.id);
  if (hypotheses.length >= 12) return { status: "skipped", reason: "假设数量已达上限" };
  const payload = {
    city: runtime.cityName,
    goal: (await prisma.strategyPlan.findUnique({ where: { id: plan.id }, select: { goal: true } }))?.goal,
    existingHypotheses: hypotheses.map((h) => ({ code: h.code, statement: h.statement, status: h.status, conclusion: h.conclusion, unresolved: h.unresolved })),
    latestEvidence: runtime.latestEvidence.slice(-8),
    dataStatus: runtime.quality ? { level: runtime.quality.level, sufficient: runtime.quality.sufficient, occupancy500m: runtime.quality.occupancy500m, topGridShare: runtime.quality.topGridShare } : null,
    completedTasks: tasks.filter((t) => t.status === "completed").map((t) => ({ strategyId: t.strategyId, title: t.title, summary: t.summary })),
    budget: { maxNewHypotheses: 4 },
    outputContract: { hypotheses: [{ statement: "string", rationale: "string", requiredEvidence: ["string"], validationCriteria: ["string"], relatedHypothesisCodes: ["H1"], priority: 50, uncertainty: "string" }], focusNotes: ["string"] },
  };
  const res = await callAdvisor({ runtime, purpose: "hypothesis", system: SYSTEM_HYPOTHESIS, payload, round: plan.round, maxTokens: 4096 });
  if (!res.ok) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: [res.error ?? "模型不可用"], warnings: [], ...callOutputMeta(res) } });
    return { status: "rejected", reason: res.error ?? "模型不可用", callId: res.callId };
  }
  const schema = z.object({ hypotheses: z.array(HYPOTHESIS_PROPOSAL).max(4).default([]), focusNotes: z.array(z.string().max(160)).max(8).default([]) });
  const parsed = schema.safeParse(res.parsed);
  if (!parsed.success) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 10), warnings: [] } });
    return { status: "rejected", reason: "输出不符合假设结构", callId: res.callId };
  }
  const existing = new Set(hypotheses.map((h) => normalize(h.statement)));
  const valid = parsed.data.hypotheses.filter((h) => !existing.has(normalize(h.statement)));
  if (valid.length === 0) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: ["没有新的可验证假设"], warnings: [] } });
    return { status: "rejected", reason: "没有新的可验证假设", callId: res.callId };
  }
  const baseCode = hypotheses.reduce((max, h) => Math.max(max, Number(h.code.replace(/\D/g, "")) || 0), 0);
  const added: string[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const h = valid[i]!;
    const code = `H${baseCode + i + 1}`;
    await prisma.investigationHypothesis.create({
      data: {
        planId: plan.id,
        taskId: plan.taskId,
        code,
        statement: h.statement,
        source: "model",
        rationale: h.rationale,
        verificationCriteria: h.validationCriteria as unknown as object,
        relatedHypothesisIds: h.relatedHypothesisCodes as unknown as object,
        toolsPlanned: [] as unknown as object,
        priority: h.priority,
        modelCallId: res.callId,
      },
    });
    added.push(code);
  }
  await markCall(res.callId, { accepted: true, validationResult: { ok: true, errors: [], warnings: [], added, focusNotes: parsed.data.focusNotes } });
  return { status: "accepted", added, callId: res.callId };
}

/** 动态调整建议（能力三）。服务端逐条校验；批准后才执行。 */
export async function adviseAdjustment(runtime: AdvisorRuntime): Promise<{
  status: "skipped" | "rejected" | "accepted" | "continue";
  reason?: string;
  adjustmentId?: string;
  applied?: { decision: string; strategyId?: string };
  callId?: string | null;
}> {
  const { plan } = runtime;
  const { tasks, hypotheses, adjustments } = await planState(plan.id);
  const pending = tasks.filter((t) => ["pending", "running"].includes(t.status));
  const coveredHypotheses = new Set(tasks.map((t) => t.hypothesisCode).filter((x): x is string => Boolean(x)));
  const modelHypothesesWithoutTask = hypotheses
    .filter((h) => h.source === "model" && !coveredHypotheses.has(h.code))
    .map((h) => ({ code: h.code, statement: h.statement, status: h.status, verificationCriteria: h.verificationCriteria }));
  const payload = {
    city: runtime.cityName,
    goal: (await prisma.strategyPlan.findUnique({ where: { id: plan.id }, select: { goal: true } }))?.goal,
    currentPlan: tasks.map((t) => ({ strategyId: t.strategyId, title: t.title, status: t.status, priority: t.priority, tools: t.requiredTools, dependencies: t.dependencies, proposedBy: t.proposedBy })),
    completedTasks: tasks.filter((t) => t.status === "completed").map((t) => ({ strategyId: t.strategyId, title: t.title, summary: t.summary })),
    hypotheses: hypotheses.map((h) => ({ code: h.code, statement: h.statement, status: h.status, conclusion: h.conclusion, unresolved: h.unresolved })),
    modelHypothesesWithoutTask,
    latestEvidence: runtime.latestEvidence.slice(-10),
    failedTools: runtime.failedTools.slice(-6),
    dataStatus: runtime.quality ? { level: runtime.quality.level, sufficient: runtime.quality.sufficient, facilityCount: runtime.quality.facilityCount, demandPoiCount: runtime.quality.demandPoiCount } : null,
    remainingBudget: { rounds: plan.maxRounds - plan.round, tasks: 18 - tasks.length, adjustmentCalls: plan.maxAdjustmentCalls - plan.adjustmentCalls },
    tools: listToolCatalog(),
    recentAdjustments: adjustments.map((a) => ({ source: a.source, trigger: a.trigger, reason: a.reason, status: a.status, evidence: a.triggerEvidenceIds })),
    allowedDecisions: ["continue", "prioritize_hypothesis", "insert_task", "reprioritize", "skip_task", "request_data", "terminate"],
    outputContract: {
      decision: "continue|prioritize_hypothesis|insert_task|reprioritize|skip_task|request_data|terminate",
      reason: "string",
      triggerEvidenceIds: ["<latestEvidence 中的 id>"],
      hypothesisCode: "H1",
      targetStrategyId: "S2",
      priority: 80,
      newTask: { title: "string", objective: "string", requiredTools: ["<tools name>"], dependencies: ["S1"], priority: 65, successCriteria: ["string"], stopConditions: ["string"], expectedEvidence: ["string"] },
      missingData: ["string"],
      uncertainties: ["string"],
    },
  };

  const res = await callAdvisor({ runtime, purpose: "adjustment", system: SYSTEM_ADJUSTMENT, payload, round: plan.round, maxTokens: 4096 });
  if (!res.ok) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: [res.error ?? "模型不可用"], warnings: [], ...callOutputMeta(res) } });
    return { status: "rejected", reason: res.error ?? "模型不可用", callId: res.callId };
  }
  const parsed = ADJUSTMENT_PROPOSAL.safeParse(res.parsed);
  if (!parsed.success) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 10), warnings: [] } });
    return { status: "rejected", reason: "输出不符合调整结构", callId: res.callId };
  }
  const p = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];

  const evidenceCheck = await validateEvidenceIds(plan.taskId, plan.cityAdcode, p.triggerEvidenceIds);
  if (evidenceCheck.rejected.length > 0) errors.push(`触发证据不存在或不属于本任务：${evidenceCheck.rejected.join(",")}`);
  if (p.triggerEvidenceIds.length === 0) warnings.push("调整建议未引用证据 ID");

  // 同一证据 + 同一动作不得重复触发
  const evidenceKey = [...p.triggerEvidenceIds].sort().join(",");
  const duplicate = adjustments.find((a) => {
    const v = a.validationResult as { decision?: string } | null;
    const ids = ((a.triggerEvidenceIds as string[] | null) ?? []).slice().sort().join(",");
    return a.source === "model" && ids === evidenceKey && v?.decision === p.decision && a.status !== "rejected";
  });
  if (duplicate) errors.push("相同证据已触发过相同调整，已拒绝重复建议");

  const target = p.targetStrategyId ? tasks.find((t) => t.strategyId === p.targetStrategyId) : null;
  if (["prioritize_hypothesis", "reprioritize", "skip_task"].includes(p.decision)) {
    if (!p.targetStrategyId) errors.push(`${p.decision} 缺少 targetStrategyId`);
    else if (!target) errors.push(`目标策略任务不存在：${p.targetStrategyId}`);
    else if (p.decision === "skip_task" && ["S1", "S9", "S10", "completed"].includes(target.strategyId)) errors.push(`不能跳过关键/已完成任务：${target.strategyId}`);
    else if (p.decision === "skip_task" && target.status !== "pending" && target.status !== "running") errors.push(`任务状态 ${target.status} 不允许跳过`);
  }
  if (p.decision === "prioritize_hypothesis" && !p.hypothesisCode) errors.push("prioritize_hypothesis 缺少 hypothesisCode");
  if (p.hypothesisCode && !hypotheses.some((h) => h.code === p.hypothesisCode)) errors.push(`假设不存在：${p.hypothesisCode}`);
  if (p.decision === "insert_task") {
    if (!p.newTask) errors.push("insert_task 缺少 newTask");
    else {
      const t = p.newTask;
      if (tasks.length >= 18) errors.push("策略任务已达上限 18");
      const dup = tasks.find((x) => normalize(x.title) === normalize(t.title) && JSON.stringify(x.requiredTools) === JSON.stringify(t.requiredTools));
      if (dup) errors.push(`重复任务：${t.title}`);
      for (const dep of t.dependencies) {
        if (!tasks.some((x) => x.strategyId === dep)) errors.push(`依赖不存在：${dep}`);
      }
      if (runtime.quality && !runtime.quality.sufficient && t.requiredTools.includes("search_candidate_areas")) {
        errors.push("数据不足时不得插入候选筛选任务");
      }
      const firstTool = t.requiredTools[0] ?? "";
      const sameToolPending = pending.filter((x) => ((x.requiredTools as string[] | null) ?? [])[0] === firstTool);
      if (firstTool && sameToolPending.length >= 2) {
        warnings.push(`同一工具已有多个待执行任务：${t.requiredTools.join(",")}`);
      }
    }
  }

  if (errors.length > 0) {
    const rejected = await prisma.strategyAdjustment.create({
      data: {
        planId: plan.id,
        taskId: plan.taskId,
        round: plan.round,
        trigger: "model_suggestion",
        source: "model",
        eventType: "strategy_change",
        reason: p.reason,
        beforePlan: taskSnapshot(tasks) as unknown as object,
        afterPlan: taskSnapshot(tasks) as unknown as object,
        status: "rejected",
        validationResult: { ok: false, errors, warnings, decision: p.decision } as unknown as object,
        modelCallId: res.callId,
        triggerEvidenceIds: evidenceCheck.valid as unknown as object,
        modelCall: true,
      },
    });
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors, warnings, adjustmentId: rejected.id } });
    return { status: "rejected", reason: errors[0], adjustmentId: rejected.id, callId: res.callId };
  }

  if (p.decision === "continue") {
    await markCall(res.callId, { accepted: true, validationResult: { ok: true, errors: [], warnings, decision: "continue" } });
    return { status: "continue", reason: p.reason, callId: res.callId };
  }

  let strategyId: string | undefined;
  let executionResult: unknown = { state: "applied" };

  if (p.decision === "insert_task" && p.newTask) {
    const t = p.newTask;
    let n = 1;
    strategyId = `M${n}`;
    while (tasks.some((x) => x.strategyId === strategyId)) {
      n += 1;
      strategyId = `M${n}`;
    }
    const adjustment = await prisma.strategyAdjustment.create({
      data: {
        planId: plan.id,
        taskId: plan.taskId,
        round: plan.round,
        trigger: "model_suggestion",
        source: "model",
        eventType: "strategy_change",
        reason: p.reason,
        beforePlan: taskSnapshot(tasks) as unknown as object,
        afterPlan: [...taskSnapshot(tasks), { strategyId, title: t.title, status: "pending", priority: t.priority, proposedBy: "model" }] as unknown as object,
        status: "approved",
        validationResult: { ok: true, errors: [], warnings, decision: p.decision } as unknown as object,
        modelCallId: res.callId,
        triggerEvidenceIds: evidenceCheck.valid as unknown as object,
        modelCall: true,
      },
    });
    await prisma.strategyTask.create({
      data: {
        planId: plan.id,
        taskId: plan.taskId,
        strategyId,
        taskType: t.requiredTools.length > 0 ? "investigation" : "synthesis",
        title: t.title,
        objective: t.objective,
        hypothesisCode: p.hypothesisCode ?? null,
        requiredTools: t.requiredTools as unknown as object,
        dependencies: t.dependencies as unknown as object,
        priority: t.priority,
        status: "pending",
        successCriteria: t.successCriteria as unknown as object,
        stopConditions: t.stopConditions as unknown as object,
        proposedBy: "model",
        rationale: p.reason,
        modelCallId: res.callId,
        adjustmentId: adjustment.id,
        round: plan.round + 1,
        orderIndex: tasks.reduce((m, x) => Math.max(m, x.orderIndex), 0) + 1,
      },
    });
    executionResult = { state: "pending", strategyId };
    await prisma.strategyAdjustment.update({ where: { id: adjustment.id }, data: { executionResult: executionResult as unknown as object } });
    await prisma.strategyPlan.update({ where: { id: plan.id }, data: { round: { increment: 1 } } });
    await markCall(res.callId, { accepted: true, validationResult: { ok: true, errors: [], warnings, decision: p.decision, strategyId } });
    return { status: "accepted", adjustmentId: adjustment.id, applied: { decision: p.decision, strategyId }, callId: res.callId };
  }

  const adjustment = await prisma.strategyAdjustment.create({
    data: {
      planId: plan.id,
      taskId: plan.taskId,
      round: plan.round,
      trigger: "model_suggestion",
      source: "model",
      eventType: "strategy_change",
      reason: p.reason,
      beforePlan: taskSnapshot(tasks) as unknown as object,
      afterPlan: taskSnapshot(tasks).map((x) =>
        p.targetStrategyId && x.strategyId === p.targetStrategyId
          ? { ...x, priority: p.priority ?? x.priority, status: p.decision === "skip_task" ? "skipped" : x.status }
          : x,
      ) as unknown as object,
      status: "approved",
      validationResult: { ok: true, errors: [], warnings, decision: p.decision, missingData: p.missingData } as unknown as object,
      modelCallId: res.callId,
      triggerEvidenceIds: evidenceCheck.valid as unknown as object,
      modelCall: true,
    },
  });

  if (p.decision === "skip_task" && p.targetStrategyId) {
    await prisma.strategyTask.updateMany({
      where: { planId: plan.id, strategyId: p.targetStrategyId },
      data: { status: "skipped", summary: `模型建议跳过：${p.reason}`, finishedAt: new Date() },
    });
  }
  if ((p.decision === "prioritize_hypothesis" || p.decision === "reprioritize") && p.targetStrategyId) {
    await prisma.strategyTask.updateMany({
      where: { planId: plan.id, strategyId: p.targetStrategyId },
      data: { priority: p.priority ?? 85 },
    });
  }
  await prisma.strategyAdjustment.update({ where: { id: adjustment.id }, data: { executionResult: executionResult as unknown as object } });
  await markCall(res.callId, { accepted: true, validationResult: { ok: true, errors: [], warnings, decision: p.decision } });
  return { status: "accepted", adjustmentId: adjustment.id, applied: { decision: p.decision }, callId: res.callId };
}

/** 反向策略复核（能力五）。证据逐条校验，伪造证据不进入结论。 */
export async function challengeDecision(runtime: AdvisorRuntime): Promise<{
  status: "skipped" | "rejected" | "accepted";
  reason?: string;
  review?: {
    summary: string;
    items: Array<ChallengeItem & { validSupportingEvidenceIds: string[]; validOpposingEvidenceIds: string[] }>;
    rejected: Array<{ challenge: string; reason: string }>;
    highSeverityCount: number;
    modelCallId: string | null;
  };
}> {
  const { plan } = runtime;
  const { tasks, hypotheses } = await planState(plan.id);
  const candidates = await prisma.agentCandidate.findMany({ where: { taskId: plan.taskId }, orderBy: { rank: "asc" } });
  const quality = runtime.quality;
  const payload = {
    city: runtime.cityName,
    goal: (await prisma.strategyPlan.findUnique({ where: { id: plan.id }, select: { goal: true } }))?.goal,
    candidates: candidates.map((c) => ({ rank: c.rank, name: c.name, score: c.score, grade: c.grade, confidence: c.confidence, metrics: c.metrics, strengths: c.strengths, risks: c.risks })),
    hypotheses: hypotheses.map((h) => ({ code: h.code, statement: h.statement, status: h.status, conclusion: h.conclusion })),
    latestEvidence: runtime.latestEvidence.slice(-12),
    dataStatus: quality ? { level: quality.level, sufficient: quality.sufficient, occupancy500m: quality.occupancy500m, topGridShare: quality.topGridShare } : null,
    completedTasks: tasks.filter((t) => t.status === "completed").map((t) => ({ strategyId: t.strategyId, title: t.title, summary: t.summary })),
    outputContract: {
      summary: "string",
      challenges: [{ challenge: "string", relatedHypothesisCodes: ["H1"], supportingEvidenceIds: ["<latestEvidence id>"], opposingEvidenceIds: ["<latestEvidence id>"], missingEvidence: ["string"], severity: "high|medium|low", suggestedAction: "string" }],
    },
  };

  const res = await callAdvisor({ runtime, purpose: "challenge", system: SYSTEM_CHALLENGE, payload, round: plan.round, maxTokens: 4096 });
  if (!res.ok) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: [res.error ?? "模型不可用"], warnings: [], ...callOutputMeta(res) } });
    return { status: "rejected", reason: res.error ?? "模型不可用" };
  }
  const parsed = CHALLENGE_PROPOSAL.safeParse(res.parsed);
  if (!parsed.success) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 10), warnings: [] } });
    return { status: "rejected", reason: "输出不符合反向复核结构" };
  }
  const items: Array<ChallengeItem & { validSupportingEvidenceIds: string[]; validOpposingEvidenceIds: string[] }> = [];
  const rejected: Array<{ challenge: string; reason: string }> = [];
  const hypothesisCodes = new Set(hypotheses.map((h) => h.code));

  for (const c of parsed.data.challenges) {
    const missingCodes = c.relatedHypothesisCodes.filter((code) => !hypothesisCodes.has(code));
    const support = await validateEvidenceIds(plan.taskId, plan.cityAdcode, c.supportingEvidenceIds);
    const oppose = await validateEvidenceIds(plan.taskId, plan.cityAdcode, c.opposingEvidenceIds);
    const fabricated = support.rejected.length + oppose.rejected.length;
    if (fabricated > 0) {
      rejected.push({ challenge: c.challenge.slice(0, 120), reason: `引用了不存在/不属于本任务的证据：${[...support.rejected, ...oppose.rejected].slice(0, 5).join(",")}` });
      continue;
    }
    if (missingCodes.length > 0) {
      rejected.push({ challenge: c.challenge.slice(0, 120), reason: `引用了不存在的假设：${missingCodes.join(",")}` });
      continue;
    }
    if ((c.supportingEvidenceIds.length > 0 || c.opposingEvidenceIds.length > 0) && support.valid.length + oppose.valid.length === 0) {
      rejected.push({ challenge: c.challenge.slice(0, 120), reason: "证据 ID 全部无效" });
      continue;
    }
    items.push({ ...c, validSupportingEvidenceIds: support.valid, validOpposingEvidenceIds: oppose.valid });
  }

  if (items.length === 0) {
    await markCall(res.callId, { accepted: false, validationResult: { ok: false, errors: ["全部挑战均未通过证据校验"], warnings: [], rejected } });
    return { status: "rejected", reason: "全部挑战均未通过证据校验" };
  }
  const review = {
    summary: parsed.data.summary,
    items,
    rejected,
    highSeverityCount: items.filter((i) => i.severity === "high").length,
    modelCallId: res.callId,
  };
  await markCall(res.callId, { accepted: true, validationResult: { ok: true, errors: [], warnings: [], accepted: items.length, rejected } });
  return { status: "accepted", review };
}

export async function getPlanStateForPrompt(planId: string) {
  return planState(planId);
}
