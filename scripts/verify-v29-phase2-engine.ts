/**
 * V2.9 Phase 2：确定性策略引擎 + AI 建议集成结构测试。
 *
 * 说明：真实空间工具与数据库是真实的；模型输出为注入（当前环境无可用模型 Key）。
 * 验证：
 *  - S1 后 AI 策略建议进入 StrategyPlan（新增假设/任务）；
 *  - 关键证据后 AI 调整建议被服务端审核并执行/拒绝；
 *  - S9 后 AI 反向复核进入 AgentDecision.challengeReview；
 *  - 分项预算计数与 StrategyModelCall 审计完整。
 *
 * 运行：npx tsx scripts/verify-v29-phase2-engine.ts
 */
import { prisma } from "@/lib/prisma";
import { runStrategyTask } from "@/services/strategy-engine";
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
    notes: "V2.9 Phase 2 引擎 AI 集成测试",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

function chat(content: unknown) {
  return (async () => ({
    content: JSON.stringify(content),
    toolCalls: [],
    usage: { promptTokens: 200, completionTokens: 80, totalTokens: 280 },
    latencyMs: 5,
  })) as never;
}

async function main() {
  const cfg = await prisma.modelConfig.findFirst({ where: { enabled: true, protocol: "openai_chat_completions" } });
  if (!cfg) {
    console.log("✗ 没有 ModelConfig 记录，无法构造引擎 AI 集成测试");
    process.exitCode = 1;
    return;
  }

  const task = await prisma.agentTask.create({
    data: {
      investigationId: null,
      revision: 0,
      rawInput: "V2.9 Phase 2 引擎 AI 集成测试",
      cityAdcode: CITY.adcode,
      requirement: requirement() as unknown as object,
      status: "queued",
      plan: [] as unknown as object,
      budget: { maxModelCalls: 6, maxToolCalls: 18, maxInputTokens: 80000, maxMinutes: 3 } as unknown as object,
      modelConfigId: cfg.id,
    },
  });

  let strategyTurn = 0;
  let hypothesisTurn = 0;
  let adjustmentTurn = 0;
  let challengeTurn = 0;

  const fakeChat = (async (_id: string, messages: Array<{ role: string; content: string }>) => {
    const system = messages[0]?.content ?? "";
    const user = messages[1]?.content ?? "";
    if (system.includes("AI 策略顾问")) {
      strategyTurn += 1;
      return {
        content: JSON.stringify({
          goal: "在深圳市识别可调查的充电设施机会，并明确数据限制",
          focus: ["数据充分性", "需求代表性", "供给缺口"],
          hypotheses: [
            {
              statement: "深圳住宅与办公需求在多个行政区均有分布，不存在单点集中",
              rationale: "需要验证需求 POI 是否只集中在少数检索中心",
              requiredEvidence: ["需求密度热点", "500m 网格占用率"],
              validationCriteria: ["500m 占用率 ≥ 12%", "头部 5% 格网集中度 ≤ 60%"],
              relatedHypothesisCodes: ["H2"],
              priority: 80,
              uncertainty: "缺少真实车流/订单校准",
            },
          ],
          tasks: [
            {
              title: "AI 建议：多行政区需求对照",
              objective: "对比多个行政区的需求密度，避免单区偏置被当作全市结论",
              requiredTools: ["analyze_density"],
              dependencies: ["S1"],
              priority: 88,
              successCriteria: ["得到多区密度对照"],
              stopConditions: ["数据不足时停止"],
              expectedEvidence: ["需求密度热点"],
            },
          ],
          priorities: [{ strategyId: "S2", priority: 95 }],
          stopConditions: ["数据不足时停止候选筛选"],
          uncertainties: ["缺少车流/订单"],
        }),
        toolCalls: [],
        usage: { promptTokens: 300, completionTokens: 120, totalTokens: 420 },
        latencyMs: 5,
      };
    }
    if (system.includes("调查假设评审顾问")) {
      hypothesisTurn += 1;
      return {
        content: JSON.stringify({
          hypotheses: [
            {
              statement: "现有设施密度较高的行政区可能存在统计重复，需核对同址多站",
              rationale: "设施数量可能因重复上报而高估供给",
              requiredEvidence: ["设施样本", "重复评估"],
              validationCriteria: ["重复组数量与政策说明"],
              relatedHypothesisCodes: ["H1", "H4"],
              priority: 60,
              uncertainty: "缺少运营商台账",
            },
          ],
          focusNotes: ["核对重复设施"],
        }),
        toolCalls: [],
        usage: { promptTokens: 260, completionTokens: 90, totalTokens: 350 },
        latencyMs: 5,
      };
    }
    if (system.includes("调查策略调整顾问")) {
      adjustmentTurn += 1;
      if (adjustmentTurn === 1) {
        return {
          content: JSON.stringify({
            decision: "insert_task",
            reason: "需求密度与覆盖结果提示应补充竞争重叠复核，避免把覆盖缺口直接当作机会",
            triggerEvidenceIds: JSON.parse(user).latestEvidence?.slice(0, 1).map((e: { id: string }) => e.id) ?? [],
            newTask: {
              title: "AI 插入：竞争重叠复核",
              objective: "对高需求区域复核现有设施重叠，验证缺口是否可进入",
              requiredTools: ["analyze_competition"],
              dependencies: ["S1"],
              priority: 84,
              successCriteria: ["得到重叠比例与最近站距离"],
              stopConditions: ["证据不足时保留不确定"],
              expectedEvidence: ["竞争重叠"],
            },
            missingData: ["真实车流"],
            uncertainties: ["竞争数据为空间代理"],
          }),
          toolCalls: [],
          usage: { promptTokens: 280, completionTokens: 100, totalTokens: 380 },
          latencyMs: 5,
        };
      }
      return {
        content: JSON.stringify({ decision: "continue", reason: "现有证据仍支持继续按计划执行", triggerEvidenceIds: [], missingData: [], uncertainties: [] }),
        toolCalls: [],
        usage: { promptTokens: 220, completionTokens: 60, totalTokens: 280 },
        latencyMs: 5,
      };
    }
    if (system.includes("反方策略评审")) {
      challengeTurn += 1;
      const first = JSON.parse(user).latestEvidence?.[0]?.id;
      return {
        content: JSON.stringify({
          summary: "当前推荐可能高估需求，需补充真实车流与订单验证",
          challenges: [
            {
              challenge: "需求 POI 数量不等于真实充电需求，当前结论可能高估机会",
              relatedHypothesisCodes: ["H2"],
              supportingEvidenceIds: [],
              opposingEvidenceIds: first ? [first] : [],
              missingEvidence: ["真实车流", "订单量"],
              severity: "high",
              suggestedAction: "补充车流/订单后再决定是否推荐",
            },
          ],
        }),
        toolCalls: [],
        usage: { promptTokens: 320, completionTokens: 110, totalTokens: 430 },
        latencyMs: 5,
      };
    }
    throw new Error(`未知系统提示：${system.slice(0, 40)}`);
  }) as never;

  try {
    await runStrategyTask(task.id, { advisorChat: fakeChat });

    const row = await prisma.agentTask.findUnique({
      where: { id: task.id },
      include: {
        strategyPlan: { include: { tasks: true, hypotheses: true, adjustments: true, modelCalls: true } },
        decision: true,
      },
    });
    const plan = row?.strategyPlan;
    console.log(`task=${task.id} toolCalls=${row?.toolCallCount} modelCalls=${row?.modelCalls} tasks=${plan?.tasks.length} adjustments=${plan?.adjustments.length} decision=${row?.decision?.decisionType}`);
    ck("A 策略任务成功结束", row?.status === "succeeded", row?.error ?? "");
    ck("B 计划标记为 AI 参与", plan?.source === "model_assisted" && plan?.driver === "deterministic", `${plan?.source}/${plan?.driver}`);
    ck("C 策略建议被采纳", (plan?.strategyCalls ?? 0) === 1 && (plan?.tasks.some((t) => t.proposedBy === "model") ?? false), `strategyCalls=${plan?.strategyCalls}`);
    ck("D 假设建议被采纳", (plan?.hypothesisCalls ?? 0) === 1 && (plan?.hypotheses.some((h) => h.source === "model") ?? false), `hypothesisCalls=${plan?.hypothesisCalls}`);
    ck("E 调整建议被审核执行", (plan?.adjustmentCalls ?? 0) === 2 && (plan?.adjustments.some((a) => a.source === "model" && ["approved", "executed"].includes(a.status)) ?? false), `adjustmentCalls=${plan?.adjustmentCalls}`);
    ck("F 反向复核进入决策", (plan?.challengeCalls ?? 0) === 1 && Boolean(row?.decision?.challengeReview), `challengeCalls=${plan?.challengeCalls}`);
    ck("G 模型调用全部有审计", (plan?.modelCalls.length ?? 0) === 5 && plan!.modelCalls.filter((m) => m.accepted).length >= 4, `${plan?.modelCalls.length ?? 0} 条`);
    ck("H 决策仍由服务端给出", ["recommended", "conditional", "further_investigation", "not_recommended", "insufficient_data"].includes(row?.decision?.decisionType ?? ""));
    ck("I AI 调整记录标记为策略改变", (plan?.adjustments.length ?? 0) > 0 && plan!.adjustments.every((a) => a.eventType === "strategy_change"), `${plan?.adjustments.length ?? 0} 条`);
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
