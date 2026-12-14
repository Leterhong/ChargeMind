/**
 * V2.10 Phase 1.1：反事实服务层验证（真实 PostgreSQL）。
 *
 * 运行：npx tsx --env-file=.env scripts/verify-v210-phase1-1-services.ts
 *
 * 说明：
 * - 使用真实任务 cmxmyf0pz0002ez4gtlbawgo7 与真实 AI 复盘 cmxmzl4nq0001ezu01wielkb7；
 * - 使用真实 completed 分析的 structuredResult 作为合法基线输出，再做恶意变体；
 * - 引擎用例通过注入 chat 验证幂等/版本/失败审计，不消耗真实模型；
 * - 测试创建的场景/分析在 finally 中清理，不触碰历史任务、证据、决策。
 */
export {};

import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import {
  buildCounterfactualContext,
  createCounterfactualScenario,
  getCounterfactualAnalysis,
} from "@/lib/agent/counterfactual/counterfactual-scenario";
import { generateCounterfactualAnalysis } from "@/lib/agent/counterfactual/counterfactual-engine";
import { COUNTERFACTUAL_OUTPUT_SCHEMA } from "@/lib/agent/counterfactual/counterfactual-schema";
import { normalizeCounterfactualRaw } from "@/lib/agent/counterfactual/counterfactual-normalize";
import { validateCounterfactualOutput } from "@/lib/agent/counterfactual/counterfactual-validator";

const TASK_ID = "cmxmyf0pz0002ez4gtlbawgo7";
const CITY = "440300";
const SOURCE_AI = "cmxmzl4nq0001ezu01wielkb7";
const SOURCE_DETERMINISTIC = "cmxmzmbpu00rjezzgvi6db9ix";
const REAL_ORDER_ANALYSIS = "cmxn1wtlr0001ezmsm3vcwx40";
const createdScenarioIds: string[] = [];
let pass = 0;
let fail = 0;
function ck(name: string, ok: boolean, detail = "") {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}
async function expectReject(name: string, fn: () => Promise<unknown>, mustInclude?: string) {
  try {
    await fn();
    ck(name, false, "未抛错");
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    ck(name, !mustInclude || text.includes(mustInclude), text.slice(0, 160));
  }
}
function clone<T>(v: T): T { return structuredClone(v); }
function removeEmptyStringsDeep(value: unknown): void {
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i -= 1) {
      const item = value[i];
      if (item === "") value.splice(i, 1);
      else removeEmptyStringsDeep(item);
    }
    return;
  }
  if (value && typeof value === "object") for (const v of Object.values(value as Record<string, unknown>)) removeEmptyStringsDeep(v);
}
function replaceStringDeep(value: unknown, from: string, to: string): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (typeof value[i] === "string") value[i] = (value[i] as string).split(from).join(to);
      else replaceStringDeep(value[i], from, to);
    }
    return;
  }
  if (!value || typeof value !== "object") return;
  const obj = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") obj[k] = v.split(from).join(to);
    else replaceStringDeep(v, from, to);
  }
}

async function createTestScenario(type: string, suffix: string, assumptions?: string[], constraints?: string[]) {
  const r = await createCounterfactualScenario({
    taskId: TASK_ID, cityAdcode: CITY, sourceReflectionId: SOURCE_AI,
    scenarioType: type as never,
    title: `P1.1 服务测试 ${suffix}`,
    description: `服务层测试场景 ${suffix}，未执行。`,
    assumptions,
    constraints,
  });
  createdScenarioIds.push(r.scenario.id);
  return r;
}

async function cleanup() {
  if (createdScenarioIds.length === 0) return;
  await prisma.counterfactualAnalysis.deleteMany({ where: { scenarioId: { in: createdScenarioIds } } });
  await prisma.counterfactualScenario.deleteMany({ where: { id: { in: createdScenarioIds } } });
}

