/**
 * V2.10 Phase 1.2 API 验收（真实 HTTP + 真实 PostgreSQL）。
 * 需要生产构建已启动在 API_BASE（默认 3000）。
 * 不调用真实模型；不调用真实工具的 run 接口，真实工具由服务层测试单独验收。
 */
export {};

import { prisma } from "@/lib/prisma";

const BASE = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PW = process.env.ADMIN_PASSWORD ?? "";
const TASK_ID = "cmxmyf0pz0002ez4gtlbawgo7";
const SCENARIO = "cmxn1ptf20001ezr8g0nca4jq";
const ANALYSIS = "cmxn1wtlr0001ezmsm3vcwx40";
const DUP_SCENARIO = "cmxn1ptk30003ezr8z9bj9jsk";
const DUP_ANALYSIS = "cmxn1zo2b0001ez0snnzqiq93";
if (!PW) { console.error("缺少 ADMIN_PASSWORD"); process.exit(1); }

let pass = 0;
let fail = 0;
function ck(name: string, ok: boolean, detail = "") {
  if (ok) { pass += 1; console.log(`PASS ${name}`); } else { fail += 1; console.error(`FAIL ${name} — ${detail}`); }
}
const jar = new Map<string, string>();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
async function req(path: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (jar.size > 0) headers.Cookie = cookie();
  const res = await fetch(BASE + path, { ...init, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const set = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of set) {
    const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || "");
    if (m) jar.set(m[1]!, m[2]!);
  }
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* noop */ }
  return { status: res.status, json, text };
}

async function cleanup(approvalIds: string[]) {
  if (approvalIds.length === 0) return;
  const executions = await prisma.strategyExecution.findMany({ where: { approvalId: { in: approvalIds } }, select: { id: true } });
  const executionIds = executions.map((e) => e.id);
  if (executionIds.length > 0) {
    await prisma.strategyLearningRecord.deleteMany({ where: { executionId: { in: executionIds } } });
  }
  await prisma.strategyApproval.deleteMany({ where: { id: { in: approvalIds } } });
}

