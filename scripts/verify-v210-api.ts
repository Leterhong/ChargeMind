/**
 * V2.10 Phase 0：确定性复盘 API 真实 HTTP 验证。
 *
 * 需要本地 Next.js 服务在 127.0.0.1:3000 运行，并从 .env 读取 ADMIN_PASSWORD。
 * 运行：npx tsx --env-file=.env scripts/verify-v210-api.ts
 *
 * 夹具由 Prisma 直接创建，HTTP 只走真实 API；不调用 AI，不修改历史调查。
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

async function req(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body) headers["Content-Type"] = "application/json";
  headers.Cookie = cookie();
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
    notes: "V2.10 Phase0 API 夹具",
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
  ck("API0 切换深圳城市上下文", switchCity.status === 200, String(switchCity.status));

  const reqRow = requirement();
  const inv = await prisma.investigation.create({
    data: { title: "V2.10 Phase0 API 测试调查", cityAdcode: "440300", cityName: "深圳市", rootRequirement: reqRow as unknown as object, currentRevision: 1 },
  });
  const task = await prisma.agentTask.create({
    data: { investigationId: inv.id, revision: 1, rawInput: "V2.10 Phase0 API 测试", cityAdcode: "440300", requirement: reqRow as unknown as object, status: "succeeded", plan: [] as unknown as object },
  });
  try {
    const plan = await prisma.strategyPlan.create({
      data: {
        taskId: task.id,
        investigationId: inv.id,
        cityAdcode: "440300",
        goal: "API 测试目标",
        scope: {} as unknown as object,
        constraints: {} as unknown as object,
        focus: ["数据是否足以支撑推荐"] as unknown as object,
        stopConditions: [] as unknown as object,
        expectedOutputs: [] as unknown as object,
        status: "completed",
        startedAt: new Date(Date.now() - 1000),
        finishedAt: new Date(),
      },
    });
    const st = await prisma.strategyTask.create({
      data: { planId: plan.id, taskId: task.id, strategyId: "S1", title: "API 数据检查", objective: "数据质量检查", requiredTools: [] as unknown as object, dependencies: [] as unknown as object, status: "completed", successCriteria: [] as unknown as object, stopConditions: [] as unknown as object, orderIndex: 1, startedAt: new Date(Date.now() - 1000), finishedAt: new Date() },
    });
    const ev = await prisma.agentEvidence.create({
      data: { taskId: task.id, strategyPlanId: plan.id, strategyTaskId: st.id, cityAdcode: "440300", datasetVersion: "api-test-v1", dataFingerprint: "api-test-fp", kind: "data_quality", label: "API 数据质量", source: "computed", summary: { sufficient: true, occupancy500m: 0.5, topGridShare: 0.1, demandCategories: {}, updatedAt: new Date().toISOString() } as unknown as object, params: { demandCategories: [] } as unknown as object },
    });
    await prisma.agentDecision.create({
      data: { taskId: task.id, decisionType: "further_investigation", recommendedCandidateId: null, rationale: "API 测试决策", uncertainty: [] as unknown as object, evidenceIds: [ev.id] as unknown as object, counterQuestions: [] as unknown as object, confidence: "low", conditions: [] as unknown as object, riskAssessment: {} as unknown as object, nextActions: [] as unknown as object },
    });

    const evalRes = await req(`/api/agent/tasks/${task.id}/strategy/evaluation`);
    ck("API1 GET evaluation 返回确定性指标", evalRes.status === 200 && evalRes.json?.data?.taskExecution?.totalTasks === 1 && evalRes.json?.data?.definitions?.taskSuccessRate);
    ck("API2 evaluation 不产生复盘记录", (await prisma.strategyReflection.count({ where: { taskId: task.id } })) === 0);

    const revisions0 = await req(`/api/agent/tasks/${task.id}/strategy/decision-revisions`);
    ck("API3 GET decision-revisions 首次决策无历史快照", revisions0.status === 200 && revisions0.json?.data?.revisions?.length === 0 && revisions0.json?.data?.current?.decisionType === "further_investigation");

    const post1 = await req(`/api/agent/tasks/${task.id}/reflection`, { method: "POST", body: { version: 99, evidenceIds: ["fake-evidence"] } });
    ck("API4 POST reflection 忽略前端 version/evidenceIds，生成 v1", post1.status === 200 && post1.json?.data?.created === true && post1.json?.data?.reflection?.version === 1);
    const post2 = await req(`/api/agent/tasks/${task.id}/reflection`, { method: "POST", body: { version: 99 } });
    ck("API5 重复 POST 幂等", post2.status === 200 && post2.json?.data?.created === false && post2.json?.data?.reflection?.version === 1);
    const get1 = await req(`/api/agent/tasks/${task.id}/reflection`);
    ck("API6 GET reflection 读取最新版本", get1.status === 200 && get1.json?.data?.reflection?.version === 1 && get1.json?.data?.versions?.length === 1);
    ck("API7 复盘 AI 字段为空", get1.json?.data?.reflection?.aiAnalysis === null && get1.json?.data?.reflection?.aiModelCallId === null);

    const invPost = await req(`/api/agent/investigations/${inv.id}/reflection`, { method: "POST" });
    ck("API8 调查级复盘可用", invPost.status === 200 && invPost.json?.data?.reflection?.scopeKey === `investigation:${inv.id}` && invPost.json?.data?.reflection?.version === 1);

    await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
    const cross = await req(`/api/agent/tasks/${task.id}/reflection`);
    ck("API9 跨城市读取被拒绝", cross.status === 403, String(cross.status));
    await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

    const oldCookie = jar.get("cm_sess");
    jar.delete("cm_sess");
    const unauth = await req(`/api/agent/tasks/${task.id}/reflection`);
    ck("API10 未登录写/读被拒绝", unauth.status === 401, String(unauth.status));
    if (oldCookie) jar.set("cm_sess", oldCookie);
  } finally {
    await prisma.strategyReflection.deleteMany({ where: { OR: [{ taskId: task.id }, { investigationId: inv.id }] } });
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
