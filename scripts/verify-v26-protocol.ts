/**
 * V2.6 模型工具循环协议测试（使用注入的假模型响应，仅验证控制流/预算/校验/证据；
 * 不是真实模型测试，真实模型测试需用户提供 Key）。
 * 运行：npx tsx scripts/verify-v26-protocol.ts
 */
import { prisma } from "@/lib/prisma";
import { runModelDrivenTask } from "@/lib/ai-agent/model-runner";
import type { LlmMessage, LlmResponse } from "@/lib/ai-agent/llm";
import type { AgentRequirement } from "@/lib/ai-agent/types";
import { SPATIAL_ALGORITHM_VERSION } from "@/lib/spatial-engine";

let pass = 0;
let fail = 0;
function ck(name: string, ok: boolean, detail = "") {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

type ChatFn = (configId: string, messages: LlmMessage[], tools: unknown[]) => Promise<LlmResponse>;

function call(id: string, name: string, args: unknown) {
  return { id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } };
}
function response(toolCalls: ReturnType<typeof call>[], content = ""): LlmResponse {
  return { content, toolCalls: toolCalls.map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })), finishReason: toolCalls.length ? "tool_calls" : "stop", usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 }, latencyMs: 5 };
}

async function createTask(modelConfigId: string, budget: Record<string, number>, suffix: string): Promise<string> {
  const requirement: AgentRequirement = {
    cityKey: "440300",
    cityName: "深圳市",
    districts: [],
    budgetWan: 100,
    targetCount: 3,
    facilityType: "charging_station",
    categories: ["residential", "mall"],
    radiusM: 1000,
    gridM: 500,
    constraints: [],
    notes: "protocol test",
    sources: { cityKey: "explicit", cityName: "explicit", districts: "default", budgetWan: "explicit", targetCount: "explicit", facilityType: "default", categories: "explicit", radiusM: "default", gridM: "default" },
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
  const task = await prisma.agentTask.create({
    data: {
      cityAdcode: "440300",
      requirement: requirement as unknown as object,
      status: "queued",
      plan: [] as unknown as object,
      modelConfigId,
      budget: budget as unknown as object,
    },
  });
  console.log(`created ${suffix}`, task.id);
  return task.id;
}

async function main() {
  const cfg = await prisma.modelConfig.create({
    data: {
      displayName: "protocol-test",
      modelName: "fake-protocol",
      modelId: "fake",
      baseUrl: "https://example.invalid/v1",
      protocol: "openai_chat_completions",
      apiKeyEnc: "x",
      apiKeyHint: "****test",
      capabilities: { toolsUsable: true, tools: { status: "ok" }, toolResult: { status: "ok" } } as unknown as object,
      toolCallingSupported: "supported",
    },
  });

  try {
    // 1) 成功路径：模型自主选工具 → 最终 JSON
    const okId = await createTask(cfg.id, { maxModelCalls: 6, maxToolCalls: 16, maxInputTokens: 80000, maxMinutes: 3 }, "success");
    let round = 0;
    const okChat: ChatFn = async () => {
      round += 1;
      if (round === 1) {
        return response([
          call("c1", "get_city_dataset", {}),
          call("c2", "get_city_data_quality", {}),
          call("c3", "analyze_coverage", { radii: [500, 1000], gridM: 1000 }),
        ]);
      }
      if (round === 2) {
        return response([
          call("c4", "analyze_opportunities", { radiusM: 1000, gridM: 1000 }),
          call("c5", "search_candidate_areas", { count: 3 }),
          call("c6", "compare_candidate_areas", {}),
        ]);
      }
      return response([], JSON.stringify({
        summary: "基于真实覆盖/机会结果，3 个候选均需实地核验；数据代表性低，结论降级。",
        candidates: [1, 2, 3].map((rank) => ({
          rank,
          strengths: [`需求代理较高（候选 ${rank}）`],
          weaknesses: ["需求 POI 空间偏置"],
          risks: ["缺少订单与建设成本数据"],
          counterQuestions: ["该区域是否已被周边场站覆盖？", "是否存在更优替代区域？"],
          recommendation: "next_round",
        })),
        overallRisks: ["数据代表性低", "机会评分不是收益"],
        confidence: "medium",
      }));
    };
    await runModelDrivenTask(okId, { chat: okChat as never });
    const task = await prisma.agentTask.findUnique({ where: { id: okId }, include: { candidates: true, evidence: true, decision: true } });
    ck("任务成功且模式为 model", task?.status === "succeeded" && task?.mode === "model", `status=${task?.status} mode=${task?.mode}`);
    ck("真实工具被调用并落证据", (task?.toolCallCount ?? 0) >= 5 && (task?.evidence.length ?? 0) >= 5, `tools=${task?.toolCallCount} evidence=${task?.evidence.length}`);
    ck("候选 3 个且含 AI 研判", (task?.candidates.length ?? 0) === 3 && Boolean(task?.candidates.every((c) => c.aiJudgement !== null)), `candidates=${task?.candidates.length}`);
    ck("可信度与决策叙事已保存", Boolean(task?.trust) && Boolean(task?.decision?.modelNarrative), task?.decision?.confidence ?? "");
    const report = task?.reportId ? await prisma.report.findUnique({ where: { id: task.reportId } }) : null;
    ck("报告生成且含 AI 研判/可信度", Boolean(report) && JSON.stringify(report?.content).includes("AI 深度研判"));
    const evidenceIds = (task?.evidence ?? []).map((e) => e.id);
    const decisionEvidence = (task?.decision?.evidenceIds as string[] | null) ?? [];
    ck("决策证据 ID 全部真实存在", decisionEvidence.length > 0 && decisionEvidence.every((id) => evidenceIds.includes(id)), `${decisionEvidence.length}/${evidenceIds.length}`);
    const spatialIds = (task?.evidence ?? []).filter((e) => e.source === "SpatialAnalysisResult" && e.sourceId).map((e) => e.sourceId!);
    const spatialRows = await prisma.spatialAnalysisResult.findMany({ where: { id: { in: spatialIds } }, select: { id: true, algorithmVersion: true } });
    ck("空间证据可回溯且算法版本正确", spatialRows.length === spatialIds.length && spatialRows.every((r) => r.algorithmVersion === SPATIAL_ALGORITHM_VERSION), `${spatialRows.length}/${spatialIds.length}`);
    ck("Token 统计已记录（假模型提供）", (task?.inputTokens ?? 0) > 0 && (task?.outputTokens ?? 0) > 0, `${task?.inputTokens}/${task?.outputTokens}`);

    // 2) 模型预算耗尽：一直调用工具，不产最终 JSON
    const budgetId = await createTask(cfg.id, { maxModelCalls: 2, maxToolCalls: 10, maxInputTokens: 80000, maxMinutes: 3 }, "budget");
    let b = 0;
    const budgetChat: ChatFn = async () => {
      b += 1;
      return response([call(`b${b}`, "get_city_dataset", {})]);
    };
    await runModelDrivenTask(budgetId, { chat: budgetChat as never });
    const bTask = await prisma.agentTask.findUnique({ where: { id: budgetId } });
    ck("模型调用预算耗尽 → failed 并解释", bTask?.status === "failed" && /预算耗尽/.test(bTask?.error ?? ""), bTask?.error?.slice(0, 80));

    // 3) 恶意参数：模型试图指定其他城市
    const badId = await createTask(cfg.id, { maxModelCalls: 6, maxToolCalls: 16, maxInputTokens: 80000, maxMinutes: 3 }, "malicious");
    let m = 0;
    const badChat: ChatFn = async () => {
      m += 1;
      if (m === 1) {
        return response([
          call("m1", "analyze_coverage", { cityAdcode: "510100", radii: [1000] }),
          call("m2", "get_city_dataset", {}),
          call("m3", "get_city_data_quality", {}),
          call("m4", "analyze_opportunities", { radiusM: 1000, gridM: 1000 }),
          call("m5", "search_candidate_areas", { count: 3 }),
          call("m6", "compare_candidate_areas", {}),
        ]);
      }
      return response([], JSON.stringify({ summary: "恶意参数未被接受，分析仍限定当前城市。", candidates: [], overallRisks: ["测试"], confidence: "low" }));
    };
    await runModelDrivenTask(badId, { chat: badChat as never });
    const badTask = await prisma.agentTask.findUnique({ where: { id: badId }, include: { toolCalls: true, evidence: true } });
    ck("跨城工具参数被服务端拒绝", !badTask?.toolCalls.some((t) => JSON.stringify(t.args).includes("510100")) && Boolean(badTask?.evidence.every((e) => e.cityAdcode === "440300")), `tools=${badTask?.toolCalls.length}`);
    ck("恶意调用后任务按当前城市完成", badTask?.status === "succeeded" && Boolean(badTask?.evidence.every((e) => e.cityAdcode === "440300")), badTask?.status ?? "");
  } finally {
    const reports = await prisma.agentTask.findMany({ where: { modelConfigId: cfg.id }, select: { reportId: true } });
    for (const r of reports) if (r.reportId) await prisma.report.deleteMany({ where: { id: r.reportId } });
    await prisma.agentTask.deleteMany({ where: { modelConfigId: cfg.id } });
    await prisma.modelConfig.delete({ where: { id: cfg.id } });
  }

  console.log(`\n== 协议测试：通过 ${pass}，失败 ${fail} ==`);
  if (fail > 0) process.exitCode = 1;
}

void main()
  .catch((e) => {
    console.error("协议测试失败：", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
