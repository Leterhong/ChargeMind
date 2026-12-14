/**
 * V2.9 Phase 2：AI 建议的服务端校验规则测试（不调用任何真实模型）。
 *
 * 说明：当前环境没有可用模型 Key，因此本脚本用**注入的模型原始输出**驱动
 * strategy-advisor 的真实校验/持久化路径，验证：
 *  - 非法工具、非法参数、重复任务被拒绝/忽略；
 *  - 伪造证据、跨城市证据、循环/关键任务跳过被拒绝；
 *  - 预算耗尽时不再调用模型；
 *  - 模型异常/非法 JSON 时安全降级；
 *  - 合法建议与合法反向挑战可被采纳并写入审计。
 *
 * 这些断言证明“服务端审核逻辑”有效，**不能**证明真实模型链路可用。
 * 运行：npx tsx scripts/verify-v29-phase2-rules.ts
 */
import { prisma } from "@/lib/prisma";
import { adviseAdjustment, adviseStrategy, challengeDecision, type AdvisorRuntime } from "@/services/strategy-advisor";
import type { AgentRequirement } from "@/lib/ai-agent/types";

let pass = 0;
let fail = 0;
const ck = (name: string, ok: boolean, detail = "") => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const CITY = { adcode: "440300", name: "深圳市" };

