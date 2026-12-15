/**
 * V2.9 阶段二空间上下文 API 验收（真实 HTTP + 真实 PostgreSQL）。
 * 需要生产构建已启动在 API_BASE（默认 3000）。
 * 只读：不写数据库、不调用模型、不执行工具。
 */
export {};

import { prisma } from "@/lib/prisma";

const BASE = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PW = process.env.ADMIN_PASSWORD ?? "";
const TASK_ID = "cmxo47bx40006ezusr83ezetb";
const CITY = "440300";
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
const isFiniteNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

async function main() {
  try {
    const noAuth = await fetch(BASE + `/api/map/context?taskId=${TASK_ID}`);
    ck("M1 未登录拒绝读取空间上下文", noAuth.status === 401, String(noAuth.status));

    const login = await req("/api/auth/login", { method: "POST", body: { password: PW } });
    ck("M2 管理员登录", login.status === 200, String(login.status));
    const city = await req("/api/city/switch", { method: "POST", body: { cityKey: CITY } });
    ck("M3 切换深圳", city.status === 200, String(city.status));

    const missing = await req("/api/map/context");
    ck("M4 缺少 taskId 返回参数错误", [400, 422].includes(missing.status), String(missing.status));
    const unknown = await req("/api/map/context?taskId=not-a-task-id");
    ck("M5 未知 taskId 返回 404", unknown.status === 404, String(unknown.status));

    const ctxRes = await req(`/api/map/context?taskId=${TASK_ID}`);
    const ctx = ctxRes.json?.data;
    ck("M6 读取真实任务空间上下文", ctxRes.status === 200 && ctx?.taskId === TASK_ID, `${ctxRes.status}/${ctx?.taskId}`);
    ck("M7 任务归属与坐标系统", ctx?.cityAdcode === CITY && ctx?.coordinateSystem === "GCJ02" && ctx?.hasSpatialData === true, JSON.stringify({ city: ctx?.cityAdcode, cs: ctx?.coordinateSystem }));
    ck("M8 真实候选 3 个", Array.isArray(ctx?.candidates) && ctx.candidates.length === 3, String(ctx?.candidates?.length));

    const candidates = ctx?.candidates ?? [];
    ck("M9 候选坐标全部有限且为 GCJ02 范围", candidates.every((c: any) => isFiniteNum(c.centerLng) && isFiniteNum(c.centerLat) && c.centerLng > 73 && c.centerLng < 136 && c.centerLat > 3 && c.centerLat < 54), JSON.stringify(candidates.map((c: any) => [c.rank, c.centerLng, c.centerLat])));
    const rank1 = candidates.find((c: any) => c.rank === 1);
    ck("M10 候选 #1 真实指标", rank1?.score === 51.6 && rank1?.grade === "B" && rank1?.cellM === 781 && rank1?.metrics?.nearestFacilityM === 104, JSON.stringify(rank1 ? { score: rank1.score, grade: rank1.grade, cellM: rank1.cellM, nearest: rank1.metrics?.nearestFacilityM } : null));

    const evidence: any[] = ctx?.evidence ?? [];
    ck("M11 真实证据 14 条", evidence.length === 14, String(evidence.length));
    ck("M12 所有证据有来源与归属状态", evidence.every((e) => e.id && e.source && e.attributionStatus && e.kind), JSON.stringify(evidence.filter((e) => !e.id || !e.source).map((e) => e.id)));
    ck("M13 有空间位置的证据坐标合法", evidence.every((e) => !e.spatial || (e.spatial.type === "city" && e.spatial.lng == null && e.spatial.lat == null) || (e.spatial.type === "candidates" && e.spatial.lng == null && e.spatial.lat == null && e.spatial.candidateIds?.length > 0) || (isFiniteNum(e.spatial.lng) && isFiniteNum(e.spatial.lat) && e.spatial.lng > 73 && e.spatial.lng < 136 && e.spatial.lat > 3 && e.spatial.lat < 54)), JSON.stringify(evidence.filter((e) => e.spatial && e.spatial.type !== "city" && e.spatial.type !== "candidates" && !isFiniteNum(e.spatial.lng)).map((e) => e.id)));

    const riskEvidence = evidence.filter((e) => e.kind === "candidate_risks");
    ck("M14 无坐标候选风险证据不伪造位置", riskEvidence.length >= 1 && riskEvidence.every((e) => e.spatial === null), JSON.stringify(riskEvidence.map((e) => [e.id, e.spatial])));
    const coverage = evidence.find((e) => e.kind === "spatial_coverage");
    ck("M15 城市级覆盖证据明确不定位", coverage?.spatial?.type === "city" && coverage?.spatial?.lng == null && coverage?.spatial?.lat == null, JSON.stringify(coverage?.spatial));
    const blind = evidence.find((e) => e.kind === "spatial_blindspots");
    ck("M16 盲区证据按真实格网定位", blind?.spatial?.type === "cells" && isFiniteNum(blind?.spatial?.lng) && isFiniteNum(blind?.spatial?.lat), JSON.stringify(blind?.spatial));
    const candidateEvidence = evidence.find((e) => e.kind === "candidates");
    ck("M17 候选证据关联 3 个候选", candidateEvidence?.spatial?.type === "candidates" && Array.isArray(candidateEvidence?.candidateIds) && candidateEvidence.candidateIds.length === 3, JSON.stringify({ type: candidateEvidence?.spatial?.type, ids: candidateEvidence?.candidateIds }));
    ck("M18 证据挂接假设与调整", evidence.some((e) => e.hypotheses?.length > 0) && evidence.some((e) => e.adjustments?.length > 0), JSON.stringify({ h: evidence.filter((e) => e.hypotheses?.length).length, a: evidence.filter((e) => e.adjustments?.length).length }));

    ck("M19 机会/覆盖/竞争分析来自真实结果", ctx?.analysis?.opportunity?.areas?.length === 20 && ctx?.analysis?.coverage?.radii?.length === 3 && ctx?.analysis?.competition != null, JSON.stringify({ areas: ctx?.analysis?.opportunity?.areas?.length, radii: ctx?.analysis?.coverage?.radii?.length }));
    const compTarget = ctx?.analysis?.competition?.target;
    const compMatchesCandidate = compTarget == null || candidates.some((c: any) => Math.abs(c.centerLng - compTarget.lng) < 1e-6 && Math.abs(c.centerLat - compTarget.lat) < 1e-6);
    ck("M20 覆盖为城市级，竞争 target 若存在必须来自真实候选", ctx?.analysis?.coverage?.target == null && compMatchesCandidate, JSON.stringify({ coverage: ctx?.analysis?.coverage?.target, competition: compTarget }));
    const blindAnalysis = ctx?.analysis?.blindspots;
    ck("M21 盲区总数/存储代表数/截断", blindAnalysis?.totalCells === 7772 && blindAnalysis?.storedCells === 100 && blindAnalysis?.cells?.length === 100 && blindAnalysis?.truncated === true, JSON.stringify({ total: blindAnalysis?.totalCells, stored: blindAnalysis?.storedCells, cells: blindAnalysis?.cells?.length, truncated: blindAnalysis?.truncated }));

    ck("M22 充电站加载/总数与截断", ctx?.charging?.length === 800 && ctx?.counts?.charging === 1253 && ctx?.counts?.chargingLoaded === 800 && ctx?.truncated === true, JSON.stringify({ loaded: ctx?.charging?.length, total: ctx?.counts?.charging, truncated: ctx?.truncated }));
    ck("M23 需求 POI 加载/总数", ctx?.demand?.length === 798 && ctx?.counts?.demand === 798 && ctx?.counts?.demandLoaded === 798, JSON.stringify({ loaded: ctx?.demand?.length, total: ctx?.counts?.demand }));

    ck("M24 数据质量未知不归零", ctx?.quality?.level === "low" && typeof ctx?.quality?.occupancy500m === "number" && Math.abs(ctx.quality.occupancy500m - 0.0056565) < 1e-7 && ctx?.quality?.demandPoiCount === 796, JSON.stringify({ level: ctx?.quality?.level, occ: ctx?.quality?.occupancy500m, demand: ctx?.quality?.demandPoiCount }));
    ck("M25 城市数据集版本与缺失类别", ctx?.dataset?.cityDatasetVersion === "v1" && ctx?.dataset?.completeness === 0.9 && Array.isArray(ctx?.dataset?.missingCategories) && ctx.dataset.missingCategories.includes("gas_station"), JSON.stringify({ version: ctx?.dataset?.cityDatasetVersion, completeness: ctx?.dataset?.completeness, missing: ctx?.dataset?.missingCategories }));
    ck("M26 任务数据版本明确为空而非 0", ctx?.meta?.taskDatasetVersion == null && ctx?.meta?.taskDataFingerprint === "a8564a5a77a796d07d93741c28e09ef42ae940ee", JSON.stringify({ dv: ctx?.meta?.taskDatasetVersion, fp: ctx?.meta?.taskDataFingerprint }));

    const raw = JSON.stringify(ctx ?? {});
    ck("M27 响应不暴露服务端 Key", !/webserviceKey|apiKey|AMAP_KEY|secret/i.test(raw), "疑似包含密钥字段");

    const other = await prisma.agentTask.findFirst({ where: { cityAdcode: { not: CITY } }, select: { id: true, cityAdcode: true } });
    if (other) {
      const switched = await req("/api/city/switch", { method: "POST", body: { cityKey: other.cityAdcode } });
      const cross = await req(`/api/map/context?taskId=${TASK_ID}`);
      ck("M28 跨城市读取任务空间数据被拒绝", switched.status === 200 && [403, 404].includes(cross.status), `${switched.status}/${cross.status}`);
      await req("/api/city/switch", { method: "POST", body: { cityKey: CITY } });
    } else {
      ck("M28 跨城市读取任务空间数据被拒绝（无其他城市任务，跳过）", true);
    }

    const logout = await req("/api/auth/logout", { method: "POST", body: {} });
    const afterLogout = await fetch(BASE + `/api/map/context?taskId=${TASK_ID}`, { headers: { Cookie: cookie() } });
    ck("M29 退出后拒绝读取", logout.status === 200 && afterLogout.status === 401, `${logout.status}/${afterLogout.status}`);

    console.log(`\nPhase 2 spatial API verification: ${pass} passed, ${fail} failed`);
    if (fail > 0) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
