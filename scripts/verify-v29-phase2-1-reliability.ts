/**
 * V2.9 Phase 2.1：执行可靠性与检查点续跑验收。
 *
 * 覆盖：
 *  A 模型错误分类（401/403/404/429/超时/网络/坏响应，不泄露密钥）
 *  B 预算中断后从安全检查点续跑：旧证据保留、已完成工具不重复执行、不重复候选/决策
 *  C 已产生证据后模型调用失败：确定性降级成功、证据保留、单一决策
 *
 * 说明：模型调用为注入故障，不是真实模型成功；真实模型可用性单独审计。
 * 运行：npx tsx scripts/verify-v29-phase2-1-reliability.ts
 */
import { prisma } from "@/lib/prisma";
import { AppError } from "@/lib/errors";
import { modelHttpError, normalizeModelError } from "@/lib/ai-agent/model-errors";
import type { LlmResponse } from "@/lib/ai-agent/llm";
import type { AgentRequirement } from "@/lib/ai-agent/types";
import { retryAgentTask } from "@/lib/ai-agent/executor";
import { runStrategyTask } from "@/services/strategy-engine";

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
    notes: "V2.9 Phase 2.1 执行可靠性验收",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

async function createTask(opts: { title: string; budget: unknown; modelConfigId?: string | null }) {
  return prisma.agentTask.create({
    data: {
      investigationId: null,
      revision: 0,
      rawInput: opts.title,
      cityAdcode: CITY.adcode,
      requirement: requirement() as unknown as object,
      status: "queued",
      plan: [] as unknown as object,
      budget: opts.budget as unknown as object,
      modelConfigId: opts.modelConfigId ?? null,
    },
  });
}

async function waitDone(taskId: string, timeoutMs = 180000): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const row = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { status: true } });
    if (row && ["succeeded", "failed", "cancelled"].includes(row.status)) return row.status;
    await new Promise((r) => setTimeout(r, 600));
  }
  return "timeout";
}

