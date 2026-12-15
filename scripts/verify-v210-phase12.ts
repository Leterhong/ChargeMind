/**
 * V2.10 Phase 1.2 服务层验收：审批、执行计划、执行引擎、结果/效果/经验。
 *
 * 约束：
 * - 使用真实 PostgreSQL 和新表；历史调查表只读。
 * - 执行引擎测试使用注入 toolRunner（isSimulated=true），不得称为真实工具执行。
 * - 真实工具注册表另做只读工具调用验收。
 * - 不调用真实模型。
 */
import { prisma } from "@/lib/prisma";
import { runTool, TOOL_DEFS, type ToolContext, type ToolName } from "@/lib/ai-agent/tools";
import type { AgentRequirement, ToolExecutionResult } from "@/lib/ai-agent/types";
import {
  buildExecutionPlan,
  type ExecutionLimits,
} from "@/lib/agent/execution/strategy-execution-plan";
import {
  createStrategyApproval,
  decideStrategyApproval,
  cancelStrategyApproval,
  getStrategyApproval,
} from "@/lib/agent/execution/strategy-approval";
import {
  createStrategyExecution,
  runStrategyExecution,
  cancelStrategyExecution,
  getStrategyExecution,
} from "@/lib/agent/execution/strategy-execution";
import { listStrategyLearningRecords, getStrategyLearningRecord } from "@/lib/agent/execution/strategy-learning";
import type { AlternativePlan } from "@/lib/agent/counterfactual/counterfactual-types";

const TASK_ID = "cmxmyf0pz0002ez4gtlbawgo7";
const CITY = "440300";
const SCENARIO = "cmxn1ptf20001ezr8g0nca4jq";
const ANALYSIS = "cmxn1wtlr0001ezmsm3vcwx40";
const TAG_PREFIX = "verify-phase12";
const DEFAULT_LIMITS: ExecutionLimits = { allowScopeExpansion: false, maxToolCalls: 28, maxDurationMs: 120_000 };

let passed = 0;
let failed = 0;

