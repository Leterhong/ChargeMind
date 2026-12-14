/**
 * V2.9 Phase 1 HTTP 验收：策略 API（详情/进度/假设/调整/风险/决策/轨迹）+ 权限 + 调查级入口。
 * 运行：ADMIN_PASSWORD=*** BASE=http://127.0.0.1:3000 node scripts/verify-v29-api.mjs
 */
import { readFileSync } from "node:fs";

const BASE = process.env.BASE ?? "http://127.0.0.1:3000";
const envFile = readFileSync(new URL("../.env", import.meta.url), "utf8");
const envMap = new Map();
for (const line of envFile.split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m) envMap.set(m[1], m[2].replace(/^"(.*)"$/, "$1"));
}
const PW = process.env.ADMIN_PASSWORD ?? envMap.get("ADMIN_PASSWORD") ?? "";
if (!PW) {
  console.error("缺少 ADMIN_PASSWORD");
  process.exit(1);
}

const jar = new Map();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
async function req(path, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (init.body) headers["Content-Type"] = "application/json";
  headers.Cookie = cookie();
  const res = await fetch(BASE + path, { ...init, headers, body: init.body ? JSON.stringify(init.body) : undefined });
  const set = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of set) {
    const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || "");
    if (m) jar.set(m[1], m[2]);
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json, text };
}

let pass = 0;
let fail = 0;
const ck = (n, ok, d = "") => { if (ok) pass += 1; else fail += 1; console.log(`${ok ? "✓" : "✗"} ${n}${d ? ` — ${d}` : ""}`); };

const login = await req("/api/auth/login", { method: "POST", body: { password: PW } });
ck("登录成功", login.status === 200);
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

