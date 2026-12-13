/**
 * V2.7 Phase 2 真实模型 AI 需求理解测试（DeepSeek 已配置）。
 * 运行：ADMIN_PASSWORD=*** AMAP_BASE=http://... node scripts/verify-v27-phase2-ai.mjs
 */
const BASE = process.env.AMAP_BASE ?? "http://127.0.0.1:3000";
const PW = process.env.ADMIN_PASSWORD ?? "";
if (!PW) { console.error("缺少 ADMIN_PASSWORD"); process.exit(1); }
const jar = new Map();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
async function fetchR(url, init = {}) {
  let last = null;
  for (let i = 0; i < 3; i += 1) {
    try { return await fetch(url, init); } catch (e) { last = e; await new Promise((r) => setTimeout(r, 700)); }
  }
  throw last;
}
async function req(path, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (init.body) headers["Content-Type"] = "application/json";
  headers.Cookie = cookie();
  const res = await fetchR(BASE + path, { ...init, headers, body: init.body ? JSON.stringify(init.body) : undefined });
  const set = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of set) { const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || ""); if (m) jar.set(m[1], m[2]); }
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
let pass = 0, fail = 0;
const ck = (n, ok, d = "") => { if (ok) pass += 1; else fail += 1; console.log(`${ok ? "✓" : "✗"} ${n}${d ? ` — ${d}` : ""}`); };
async function poll(taskId, timeout = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    await new Promise((r) => setTimeout(r, 1000));
    const q = await req(`/api/agent/tasks/${taskId}`);
    if (q.json?.data && ["succeeded", "failed", "cancelled"].includes(q.json.data.status)) return q.json.data;
  }
  return (await req(`/api/agent/tasks/${taskId}`)).json?.data ?? null;
}

await req("/api/auth/login", { method: "POST", body: { password: PW } });
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
const configs = (await req("/api/model-config")).json?.data ?? [];
const deepseek = configs.find((c) => /DeepSeek/i.test(c.displayName) && c.enabled) ?? configs.find((c) => /deepseek/i.test(c.modelId));
if (!deepseek) { console.error("未找到 DeepSeek 模型配置"); process.exit(2); }
console.log("model", deepseek.displayName, deepseek.modelId);

// 1) 简单需求
const simpleText = "我准备在深圳市建设新能源汽车充电站，预算 100 万元，寻找三个区域，优先考虑住宅和商业";
const simple = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: simpleText, modelConfigId: deepseek.id } });
const sr = simple.json?.data;
ck("真实模型理解简单需求", simple.status === 200 && sr?.source === "model" && sr?.requirement?.budgetWan === 100 && sr?.requirement?.targetCount === 3, JSON.stringify({ status: simple.status, b: sr?.requirement?.budgetWan, c: sr?.requirement?.targetCount }));
ck("返回结构化字段/摘要", Boolean(sr?.summary) && Object.keys(sr?.extractedFields ?? {}).length > 0, JSON.stringify(Object.keys(sr?.extractedFields ?? {})));

// 2) 复杂组合需求
const complexText = "我准备在深圳市投资 500 万建设新能源汽车充电站，优先新能源汽车保有量较高、现有充电设施不足、交通便利的区域，避开已经高度饱和的商圈，优先考虑未来有发展潜力的区域";
const complex = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: complexText, modelConfigId: deepseek.id } });
const cr = complex.json?.data;
ck("复杂需求：预算/约束识别", complex.status === 200 && cr?.requirement?.budgetWan === 500 && (cr?.requirement?.constraints?.length ?? 0) > 0, JSON.stringify({ b: cr?.requirement?.budgetWan, constraints: cr?.requirement?.constraints }));
ck("复杂需求：假设/提醒分离", Array.isArray(cr?.assumptions) && Array.isArray(cr?.warnings), `assumptions=${cr?.assumptions?.length} warnings=${cr?.warnings?.length}`);

// 3) 缺预算
const missing = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: "帮我在深圳找适合建充电站的区域，优先住宅区", modelConfigId: deepseek.id } });
const mr = missing.json?.data;
ck("缺预算时不猜测并提示", missing.status === 200 && mr?.requirement?.budgetWan === null && mr?.missingInformation?.includes("预算"), JSON.stringify(mr?.missingInformation));

