/**
 * V2.9 Phase 2.1 真实模型策略引擎 E2E（直接验证 runStrategyTask，真实 DeepSeek + 真实工具/数据）。
 * 不伪造模型输出；断言失败会退出码 1，便于复核。
 *
 * 运行：npx tsx scripts/verify-v29-phase2-1-real-model.ts
 */
import { prisma } from "@/lib/prisma";
import { runStrategyTask } from "@/services/strategy-engine";
import { getStrategyDetail } from "@/services/strategy-read";
import type { AgentRequirement } from "@/lib/ai-agent/types";

let pass = 0;
let fail = 0;
const ck = (name: string, ok: boolean, detail = "") => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

function reqFor(city: { adcode: string; name: string }, notes: string): AgentRequirement {
  return {
    cityKey: city.adcode,
    cityName: city.name,
    districts: [],
    budgetWan: 500,
    targetCount: 3,
    facilityType: "charging_station",
    categories: ["residential", "office", "mall"],
    radiusM: 1000,
    gridM: 500,
    constraints: ["优先住宅和商业", "避开已高度饱和商圈"],
    notes,
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

async function createTask(city: { adcode: string; name: string }, modelConfigId: string, title: string) {
  const requirement = reqFor(city, title);
  const inv = await prisma.investigation.create({
    data: {
      title,
      cityAdcode: city.adcode,
      cityName: city.name,
      rootRequirement: requirement as unknown as object,
      currentRevision: 1,
    },
  });
  const task = await prisma.agentTask.create({
    data: {
      investigationId: inv.id,
      revision: 1,
      rawInput: "我准备在深圳市投资 500 万元建设新能源汽车充电站，寻找 3 个适合的区域，优先住宅和商业，避开已高度饱和的商圈。",
      requirementVersion: 1,
      cityAdcode: city.adcode,
      requirement: requirement as unknown as object,
      status: "queued",
      plan: [] as unknown as object,
      modelConfigId,
      budget: { maxToolCalls: 28, maxMinutes: 6, maxRounds: 4, maxInputTokens: 80000 } as unknown as object,
    },
  });
  return { inv, task };
}

async function inspect(taskId: string, cityAdcode: string) {
  const detail = await getStrategyDetail(taskId, cityAdcode);
  const task = await prisma.agentTask.findUnique({ where: { id: taskId } });
  const plan = await prisma.strategyPlan.findUnique({
    where: { taskId },
    include: { tasks: { orderBy: { orderIndex: "asc" } }, hypotheses: { orderBy: { code: "asc" } }, adjustments: { orderBy: { createdAt: "asc" } } },
  });
  const calls = await prisma.strategyModelCall.findMany({ where: { taskId }, orderBy: { createdAt: "asc" } });
  const evidence = await prisma.agentEvidence.findMany({ where: { taskId }, orderBy: { createdAt: "asc" } });
  const candidates = await prisma.agentCandidate.findMany({ where: { taskId }, orderBy: { rank: "asc" } });
  const toolCalls = await prisma.agentToolCall.findMany({ where: { taskId }, orderBy: { createdAt: "asc" } });
  const decision = await prisma.agentDecision.findUnique({ where: { taskId } });
  const report = task?.reportId ? await prisma.report.findUnique({ where: { id: task.reportId } }) : null;
  return { detail, task, plan, calls, evidence, candidates, toolCalls, decision, report };
}

async function main() {
const shenzhen = await prisma.administrativeRegion.findUnique({ where: { adcode: "440300" }, select: { adcode: true, name: true } });
const chengdu = await prisma.administrativeRegion.findUnique({ where: { adcode: "510100" }, select: { adcode: true, name: true } });
const cfg = await prisma.modelConfig.findFirst({ where: { displayName: "DeepSeek", modelId: "deepseek-chat", enabled: true } });
if (!shenzhen || !chengdu || !cfg) throw new Error("缺少深圳/成都行政区划或启用的 DeepSeek 配置");

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const a = await createTask(shenzhen, cfg.id, `V2.9 P2.1 RealModel A 深圳 ${stamp}`);
console.log(JSON.stringify({ phase: "A_start", taskId: a.task.id, investigationId: a.inv.id, configId: cfg.id, modelId: cfg.modelId }));
const t0 = Date.now();
await runStrategyTask(a.task.id);
const aResult = await inspect(a.task.id, "440300");
console.log(JSON.stringify({
  phase: "A_done",
  durationMs: Date.now() - t0,
  taskStatus: aResult.task?.status,
  taskError: aResult.task?.error,
  planStatus: aResult.plan?.status,
  planSource: aResult.plan?.source,
  modelCalls: aResult.task?.modelCalls,
  strategyCalls: aResult.plan?.strategyCalls,
  hypothesisCalls: aResult.plan?.hypothesisCalls,
  adjustmentCalls: aResult.plan?.adjustmentCalls,
  challengeCalls: aResult.plan?.challengeCalls,
  toolCalls: aResult.toolCalls.length,
  evidence: aResult.evidence.length,
  candidates: aResult.candidates.length,
  decision: aResult.decision?.decisionType,
  reportId: aResult.report?.id,
}));

ck("A1 真实模型任务成功结束", aResult.task?.status === "succeeded", `status=${aResult.task?.status} error=${aResult.task?.error ?? ""}`);
ck("A2 策略计划由模型参与", aResult.plan?.source === "model_assisted" && aResult.plan?.modelConfigId === cfg.id, `source=${aResult.plan?.source}`);
ck("A3 真实模型调用有审计", aResult.calls.length >= 4 && aResult.calls.every((c) => c.rawOutput.length > 0), `calls=${aResult.calls.length}`);
ck("A4 策略/假设/调整/复核均有真实调用", ["strategy", "hypothesis", "adjustment", "challenge"].every((p) => aResult.calls.some((c) => c.purpose === p)), aResult.calls.map((c) => `${c.purpose}:${c.status}`).join(","));
ck("A5 模型调用有 Token 统计", aResult.calls.some((c) => c.inputTokens > 0 || c.outputTokens > 0), `in=${aResult.calls.reduce((n, c) => n + c.inputTokens, 0)} out=${aResult.calls.reduce((n, c) => n + c.outputTokens, 0)}`);
ck("A6 至少一条模型假设被采纳", aResult.plan?.hypotheses.some((h) => h.source === "model") ?? false, aResult.plan?.hypotheses.filter((h) => h.source === "model").map((h) => h.code).join(","));
const modelAdjustments = aResult.plan?.adjustments.filter((x) => x.source === "model" && x.eventType === "strategy_change") ?? [];
ck("A7 至少一条模型策略调整通过审核", modelAdjustments.some((x) => ["approved", "executed"].includes(x.status)), modelAdjustments.map((x) => `${x.status}:${x.reason.slice(0, 30)}`).join(" | "));
const executedAdjustment = modelAdjustments.find((x) => x.status === "executed");
const adjustmentTask = executedAdjustment ? aResult.plan?.tasks.find((t) => t.adjustmentId === executedAdjustment.id) : null;
ck("A8 模型调整触发真实新任务并执行", Boolean(adjustmentTask && ["completed", "failed"].includes(adjustmentTask.status)), adjustmentTask ? `${adjustmentTask.strategyId}:${adjustmentTask.status}` : "none");
ck("A9 最终决策由服务端生成", Boolean(aResult.decision?.decisionType) && Boolean(aResult.decision?.evidenceIds), aResult.decision?.decisionType ?? "");
ck("A10 决策证据全部属于本任务", (() => {
  const ids = (aResult.decision?.evidenceIds as string[] | null) ?? [];
  const set = new Set(aResult.evidence.map((e) => e.id));
  return ids.length > 0 && ids.every((id) => set.has(id));
})(), `ids=${((aResult.decision?.evidenceIds as string[] | null) ?? []).length}`);
ck("A11 生成报告", Boolean(aResult.report), aResult.report?.id ?? "");
ck("A12 真实工具与证据链完整", aResult.toolCalls.length >= 5 && aResult.evidence.length >= 5, `tools=${aResult.toolCalls.length} evidence=${aResult.evidence.length}`);
ck("A13 候选无重复", new Set(aResult.candidates.map((c) => c.name)).size === aResult.candidates.length, `candidates=${aResult.candidates.length}`);
const challengeCall = aResult.calls.find((c) => c.purpose === "challenge");
const challengeReview = aResult.decision?.challengeReview as { items?: unknown[] } | null;
ck("A14 真实反向质疑通过并使用证据", challengeCall?.accepted === true && (challengeReview?.items?.length ?? 0) > 0, `call=${challengeCall?.status ?? "none"} items=${challengeReview?.items?.length ?? 0}`);

const b = await createTask(chengdu, cfg.id, `V2.9 P2.1 RealModel B 成都 ${stamp}`);
console.log(JSON.stringify({ phase: "B_start", taskId: b.task.id, investigationId: b.inv.id }));
await runStrategyTask(b.task.id);
const bResult = await inspect(b.task.id, "510100");
console.log(JSON.stringify({
  phase: "B_done",
  taskStatus: bResult.task?.status,
  taskError: bResult.task?.error,
  planStatus: bResult.plan?.status,
  modelCalls: bResult.task?.modelCalls,
  modelCallRows: bResult.calls.length,
  evidence: bResult.evidence.length,
  candidates: bResult.candidates.length,
  decision: bResult.decision?.decisionType,
  reportId: bResult.report?.id,
}));
ck("B1 数据不足任务诚实结束", bResult.task?.status === "succeeded", `status=${bResult.task?.status}`);
ck("B2 数据不足决策为 insufficient_data", bResult.decision?.decisionType === "insufficient_data", bResult.decision?.decisionType ?? "");
ck("B3 数据不足不生成候选", bResult.candidates.length === 0, `candidates=${bResult.candidates.length}`);
ck("B4 真实模型参与数据缺口判断", bResult.calls.length > 0, `calls=${bResult.calls.length}`);
ck("B5 报告存在且未伪造收益", Boolean(bResult.report) && !JSON.stringify(bResult.report?.content ?? {}).includes("投资回报率"), bResult.report?.id ?? "");

console.log(JSON.stringify({ phase: "summary", A: { taskId: a.task.id, investigationId: a.inv.id, decisionId: aResult.decision?.id, reportId: aResult.report?.id }, B: { taskId: b.task.id, investigationId: b.inv.id, decisionId: bResult.decision?.id, reportId: bResult.report?.id }, configId: cfg.id }));
console.log(`\n真实模型策略 E2E：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
