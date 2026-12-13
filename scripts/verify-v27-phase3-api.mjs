/**
 * V2.7 Phase 3 HTTP 验收：跨版本候选对比/轨迹/AI 解释。
 * 运行：ADMIN_PASSWORD=*** AMAP_BASE=http://... node scripts/verify-v27-phase3-api.mjs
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
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
let pass = 0, fail = 0;
const ck = (n, ok, d = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "✓" : "✗"} ${n}${d ? ` — ${d}` : ""}`); };
async function poll(taskId, timeout = 120000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    await new Promise((r) => setTimeout(r, 1200));
    const q = await req(`/api/agent/tasks/${taskId}`);
    if (["succeeded", "failed", "cancelled"].includes(q.json?.data?.status)) return q.json.data;
  }
  return null;
}
async function prismaCountReports(...ids) {
  let n = 0;
  for (const id of ids) if (id) { const r = await req(`/api/reports/${id}`); if (r.status === 200) n += 1; }
  return n;
}
await req("/api/auth/login", { method: "POST", body: { password: PW } });
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

const text1 = "我准备在深圳市投资 100 万建设充电站，找三个区域，优先住宅和商业。";
const inv = await req("/api/agent/investigations", { method: "POST", body: { rawInput: text1 } });
const invId = inv.json?.data?.id;
const parsed = await req("/api/agent/investigate", { method: "POST", body: { message: text1 } });
const req1 = parsed.json?.data?.requirement;
ck("创建 Phase3 测试调查", Boolean(invId), invId);

async function createVersion(revisionLabel, requirement, rawInput) {
  const r = await req("/api/agent/investigate", { method: "POST", body: { message: rawInput, confirmed: true, requirement, investigationId: invId, rawInput } });
  const task = await poll(r.json?.data?.taskId);
  return { r, task };
}

const v1 = await createVersion("V1", req1, text1);
ck("V1 成功并生成候选", v1.task?.status === "succeeded" && v1.task?.candidates?.length > 0, `status=${v1.task?.status}`);
const keys1 = (v1.task?.candidates ?? []).map((c) => c.candidateKey);
ck("V1 候选均建立 key/lifecycle", keys1.every(Boolean) && v1.task.candidates.every((c) => c.lifecycle === "new"), JSON.stringify(v1.task?.candidates?.map((c) => [c.rank, c.candidateKey, c.lifecycle])));

const req2 = { ...req1, budgetWan: (req1.budgetWan ?? 100) + 50 };
const v2 = await createVersion("V2", req2, "预算提高到 150 万，其他条件不变");
ck("V2 成功并保持相同空间候选 key", v2.task?.status === "succeeded" && v2.task.candidates.length > 0 && v2.task.candidates.every((c) => keys1.includes(c.candidateKey)), JSON.stringify(v2.task?.candidates?.map((c) => [c.rank, c.candidateKey, c.lifecycle])));

const cmp = await req(`/api/agent/investigations/${invId}/compare?toTaskId=${v2.task.id}`);
const cdata = cmp.json?.data;
ck("对比 API 返回身份与变化", cmp.status === 200 && cdata?.hasPrevious === true && cdata?.hasIdentity === true && cdata?.changes?.length > 0, JSON.stringify(cdata?.summary));
ck("对比版本号正确", cdata?.fromTask?.revision === 1 && cdata?.toTask?.revision === 2);

const req3 = { ...req1, budgetWan: 300, radiusM: 3000, categories: ["office", "transit_hub"] };
const v3 = await createVersion("V3", req3, "改成 3000 米、办公和交通枢纽，预算 300 万");
ck("V3 成功", v3.task?.status === "succeeded", `status=${v3.task?.status}`);
if (v3.task?.reportId) {
  const rep = await req(`/api/reports/${v3.task.reportId}`);
  const heads = (rep.json?.data?.content?.sections ?? []).map((x) => x.heading);
  ck("V3 报告包含跨版本变化章节", rep.status === 200 && heads.includes("跨版本候选变化（相对上一版本）"), JSON.stringify(heads));
}
const cmp3 = await req(`/api/agent/investigations/${invId}/compare?fromTaskId=${v2.task.id}&toTaskId=${v3.task.id}`);
const c3 = cmp3.json?.data;
ck("V2→V3 对比有新增/淘汰/持续变化", cmp3.status === 200 && c3?.changes?.length > 0 && Object.values(c3.summary ?? {}).some((n) => n > 0), JSON.stringify(c3?.summary));

const key = c3?.candidates?.[0]?.candidateKey ?? keys1[0];
const hist = await req(`/api/agent/investigations/${invId}/candidates/${key}`);
ck("候选轨迹 API 返回历史", hist.status === 200 && hist.json?.data?.history?.length >= 1, `history=${hist.json?.data?.history?.length}`);

const explainDet = await req("/api/agent/candidates/explain", { method: "POST", body: { investigationId: invId, fromTaskId: cdata?.fromTask?.id, toTaskId: cdata?.toTask?.id } });
ck("未配置模型时确定性解释可用", explainDet.status === 200 && explainDet.json?.data?.source === "deterministic" && explainDet.json?.data?.summary?.length > 0);

const configs = (await req("/api/model-config")).json?.data ?? [];
const model = configs.find((c) => /DeepSeek/i.test(c.displayName) && c.enabled);
if (model) {
  const explainModel = await req("/api/agent/candidates/explain", { method: "POST", body: { investigationId: invId, fromTaskId: cdata?.fromTask?.id, toTaskId: cdata?.toTask?.id, modelConfigId: model.id } });
  ck("真实模型解释可用", explainModel.status === 200 && explainModel.json?.data?.source === "model" && explainModel.json?.data?.summary?.length > 0, `source=${explainModel.json?.data?.source}`);
}

await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
const cross = await req(`/api/agent/investigations/${invId}/compare`);
ck("跨城对比 403", cross.status === 403, `status=${cross.status}`);
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

const reportCount = await prismaCountReports(v1.task?.reportId, v2.task?.reportId, v3.task?.reportId);
ck("三版报告均存在（历史未覆盖）", reportCount === 3, `reports=${reportCount}`);
console.log(JSON.stringify({ investigationId: invId, tasks: [v1.task?.id, v2.task?.id, v3.task?.id], keys: keys1 }));
console.log(`\n== Phase3 API：通过 ${pass}，失败 ${fail} ==`);
if (fail > 0) process.exitCode = 1;
