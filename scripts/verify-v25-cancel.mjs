/**
 * V2.5 任务取消/重试验收（必须在服务本机运行，避免公网往返延迟把任务"等"完成）。
 * 运行：docker exec chargemind-web-1 node scripts/verify-v25-cancel.mjs
 */
const BASE = process.env.AGENT_BASE ?? "http://127.0.0.1:3000";
const PW = process.env.ADMIN_PASSWORD ?? "";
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
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}
async function poll(id, timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 300));
    const q = await req(`/api/agent/tasks/${id}`);
    if (q.json?.data && ["succeeded", "failed", "cancelled"].includes(q.json.data.status)) return q.json.data;
  }
  return (await req(`/api/agent/tasks/${id}`)).json?.data ?? null;
}

await req("/api/auth/login", { method: "POST", body: { password: PW } });
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
const msg = "深圳建充电站，预算100万元，找三个区域，优先住宅和商业";
const parsed = await req("/api/agent/investigate", { method: "POST", body: { message: msg } });
const requirement = parsed.json?.data?.requirement;
// 唯一参数避免缓存命中，确保有可观察的运行窗口
const slow = { ...requirement, radiusM: 2800 + Math.floor(Math.random() * 200), gridM: 250 };
const startedAt = Date.now();
const created = await req("/api/agent/investigate", { method: "POST", body: { message: msg, confirmed: true, requirement: slow } });
const id = created.json?.data?.taskId;
console.log("created", created.status, id, "createMs", Date.now() - startedAt);
check("创建任务", created.status === 201 && Boolean(id), id ?? "");

await new Promise((r) => setTimeout(r, 250));
const before = await req(`/api/agent/tasks/${id}`);
console.log("beforeCancel", before.json?.data?.status, before.json?.data?.progress, "elapsed", Date.now() - startedAt);
const del = await req(`/api/agent/tasks/${id}`, { method: "DELETE" });
check("运行中取消返回 cancelled", del.status === 200 && del.json?.data?.status === "cancelled", `status=${del.status} ${JSON.stringify(del.json?.data ?? del.json?.error)}`);
const after = await poll(id);
check("取消后没有候选/报告", after?.status === "cancelled" && (after?.candidates?.length ?? 0) === 0 && !after?.reportId, `candidates=${after?.candidates?.length} report=${after?.reportId}`);
check("取消任务不可继续写成功结果（再查询仍 cancelled）", after?.status === "cancelled");
const retry = await req(`/api/agent/tasks/${id}`, { method: "POST" });
check("取消后可重试", retry.status === 200 && retry.json?.data?.status === "queued", `status=${retry.status}`);
const retried = await poll(id);
check("重试后成功并产出候选", retried?.status === "succeeded" && (retried?.candidates?.length ?? 0) > 0, `status=${retried?.status} candidates=${retried?.candidates?.length}`);

console.log(`\n== 取消/重试：通过 ${pass}，失败 ${fail} ==`);
if (fail > 0) process.exitCode = 1;