function check(label: string, condition: boolean, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`PASS ${label}`);
  } else {
    failed += 1;
    console.error(`FAIL ${label}${detail ? ` :: ${detail}` : ""}`);
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function expectReject(label: string, fn: () => Promise<unknown>, fragment: string) {
  try {
    await fn();
    check(label, false, "没有抛出错误");
  } catch (e) {
    const msg = errorMessage(e);
    check(label, msg.includes(fragment), msg);
  }
}

async function cleanup() {
  const approvals = await prisma.strategyApproval.findMany({
    where: { requestedBy: { startsWith: TAG_PREFIX } },
    select: { id: true },
  });
  const approvalIds = approvals.map((a) => a.id);
  if (approvalIds.length === 0) return;
  const executions = await prisma.strategyExecution.findMany({
    where: { approvalId: { in: approvalIds } },
    select: { id: true },
  });
  const executionIds = executions.map((e) => e.id);
  if (executionIds.length > 0) {
    await prisma.strategyLearningRecord.deleteMany({ where: { executionId: { in: executionIds } } });
  }
  await prisma.strategyApproval.deleteMany({ where: { id: { in: approvalIds } } });
}

async function freshApproval(tag: string, limits: ExecutionLimits = DEFAULT_LIMITS, expiresAt: Date | null = null) {
  const result = await createStrategyApproval({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: SCENARIO,
    analysisId: ANALYSIS,
    requestedBy: `${TAG_PREFIX}-${tag}`,
    executionLimits: limits,
    expiresAt,
  });
  if (!result.created && !result.approval.requestedBy.startsWith(`${TAG_PREFIX}-`)) {
    throw new Error(`拒绝复用非测试审批 ${result.approval.id}（requestedBy=${result.approval.requestedBy}）`);
  }
  return result.approval;
}

async function approvedApproval(tag: string, limits: ExecutionLimits = DEFAULT_LIMITS) {
  const approval = await freshApproval(tag, limits);
  await decideStrategyApproval({
    taskId: TASK_ID,
    cityAdcode: CITY,
    scenarioId: SCENARIO,
    approvalId: approval.id,
    action: "approve",
    note: "Phase 1.2 验收审批",
    decidedBy: `${TAG_PREFIX}-approver`,
  });
  return approval;
}

function executionOf(approval: { id: string; taskId: string; cityAdcode: string; scenarioId: string }) {
  return createStrategyExecution({
    taskId: approval.taskId,
    cityAdcode: approval.cityAdcode,
    scenarioId: approval.scenarioId,
    approvalId: approval.id,
    createdBy: `${TAG_PREFIX}-executor`,
  });
}

function fakeResult(tool: string): ToolExecutionResult {
  return {
    summary: `注入结果：${tool}`,
    data: { injected: true, tool },
    evidence: { kind: "verify_injected", label: "验收注入", source: "verify-phase12", sourceId: "injected" },
    citations: [`verify-phase12:${tool}`],
  };
}

async function runTest(name: string, fn: () => Promise<void>) {
  await cleanup();
  try {
    await fn();
  } catch (e) {
    failed += 1;
    console.error(`FAIL ${name} 未捕获异常 :: ${errorMessage(e)}`);
  } finally {
    await cleanup();
  }
}

async function historyCounts() {
  const [
    agentTask, strategyPlan, strategyTask, agentToolCall, agentEvidence,
    evidenceHypothesisRelation, investigationHypothesis, decisionHypothesis,
    agentDecision, decisionRevision, strategyReflection, counterfactualAnalysis, counterfactualScenario,
  ] = await Promise.all([
    prisma.agentTask.count(), prisma.strategyPlan.count(), prisma.strategyTask.count(),
    prisma.agentToolCall.count(), prisma.agentEvidence.count(), prisma.evidenceHypothesisRelation.count(),
    prisma.investigationHypothesis.count(), prisma.decisionHypothesis.count(), prisma.agentDecision.count(),
    prisma.decisionRevision.count(), prisma.strategyReflection.count(), prisma.counterfactualAnalysis.count(),
    prisma.counterfactualScenario.count(),
  ]);
  return {
    agentTask, strategyPlan, strategyTask, agentToolCall, agentEvidence,
    evidenceHypothesisRelation, investigationHypothesis, decisionHypothesis,
    agentDecision, decisionRevision, strategyReflection, counterfactualAnalysis, counterfactualScenario,
  };
}

function planInput(alternativePlan: unknown, limits: ExecutionLimits = DEFAULT_LIMITS) {
  return {
    scenarioId: SCENARIO,
    approvalId: `${TAG_PREFIX}-plan`,
    analysisId: ANALYSIS,
    analysisVersion: 4,
    analysisInputFingerprint: "verify-fingerprint",
    baselineFingerprint: "verify-baseline",
    alternativePlan,
    executionLimits: limits,
  };
}

async function main() {
  const realApproval = await prisma.strategyApproval.findFirst({
    where: {
      taskId: TASK_ID,
      cityAdcode: CITY,
      scenarioId: SCENARIO,
      analysisId: ANALYSIS,
      status: { in: ["pending", "approved"] },
      requestedBy: { not: { startsWith: `${TAG_PREFIX}-` } },
    },
    select: { id: true, status: true, requestedBy: true },
  });
  if (realApproval) {
    throw new Error(
      `检测到非测试审批 ${realApproval.id}（status=${realApproval.status}, requestedBy=${realApproval.requestedBy}）。` +
      `本脚本必须在独立测试库或空审批槽运行；已中止，未修改任何记录。`,
    );
  }
  await cleanup();
  const beforeHistory = await historyCounts();

  await runTest("审批 pending 不能创建执行", async () => {
    const approval = await freshApproval("pending");
    check("pending 审批状态正确", approval.status === "pending");
    await expectReject("pending 方案不能执行", () => executionOf(approval), "approved");
  });

  await runTest("审批 rejected 不能创建执行", async () => {
    const approval = await freshApproval("rejected");
    const decision = await decideStrategyApproval({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, approvalId: approval.id,
      action: "reject", note: "验收拒绝", decidedBy: `${TAG_PREFIX}-approver`,
    });
    check("拒绝状态正确", decision.approval.status === "rejected");
    await expectReject("被拒绝方案不能执行", () => executionOf(approval), "approved");
  });

  await runTest("审批幂等与批准绑定", async () => {
    const a1 = await freshApproval("idempotent");
    const a2 = await freshApproval("idempotent");
    check("重复审批申请复用同一条 pending", a1.id === a2.id);
    const d1 = await decideStrategyApproval({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, approvalId: a1.id,
      action: "approve", note: "第一次批准", decidedBy: `${TAG_PREFIX}-approver`,
    });
    const d2 = await decideStrategyApproval({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, approvalId: a1.id,
      action: "approve", note: "重复批准", decidedBy: `${TAG_PREFIX}-approver-2`,
    });
    check("批准状态绑定 analysis/version/fingerprint", d1.approval.status === "approved" && d1.approval.analysisId === ANALYSIS && d1.approval.analysisVersion === 4);
    check("重复批准不改变审批人", d2.changed === false);
    const execution = await createStrategyExecution({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, approvalId: a1.id, createdBy: `${TAG_PREFIX}-executor`,
    });
    check("已批准方案可创建执行", execution.created && execution.execution.status === "pending");
  });

  await runTest("旧分析版本不能冒充新批准", async () => {
    const approval = await approvedApproval("stale");
    await prisma.strategyApproval.update({ where: { id: approval.id }, data: { analysisVersion: 3 } });
    await expectReject("版本不一致拒绝执行", () => executionOf(approval), "版本或 fingerprint");
  });

  await runTest("跨任务/跨城市审批拒绝", async () => {
    const approval = await freshApproval("scope");
    await expectReject("跨任务读取拒绝", () => getStrategyApproval({
      taskId: "cmxmyf0pz0002ez4gtlbawgo8", cityAdcode: CITY, scenarioId: SCENARIO, approvalId: approval.id,
    }), "不属于当前任务");
    await expectReject("跨城市读取拒绝", () => getStrategyApproval({
      taskId: TASK_ID, cityAdcode: "440100", scenarioId: SCENARIO, approvalId: approval.id,
    }), "不属于当前任务");
  });

  await runTest("审批过期与取消", async () => {
    const expired = await freshApproval("expired", DEFAULT_LIMITS, new Date(Date.now() - 1000));
    const expiredDecision = await decideStrategyApproval({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, approvalId: expired.id,
      action: "approve", note: "过期测试", decidedBy: `${TAG_PREFIX}-approver`,
    });
    check("过期审批不可批准", expiredDecision.changed === false && expiredDecision.approval.status === "expired");
    await expectReject("过期审批不能执行", () => executionOf(expired), "approved");

    const cancelled = await freshApproval("cancel-approval");
    const cancelledRow = await cancelStrategyApproval({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, approvalId: cancelled.id });
    check("审批可主动取消", cancelledRow.status === "cancelled");
    await expectReject("已取消审批不能执行", () => executionOf(cancelled), "approved");
  });

  await runTest("执行计划：真实工具/依赖/预算/范围校验", async () => {
    const analysis = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: ANALYSIS } });
    const plan = structuredClone(analysis.alternativePlan) as unknown as AlternativePlan;
    const valid = await buildExecutionPlan(planInput(plan));
    check("真实订单计划可执行", valid.executable && valid.steps.length === 20, JSON.stringify(valid.blockedReasons));
    check("执行计划是独立快照", valid.schemaVersion === "v210-phase1.2-execution-plan" && valid.steps.every((s) => s.status === "ready"));

    const badToolPlan = structuredClone(plan);
    const firstTask = badToolPlan.tasks[0];
    if (!firstTask) throw new Error("验收计划缺少任务");
    firstTask.requiredTools = ["__verify_unknown_tool__"];
    const badTool = await buildExecutionPlan(planInput(badToolPlan));
    check("未知工具被拒绝", !badTool.executable && badTool.blockedReasons.some((r) => r.includes("不存在于真实工具注册表")));

    const addTask = structuredClone(firstTask);
    addTask.proposedTaskId = "ALT_VERIFY";
    addTask.baselineStrategyId = null;
    addTask.action = "add";
    addTask.title = "验收新增任务";
    addTask.requiredTools = ["analyze_density"];
    addTask.dependencies = ["S1"];
    const missingArgsPlan = structuredClone(plan);
    missingArgsPlan.tasks.push(addTask);
    const missingArgs = await buildExecutionPlan(planInput(missingArgsPlan));
    check("缺少可审计参数的新增任务被 blocked", !missingArgs.executable && missingArgs.blockedReasons.some((r) => r.includes("没有可审计的历史参数")));

    const budget = await buildExecutionPlan(planInput(plan, { ...DEFAULT_LIMITS, maxToolCalls: 1 }));
    check("超工具预算被拒绝", !budget.executable && budget.blockedReasons.some((r) => r.includes("超过审批上限")));

    const scopePlan = structuredClone(plan);
    scopePlan.constraintsCheck.withinOriginalScope = false;
    const scope = await buildExecutionPlan(planInput(scopePlan, { ...DEFAULT_LIMITS, allowScopeExpansion: false }));
    check("未批准的 scope expansion 被拒绝", !scope.executable && scope.blockedReasons.some((r) => r.includes("scope expansion")));

    const invalidArgs = TOOL_DEFS.analyze_density.schema.safeParse({ gridM: 100 });
    check("工具参数 Zod Schema 拒绝非法 gridM", !invalidArgs.success);
    await expectReject("未知工具调用被拒绝", () => runTool("__verify_unknown_tool__" as ToolName, {}, {} as ToolContext), "未知工具");
  });

  await runTest("执行成功、真实结果区分与经验沉淀", async () => {
    const approval = await approvedApproval("success");
    const created = await executionOf(approval);
    check("成功执行初始 pending", created.created && created.execution.status === "pending");
    const calls: string[] = [];
    const result = await runStrategyExecution({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id,
      toolRunner: async (tool) => { calls.push(tool); return fakeResult(tool); },
    });
    check("执行 completed", result.executed && result.execution.status === "completed", result.execution.status);
    check("所有步骤真实落审计（注入标记）", result.calls.length === 20 && result.calls.every((c) => c.status === "ok" && c.isSimulated === true));
    const detail = await getStrategyExecution({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id });
    check("outcome 为 observed", detail.outcome?.status === "observed");
    const actual = detail.outcome?.actualMetrics as Record<string, unknown> | null;
    check("实际调用数来自 StrategyExecutionCall", (actual?.toolCalls as { value?: number } | undefined)?.value === 20);
    check("未把工具结果冒充证据", (actual?.evidenceProduced as { status?: string } | undefined)?.status === "unknown");
    check("执行前后任务状态被记录", Boolean(detail.execution.taskStatusBefore) && Boolean(detail.execution.taskStatusAfter), `${detail.execution.taskStatusBefore}->${detail.execution.taskStatusAfter}`);
    check("效果不使用 validated_improved", detail.effectiveness?.result !== "validated_improved");
    const learningRow = detail.learningRecords[0];
    check("经验只能 candidate", detail.learningRecords.length === 1 && learningRow?.status === "candidate");
    const learning = await listStrategyLearningRecords({ taskId: TASK_ID, cityAdcode: CITY });
    check("经验列表可查询", learning.length >= 1);
    if (!learningRow) throw new Error("成功执行没有生成经验");
    const one = await getStrategyLearningRecord({ taskId: TASK_ID, cityAdcode: CITY, learningId: learningRow.id });
    check("经验详情可查询", one.status === "candidate" && one.validationStatus === "candidate");
    check("注入执行不写历史 AgentToolCall", calls.length === 20);
  });

  await runTest("部分成功不能伪装全部成功", async () => {
    const approval = await approvedApproval("partial");
    const created = await executionOf(approval);
    let n = 0;
    const result = await runStrategyExecution({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id,
      toolRunner: async (tool) => { n += 1; if (n === 2) throw new Error("验收注入工具失败"); return fakeResult(tool); },
    });
    check("部分成功状态", result.execution.status === "partially_completed", result.execution.status);
    check("失败调用保留审计", result.calls.some((c) => c.status === "error" && c.errorMessage?.includes("验收注入工具失败")));
    check("部分成功仍有成功审计", result.calls.filter((c) => c.status === "ok").length > 0);
    const detail = await getStrategyExecution({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id });
    check("部分成功效果不是 validated_improved", detail.effectiveness?.result !== "validated_improved");
  });

  await runTest("全部工具失败不生成经验", async () => {
    const approval = await approvedApproval("allfail");
    const created = await executionOf(approval);
    const result = await runStrategyExecution({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id,
      toolRunner: async () => { throw new Error("验收全失败"); },
    });
    check("全失败状态 failed", result.execution.status === "failed");
    const detail = await getStrategyExecution({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id });
    check("全失败效果 insufficient_data", detail.effectiveness?.result === "insufficient_data");
    check("全失败不生成经验", detail.learningRecords.length === 0);
  });

  await runTest("取消后不再执行后续工具且不写成功结果", async () => {
    const approval = await approvedApproval("cancel");
    const created = await executionOf(approval);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const runPromise = runStrategyExecution({
      taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id,
      toolRunner: async (tool) => {
        started();
        await gate;
        return fakeResult(tool);
      },
    });
    await startedPromise;
    await cancelStrategyExecution({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id });
    release();
    const result = await runPromise;
    check("取消状态 cancelled", result.execution.status === "cancelled");
    check("取消后所有调用均非成功", result.calls.every((c) => c.status === "cancelled"), JSON.stringify(result.calls.map((c) => c.status)));
    const detail = await getStrategyExecution({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: created.execution.id });
    check("取消不生成经验", detail.learningRecords.length === 0);
  });

  await runTest("并发创建不重复、并发运行不重复调用", async () => {
    const approval = await approvedApproval("concurrent");
    const [a, b] = await Promise.all([executionOf(approval), executionOf(approval)]);
    check("并发创建只产生一个执行", [a.created, b.created].filter(Boolean).length === 1 && a.execution.id === b.execution.id, `${a.created}/${b.created}`);
    let calls = 0;
    const runner = async (tool: string) => { calls += 1; return fakeResult(tool); };
    const [r1, r2] = await Promise.all([
      runStrategyExecution({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: a.execution.id, toolRunner: runner }),
      runStrategyExecution({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: a.execution.id, toolRunner: runner }),
    ]);
    check("并发运行只执行一次", [r1.executed, r2.executed].filter(Boolean).length === 1, `${r1.executed}/${r2.executed}`);
    check("并发运行不重复调用工具", calls === 20, String(calls));
    const detail = await getStrategyExecution({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: SCENARIO, executionId: a.execution.id });
    check("执行审计步骤唯一", detail.calls.length === 20);
  });

  await runTest("真实工具注册表只读调用", async () => {
    const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: TASK_ID } });
    const ctx: ToolContext = {
      taskId: task.id,
      cityAdcode: task.cityAdcode,
      cityName: "深圳",
      requirement: task.requirement as unknown as AgentRequirement,
      artifacts: {},
    };
    const dataset = await runTool("get_city_dataset", {}, ctx);
    check("真实 get_city_dataset 返回真实摘要", typeof dataset.summary === "string" && dataset.summary.length > 0, dataset.summary);
    check("真实工具证据来源为 CityDataset", dataset.evidence.kind === "dataset" && dataset.evidence.source === "CityDataset");
    await expectReject("真实注册表拒绝非法参数", () => runTool("analyze_density", { gridM: 100 }, ctx), "greater than or equal to 250");
  });

  const afterHistory = await historyCounts();
  check("历史调查表前后计数不变", JSON.stringify(beforeHistory) === JSON.stringify(afterHistory), `${JSON.stringify(beforeHistory)} -> ${JSON.stringify(afterHistory)}`);

  console.log(`\nPhase 1.2 service verification: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => { await cleanup(); await prisma.$disconnect(); });
