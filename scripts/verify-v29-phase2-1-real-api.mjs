/**
 * V2.9 Phase 2.1 真实 API 端到端验收：
 * 需求理解 → 创建调查 → 策略引擎 → 假设/动态调整 → 真实工具 → 证据 → 反向质疑 → 决策 → 报告。
 * 使用系统设置中的 DeepSeek 配置，不打印密钥。
 *
 * 运行：$env:ADMIN_PASSWORD=...; node scripts/verify-v29-phase2-1-real-api.mjs
 */
const BASE = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const PW = (process.env.ADMIN_PASSWORD ?? "").replace(/^"(.*)"$/, "$1");
if (!PW) { console.error("缺少 ADMIN_PASSWORD"); process.exit(1); }

const jar = new Map();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
async function req(path, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (init.body) headers["Content-Type"] = "application/json";
  headers.Cookie = cookie();
  const res = await fetch(BASE + path, { ...init, headers, body: init.body ? JSON.stringify(init.body) : undefined });
  for (const sc of res.headers.getSetCookie?.() ?? []) {
    const m = /^\s*([^=;]+)=([^;]*)/.exec(sc);
    if (m) jar.set(m[1], m[2]);
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

let pass = 0;
let fail = 0;
const ck = (name, ok, detail = "") => {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function waitTask(taskId, timeoutMs = 180000) {
  let last = null;
  for (let i = 0; i < Math.ceil(timeoutMs / 1000); i += 1) {
    await new Promise((r) => setTimeout(r, 1000));
    const q = await req(`/api/agent/tasks/${taskId}`);
    last = q.json?.data;
    if (last && ["succeeded", "failed", "cancelled"].includes(last.status)) return last;
  }
  return last;
}

async function runCity({ cityKey, label, rawInput, expectInsufficient }) {
  const switched = await req("/api/city/switch", { method: "POST", body: { cityKey } });
  if (switched.status !== 200) throw new Error(`${label} 切换城市失败 ${switched.status}`);
  const configs = (await req("/api/model-config")).json?.data ?? [];
  const cfg = configs.find((c) => c.displayName === "DeepSeek" && c.enabled);
  if (!cfg) throw new Error("缺少启用的 DeepSeek 配置");

  const understood = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput, modelConfigId: cfg.id } });
  if (understood.status !== 200) throw new Error(`${label} 需求理解失败 ${understood.status}`);
  ck(`${label} 需求理解由真实模型完成`, understood.json.data.source === "model", `source=${understood.json.data.source}`);
  ck(`${label} 需求城市正确`, understood.json.data.requirement?.cityName?.includes(label === "深圳" ? "深圳" : "成都"));

  const created = await req("/api/agent/investigate", {
    method: "POST",
    body: { message: rawInput, confirmed: true, requirement: understood.json.data.requirement, modelConfigId: cfg.id, rawInput },
  });
  const taskId = created.json?.data?.taskId;
  if (!taskId) throw new Error(`${label} 创建任务失败 ${created.status} ${created.text.slice(0, 300)}`);
  const last = await waitTask(taskId);
  const strategy = await req(`/api/agent/tasks/${taskId}/strategy`);
  const d = strategy.json?.data;
  const modelCalls = d?.modelCalls ?? [];
  const modelAdjustments = (d?.adjustments ?? []).filter((a) => a.source === "model" && a.eventType === "strategy_change");
  console.log(JSON.stringify({
    label, taskId, investigationId: created.json.data.investigationId,
    status: last?.status, mode: last?.mode, modelCalls: last?.modelCalls, toolCalls: last?.toolCallCount,
    evidence: last?.evidence?.length ?? null, candidates: last?.candidates?.length,
    decision: d?.decision?.decisionType ?? null, challengeItems: d?.decision?.challengeReview?.items?.length ?? 0,
    reportId: last?.report?.id ?? null, planSource: d?.plan?.source, planDriver: d?.plan?.driver,
    modelCallPurposes: modelCalls.map((c) => `${c.purpose}:${c.status}`),
    adjustments: modelAdjustments.map((a) => `${a.status}:${a.strategyId ?? ""}`),
  }));
  return { taskId, last, d, modelCalls, modelAdjustments };
}

await req("/api/auth/login", { method: "POST", body: { password: PW } });
const a = await runCity({
  cityKey: "440300",
  label: "深圳",
  rawInput: "我准备在深圳市投资 500 万元建设新能源汽车充电站，寻找 3 个适合的区域，优先住宅和商业，避开已高度饱和的商圈。",
  expectInsufficient: false,
});
ck("A1 真实 API 任务成功", a.last?.status === "succeeded", `status=${a.last?.status}`);
ck("A2 走 V2.9 策略引擎", a.last?.mode === "strategy" && a.d?.plan?.source === "model_assisted", `mode=${a.last?.mode} source=${a.d?.plan?.source}`);
ck("A3 真实模型调用覆盖策略/假设/调整/复核", ["strategy", "hypothesis", "adjustment", "challenge"].every((p) => a.modelCalls.some((c) => c.purpose === p && c.status === "ok")), a.modelCalls.map((c) => `${c.purpose}:${c.status}`).join(","));
ck("A4 模型调整已执行并产生新任务", a.modelAdjustments.some((x) => x.status === "executed"), a.modelAdjustments.map((x) => x.status).join(","));
ck("A5 真实工具与证据链", (a.last?.toolCallCount ?? 0) >= 5 && (a.last?.evidence?.length ?? 0) >= 5, `tools=${a.last?.toolCallCount} evidence=${a.last?.evidence?.length}`);
ck("A6 候选为 3 个", a.last?.candidates?.length === 3, `candidates=${a.last?.candidates?.length}`);
ck("A7 服务端决策与报告", Boolean(a.d?.decision?.decisionType) && Boolean(a.last?.report?.id), `${a.d?.decision?.decisionType} / ${a.last?.report?.id}`);
ck("A8 反向质疑使用真实证据", (a.d?.decision?.challengeReview?.items?.length ?? 0) > 0, `items=${a.d?.decision?.challengeReview?.items?.length ?? 0}`);

const b = await runCity({
  cityKey: "510100",
  label: "成都",
  rawInput: "我准备在成都市投资 500 万元建设新能源汽车充电站，寻找 3 个适合的区域，优先住宅和商业。",
  expectInsufficient: true,
});
ck("B1 数据不足任务成功结束", b.last?.status === "succeeded", `status=${b.last?.status}`);
ck("B2 数据不足决策", b.d?.decision?.decisionType === "insufficient_data", b.d?.decision?.decisionType ?? "");
ck("B3 不生成候选", b.last?.candidates?.length === 0, `candidates=${b.last?.candidates?.length}`);
ck("B4 真实模型参与缺口判断", b.modelCalls.length >= 1, `calls=${b.modelCalls.length}`);
ck("B5 报告存在", Boolean(b.last?.report?.id), b.last?.report?.id ?? "");

console.log(`\n真实 API 策略 E2E：${pass} 通过 / ${fail} 失败`);
console.log(JSON.stringify({ A: { taskId: a.taskId, reportId: a.last?.report?.id }, B: { taskId: b.taskId, reportId: b.last?.report?.id } }));
if (fail > 0) process.exitCode = 1;