async function main() {
  const existing = await prisma.strategyApproval.findFirst({
    where: { analysisId: ANALYSIS, status: { in: ["pending", "approved"] } },
    select: { id: true, status: true },
  });
  if (existing) {
    throw new Error(`检测到 ${ANALYSIS} 已有 ${existing.status} 审批 ${existing.id}；为避免覆盖 Stage 3 真实记录，本生命周期回归需在空审批槽运行，已中止。`);
  }
  const createdApprovals: string[] = [];
  const started = new Date();
  try {
    const unauthorized = await fetch(BASE + `/api/agent/tasks/${TASK_ID}/learning`);
    ck("API1 未登录拒绝访问", unauthorized.status === 401, String(unauthorized.status));

    const login = await req("/api/auth/login", { method: "POST", body: { password: PW } });
    ck("API2 管理员登录", login.status === 200, String(login.status));
    const city = await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
    ck("API3 切换深圳", city.status === 200, String(city.status));

    const pending = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/approval`, {
      method: "POST", body: { analysisId: ANALYSIS },
    });
    const pendingApproval = pending.json?.data?.approval;
    if (pendingApproval?.id) createdApprovals.push(pendingApproval.id);
    ck("API4 创建审批申请", [200, 201].includes(pending.status) && pendingApproval?.status === "pending", `${pending.status}`);

    const list = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/approval`);
    ck("API5 查询审批列表", list.status === 200 && Array.isArray(list.json?.data?.approvals) && list.json.data.approvals.some((a: any) => a.id === pendingApproval?.id), `${list.status}`);

    const detail = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/approval/${pendingApproval?.id}`);
    ck("API6 查询审批详情", detail.status === 200 && detail.json?.data?.approval?.analysisId === ANALYSIS, `${detail.status}`);

    const unapprovedExec = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/execution`, {
      method: "POST", body: { approvalId: pendingApproval?.id },
    });
    ck("API7 未审批不能创建执行", [400, 422].includes(unapprovedExec.status), `${unapprovedExec.status}`);

    const rejected = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/approval/${pendingApproval?.id}/decision`, {
      method: "POST", body: { action: "reject", note: "API 拒绝测试" },
    });
    ck("API8 审批拒绝接口", rejected.status === 200 && rejected.json?.data?.approval?.status === "rejected", `${rejected.status}`);
    const rejectedExec = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/execution`, {
      method: "POST", body: { approvalId: pendingApproval?.id },
    });
    ck("API9 被拒绝不能创建执行", [400, 422].includes(rejectedExec.status), `${rejectedExec.status}`);

    const approved = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/approval`, {
      method: "POST", body: { analysisId: ANALYSIS, executionLimits: { maxToolCalls: 28, maxDurationMs: 120000 } },
    });
    const approval = approved.json?.data?.approval;
    if (approval?.id) createdApprovals.push(approval.id);
    const decided = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/approval/${approval?.id}/decision`, {
      method: "POST", body: { action: "approve", note: "API 批准测试" },
    });
    ck("API10 批准接口", [200, 201].includes(decided.status) && decided.json?.data?.approval?.status === "approved", `${decided.status}`);

    const plan = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/approval/${approval?.id}/plan`);
    ck("API11 查询批准执行计划", plan.status === 200 && plan.json?.data?.plan?.executable === true && plan.json.data.plan.steps.length === 20, `${plan.status}`);

    const created = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/execution`, {
      method: "POST", body: { approvalId: approval?.id },
    });
    const execution = created.json?.data?.execution;
    ck("API12 创建执行", [200, 201].includes(created.status) && execution?.status === "pending", `${created.status}`);

    const status = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/execution/${execution?.id}`);
    ck("API13 查询执行状态", status.status === 200 && status.json?.data?.execution?.approvalId === approval?.id, `${status.status}`);

    const outcome = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/execution/${execution?.id}/outcome`);
    ck("API14 未执行时结果为空", outcome.status === 200 && outcome.json?.data?.outcome === null, `${outcome.status}`);

    const cancelled = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/execution/${execution?.id}/cancel`, { method: "POST", body: {} });
    ck("API15 取消执行", cancelled.status === 200 && cancelled.json?.data?.cancelled === true && cancelled.json?.data?.execution?.status === "cancelled", `${cancelled.status}`);

    const runCancelled = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/execution/${execution?.id}/run`, { method: "POST", body: {} });
    ck("API16 取消后运行不执行", runCancelled.status === 200 && runCancelled.json?.data?.executed === false && runCancelled.json?.data?.execution?.status === "cancelled", `${runCancelled.status}`);

    const dupApproval = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${DUP_SCENARIO}/approval`, {
      method: "POST", body: { analysisId: DUP_ANALYSIS },
    });
    const dup = dupApproval.json?.data?.approval;
    if (dup?.id) createdApprovals.push(dup.id);
    await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${DUP_SCENARIO}/approval/${dup?.id}/decision`, {
      method: "POST", body: { action: "approve", note: "API blocked 测试" },
    });
    const blockedCreate = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${DUP_SCENARIO}/execution`, {
      method: "POST", body: { approvalId: dup?.id },
    });
    const blocked = blockedCreate.json?.data?.execution;
    ck("API17 不可执行计划创建为 blocked", [200, 201].includes(blockedCreate.status) && blocked?.status === "blocked", `${blockedCreate.status}/${blocked?.status}`);
    const blockedRun = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${DUP_SCENARIO}/execution/${blocked?.id}/run`, { method: "POST", body: {} });
    ck("API18 blocked 执行不调用工具", blockedRun.status === 200 && blockedRun.json?.data?.executed === false && blockedRun.json?.data?.execution?.status === "blocked", `${blockedRun.status}`);

    const crossCity = await req("/api/city/switch", { method: "POST", body: { cityKey: "440100" } });
    ck("API19 切换广州", crossCity.status === 200, String(crossCity.status));
    const cross = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/approval/${approval?.id}`);
    ck("API20 跨城市审批读取拒绝", [403, 404].includes(cross.status), String(cross.status));
    await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

    const learning = await req(`/api/agent/tasks/${TASK_ID}/learning`);
    ck("API21 查询策略经验", learning.status === 200 && Array.isArray(learning.json?.data?.records), `${learning.status}`);
    const badLearning = await req(`/api/agent/tasks/${TASK_ID}/learning/not-a-learning-id`);
    ck("API22 经验详情非法 ID 拒绝", [404, 422].includes(badLearning.status), String(badLearning.status));

    const auditCounts = await Promise.all([
      prisma.auditLog.count({ where: { action: "strategy.approval.create", createdAt: { gte: started } } }),
      prisma.auditLog.count({ where: { action: "strategy.approval.decision", createdAt: { gte: started } } }),
      prisma.auditLog.count({ where: { action: "strategy.execution.create", createdAt: { gte: started } } }),
      prisma.auditLog.count({ where: { action: "strategy.execution.cancel", createdAt: { gte: started } } }),
    ]);
    ck("API23 审批/执行写操作产生审计日志", auditCounts.every((n) => n > 0), JSON.stringify(auditCounts));

    console.log(`\nPhase 1.2 API verification: ${pass} passed, ${fail} failed`);
    if (fail > 0) process.exitCode = 1;
  } finally {
    await cleanup(createdApprovals);
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
