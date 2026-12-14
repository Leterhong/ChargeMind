/**
 * V2.10 Phase 0：模型动态任务关联真实数据库验证。
 *
 * 注入模型“选择工具/最终 JSON”的文本（不调用真实模型），工具与数据为真实本地数据；
 * 验证 model-runner 写入的 AgentToolCall.strategyTaskId、AgentEvidence.strategyPlanId/strategyTaskId
 * 与动态生成的 StrategyTask 一致，而不是只改 Schema 不写入。
 *
 * 运行：npx tsx --env-file=.env scripts/verify-v210-model-association.ts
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
    notes: "V2.10 Phase0 模型动态关联测试",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

async function main() {
  const cfg = await prisma.modelConfig.findFirst({ where: { enabled: true, protocol: "openai_chat_completions" } });
  if (!cfg) {
    console.log("✗ 没有启用的 ModelConfig，无法进行注入模型路径测试");
    process.exitCode = 1;
    return;
  }
  const task = await prisma.agentTask.create({
    data: {
      investigationId: null,
      revision: 0,
      rawInput: "V2.10 Phase0 模型动态关联测试",
      cityAdcode: CITY.adcode,
      requirement: requirement() as unknown as object,
      status: "queued",
      plan: [] as unknown as object,
      budget: { maxModelCalls: 6, maxToolCalls: 20, maxInputTokens: 80000, maxMinutes: 3 } as unknown as object,
      modelConfigId: cfg.id,
    },
  });
  const OLD_MODEL_RATIONALE = "模型路径旧决策：重生成前必须归档";
  await prisma.agentDecision.create({
    data: {
      taskId: task.id,
      decisionType: "further_investigation",
      rationale: OLD_MODEL_RATIONALE,
      uncertainty: [] as unknown as object,
      evidenceIds: [] as unknown as object,
      confidence: "low",
    },
  });
  const steps = [
    { name: "get_city_dataset", args: {} },
    { name: "get_city_data_quality", args: {} },
    { name: "search_candidate_areas", args: { count: 3 } },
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
        usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
        latencyMs: 5,
      };
    }
    turn += 1;
    return {
      content: JSON.stringify({
        summary: "注入模型结论：基于真实工具结果，服务端负责最终决策；不提供收益预测。",
        candidates: [],
        overallRisks: ["注入模型未提供候选级研判，服务端按真实指标决策"],
        confidence: "low",
      }),
      toolCalls: [],
      usage: { promptTokens: 120, completionTokens: 40, totalTokens: 160 },
      latencyMs: 5,
    };
  }) as never;

  try {
    await runModelDrivenTask(task.id, { chat: fakeChat });
    const row = await prisma.agentTask.findUnique({
      where: { id: task.id },
      include: { strategyPlan: { include: { tasks: true } }, toolCalls: true, evidence: true },
    });
    const plan = row?.strategyPlan;
    const taskIds = new Set((plan?.tasks ?? []).map((t) => t.id));
    ck("M1 模型路径成功结束", row?.status === "succeeded" && Boolean(plan?.id), row?.error ?? "");
    ck("M2 模型工具调用全部关联动态 StrategyTask", (row?.toolCalls.length ?? 0) > 0 && row!.toolCalls.every((c) => c.strategyTaskId !== null && taskIds.has(c.strategyTaskId)));
    ck("M3 模型证据全部关联 StrategyPlan/StrategyTask", (row?.evidence.length ?? 0) > 0 && row!.evidence.every((e) => e.strategyPlanId === plan?.id && e.strategyTaskId !== null && taskIds.has(e.strategyTaskId)));
    ck("M4 证据保留 toolCallId 且与工具调用策略任务一致", row!.evidence.every((e) => {
      if (!e.toolCallId) return false;
      const call = row!.toolCalls.find((c) => c.id === e.toolCallId);
      return Boolean(call && call.strategyTaskId === e.strategyTaskId);
    }));
    const modelTasks = (plan?.tasks ?? []).filter((t) => t.proposedBy === "model");
    const toolTaskIds = new Set(row!.toolCalls.map((c) => c.strategyTaskId));
    ck("M5 动态任务由模型提出，且工具关联任务均为模型任务", modelTasks.length >= steps.length && [...toolTaskIds].every((id) => modelTasks.some((t) => t.id === id)));
    const archived = await prisma.decisionRevision.findFirst({ where: { taskId: task.id, rationale: OLD_MODEL_RATIONALE } });
    const archivedSnapshot = archived?.decisionSnapshot as { confidence?: string } | null;
    ck("M6 模型路径重生成前归档旧决策", archived?.sourceOperation === "regenerated");
    ck("M7 模型路径归档保存完整旧决策快照", archivedSnapshot?.confidence === "low");
  } finally {
    await prisma.agentTask.delete({ where: { id: task.id } }).catch(() => undefined);
    await prisma.$disconnect();
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败（模型输出为注入，工具与数据为真实）`);
  if (fail > 0) process.exitCode = 1;
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