// 4) 跨城市
const cross = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: "我准备在成都市投资 500 万建设充电站", modelConfigId: deepseek.id } });
ck("跨城市需求拒绝并提示切城", cross.status === 422, `status=${cross.status}`);

// 5) 未配置模型
const noModel = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: "深圳建充电站预算100万" } });
ck("未选择模型 → 409", noModel.status === 409, `status=${noModel.status}`);

// 6) 规则解析降级
const fallback = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: "深圳建充电站，预算100万，找三个区域", fallback: true } });
ck("规则解析降级可用", fallback.status === 200 && fallback.json?.data?.source === "deterministic" && fallback.json?.data?.model === null, fallback.json?.data?.source ?? "");

// 7) 创建调查 + 确认 V1（手动修改预算）
const inv = await req("/api/agent/investigations", { method: "POST", body: { rawInput: simpleText } });
const invId = inv.json?.data?.id;
const beforeVersions = (await req(`/api/agent/investigations/${invId}`)).json?.data?.versions?.length ?? -1;
const ai1 = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: simpleText, modelConfigId: deepseek.id, investigationId: invId } });
const afterUnderstandVersions = (await req(`/api/agent/investigations/${invId}`)).json?.data?.versions?.length ?? -1;
ck("仅 AI 理解不创建任务版本", beforeVersions === 0 && afterUnderstandVersions === 0, `${beforeVersions}→${afterUnderstandVersions}`);
const req1 = { ...ai1.json?.data?.requirement, budgetWan: 123 };
const v1 = await req("/api/agent/investigate", { method: "POST", body: { message: simpleText, confirmed: true, requirement: req1, investigationId: invId, rawInput: simpleText } });
const v1Task = v1.json?.data?.taskId;
ck("确认后创建 V1，手动修改优先", v1.json?.data?.revision === 1, JSON.stringify(v1.json?.data));
const d1 = await poll(v1Task);
ck("V1 保存原始输入与手动预算", d1?.rawInput === simpleText && d1?.requirement?.budgetWan === 123, `budget=${d1?.requirement?.budgetWan}`);

// 8) V2 多轮修改
const v2Text = "预算提高到 800 万，优先考虑南山区";
const ai2 = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: v2Text, modelConfigId: deepseek.id, investigationId: invId } });
const r2 = ai2.json?.data?.requirement;
ck("V2 AI 继承并修改预算", ai2.status === 200 && r2?.budgetWan === 800 && r2?.districts?.includes("南山区") && r2?.targetCount === 3, JSON.stringify({ b: r2?.budgetWan, d: r2?.districts, c: r2?.targetCount }));
const v2 = await req("/api/agent/investigate", { method: "POST", body: { message: v2Text, confirmed: true, requirement: r2, investigationId: invId, rawInput: v2Text } });
const v2Task = v2.json?.data?.taskId;
ck("V2 关联同一调查且 parent=V1", v2.json?.data?.revision === 2 && v2.json?.data?.parentTaskId === v1Task, JSON.stringify(v2.json?.data));
const d2 = await poll(v2Task);
ck("V2 变更记录预算 123→800", d2?.change?.changedFields?.includes("budgetWan") && /800/.test(d2?.change?.changeSummary ?? ""), d2?.change?.changeSummary ?? "");
ck("V2 保留原调查与 V1", Boolean(invId) && v2.json?.data?.investigationId === invId);

// 9) 模型失败路径（测试配置，假 Key）
const badCfg = await req("/api/model-config", { method: "POST", body: { displayName: "v27-invalid-model", modelName: "invalid", modelId: "invalid", baseUrl: "https://example.com/v1", protocol: "openai_chat_completions", apiKey: "sk-test-1234567890", timeoutMs: 8000, maxTokens: 128 } });
const badId = badCfg.json?.data?.id;
if (badId) {
  const bad = await req("/api/agent/requirements/understand", { method: "POST", body: { rawInput: "深圳建充电站预算100万", modelConfigId: badId } });
  ck("模型失败 → 502 且不建任务", bad.status === 502, `status=${bad.status}`);
  await req(`/api/model-config?id=${badId}`, { method: "DELETE" });
}

console.log(JSON.stringify({ investigationId: invId, taskIds: [v1Task, v2Task] }));
console.log(`\n== AI 需求理解（真实模型）：通过 ${pass}，失败 ${fail} ==`);
if (fail > 0) process.exitCode = 1;