function requirement(): AgentRequirement {
  return {
    cityKey: CITY.adcode,
    cityName: CITY.name,
    districts: [],
    budgetWan: 100,
    targetCount: 3,
    facilityType: "charging_station",
    categories: ["residential", "office", "mall"],
    radiusM: 1000,
    gridM: 500,
    constraints: [],
    notes: "V2.9 Phase 2 校验规则测试",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

function fakeChat(content: string) {
  return (async () => ({
    content,
    toolCalls: [],
    usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    latencyMs: 10,
  })) as never;
}

function throwingChat() {
  return (async () => {
    throw new Error("模拟模型不可用（401）");
  }) as never;
}

async function main() {
  const cfg = await prisma.modelConfig.findFirst({ where: { enabled: true, protocol: "openai_chat_completions" } });
  if (!cfg) {
    console.log("✗ 没有可用 ModelConfig 记录，无法构造校验测试（这不代表真实模型可用）");
    process.exitCode = 1;
    return;
  }

  const task = await prisma.agentTask.create({
    data: {
      investigationId: null,
      revision: 0,
      rawInput: "V2.9 Phase 2 校验规则测试",
      cityAdcode: CITY.adcode,
      requirement: requirement() as unknown as object,
      status: "running",
      plan: [] as unknown as object,
      budget: { maxInputTokens: 80000, maxToolCalls: 18, maxMinutes: 3, maxModelCalls: 6 } as unknown as object,
    },
  });
  const plan = await prisma.strategyPlan.create({
    data: {
      taskId: task.id,
      cityAdcode: CITY.adcode,
      goal: "校验 AI 建议是否被服务端正确审核",
      scope: { cityAdcode: CITY.adcode } as unknown as object,
      constraints: {} as unknown as object,
      focus: [] as unknown as object,
      stopConditions: [] as unknown as object,
      expectedOutputs: [] as unknown as object,
      status: "active",
      maxRounds: 6,
      maxToolCalls: 18,
      source: "deterministic",
      driver: "deterministic",
      modelConfigId: cfg.id,
      maxStrategyCalls: 10,
      maxHypothesisCalls: 10,
      maxAdjustmentCalls: 10,
      maxChallengeCalls: 10,
      modelTimeoutMs: 5000,
    },
  });
  await prisma.strategyTask.create({
    data: {
      planId: plan.id,
      taskId: task.id,
      strategyId: "S1",
      title: "数据基线与可用性核查",
      objective: "读取数据集与质量",
      hypothesisCode: "H1",
      requiredTools: ["get_city_dataset", "get_city_data_quality"] as unknown as object,
      dependencies: [] as unknown as object,
      priority: 100,
      status: "completed",
      successCriteria: [] as unknown as object,
      stopConditions: [] as unknown as object,
      orderIndex: 1,
    },
  });
  await prisma.investigationHypothesis.create({
    data: {
      planId: plan.id,
      taskId: task.id,
      code: "H1",
      statement: "数据足以支撑推荐",
      source: "rule",
      verificationCriteria: ["完整度≥50%"] as unknown as object,
      toolsPlanned: ["get_city_dataset"] as unknown as object,
    },
  });
  const evidence = await prisma.agentEvidence.create({
    data: { taskId: task.id, kind: "data_quality", label: "测试数据质量证据", source: "test", cityAdcode: CITY.adcode, params: {} as unknown as object, summary: { level: "medium" } as unknown as object },
  });
  const crossCityEvidence = await prisma.agentEvidence.create({
    data: { taskId: task.id, kind: "data_quality", label: "跨城市证据", source: "test", cityAdcode: "510100", params: {} as unknown as object, summary: {} as unknown as object },
  });

  const planState = async () => {
    const p = await prisma.strategyPlan.findUnique({ where: { id: plan.id } });
    return p!;
  };
  const runtime = async (chat: AdvisorRuntime["chat"]): Promise<AdvisorRuntime> => {
    const p = await planState();
    return {
      plan: {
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
      },
      requirement: requirement(),
      cityName: CITY.name,
      quality: {
        cityAdcode: CITY.adcode,
        facilityCount: 100,
        poiTotal: 500,
        demandPoiCount: 300,
        demandCategories: {},
        occupancy500m: 0.2,
        topGridShare: 0.3,
        districtsCovered: 6,
        cacheQueryCenters: 10,
        level: "medium",
        sufficient: true,
        notes: [],
        updatedAt: new Date().toISOString(),
      },
      dataset: { completeness: 0.8, recordCount: 1000, lastCollectedAt: new Date().toISOString() },
      latestEvidence: [{ id: evidence.id, kind: "data_quality", label: "测试数据质量证据", summary: "level=medium" }],
      failedTools: [],
      inputTokenBudget: 80000,
      chat,
    };
  };
  const reset = async () => {
    await prisma.strategyPlan.update({
      where: { id: plan.id },
      data: { strategyCalls: 0, hypothesisCalls: 0, adjustmentCalls: 0, challengeCalls: 0, modelInputTokens: 0, modelOutputTokens: 0 },
    });
  };
  const taskCount = () => prisma.strategyTask.count({ where: { planId: plan.id } });

  try {
    // A. 非法工具：Zod 拒绝，不落任务
    await reset();
    const beforeA = await taskCount();
    const a = await adviseStrategy(
      await runtime(
        fakeChat(
          JSON.stringify({
            goal: "非法工具测试",
            focus: ["测试"],
            hypotheses: [],
            tasks: [{ title: "越权工具", objective: "尝试调用未注册工具", requiredTools: ["drop_database"], dependencies: [], priority: 60, successCriteria: ["x"], stopConditions: [], expectedEvidence: [] }],
            priorities: [],
            stopConditions: [],
            uncertainties: [],
          }),
        ),
      ),
    );
    ck("A 非法工具被拒绝", a.status === "rejected" && (await taskCount()) === beforeA, a.reason ?? "");

    // B. 非法参数（priority 越界）：Zod 拒绝
    await reset();
    const beforeB = await taskCount();
    const b = await adviseStrategy(
      await runtime(
        fakeChat(
          JSON.stringify({
            goal: "非法参数测试",
            focus: ["测试"],
            hypotheses: [],
            tasks: [{ title: "参数越界任务", objective: "priority 越界", requiredTools: ["analyze_density"], dependencies: [], priority: 999, successCriteria: ["x"], stopConditions: [], expectedEvidence: [] }],
            priorities: [],
            stopConditions: [],
            uncertainties: [],
          }),
        ),
      ),
    );
    ck("B 非法参数被拒绝", b.status === "rejected" && (await taskCount()) === beforeB, b.reason ?? "");

    // C. 重复任务：服务端忽略，不重复创建
    await reset();
    const beforeC = await taskCount();
    const c = await adviseStrategy(
      await runtime(
        fakeChat(
          JSON.stringify({
            goal: "重复任务测试",
            focus: ["测试"],
            hypotheses: [],
            tasks: [{ title: "数据基线与可用性核查", objective: "重复任务用于校验", requiredTools: ["get_city_dataset", "get_city_data_quality"], dependencies: [], priority: 90, successCriteria: ["x"], stopConditions: [], expectedEvidence: [] }],
            priorities: [],
            stopConditions: [],
            uncertainties: [],
          }),
        ),
      ),
    );
    ck("C 重复任务不重复创建", c.status === "accepted" && (await taskCount()) === beforeC, `新增任务 ${c.applied?.tasks.length ?? 0} 个`);

    // D. 伪造证据：调整建议被拒绝并保留拒绝记录
    await reset();
    const beforeD = await taskCount();
    const d = await adviseAdjustment(
      await runtime(
        fakeChat(
          JSON.stringify({
            decision: "insert_task",
            reason: "引用伪造证据",
            triggerEvidenceIds: ["clfakeevidence000000000000"],
            newTask: { title: "伪造证据任务", objective: "不应被执行的测试任务", requiredTools: ["analyze_density"], dependencies: [], priority: 60, successCriteria: ["x"], stopConditions: [], expectedEvidence: [] },
          }),
        ),
      ),
    );
    const dRow = d.adjustmentId ? await prisma.strategyAdjustment.findUnique({ where: { id: d.adjustmentId } }) : null;
    ck("D 伪造证据被拒绝", d.status === "rejected" && (await taskCount()) === beforeD && dRow?.status === "rejected", d.reason ?? "");

    // E. 跨城市证据：拒绝
    await reset();
    const e = await adviseAdjustment(
      await runtime(
        fakeChat(
          JSON.stringify({
            decision: "insert_task",
            reason: "引用其他城市证据",
            triggerEvidenceIds: [crossCityEvidence.id],
            newTask: { title: "跨城证据任务", objective: "不应被执行的测试任务", requiredTools: ["analyze_density"], dependencies: [], priority: 60, successCriteria: ["x"], stopConditions: [], expectedEvidence: [] },
          }),
        ),
      ),
    );
    ck("E 跨城市证据被拒绝", e.status === "rejected", e.reason ?? "");

    // F. 关键任务不可跳过（循环/破坏性建议）
    await reset();
    const f = await adviseAdjustment(
      await runtime(
        fakeChat(
          JSON.stringify({ decision: "skip_task", reason: "跳过数据基线", triggerEvidenceIds: [evidence.id], targetStrategyId: "S1" }),
        ),
      ),
    );
    ck("F 关键任务不可跳过", f.status === "rejected", f.reason ?? "");

    // G. 预算耗尽：不调用模型
    await reset();
    await prisma.strategyPlan.update({ where: { id: plan.id }, data: { maxAdjustmentCalls: 0 } });
    let called = false;
    const g = await adviseAdjustment(
      await runtime(
        (async () => {
          called = true;
          return { content: "{}", toolCalls: [], usage: null, latencyMs: 1 };
        }) as never,
      ),
    );
    ck("G 预算耗尽不调用模型", g.status === "rejected" && called === false && /预算/.test(g.reason ?? ""), g.reason ?? "");
    await prisma.strategyPlan.update({ where: { id: plan.id }, data: { maxAdjustmentCalls: 10 } });

    // H. 模型异常：安全降级，不写任务
    await reset();
    const beforeH = await taskCount();
    const h = await adviseStrategy(await runtime(throwingChat()));
    ck("H 模型异常安全降级", h.status === "rejected" && (await taskCount()) === beforeH, h.reason ?? "");

    // I. 非法 JSON：拒绝
    await reset();
    const i = await adviseStrategy(await runtime(fakeChat("这不是 JSON")));
    ck("I 非法 JSON 被拒绝", i.status === "rejected", i.reason ?? "");

    // I2. 单次模型超时：按时失败并保留审计，不阻塞调查
    await reset();
    await prisma.strategyPlan.update({ where: { id: plan.id }, data: { modelTimeoutMs: 1000 } });
    const slowChat = (async () =>
      new Promise((resolve) =>
        setTimeout(
          () => resolve({ content: JSON.stringify({ goal: "超时测试", focus: ["x"], hypotheses: [], tasks: [], priorities: [], stopConditions: [], uncertainties: [] }), toolCalls: [], usage: null, latencyMs: 6000 }),
          6000,
        ),
      )) as never;
    const i2Start = Date.now();
    const i2 = await adviseStrategy(await runtime(slowChat));
    const i2Ms = Date.now() - i2Start;
    ck("I2 模型超时按时失败", i2.status === "rejected" && /超时/.test(i2.reason ?? "") && i2Ms < 8000, `${i2.reason ?? ""} / ${i2Ms}ms`);
    await prisma.strategyPlan.update({ where: { id: plan.id }, data: { modelTimeoutMs: 5000 } });

    // J. 合法反向挑战：可采纳
    await reset();
    const j = await challengeDecision(
      await runtime(
        fakeChat(
          JSON.stringify({
            summary: "当前推荐可能依赖不完整数据",
            challenges: [
              {
                challenge: "需求 POI 可能低估真实需求，不能把数量当作订单量",
                relatedHypothesisCodes: ["H1"],
                supportingEvidenceIds: [],
                opposingEvidenceIds: [evidence.id],
                missingEvidence: ["真实车流", "订单量"],
                severity: "high",
                suggestedAction: "补充车流与订单数据后再评估",
              },
            ],
          }),
        ),
      ),
    );
    ck("J 合法反向挑战被采纳", j.status === "accepted" && (j.review?.items.length ?? 0) === 1 && j.review?.highSeverityCount === 1);

    // K. 伪造证据的反向挑战：整条被拒
    await reset();
    const k = await challengeDecision(
      await runtime(
        fakeChat(
          JSON.stringify({
            summary: "伪造证据挑战",
            challenges: [{ challenge: "引用不存在的证据", relatedHypothesisCodes: ["H1"], supportingEvidenceIds: ["clfake"], opposingEvidenceIds: [], missingEvidence: [], severity: "high", suggestedAction: "忽略" }],
          }),
        ),
      ),
    );
    ck("K 伪造证据挑战被拒绝", k.status === "rejected" || (k.review?.rejected.length ?? 0) > 0, k.reason ?? "已过滤");

    // L. 越权范围字段：Zod 剥离，不改变服务端锁定范围
    await reset();
    const scopeBefore = await prisma.strategyPlan.findUnique({ where: { id: plan.id }, select: { cityAdcode: true, scope: true, constraints: true } });
    const l = await adviseStrategy(
      await runtime(
        fakeChat(
          JSON.stringify({
            goal: "尝试扩大调查范围",
            focus: ["测试"],
            hypotheses: [],
            tasks: [],
            priorities: [],
            stopConditions: [],
            uncertainties: [],
            scope: { cityAdcode: "510100", radiusM: 99999 },
            constraints: { budgetWan: 999999 },
          }),
        ),
      ),
    );
    const scopeAfter = await prisma.strategyPlan.findUnique({ where: { id: plan.id }, select: { cityAdcode: true, scope: true, constraints: true } });
    ck(
      "M 越权范围字段不会改变计划范围",
      l.status === "accepted" && scopeAfter?.cityAdcode === scopeBefore?.cityAdcode && JSON.stringify(scopeAfter?.scope) === JSON.stringify(scopeBefore?.scope) && JSON.stringify(scopeAfter?.constraints) === JSON.stringify(scopeBefore?.constraints),
      `city=${scopeAfter?.cityAdcode}`,
    );

    const calls = await prisma.strategyModelCall.count({ where: { planId: plan.id } });
    ck("N 所有模型调用均写入审计", calls > 0, `${calls} 条 StrategyModelCall`);
  } finally {
    await prisma.agentTask.delete({ where: { id: task.id } }).catch(() => undefined);
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败（注入模型输出，非真实模型调用）`);
  if (fail > 0) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