async function main() {
  const baseline0 = await buildCounterfactualContext((await createTestScenario("investigation_order", "baseline")).scenario.id);
  ck(
    "P1.1-S1 真实基线稳定：15 任务/20 调用/20 证据/11 假设",
    baseline0.baseline.tasks.length === 15 && baseline0.baseline.toolCalls.length === 20 &&
      baseline0.baseline.evidence.length === 20 && baseline0.baseline.hypotheses.length === 11,
    `${baseline0.baseline.tasks.length}/${baseline0.baseline.toolCalls.length}/${baseline0.baseline.evidence.length}/${baseline0.baseline.hypotheses.length}`,
  );
  ck(
    "P1.1-S1b 来源快照指纹被校验且为 64 位",
    baseline0.baseline.baselineFingerprint.length === 64 &&
      baseline0.baseline.sourceReflectionId === SOURCE_AI &&
      baseline0.baseline.observedMetrics.exactDuplicateCallCount.value === 6,
    baseline0.baseline.baselineFingerprint.slice(0, 12),
  );
  const baseline1 = await buildCounterfactualContext((await createTestScenario("investigation_order", "baseline-repeat")).scenario.id);
  ck(
    "P1.1-S2 基线确定性可重复",
    baseline1.baseline.baselineFingerprint === baseline0.baseline.baselineFingerprint &&
      JSON.stringify(baseline1.baseline.observedMetrics) === JSON.stringify(baseline0.baseline.observedMetrics),
  );

  const dupCtx = await buildCounterfactualContext((await createTestScenario("duplicate_elimination", "dup")).scenario.id);
  ck(
    "P1.1-S3 完全重复识别：5 组/7 对/可移除 6 次",
    dupCtx.baseline.duplicateAnalysis.exactGroups.length === 5 &&
      dupCtx.baseline.duplicateAnalysis.summary.exact_duplicate === 7 &&
      dupCtx.alternativePlan.removedDuplicateCalls.length === 6,
    JSON.stringify(dupCtx.baseline.duplicateAnalysis.summary),
  );
  ck(
    "P1.1-S3b 重复调用已映射为 strategyId，且任务删除正确",
    dupCtx.alternativePlan.removedDuplicateCalls.every((x) => !x.strategyTaskId?.startsWith("cmx")) &&
      dupCtx.alternativePlan.tasks.filter((t) => t.action === "remove").map((t) => t.proposedTaskId).sort().join(",") === "M2,S8",
    dupCtx.alternativePlan.removedDuplicateCalls.map((x) => x.strategyTaskId).join(","),
  );
  ck(
    "P1.1-S3c 去重计划计数：13 任务/14 调用",
    dupCtx.alternativePlan.tasks.filter((t) => t.action !== "remove").length === 13 &&
      Number(dupCtx.context.deterministicComparison.alternativeMetrics.plannedToolCallCount.value) === 14,
    `${dupCtx.alternativePlan.tasks.filter((t) => t.action !== "remove").length}/${dupCtx.context.deterministicComparison.alternativeMetrics.plannedToolCallCount.value}`,
  );
  ck(
    "P1.1-S3d 相似查询/未知重复不自动删除",
    dupCtx.baseline.duplicateAnalysis.summary.similar_query === 5 &&
      dupCtx.baseline.duplicateAnalysis.summary.unknown === 1 &&
      dupCtx.alternativePlan.removedDuplicateCalls.every((x) => x.reason.includes("完全重复")),
  );

  const orderCtx = await buildCounterfactualContext((await createTestScenario("investigation_order", "order")).scenario.id);
  ck(
    "P1.1-S4 顺序场景：发生重排且不允许 improved",
    orderCtx.alternativePlan.changedItems.length > 0 &&
      orderCtx.context.deterministicComparison.eligibility.allowedResults.includes("potentially_improved") &&
      !orderCtx.context.deterministicComparison.eligibility.allowedResults.includes("improved"),
    orderCtx.context.deterministicComparison.eligibility.allowedResults.join(","),
  );
  const scopeCtx = await buildCounterfactualContext((await createTestScenario("investigation_scope", "scope")).scenario.id);
  ck(
    "P1.1-S5 扩大范围：新增 ALT_SCOPE_1 且标记超出原范围/需人工批准",
    scopeCtx.alternativePlan.tasks.some((t) => t.proposedTaskId === "ALT_SCOPE_1" && t.action === "add") &&
      scopeCtx.alternativePlan.constraintsCheck.withinOriginalScope === false &&
      scopeCtx.alternativePlan.constraintsCheck.requiresHumanApproval === true,
  );
  const toolCtx = await buildCounterfactualContext((await createTestScenario("tool_selection", "tool")).scenario.id);
  ck(
    "P1.1-S6 工具替换：真实工具且标记 replace_tool",
    toolCtx.alternativePlan.changedItems.some((x) => x.changeType === "replace_tool") &&
      toolCtx.alternativePlan.tasks.some((t) => t.action === "replace_tool"),
  );
  const gapCtx = await buildCounterfactualContext((await createTestScenario("evidence_gap", "gap")).scenario.id);
  ck(
    "P1.1-S7 证据缺口：ALT_GAP_1 使用真实工具、未执行",
    gapCtx.alternativePlan.tasks.some((t) => t.proposedTaskId === "ALT_GAP_1" && t.action === "add" &&
      t.requiredTools.every((x) => gapCtx.context.toolCatalog.some((tool) => tool.name === x))) &&
      gapCtx.alternativePlan.planningStatus === "not_executed",
  );
  const branchCtx = await buildCounterfactualContext((await createTestScenario("strategy_branch", "branch")).scenario.id);
  ck(
    "P1.1-S8 策略分支：两个未执行分支",
    branchCtx.alternativePlan.branches.length === 2 &&
      branchCtx.alternativePlan.branches.every((b) => b.tasks.length === 15),
  );
  ck(
    "P1.1-S9 指标状态：基线 observed，替代不得 observed",
    Object.values(gapCtx.baseline.observedMetrics).every((m) => m.status === "observed") &&
      gapCtx.context.deterministicComparison.dimensions.every((d) => d.alternative.status !== "observed"),
  );

  await expectReject(
    "P1.1-S10 拒绝确定性复盘作为来源",
    () => createCounterfactualScenario({ taskId: TASK_ID, cityAdcode: CITY, sourceReflectionId: SOURCE_DETERMINISTIC, scenarioType: "investigation_order" }),
    "completed",
  );

  const idempotentA = await createTestScenario("investigation_order", "idem", ["测试假设"], ["测试约束"]);
  const idempotentB = await createCounterfactualScenario({
    taskId: TASK_ID, cityAdcode: CITY, sourceReflectionId: SOURCE_AI, scenarioType: "investigation_order",
    title: "P1.1 服务测试 idem", description: "服务层测试场景 idem，未执行。",
    assumptions: ["测试假设"], constraints: ["测试约束"],
  });
  ck(
    "P1.1-S11 场景幂等：同输入返回同一场景",
    idempotentB.created === false && idempotentB.scenario.id === idempotentA.scenario.id,
  );

  const realRow = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: REAL_ORDER_ANALYSIS } });
  const validOutput = clone(realRow.structuredResult) as Record<string, unknown>;
  const orderParsed = COUNTERFACTUAL_OUTPUT_SCHEMA.safeParse(normalizeCounterfactualRaw(validOutput, orderCtx.context));
  ck("P1.1-S12 合法输出可解析", orderParsed.success, orderParsed.success ? "" : JSON.stringify(orderParsed.error.issues).slice(0, 500));
  if (orderParsed.success) {
    const validation = validateCounterfactualOutput(orderParsed.data, orderCtx.context);
    ck("P1.1-S12b 合法输出通过事实校验", validation.ok, JSON.stringify(validation.errors).slice(0, 600));
  }

  const mutations: Array<[string, (v: any) => void, string]> = [
    ["P1.1-S13 拒绝虚构 taskId", (v) => { v.observed_facts[0].relatedTaskIds = ["cmx_fake_task"]; }, "UNKNOWN_TASK_ID"],
    ["P1.1-S14 拒绝虚构 evidenceId", (v) => { v.observed_facts[0].relatedEvidenceIds = ["cmx_fake_evidence"]; }, "UNKNOWN_EVIDENCE_ID"],
    ["P1.1-S15 拒绝替代指标写成 observed", (v) => { v.comparison.dimensions[0].alternative.status = "observed"; }, "ALTERNATIVE_AS_OBSERVED"],
    ["P1.1-S16 拒绝改写历史决策", (v) => { v.decision_check.decisionChange = "changed"; }, "SCHEMA_INVALID"],
    ["P1.1-S17 拒绝虚构工具", (v) => { v.recommendations[0].proposedTool = "fake_tool"; v.recommendations[0].toolAvailability = "available"; }, "UNKNOWN_TOOL"],
    ["P1.1-S18 拒绝 ROI/收益", (v) => { v.recommendations[0].expectedBenefit = "预计 ROI 为 30%，节省 20% 成本"; }, "FABRICATED_FINANCIAL"],
    ["P1.1-S19 拒绝快照外百分比", (v) => { v.simulated_outcomes[0].statement += " 可节省 37%。"; }, "UNSUPPORTED_PERCENTAGE"],
    ["P1.1-S20 拒绝把未覆盖假设写成已验证", (v) => {
      replaceStringDeep(v, "H8", "");
      removeEmptyStringsDeep(v);
      v.alternative_plan.taskChanges = [{
        baselineStrategyId: "S1", proposedTaskId: "S1", action: "keep",
        title: "保持数据基线", rationale: "未执行。", requiredTools: [], hypothesisCode: null,
      }];
      v.answers = v.answers.map((a: any, i: number) => ({ ...a, answer: i === 0 ? "H8 已经验证成立。" : "这一段不含假设代码。" }));
    }, "HYPOTHESIS_STATUS_EXAGGERATED"],
  ];
  for (const [name, mutate, code] of mutations) {
    const bad = clone(validOutput); mutate(bad);
    const parsed = COUNTERFACTUAL_OUTPUT_SCHEMA.safeParse(normalizeCounterfactualRaw(bad, orderCtx.context));
    if (!parsed.success) {
      ck(name, code === "SCHEMA_INVALID", JSON.stringify(parsed.error.issues).slice(0, 200));
      continue;
    }
    const v = validateCounterfactualOutput(parsed.data, orderCtx.context);
    ck(name, v.errors.some((e) => e.code === code), v.errors.map((e) => e.code).join(","));
  }

  const before = {
    tasks: await prisma.strategyTask.count({ where: { planId: "cmxmyf0ra0004ez4g0tkltmcv" } }),
    evidence: await prisma.agentEvidence.count({ where: { taskId: TASK_ID } }),
    revisions: await prisma.decisionRevision.count({ where: { taskId: TASK_ID } }).catch(() => -1),
  };

  const engineScenario = await createTestScenario("investigation_order", "engine");
  let calls = 0;
  let delayed = false;
  const mockChat = async () => {
    calls += 1;
    if (delayed) await new Promise((r) => setTimeout(r, 2000));
    return { content: JSON.stringify(validOutput), usage: { promptTokens: 111, completionTokens: 222 }, latencyMs: 1 };
  };
  const first = await generateCounterfactualAnalysis({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: engineScenario.scenario.id, chat: mockChat as never });
  ck("P1.1-S21 引擎成功持久化", first.status === "completed" && first.analysis.validationStatus === "ok" && Boolean(first.analysis.structuredResult));
  const second = await generateCounterfactualAnalysis({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: engineScenario.scenario.id, chat: mockChat as never });
  ck("P1.1-S22 同输入幂等，不重复调用模型", second.duplicate === true && second.analysis.id === first.analysis.id && calls === 1);
  const third = await generateCounterfactualAnalysis({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: engineScenario.scenario.id, forceNewVersion: true, chat: mockChat as never });
  ck("P1.1-S23 force 创建新版本且旧版本保留", third.analysis.version === 2 && third.analysis.id !== first.analysis.id && calls === 2);
  const old = await getCounterfactualAnalysis({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: engineScenario.scenario.id, version: 1 });
  ck("P1.1-S24 旧版本可按 version 读取", old.id === first.analysis.id && old.status === "completed");

  const failScenario = await createTestScenario("investigation_order", "engine-fail");
  const invalid = await generateCounterfactualAnalysis({
    taskId: TASK_ID, cityAdcode: CITY, scenarioId: failScenario.scenario.id,
    chat: (async () => ({ content: "{not-json", usage: { promptTokens: 1, completionTokens: 2 }, latencyMs: 1 })) as never,
  });
  ck("P1.1-S25 非法 JSON 失败审计保留 raw", invalid.status === "validation_failed" && Boolean(invalid.analysis.rawModelOutput) &&
    (invalid.analysis.validationErrors as any)?.errors?.[0]?.code === "INVALID_JSON");
  const retry = await generateCounterfactualAnalysis({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: failScenario.scenario.id, chat: mockChat as never });
  ck("P1.1-S26 失败后重试不覆盖旧失败审计", retry.status === "completed" && retry.analysis.version === 2);
  const failRow = await prisma.counterfactualAnalysis.findFirstOrThrow({ where: { scenarioId: failScenario.scenario.id, status: "validation_failed" } });
  ck("P1.1-S26b 失败版本仍存在", failRow.version === 1 && failRow.rawModelOutput === "{not-json");

  delayed = true;
  const [c1, c2] = await Promise.all([
    generateCounterfactualAnalysis({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: engineScenario.scenario.id, forceNewVersion: true, chat: mockChat as never }),
    generateCounterfactualAnalysis({ taskId: TASK_ID, cityAdcode: CITY, scenarioId: engineScenario.scenario.id, forceNewVersion: true, chat: mockChat as never }),
  ]);
  const uniqueIds = new Set([c1.analysis.id, c2.analysis.id]);
  ck("P1.1-S27 并发 force 不产生并行重复分析", uniqueIds.size === 1 && calls === 4, `ids=${uniqueIds.size} calls=${calls}`);

  const after = {
    tasks: await prisma.strategyTask.count({ where: { planId: "cmxmyf0ra0004ez4g0tkltmcv" } }),
    evidence: await prisma.agentEvidence.count({ where: { taskId: TASK_ID } }),
    revisions: await prisma.decisionRevision.count({ where: { taskId: TASK_ID } }).catch(() => -1),
  };
  ck("P1.1-S28 历史任务/证据/决策未改变", JSON.stringify(before) === JSON.stringify(after), JSON.stringify({ before, after }));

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
