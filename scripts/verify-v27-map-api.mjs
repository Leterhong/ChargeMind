/**
 * V2.7 地图上下文 API 测试（线上/本地真实数据库）。
 * 运行：ADMIN_PASSWORD=*** AMAP_BASE=http://... node scripts/verify-v27-map-api.mjs
 */
const BASE = process.env.AMAP_BASE ?? "http://127.0.0.1:3000";
const PW = process.env.ADMIN_PASSWORD ?? "";
if (!PW) { console.error("缺少 ADMIN_PASSWORD"); process.exit(1); }
const jar = new Map();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
async function req(path, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (init.body) headers["Content-Type"] = "application/json";
  headers.Cookie = cookie();
  const res = await fetch(BASE + path, { ...init, headers, body: init.body ? JSON.stringify(init.body) : undefined });
  const set = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of set) { const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || ""); if (m) jar.set(m[1], m[2]); }
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
let pass = 0, fail = 0;
const ck = (n, ok, d = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "✓" : "✗"} ${n}${d ? ` — ${d}` : ""}`); };
function hav(a, b) {
  const R = 6371008.8; const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat); const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
await req("/api/auth/login", { method: "POST", body: { password: PW } });
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

const tasks = (await req("/api/agent/tasks")).json?.data ?? [];
const withC = tasks.find((t) => t.candidateCount > 0);
const noC = tasks.find((t) => t.candidateCount === 0);
if (!withC) { console.error("没有带候选的任务"); process.exit(2); }
const detail = (await req(`/api/agent/tasks/${withC.id}`)).json?.data;
const cand = detail.candidates[0];
const ctx = await req(`/api/map/context?taskId=${withC.id}`);
const d = ctx.json?.data;
ck("地图上下文 200", ctx.status === 200 && d?.hasSpatialData === true, `status=${ctx.status}`);
ck("坐标系声明 GCJ02", d?.coordinateSystem === "GCJ02");
ck("充电站/需求 POI 非空", d?.charging?.length > 0 && d?.demand?.length > 0, `charging=${d?.charging?.length} demand=${d?.demand?.length}`);
ck("地图点位均在深圳合法范围", (d?.charging ?? []).every((p) => p.lng > 113.6 && p.lng < 114.7 && p.lat > 22.3 && p.lat < 22.9));
const nearest = Math.min(...(d?.charging ?? []).map((p) => hav({ lng: cand.centerLng, lat: cand.centerLat }, p)));
const expected = Number(cand.metrics?.nearestFacilityM ?? NaN);
ck("候选到最近充电站与任务指标对齐", Number.isFinite(expected) && Math.abs(nearest - expected) <= 2, `map=${nearest.toFixed(1)}m task=${expected}m`);
ck("需求 POI 明确为代理口径", /代理|不等于/.test(d?.note ?? ""), d?.note ?? "");

if (noC) {
  const empty = await req(`/api/map/context?taskId=${noC.id}`);
  const e = empty.json?.data;
  ck("无候选版本不返回空间数据", empty.status === 200 && e?.hasSpatialData === false && e?.charging?.length === 0 && e?.demand?.length === 0);
}

const bad = await req("/api/map/context?taskId=not-exist");
ck("非法任务 404", bad.status === 404, `status=${bad.status}`);
await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
const cross = await req(`/api/map/context?taskId=${withC.id}`);
ck("跨城市地图数据 403", cross.status === 403, `status=${cross.status}`);
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

console.log(`\n== 地图上下文 API：通过 ${pass}，失败 ${fail} ==`);
if (fail > 0) process.exitCode = 1;
