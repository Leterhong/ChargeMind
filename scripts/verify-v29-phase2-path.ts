/**
 * V2.9 Phase 2：两条执行路径统一性结构测试（模型输出为注入，工具为真实本地数据）。
 *
 * 目的：验证模型 Tool Calling 路径不再绕过策略体系：
 *   StrategyPlan(driver=model_tools) → StrategyTask(proposedBy=model) → AgentToolCall
 *   → AgentEvidence → InvestigationHypothesis → StrategyAdjustment → RiskAssessment → AgentDecision → Report
 *
 * 注意：注入的是模型“选择工具/最终 JSON”的文本，**不是真实模型调用**；
 * 因此本脚本只能证明结构统一与工具/证据落库，不能证明真实模型链路可用。
 *
 * 运行：npx tsx scripts/verify-v29-phase2-path.ts
 */
import { prisma } from "@/lib/prisma";
import { runModelDrivenTask } from "@/lib/ai-agent/model-runner";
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
    notes: "V2.9 Phase 2 路径统一测试",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

async function main() {
  const cfg = await prisma.modelConfig.findFirst({ where: { enabled: true, protocol: "openai_chat_completions" } });
  if (!cfg) {
    console.log("✗ 没有 ModelConfig 记录，无法构造路径测试");
    process.exitCode = 1;
    return;
  }

  const task = await prisma.agentTask.create({
    data: {
      investigationId: null,
      revision: 0,
      rawInput: "V2.9 Phase 2 模型路径统一测试",
      cityAdcode: CITY.adcode,
      requirement: requirement() as unknown as object,
      status: "queued",
      plan: [] as unknown as object,
      budget: { maxModelCalls: 6, maxToolCalls: 20, maxInputTokens: 80000, maxMinutes: 3 } as unknown as object,
      modelConfigId: cfg.id,
    },
  });

  const steps = [
    { name: "get_city_dataset", args: {} },
    { name: "get_city_data_quality", args: {} },
    { name: "analyze_opportunities", args: { radiusM: 1000, gridM: 500 } },
    { name: "search_candidate_areas", args: { count: 3 } },
    { name: "compare_candidate_areas", args: {} },
  ];
  let turn = 0;

  const fakeChat = (async (_configId: string, _messages: unknown, tools: unknown[]) => {
    if (tools.length === 0) throw new Error("工具列表为空，不是模型驱动主循环");
    if (turn < steps.length) {
      const step = steps[turn]!;
      turn += 1;
      return {
        content: `调用 ${step.name}`,
        toolCalls: [{ id: `call_${turn}`, name: step.name, arguments: JSON.stringify(step.args) }],
        usage: { promptTokens: 120, completionTokens: 30, totalTokens: 150 },
        latencyMs: 5,
      };
    }
    turn += 1;
    return {
      content: JSON.stringify({
        summary: "注入模型结论：基于真实工具结果，优先考察机会分最高的候选；所有结论仍需实地核验，不存在收益预测。",
        candidates: [],
        overallRisks: ["注入模型未提供候选级研判，服务端按真实指标决策"],
        confidence: "low",
      }),
      toolCalls: [],
      usage: { promptTokens: 160, completionTokens: 60, totalTokens: 220 },
      latencyMs: 5,
    };
  }) as never;

  try {
    await runModelDrivenTask(task.id, { chat: fakeChat });

    const rows = await prisma.agentTask.findUnique({
      where: { id: task.id },
      include: {
        strategyPlan: { include: { tasks: true, hypotheses: true, adjustments: true, modelCalls: true } },
        evidence: true,
        toolCalls: true,
        decision: true,
      },
    });
    const plan = rows?.strategyPlan;
    ck("A 任务成功结束", rows?.status === "succeeded", rows?.error ?? "");
    ck("B 创建统一策略计划", plan?.driver === "model_tools" && plan?.source === "model");
    ck("C 工具调用映射为策略任务", (plan?.tasks.length ?? 0) >= 5 && plan!.tasks.every((t) => t.proposedBy === "model" || ["S9", "S10"].includes(t.strategyId)), `任务 ${plan?.tasks.length ?? 0} 个`);
    ck("D 每次模型工具选择有工具调用记录", (plan?.adjustments.length ?? 0) >= 5 && plan!.adjustments.every((a) => a.source === "model" && a.eventType === "tool_invocation" && Boolean(a.toolCallId)), `记录 ${plan?.adjustments.length ?? 0} 条`);
    ck("E 工具调用全部落库", (rows?.toolCalls.length ?? 0) === 5, `${rows?.toolCalls.length ?? 0} 次`);
    ck("F 真实证据已生成", (rows?.evidence.length ?? 0) >= 5, `${rows?.evidence.length ?? 0} 条`);
    const evaluated = plan?.hypotheses.filter((h) => h.status !== "pending") ?? [];
    ck("G 假设由服务端判定", evaluated.length >= 4, `${evaluated.length} 条已判定`);
    ck("H 服务端决策已生成", Boolean(rows?.decision?.decisionType), rows?.decision?.decisionType ?? "无");
    ck("I 风险研判已生成", Boolean(rows?.decision?.riskAssessment));
    ck("J 报告已生成", Boolean(rows?.reportId));
    const adjustmentStatuses = new Set(plan?.adjustments.map((a) => a.status));
    ck("K 工具调用有执行结果", adjustmentStatuses.has("executed") || adjustmentStatuses.has("failed"), [...adjustmentStatuses].join(","));
    ck("L 普通工具执行不伪装为策略调整", plan!.adjustments.every((a) => a.eventType !== "strategy_change"), `strategy_change=${plan?.adjustments.filter((a) => a.eventType === "strategy_change").length ?? 0}`);
  } finally {
    await prisma.agentTask.delete({ where: { id: task.id } }).catch(() => undefined);
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败（模型输出为注入，工具与数据为真实）`);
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
