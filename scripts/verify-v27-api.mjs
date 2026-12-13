/**
 * V2.7 Phase 1 HTTP 验收：调查创建/详情/版本/变更记录/跨城/分页/并发 revision。
 * 运行：ADMIN_PASSWORD=*** AMAP_BASE=http://... node scripts/verify-v27-api.mjs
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
async function poll(taskId, timeout = 60000) {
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

const raw1 = "我准备在深圳市建设充电站，预算 100 万元，寻找三个区域，优先住宅和商业";
const inv = await req("/api/agent/investigations", { method: "POST", body: { title: "V2.7 API 测试调查", rawInput: raw1 } });
const invId = inv.json?.data?.id;
ck("创建调查", inv.status === 201 && Boolean(invId), `status=${inv.status} id=${invId}`);
const emptyDetail = await req(`/api/agent/investigations/${invId}`);
ck("新调查版本为空", emptyDetail.status === 200 && emptyDetail.json?.data?.versions?.length === 0, `versions=${emptyDetail.json?.data?.versions?.length}`);

const parsed = await req("/api/agent/investigate", { method: "POST", body: { message: raw1 } });
const requirement = parsed.json?.data?.requirement;
const v1 = await req("/api/agent/investigate", { method: "POST", body: { message: raw1, confirmed: true, requirement, investigationId: invId, rawInput: raw1 } });
const v1TaskId = v1.json?.data?.taskId;
ck("创建 V1", v1.status === 201 && v1.json?.data?.revision === 1 && v1.json?.data?.investigationId === invId, JSON.stringify(v1.json?.data));
const d1 = await poll(v1TaskId);
ck("V1 任务保存 investigation/rawInput", d1?.investigationId === invId && d1?.revision === 1 && d1?.rawInput === raw1, `rev=${d1?.revision}`);

const v2Req = { ...requirement, budgetWan: 150 };
const v2 = await req("/api/agent/investigate", { method: "POST", body: { message: "预算改成 150 万", confirmed: true, requirement: v2Req, investigationId: invId, rawInput: "预算改成 150 万" } });
const v2TaskId = v2.json?.data?.taskId;
ck("创建 V2 且 parent=V1", v2.json?.data?.revision === 2 && v2.json?.data?.parentTaskId === v1TaskId, JSON.stringify(v2.json?.data));
const d2 = await poll(v2TaskId);
ck("V2 变更记录识别预算", d2?.change?.changedFields?.includes("budgetWan") && /150/.test(d2?.change?.changeSummary ?? ""), d2?.change?.changeSummary ?? "");

const [c1, c2] = await Promise.all([
  req("/api/agent/investigate", { method: "POST", body: { message: "并发 A", confirmed: true, requirement: { ...v2Req, budgetWan: 160 }, investigationId: invId, rawInput: "并发 A" } }),
  req("/api/agent/investigate", { method: "POST", body: { message: "并发 B", confirmed: true, requirement: { ...v2Req, budgetWan: 170 }, investigationId: invId, rawInput: "并发 B" } }),
]);
const revs = [c1.json?.data?.revision, c2.json?.data?.revision].sort((a, b) => a - b);
ck("并发创建 revision 唯一", revs[0] === 3 && revs[1] === 4, JSON.stringify(revs));
await Promise.all([poll(c1.json?.data?.taskId), poll(c2.json?.data?.taskId)]);

const detail = await req(`/api/agent/investigations/${invId}`);
ck("调查详情 4 个版本", detail.status === 200 && detail.json?.data?.versions?.length === 4, `versions=${detail.json?.data?.versions?.length}`);
ck("调查详情含版本报告", detail.json?.data?.versions?.some((v) => v.reports?.length > 0), JSON.stringify(detail.json?.data?.versions?.map((v) => [v.revision, v.reports?.length])));
const revPage = await req(`/api/agent/investigations/${invId}/revisions?limit=2&offset=0`);
ck("版本列表分页", revPage.status === 200 && revPage.json?.data?.total === 4 && revPage.json?.data?.items?.length === 2, JSON.stringify({ total: revPage.json?.data?.total, items: revPage.json?.data?.items?.length }));

const bad = await req("/api/agent/investigate", { method: "POST", body: { message: "非法调查测试", confirmed: true, requirement: v2Req, investigationId: "not-exist", rawInput: "非法调查测试" } });
ck("非法调查 → 404", bad.status === 404, `status=${bad.status}`);

await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
const cross = await req(`/api/agent/investigations/${invId}`);
const crossCreate = await req("/api/agent/investigate", { method: "POST", body: { message: "跨城", confirmed: true, requirement: { ...v2Req, cityKey: "510100", cityName: "成都市" }, investigationId: invId, rawInput: "跨城" } });
ck("跨城读取调查 → 403", cross.status === 403, `status=${cross.status}`);
ck("跨城创建版本 → 403", crossCreate.status === 403, `status=${crossCreate.status}`);
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

const legacy = await req("/api/agent/tasks");
ck("旧任务列表接口兼容", legacy.status === 200 && Array.isArray(legacy.json?.data), `count=${legacy.json?.data?.length}`);

console.log(JSON.stringify({ investigationId: invId, taskIds: [v1TaskId, v2TaskId, c1.json?.data?.taskId, c2.json?.data?.taskId] }));
console.log(`\n== V2.7 Phase 1 API：通过 ${pass}，失败 ${fail} ==`);
if (fail > 0) process.exitCode = 1;
