/**
 * V2.10 Phase 0.1：fact-chain HTTP API 真实集成验证。
 * 需要本地 Next.js 服务运行在 127.0.0.1:3000。
 * 运行：npx tsx --env-file=.env scripts/verify-v210-phase01-api.ts
 */
import { prisma } from "@/lib/prisma";
import type { AgentRequirement } from "@/lib/ai-agent/types";

const BASE = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PW = process.env.ADMIN_PASSWORD ?? "";
if (!PW) {
  console.error("缺少 ADMIN_PASSWORD");
  process.exit(1);
}
let pass = 0;
let fail = 0;
const ck = (name: string, ok: boolean, detail = "") => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const jar = new Map<string, string>();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");

async function req(path: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { Cookie: cookie() };
  if (init.body) headers["Content-Type"] = "application/json";
  const res = await fetch(BASE + path, { ...init, headers, body: init.body ? JSON.stringify(init.body) : undefined });
  const set = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of set) {
    const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || "");
    if (m) jar.set(m[1]!, m[2]!);
  }
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}

function requirement(): AgentRequirement {
  return {
    cityKey: "440300",
    cityName: "深圳市",
    districts: [],
    budgetWan: 100,
    targetCount: 3,
    facilityType: "charging_station",
    categories: ["residential", "office", "mall"],
    radiusM: 1000,
    gridM: 500,
    constraints: [],
    notes: "V2.10 Phase0.1 API 夹具",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

async function main() {
  const login = await req("/api/auth/login", { method: "POST", body: { password: PW } });
  ck("API0 管理员登录", login.status === 200, String(login.status));
  const switchCity = await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
  ck("API0 切换深圳", switchCity.status === 200, String(switchCity.status));

  const reqRow = requirement();
  const inv = await prisma.investigation.create({
    data: { title: "V2.10 Phase01 API 测试调查", cityAdcode: "440300", cityName: "深圳市", rootRequirement: reqRow as unknown as object, currentRevision: 1 },
  });
  const task = await prisma.agentTask.create({
    data: { investigationId: inv.id, revision: 1, rawInput: "V2.10 Phase01 API 测试", cityAdcode: "440300", requirement: reqRow as unknown as object, status: "succeeded", plan: [] as unknown as object },
  });
  try {
    const plan = await prisma.strategyPlan.create({
      data: {
        taskId: task.id,
        investigationId: inv.id,
        cityAdcode: "440300",
        goal: "API 事实链测试",
        scope: {} as unknown as object,
        constraints: {} as unknown as object,
        focus: ["证据归因"] as unknown as object,
        stopConditions: [] as unknown as object,
        expectedOutputs: [] as unknown as object,
        status: "completed",
        startedAt: new Date(Date.now() - 1000),
        finishedAt: new Date(),
      },
    });
    const s1 = await prisma.strategyTask.create({
      data: {
        planId: plan.id,
        taskId: task.id,
        strategyId: "S1",
        taskType: "investigation",
        title: "数据基线",
        objective: "检查数据质量",
        hypothesisCode: "H1",
        requiredTools: ["get_city_dataset"] as unknown as object,
        dependencies: [] as unknown as object,
        status: "completed",
        successCriteria: [] as unknown as object,
        stopConditions: [] as unknown as object,
        orderIndex: 1,
        startedAt: new Date(Date.now() - 1000),
        finishedAt: new Date(),
      },
    });
    await prisma.strategyTask.create({
      data: {
        planId: plan.id,
        taskId: task.id,
        strategyId: "S9",
        taskType: "synthesis",
        title: "风险研判",
        objective: "综合风险",
        requiredTools: [] as unknown as object,
        dependencies: [] as unknown as object,
        status: "completed",
        successCriteria: [] as unknown as object,
        stopConditions: [] as unknown as object,
        orderIndex: 9,
        finishedAt: new Date(),
      },
    });
    await prisma.strategyTask.create({
      data: {
        planId: plan.id,
        taskId: task.id,
        strategyId: "S10",
        taskType: "synthesis",
        title: "证据驱动决策",
        objective: "综合决策",
        requiredTools: [] as unknown as object,
        dependencies: [] as unknown as object,
        status: "completed",
        successCriteria: [] as unknown as object,
        stopConditions: [] as unknown as object,
        orderIndex: 10,
        finishedAt: new Date(),
      },
    });
    await prisma.agentToolCall.create({
      data: {
        taskId: task.id,
        strategyTaskId: s1.id,
        stepIndex: 1,
        source: "strategy",
        round: 0,
        tool: "get_city_dataset",
        args: {} as unknown as object,
        cityKey: "440300",
        status: "ok",
        resultSummary: "API 测试工具结果",
        evidence: {} as unknown as object,
        sources: [] as unknown as object,
        durationMs: 1,
      },
    });
    const h1 = await prisma.investigationHypothesis.create({
      data: {
        planId: plan.id,
        taskId: task.id,
        code: "H1",
        statement: "数据充分",
        verificationCriteria: [] as unknown as object,
        toolsPlanned: [] as unknown as object,
        status: "supported",
      },
    });
    const ev = await prisma.agentEvidence.create({
      data: {
        taskId: task.id,
        strategyPlanId: plan.id,
        strategyTaskId: s1.id,
        cityAdcode: "440300",
        datasetVersion: "api-test-v1",
        dataFingerprint: "api-test-fp",
        attributionStatus: "attributed",
        attributionReason: "H1:supports",
        attributedAt: new Date(),
        kind: "data_quality",
        label: "API 数据质量",
        source: "computed",
        summary: { sufficient: true } as unknown as object,
        params: {} as unknown as object,
      },
    });
    await prisma.evidenceHypothesisRelation.create({
      data: { evidenceId: ev.id, hypothesisId: h1.id, relationType: "supporting", reason: "H1 规则使用该数据质量证据", source: "rule" },
    });
    const decision = await prisma.agentDecision.create({
      data: {
        taskId: task.id,
        decisionType: "further_investigation",
        recommendedCandidateId: null,
        rationale: "API 测试决策",
        uncertainty: [] as unknown as object,
        evidenceIds: [ev.id] as unknown as object,
        counterQuestions: [] as unknown as object,
        confidence: "medium",
        conditions: [] as unknown as object,
        riskAssessment: {} as unknown as object,
        nextActions: [] as unknown as object,
        strategyPlanId: plan.id,
      },
    });
    await prisma.decisionHypothesis.create({
      data: {
        decisionId: decision.id,
        hypothesisId: h1.id,
        usageType: "supports_decision",
        rationale: "H1 支撑进一步调查",
        evidenceIds: [ev.id] as unknown as object,
        source: "rule",
      },
    });

    const res = await req(`/api/agent/tasks/${task.id}/strategy/fact-chain`);
    ck("API1 fact-chain 返回 200", res.status === 200, String(res.status));
    ck("API2 integrity 计数来自真实关系", res.json?.data?.integrity?.totalTasks === 3 && res.json?.data?.integrity?.linkedEvidence === 1 && res.json?.data?.integrity?.decisionHypotheses === 1);
    ck("API3 task→tool→evidence 可读取", res.json?.data?.tasks?.find((t: any) => t.strategyId === "S1")?.toolCalls?.length === 1 && res.json?.data?.tasks?.find((t: any) => t.strategyId === "S1")?.evidence?.[0]?.evidenceId === ev.id);
    ck("API4 evidence→hypothesis 关系可读取", res.json?.data?.tasks?.find((t: any) => t.strategyId === "S1")?.evidence?.[0]?.relations?.[0]?.hypothesisCode === "H1");
    ck("API5 decision→hypothesis 关系可读取", res.json?.data?.decisions?.[0]?.hypothesisRelations?.[0]?.usageType === "supports_decision");
    ck("API6 决策直接影响可识别", res.json?.data?.tasks?.find((t: any) => t.strategyId === "S1")?.evidence?.[0]?.decisionImpact?.direct === true);
    ck("API7 S9/S10 synthesis 可见", res.json?.data?.tasks?.filter((t: any) => t.taskType === "synthesis").length === 2);

    await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
    const cross = await req(`/api/agent/tasks/${task.id}/strategy/fact-chain`);
    ck("API8 跨城市读取被拒绝", cross.status === 403, String(cross.status));
    await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

    const session = jar.get("cm_sess");
    jar.delete("cm_sess");
    const unauth = await req(`/api/agent/tasks/${task.id}/strategy/fact-chain`);
    ck("API9 未登录读取被拒绝", unauth.status === 401, String(unauth.status));
    if (session) jar.set("cm_sess", session);
  } finally {
    await prisma.agentTask.deleteMany({ where: { id: task.id } });
    await prisma.investigation.deleteMany({ where: { id: inv.id } });
    await req("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    await prisma.$disconnect();
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