async function cleanup() {
  const fixturePrefixes = ["V2.9 P2.1 B ", "V2.9 P2.1 C "];
  const stale = await prisma.investigation.findMany({
    where: { OR: fixturePrefixes.map((p) => ({ title: { startsWith: p } })) },
    select: { id: true },
  });
  if (stale.length > 0) {
    const ids = stale.map((s) => s.id);
    await prisma.agentTask.deleteMany({ where: { investigationId: { in: ids } } });
    await prisma.investigation.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.agentTask.deleteMany({ where: { OR: fixturePrefixes.map((p) => ({ rawInput: { startsWith: p } })) } });
}

async function main() {
  await cleanup();

  // ===== A：错误分类，不访问网络 =====
  const statusCases: Array<[number, string]> = [
    [401, "MODEL_UNAUTHORIZED"],
    [403, "MODEL_FORBIDDEN"],
    [404, "MODEL_NOT_FOUND"],
    [429, "MODEL_RATE_LIMITED"],
    [500, "MODEL_SERVER_ERROR"],
  ];
  for (const [status, code] of statusCases) {
    const e = modelHttpError(status);
    ck(`A${status} 状态分类为 ${code}`, e instanceof AppError && e.code === code && (e.detail as { httpStatus?: number })?.httpStatus === status);
  }
  const timeoutError = normalizeModelError(new AppError("UPSTREAM_ERROR", "模型服务调用失败", 502, { reason: "请求超时（30000ms）" }));
  ck("A6 超时分类", timeoutError.code === "MODEL_TIMEOUT", timeoutError.message);
  const networkError = normalizeModelError(new AppError("UPSTREAM_ERROR", "模型服务调用失败", 502, { reason: "getaddrinfo ENOTFOUND api.example.com" }));
  ck("A7 网络错误分类", networkError.code === "MODEL_NETWORK", networkError.message);
  const badJson = normalizeModelError(new AppError("UPSTREAM_ERROR", "模型服务调用失败", 502, { reason: "响应非合法 JSON" }));
  ck("A8 响应格式错误分类", badJson.code === "MODEL_BAD_RESPONSE", badJson.message);
  const leakText = `${timeoutError.message} ${networkError.message} ${JSON.stringify(timeoutError.detail)}`;
  ck("A9 错误信息不含密钥", !/sk-[A-Za-z0-9]|bearer\s+[A-Za-z0-9]|api[_-]?key\s*[:=]/i.test(leakText));

  // ===== B：预算中断 → 检查点续跑 =====
  const bTask = await createTask({
    title: "V2.9 P2.1 B 检查点续跑",
    budget: { maxModelCalls: 4, maxToolCalls: 2, maxInputTokens: 80000, maxMinutes: 5 },
  });
  try {
    await runStrategyTask(bTask.id);
    const before = await prisma.agentTask.findUnique({
      where: { id: bTask.id },
      include: {
        strategyPlan: { include: { tasks: true } },
        evidence: true,
        toolCalls: true,
        decision: true,
      },
    });
    ck("B1 预算耗尽时任务失败而非伪成功", before?.status === "failed", `status=${before?.status}`);
    ck("B2 失败前已保留真实证据", (before?.evidence.length ?? 0) >= 2, `evidence=${before?.evidence.length ?? 0}`);
    ck("B3 已保留策略计划与已完成任务", Boolean(before?.strategyPlan) && (before?.strategyPlan?.tasks.some((t) => t.status === "completed") ?? false));
    const oldPlanId = before?.strategyPlan?.id;
    const oldEvidenceIds = (before?.evidence ?? []).map((e) => e.id);
    const oldToolCalls = before?.toolCalls.length ?? 0;

    await prisma.agentTask.update({
      where: { id: bTask.id },
      data: { budget: { maxModelCalls: 4, maxToolCalls: 20, maxInputTokens: 80000, maxMinutes: 5 } as unknown as object },
    });
    const retry = await retryAgentTask(bTask.id);
    const finalStatus = await waitDone(bTask.id);
    const after = await prisma.agentTask.findUnique({
      where: { id: bTask.id },
      include: {
        strategyPlan: { include: { tasks: true } },
        evidence: true,
        toolCalls: true,
        decision: true,
        reports: true,
        candidates: true,
      },
    });
    ck("B4 重试进入执行队列", retry.status === "queued", retry.status);
    ck("B5 续跑后任务成功", finalStatus === "succeeded", `status=${finalStatus} error=${after?.error ?? ""}`);
    ck("B6 复用同一策略计划（未推倒重写）", Boolean(oldPlanId) && after?.strategyPlan?.id === oldPlanId, `${oldPlanId} → ${after?.strategyPlan?.id}`);
    ck("B7 旧证据全部保留", oldEvidenceIds.every((id) => (after?.evidence ?? []).some((e) => e.id === id)), `${oldEvidenceIds.length} 条`);
    const pairs = (after?.toolCalls ?? []).map((c) => `${c.stepIndex}:${c.tool}`);
    ck("B8 已完成工具未被无意义重复执行", new Set(pairs).size === pairs.length, `${pairs.length} 次调用 / ${new Set(pairs).size} 个唯一步骤`);
    ck("B9 候选未重复", (after?.candidates.length ?? 0) <= 3 && new Set((after?.candidates ?? []).map((c) => c.name)).size === (after?.candidates.length ?? 0), `candidates=${after?.candidates.length ?? 0}`);
    ck("B10 最终决策唯一", (await prisma.agentDecision.count({ where: { taskId: bTask.id } })) === 1);
    ck("B11 报告已生成且未丢历史版本", (after?.reports.length ?? 0) >= 1, `reports=${after?.reports.length ?? 0}`);
    ck("B12 工具计数包含检查点历史", (after?.toolCallCount ?? 0) >= oldToolCalls, `${oldToolCalls} → ${after?.toolCallCount ?? 0}`);
  } finally {
    await prisma.agentTask.delete({ where: { id: bTask.id } }).catch(() => undefined);
  }

  // ===== C：已有证据后模型失败 → 确定性降级 =====
  const cfg = await prisma.modelConfig.findFirst({ where: { enabled: true, protocol: "openai_chat_completions" }, orderBy: { createdAt: "asc" } });
  if (!cfg) {
    ck("C0 存在可注入配置骨架", false, "无 enabled ModelConfig");
  } else {
    const cTask = await createTask({
      title: "V2.9 P2.1 C 模型失败降级",
      budget: { maxModelCalls: 6, maxToolCalls: 20, maxInputTokens: 80000, maxMinutes: 5 },
      modelConfigId: cfg.id,
    });
    try {
      let strategyTurn = 0;
      const failingChat = (async (configId: string, messages: Array<{ role: string; content: string | null }>) => {
        if (configId !== cfg.id) throw new Error("unexpected config");
        const system = messages.find((m) => m.role === "system")?.content ?? "";
        if (system.includes("策略顾问")) {
          strategyTurn += 1;
          return {
            content: JSON.stringify({
              goal: "在深圳识别数据充分且竞争可进入的充电设施候选，并保留不确定性",
              focus: ["数据代表性", "供给缺口", "竞争重叠"],
              hypotheses: [],
              tasks: [],
              priorities: [],
              stopConditions: ["数据不足时停止候选筛选"],
              uncertainties: ["缺少真实车流与订单"],
            }),
            toolCalls: [],
            usage: { promptTokens: 120, completionTokens: 60, totalTokens: 180 },
            latencyMs: 5,
            finishReason: "stop",
          } satisfies LlmResponse;
        }
        throw new Error("模拟模型在证据产生后超时/不可用");
      }) as never;
      await runStrategyTask(cTask.id, { advisorChat: failingChat });
      const row = await prisma.agentTask.findUnique({
        where: { id: cTask.id },
        include: {
          strategyPlan: { include: { modelCalls: true, adjustments: true } },
          evidence: true,
          decision: true,
          candidates: true,
        },
      });
      ck("C1 模型失败后任务未被伪成功而是完成确定性降级", row?.status === "succeeded", `status=${row?.status} error=${row?.error ?? ""}`);
      ck("C2 模型失败前证据已保留", (row?.evidence.length ?? 0) >= 2, `evidence=${row?.evidence.length ?? 0}`);
      ck("C3 失败模型调用有审计", (row?.strategyPlan?.modelCalls.some((m) => m.status === "error" || m.status === "invalid") ?? false), `calls=${row?.strategyPlan?.modelCalls.length ?? 0}`);
      ck("C4 策略建议已尝试（注入成功）", strategyTurn >= 1, `strategyTurn=${strategyTurn}`);
      ck("C5 最终决策唯一且由服务端给出", (await prisma.agentDecision.count({ where: { taskId: cTask.id } })) === 1 && Boolean(row?.decision?.decisionType), row?.decision?.decisionType ?? "none");
      ck("C6 候选未重复", (row?.candidates.length ?? 0) <= 3 && new Set((row?.candidates ?? []).map((c) => c.name)).size === (row?.candidates.length ?? 0), `candidates=${row?.candidates.length ?? 0}`);
      ck("C7 规则调整仍标记为策略改变", (row?.strategyPlan?.adjustments ?? []).filter((a) => a.source === "rule").every((a) => a.eventType === "strategy_change"));
    } finally {
      await prisma.agentTask.delete({ where: { id: cTask.id } }).catch(() => undefined);
    }
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败（模型调用为注入故障；工具与数据为真实）`);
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