// 找一个已有策略的真实任务（由 verify-v29-strategy.ts 保留）
const tasks = await req("/api/agent/tasks?limit=20");
const taskList = tasks.json?.data ?? [];
const withStrategy = [];
for (const t of taskList) {
  const s = await req(`/api/agent/tasks/${t.id}/strategy`);
  if (s.status === 200) withStrategy.push({ ...t, strategy: s.json.data });
}
const sample = withStrategy.find((t) => t.strategy?.decision?.decisionType === "further_investigation") ?? withStrategy[0];
ck("存在可读取策略的任务", Boolean(sample), `tasks=${taskList.length} withStrategy=${withStrategy.length}`);
if (sample) {
  const id = sample.id;
  const detail = await req(`/api/agent/tasks/${id}/strategy`);
  ck("GET 策略详情", detail.status === 200 && Array.isArray(detail.json.data.tasks) && detail.json.data.tasks.length >= 10,
    `tasks=${detail.json.data?.tasks?.length}`);
  ck("策略含目标/范围/停止条件", Boolean(detail.json.data.plan.goal) && Array.isArray(detail.json.data.plan.stopConditions));
  ck("策略进度统计正确", detail.json.data.progress.total === detail.json.data.tasks.length && detail.json.data.progress.percent >= 0);

  const prog = await req(`/api/agent/tasks/${id}/strategy/progress`);
  ck("GET 执行进度", prog.status === 200 && prog.json.data.progress.total >= 10, JSON.stringify(prog.json.data?.progress ?? {}));

  const hyp = await req(`/api/agent/tasks/${id}/strategy/hypotheses`);
  ck("GET 假设列表", hyp.status === 200 && hyp.json.data.length >= 5, `hypotheses=${hyp.json.data?.length}`);
  ck("假设含结论与状态", Boolean(hyp.json.data.every((h) => ["pending", "supported", "rejected", "inconclusive"].includes(h.status))));
  ck("假设结论不空白（已验证）", hyp.json.data.filter((h) => h.verifiedAt).every((h) => Boolean(h.conclusion)));

  const adj = await req(`/api/agent/tasks/${id}/strategy/adjustments`);
  ck("GET 调整历史", adj.status === 200 && Array.isArray(adj.json.data), `adjustments=${adj.json.data?.length}`);
  ck("调整记录含调整前后与原因", adj.json.data.every((a) => Boolean(a.reason) && a.beforePlan !== undefined && a.afterPlan !== undefined));
  ck("调整记录区分来源、事件类型与审核状态", adj.json.data.every((a) => ["rule", "model", "human"].includes(a.source) && ["strategy_change", "tool_invocation"].includes(a.eventType) && Boolean(a.status)));
  ck("工具调用记录可回溯到 AgentToolCall", adj.json.data.filter((a) => a.eventType === "tool_invocation").every((a) => Boolean(a.toolCallId)));

  const mc = await req(`/api/agent/tasks/${id}/strategy/model-calls`);
  ck("GET AI 策略调用审计", mc.status === 200 && Array.isArray(mc.json.data), `modelCalls=${mc.json.data?.length}`);

  const risk = await req(`/api/agent/tasks/${id}/strategy/risk`);
  ck("GET 风险研判", risk.status === 200 && risk.json.data && Array.isArray(risk.json.data.candidates), `riskCandidates=${risk.json.data?.candidates?.length ?? 0}`);
  ck("风险含反向质疑与未验证事项", Array.isArray(risk.json.data?.counterQuestions) && risk.json.data.counterQuestions.length > 0);

  const dec = await req(`/api/agent/tasks/${id}/strategy/decision`);
  const dt = dec.json.data?.decisionType;
  ck("GET 最终决策", dec.status === 200 && ["recommended", "conditional", "further_investigation", "not_recommended", "insufficient_data"].includes(dt), dt);
  ck("决策含依据/条件/后续行动", Boolean(dec.json.data?.rationale) && Array.isArray(dec.json.data?.conditions) && Array.isArray(dec.json.data?.nextActions));

  const trace = await req(`/api/agent/tasks/${id}/strategy/trace`);
  ck("GET 完整轨迹", trace.status === 200 && trace.json.data.length >= 8, `events=${trace.json.data?.length}`);

  const taskDetail = await req(`/api/agent/tasks/${id}`);
  ck("任务详情标记为策略引擎", taskDetail.json.data?.mode === "strategy" && taskDetail.json.data?.status === "succeeded", `${taskDetail.json.data?.mode}/${taskDetail.json.data?.status}`);

  // 复核：决策证据必须能在任务证据列表中找到
  const evidenceIds = new Set((taskDetail.json.data?.evidence ?? []).map((e) => e.id));
  const decEvidence = dec.json.data?.evidenceIds ?? [];
  ck("决策证据可回溯到任务证据", decEvidence.every((e) => evidenceIds.has(e)), `decisionEvidence=${decEvidence.length} taskEvidence=${evidenceIds.size}`);

  // 调查级入口
  if (sample.investigationId) {
    const invS = await req(`/api/agent/investigations/${sample.investigationId}/strategy`);
    ck("GET 调查级策略入口", invS.status === 200 && invS.json.data?.taskId, invS.json.data?.taskId ?? "");
  }

  // 已完成任务 POST 不重复执行
  const post = await req(`/api/agent/tasks/${id}/strategy`, { method: "POST" });
  ck("已完成任务 POST 不重复执行", post.status === 200 && post.json.data?.executed === false, JSON.stringify(post.json.data).slice(0, 80));

  // 跨城市读取被拒
  await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
  const forbidden = await req(`/api/agent/tasks/${id}/strategy`);
  ck("跨城市读取策略 403", forbidden.status === 403, `status=${forbidden.status}`);
  await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
}

// 404
const missing = await req("/api/agent/tasks/not-exist/strategy");
ck("不存在的任务返回 404", missing.status === 404, `status=${missing.status}`);

// 页面可访问（真实 Next 路由）
const page = await req("/ai-agent");
ck("AI 工作台页面可访问", page.status === 200, `status=${page.status}`);

console.log(`\nV2.9 API 验收：通过 ${pass} / 失败 ${fail}`);
if (fail > 0) process.exit(1);
