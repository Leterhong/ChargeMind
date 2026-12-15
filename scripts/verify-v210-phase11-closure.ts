/**
 * V2.10 Phase 1.1 Closure：重试/唯一约束、Token 预算、取消与超时验证。
 *
 * 运行：npx tsx --env-file=.env scripts/verify-v210-phase11-closure.ts
 *
 * 真实 PostgreSQL；引擎调用注入 chat，不消耗真实模型 Token。
 * 测试场景在 finally 中清理；历史任务/证据/决策只读。
 */
export {};

import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { createCounterfactualScenario } from "@/lib/agent/counterfactual/counterfactual-scenario";
import {
  generateCounterfactualAnalysis,
  cancelCounterfactualAnalysis,
} from "@/lib/agent/counterfactual/counterfactual-engine";
import { resolveStageOutputBudget } from "@/lib/ai-agent/token-budget";

const TASK_ID = "cmxmyf0pz0002ez4gtlbawgo7";
const CITY = "440300";
const SOURCE_AI = "cmxmzl4nq0001ezu01wielkb7";
const REAL_ORDER_ANALYSIS = "cmxn1wtlr0001ezmsm3vcwx40";
const createdScenarioIds: string[] = [];
let pass = 0;
let fail = 0;

function ck(name: string, ok: boolean, detail = "") {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function expectReject(name: string, fn: () => Promise<unknown>, includes?: string) {
  try {
    await fn();
    ck(name, false, "未抛错");
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    ck(name, !includes || text.includes(includes), text.slice(0, 200));
  }
}

async function scenario(suffix: string, type = "investigation_order") {
  const created = await createCounterfactualScenario({
    taskId: TASK_ID,
    cityAdcode: CITY,
    sourceReflectionId: SOURCE_AI,
    scenarioType: type as never,
    title: `P1.1 Closure ${suffix} ${Date.now()}`,
    description: `Closure 测试场景 ${suffix}，未执行。`,
  });
  createdScenarioIds.push(created.scenario.id);
  return created.scenario;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForRunning(scenarioId: string, analysisId?: string) {
  for (let i = 0; i < 50; i += 1) {
    const row = await prisma.counterfactualAnalysis.findFirst({
      where: { scenarioId, status: "running", ...(analysisId ? { id: analysisId } : {}) },
      orderBy: { version: "desc" },
    });
    if (row) return row;
    await sleep(50);
  }
  throw new Error("等待 running 分析超时");
}

async function cleanup() {
  if (createdScenarioIds.length === 0) return;
  await prisma.counterfactualAnalysis.deleteMany({ where: { scenarioId: { in: createdScenarioIds } } });
  await prisma.counterfactualScenario.deleteMany({ where: { id: { in: createdScenarioIds } } });
}

async function main() {
  const validRow = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: REAL_ORDER_ANALYSIS } });
  const validOutput = JSON.stringify(validRow.structuredResult);

  // ---------- A2：配置上限只向下取小 ----------
  const budgetCases = [2048, 4096, 8192, 12000];
  for (const value of budgetCases) {
    const budget = resolveStageOutputBudget({
      stageName: "closing-test",
      modelMaxTokens: value,
      stageRequestedTokens: 8192,
      stageMinimumTokens: 1024,
    });
    ck(
      `A2 配置 ${value} 时有效输出=${Math.min(value, 8192)}，不抬高配置`,
      budget.effectiveMaxTokens === Math.min(value, 8192) && budget.modelMaxTokens === value,
      JSON.stringify(budget),
    );
  }
  await expectReject(
    "A2 配置 512 低于阶段最低预算时调用前拒绝",
    async () => resolveStageOutputBudget({ stageName: "closing-test", modelMaxTokens: 512, stageRequestedTokens: 8192, stageMinimumTokens: 1024 }),
    "当前模型配置上限",
  );
  ck(
    "A2 4096 配置被标记为受限，而不是悄悄提升到 8192",
    resolveStageOutputBudget({ stageName: "closing-test", modelMaxTokens: 4096, stageRequestedTokens: 8192, stageMinimumTokens: 1024 }).limitedByModelConfig === true,
  );

  // ---------- A1：失败重试、稳定 fingerprint、attempt/version ----------
  const retryScenario = await scenario("retry");
  let modelCalls = 0;
  const successChat = async () => {
    modelCalls += 1;
    return { content: validOutput, usage: { promptTokens: 11, completionTokens: 22 }, latencyMs: 1 };
  };
  const first = await generateCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: retryScenario.id,
    chat: (async () => {
      modelCalls += 1;
      throw new Error("INJECTED_FAILURE: first attempt");
    }) as never,
  });
  const failedRow = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: first.analysis.id } });
  ck(
    "A1 第一次失败创建 attempt=1 / version=1",
    first.status === "failed" && failedRow.attempt === 1 && failedRow.version === 1 && failedRow.inputFingerprint.length === 64,
    JSON.stringify({ status: first.status, attempt: failedRow.attempt, version: failedRow.version }),
  );
  const stableFingerprint = failedRow.inputFingerprint;

  const second = await generateCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: retryScenario.id,
    chat: successChat as never,
  });
  const successRow = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: second.analysis.id } });
  ck(
    "A1 同输入失败后重试创建 attempt=2 / version=2",
    second.status === "completed" && second.created === true && successRow.attempt === 2 && successRow.version === 2,
    JSON.stringify({ status: second.status, attempt: successRow.attempt, version: successRow.version }),
  );
  ck("A1 重试不改变 inputFingerprint", successRow.inputFingerprint === stableFingerprint, `${successRow.inputFingerprint.slice(0, 12)}`);
  ck(
    "A1 第一次失败记录完整保留",
    (await prisma.counterfactualAnalysis.findUnique({ where: { id: first.analysis.id } }))?.status === "failed",
  );

  const callsBeforeIdempotent = modelCalls;
  const idempotent = await generateCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: retryScenario.id,
    chat: (() => {
      throw new Error("should not be called");
    }) as never,
  });
  ck(
    "A1 普通同输入请求复用成功版本，不重复调用模型",
    idempotent.duplicate === true && idempotent.analysis.id === second.analysis.id && modelCalls === callsBeforeIdempotent,
  );

  const force = await generateCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: retryScenario.id,
    forceNewVersion: true,
    chat: successChat as never,
  });
  const forceRow = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: force.analysis.id } });
  ck(
    "A1 forceNewVersion 创建 attempt=3 / version=3，fingerprint 仍稳定",
    force.analysis.id !== second.analysis.id && forceRow.attempt === 3 && forceRow.version === 3 && forceRow.inputFingerprint === stableFingerprint,
    JSON.stringify({ attempt: forceRow.attempt, version: forceRow.version }),
  );

  // 4 个并发 force：第一个进入 running 后，其余必须复用，不得并行消耗模型。
  let gateRelease!: () => void;
  const gate = new Promise<void>((resolve) => {
    gateRelease = resolve;
  });
  let concurrentCalls = 0;
  const gateChat = async () => {
    concurrentCalls += 1;
    await gate;
    return { content: validOutput, usage: { promptTokens: 11, completionTokens: 22 }, latencyMs: 1 };
  };
  const promises = Array.from({ length: 4 }, () =>
    generateCounterfactualAnalysis({
      taskId: TASK_ID,
      cityAdcode: CITY,
      scenarioId: retryScenario.id,
      forceNewVersion: true,
      chat: gateChat as never,
    }),
  );
  await waitForRunning(retryScenario.id);
  // 给其余请求时间走到 prepare 的 running 检查，再释放第一个模型调用。
  await sleep(500);
  gateRelease();
  const concurrent = await Promise.all(promises);
  const concurrentIds = new Set(concurrent.map((x) => x.analysis.id));
  ck(
    "A1 4 个并发 force 只产生 1 次模型调用和 1 个新 attempt",
    concurrentCalls === 1 && concurrentIds.size === 1 && concurrent.every((x) => x.status === "running" || x.analysis.id === concurrent[0]?.analysis.id),
    `calls=${concurrentCalls} ids=${concurrentIds.size}`,
  );

  // 不同输入必须得到不同指纹/版本，而不是复用旧成功。
  const otherScenario = await scenario("different-input", "duplicate_elimination");
  const other = await generateCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: otherScenario.id,
    chat: successChat as never,
  });
  const otherRow = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: other.analysis.id } });
  ck(
    "A1 不同场景输入产生不同 fingerprint / attempt=1",
    otherRow.inputFingerprint !== stableFingerprint && otherRow.attempt === 1 && otherRow.version === 1,
    `${otherRow.inputFingerprint.slice(0, 12)}`,
  );

  const oldVersions = await prisma.counterfactualAnalysis.findMany({
    where: { scenarioId: retryScenario.id },
    orderBy: { version: "asc" },
    select: { version: true, status: true, attempt: true },
  });
  ck(
    "A1 旧成功/失败版本并行保留，未被覆盖",
    oldVersions.some((x) => x.status === "failed" && x.version === 1) &&
      oldVersions.some((x) => x.status === "completed" && x.version === 2) &&
      oldVersions.some((x) => x.status === "completed" && x.version === 3),
    JSON.stringify(oldVersions),
  );

  // ---------- A3：用户取消与超时区分 ----------
  const cancelScenario = await scenario("cancel");
  let cancelRelease!: () => void;
  const cancelGate = new Promise<void>((resolve) => {
    cancelRelease = resolve;
  });
  let cancelCalls = 0;
  const cancelChat = async () => {
    cancelCalls += 1;
    await cancelGate;
    return { content: validOutput, usage: { promptTokens: 5, completionTokens: 6 }, latencyMs: 1 };
  };
  const pending = generateCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: cancelScenario.id,
    chat: cancelChat as never,
  });
  const running = await waitForRunning(cancelScenario.id);
  const cancelled = await cancelCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: cancelScenario.id,
    analysisId: running.id,
    reason: "Closure 测试主动取消",
    actor: "admin",
  });
  ck("A3 主动取消写 cancelled 状态和审计原因", cancelled.status === "cancelled" && cancelled.validationStatus === "cancelled");
  const secondCancel = await cancelCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: cancelScenario.id,
    analysisId: running.id,
    actor: "admin",
  });
  ck("A3 并发/重复取消幂等", secondCancel.status === "cancelled");
  cancelRelease();
  const afterCancel = await pending;
  const cancelledRow = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: running.id } });
  ck(
    "A3 取消后模型返回不得写入成功结果",
    afterCancel.status === "cancelled" && cancelledRow.status === "cancelled" && cancelledRow.validationStatus === "cancelled" && cancelCalls === 1,
    JSON.stringify({ status: afterCancel.status, row: cancelledRow.status, calls: cancelCalls }),
  );

  const timeoutScenario = await scenario("timeout");
  const timedOut = await generateCounterfactualAnalysis({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: timeoutScenario.id,
    chat: (async () => {
      throw new Error("TIMEOUT: 模型调用超时");
    }) as never,
  });
  const timeoutRow = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: timedOut.analysis.id } });
  ck(
    "A3 模型超时记为 failed，不伪装成用户取消",
    timedOut.status === "failed" && timeoutRow.status === "failed" && timeoutRow.validationStatus === "error" && !String(timeoutRow.errorMessage ?? "").includes("用户主动取消"),
    JSON.stringify({ status: timedOut.status, row: timeoutRow.status, error: timeoutRow.errorMessage }),
  );

  console.log(`\n结果：${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
  });
