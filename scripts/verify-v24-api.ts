/**
 * V2.4 空间分析 API 验收（真实 HTTP，运行中的应用 + 真实库内数据）。
 *
 * 用法：AMAP_BASE=http://127.0.0.1:3000 ADMIN_PASSWORD=xxx npx tsx scripts/verify-v24-api.ts
 * 覆盖：五类分析、缓存命中、参数校验、城市越权、无数据城市、异步任务、导出、未登录。
 */
const BASE = process.env.AMAP_BASE || "http://127.0.0.1:3000";
const PASSWORD = process.env.ADMIN_PASSWORD || "";

let passed = 0;
let failed = 0;
const failures: string[] = [];

const jar = new Map<string, string>();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");

async function req(path: string, init: { method?: string; body?: unknown; raw?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const c = cookie();
  if (c) headers.Cookie = c;
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: "manual",
  });
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  for (const sc of setCookies) {
    const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || "");
    if (m) jar.set(m[1]!, m[2]!);
  }
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

async function check(name: string, fn: () => Promise<string | void>) {
  try {
    const detail = await fn();
    passed += 1;
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    failed += 1;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`${name}: ${msg}`);
    console.log(`  ✗ ${name} — ${msg}`);
  }
}

function must(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  console.log(`\n== V2.4 空间分析 API 验收（${BASE}）==\n`);
  if (!PASSWORD) {
    console.error("缺少 ADMIN_PASSWORD");
    process.exit(2);
  }

  console.log("[1] 鉴权与基础校验");
  await check("未登录访问 → 401", async () => {
    const r = await fetch(`${BASE}/api/spatial/analysis?kind=coverage`);
    must(r.status === 401, `status=${r.status}`);
  });

  await check("登录成功", async () => {
    const r = await req("/api/auth/login", { method: "POST", body: { password: PASSWORD } });
    must(r.status === 200, `status=${r.status} ${r.text.slice(0, 120)}`);
  });

  await check("非法 kind → 422", async () => {
    const r = await req("/api/spatial/analysis?kind=nope");
    must(r.status === 422, `status=${r.status}`);
  });

  await check("越权 cityAdcode → 403", async () => {
    const r = await req("/api/spatial/analysis?kind=coverage&cityAdcode=510100");
    must(r.status === 403, `status=${r.status}（应 403）`);
    must((r.json?.error?.message || "").includes("当前城市"), `错误信息：${r.json?.error?.message}`);
  });

  console.log("\n[2] 五类分析 + 缓存");
  const ids: Record<string, string> = {};

  await check("覆盖分析（并集/重叠/未覆盖）", async () => {
    const r = await req("/api/spatial/analysis?kind=coverage&radii=500,1000,3000&gridM=500");
    must(r.status === 200, `status=${r.status} ${r.text.slice(0, 160)}`);
    const d = r.json.data;
    ids.coverage = d.id;
    must(d.result.radii.length === 3, "半径档数不对");
    must(d.facilityCount > 0, "设施数为 0");
    must(d.result.meta.limitations.length >= 3, "缺少限制说明");
    return `${d.facilityCount} 站 / 1km 覆盖 ${(d.result.radii[1].coverageRatio * 100).toFixed(0)}%`;
  });

  await check("相同参数命中缓存（id 一致）", async () => {
    const r = await req("/api/spatial/analysis?kind=coverage&radii=500,1000,3000&gridM=500");
    must(r.status === 200, `status=${r.status}`);
    must(r.json.data.cached === true, "未命中缓存");
    must(r.json.data.id === ids.coverage, "缓存 id 不一致");
  });

  await check("密度分析（热点 + 分类统计）", async () => {
    const r = await req("/api/spatial/analysis?kind=density&gridM=500");
    must(r.status === 200, `status=${r.status}`);
    const d = r.json.data;
    ids.density = d.id;
    must(d.result.hotspots.length > 0, "无热点");
    const total = Object.values(d.result.categoryTotals).reduce((a: number, b) => a + Number(b), 0);
    must(total > 0, "需求类 POI 为 0");
    return `${total} 条需求 POI / ${d.result.hotspots.length} 热点`;
  });

  await check("盲区分析（分级汇总自洽）", async () => {
    const r = await req("/api/spatial/analysis?kind=blindspots&radiusM=1000&gridM=500");
    must(r.status === 200, `status=${r.status}`);
    const s = r.json.data.result.summary;
    ids.blindspots = r.json.data.id;
    must(s.high + s.medium + s.low + s.insufficient === s.blind, "分级合计不等于盲区数");
    return `盲区 ${s.blind}/${s.total}，高 ${s.high} / 中 ${s.medium} / 低 ${s.low} / 数据不足 ${s.insufficient}`;
  });

  await check("机会分析（可评估/不可评估分离 + 公式）", async () => {
    const r = await req("/api/spatial/analysis?kind=opportunity&radiusM=1000&gridM=500");
    must(r.status === 200, `status=${r.status}`);
    const d = r.json.data;
    ids.opportunity = d.id;
    must(String(d.result.formula).includes("spatial_v1"), "公式缺少算法版本");
    const sumW = Object.values(d.result.weights).reduce((a: number, b) => a + Number(b), 0);
    must(Math.abs(sumW - 1) < 1e-6, "权重不为 1");
    if (d.dataCompleteness >= 0.3) must(d.result.areas.length > 0, "完整度足够但没有机会区域");
    return `完整度 ${(d.dataCompleteness * 100).toFixed(0)}% / 机会 ${d.result.areas.length} / 不可评估 ${d.result.notEvaluable.length}`;
  });

  await check("竞争分析（多半径 + 密度）", async () => {
    const r = await req("/api/spatial/analysis?kind=competition&radii=500,1000,3000");
    must(r.status === 200, `status=${r.status}`);
    const d = r.json.data;
    ids.competition = d.id;
    must(d.result.radii.length === 3, "半径档数不对");
    return `1km ${d.result.radii[1].facilityCount} 站`;
  });

  console.log("\n[3] 导出");
  await check("CSV 导出（带口径注释 + BOM）", async () => {
    const res = await fetch(`${BASE}/api/spatial/export?resultId=${ids.coverage}&format=csv`, { headers: { Cookie: cookie() } });
    const buf = Buffer.from(await res.arrayBuffer());
    must(res.status === 200, `status=${res.status}`);
    must((res.headers.get("content-type") || "").includes("text/csv"), "content-type 非 csv");
    must(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, "缺少 UTF-8 BOM");
    const text = buf.toString("utf8");
    must(text.includes("radiusM"), "缺少表头");
    must(text.includes("口径"), "缺少口径说明");
  });

  await check("GeoJSON 导出（FeatureCollection + 限制说明）", async () => {
    const r = await req(`/api/spatial/export?resultId=${ids.opportunity}&format=geojson`);
    must(r.status === 200, `status=${r.status}`);
    const g = JSON.parse(r.text);
    must(g.type === "FeatureCollection", "非 FeatureCollection");
    must(Array.isArray(g.properties?.limitations), "缺少 limitations");
  });

  await check("导出不存在的 resultId → 404", async () => {
    const r = await req("/api/spatial/export?resultId=not-exists&format=csv");
    must(r.status === 404, `status=${r.status}（应 404）`);
  });

  console.log("\n[4] 异步任务");
  await check("创建后台任务并轮询到成功", async () => {
    const create = await req("/api/spatial/tasks", { method: "POST", body: { kind: "blindspots", params: { radiusM: 2000, gridM: 1000 } } });
    must(create.status === 201, `status=${create.status} ${create.text.slice(0, 160)}`);
    const id = create.json.data.task.id;
    let status = "queued";
    let resultId: string | null = null;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      const r = await req(`/api/spatial/tasks/${id}`);
      must(r.status === 200, `轮询 status=${r.status}`);
      status = r.json.data.task.status;
      resultId = r.json.data.task.resultId;
      if (["succeeded", "failed", "cancelled"].includes(status)) break;
    }
    must(status === "succeeded", `最终状态=${status} error=${create.json?.data?.task?.error ?? ""}`);
    must(Boolean(resultId), "缺少 resultId");
    const res = await req(`/api/spatial/results/${resultId}`);
    must(res.status === 200, `取结果 status=${res.status}`);
    must(res.json.data.result.summary, "结果缺少 summary");
    return `任务成功，结果 ${resultId}`;
  });

  await check("任务越权创建（其他城市）→ 403", async () => {
    const r = await req("/api/spatial/tasks", { method: "POST", body: { kind: "coverage", cityAdcode: "510100" } });
    must(r.status === 403, `status=${r.status}`);
  });

  console.log("\n[5] 无数据城市");
  await check("切到成都：分析返回空结果，不借用深圳数据", async () => {
    const sw = await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
    must(sw.status === 200, `切换 status=${sw.status}`);
    const r = await req("/api/spatial/analysis?kind=coverage&gridM=1000");
    must(r.status === 200, `status=${r.status}`);
    must(r.json.data.cityAdcode === "510100", `cityAdcode=${r.json.data.cityAdcode}`);
    must(r.json.data.facilityCount === 0, `设施数=${r.json.data.facilityCount}`);
    const opp = await req("/api/spatial/analysis?kind=opportunity&radiusM=1000&gridM=1000");
    must(opp.json.data.result.areas.length === 0, "无数据城市仍产出机会区域");
    const back = await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
    must(back.status === 200, "切回深圳失败");
    return "成都 0 设施 / 0 机会区域";
  });

  console.log("\n[6] 设置页密钥脱敏");
  await check("GET /api/settings/amap 不回传 Key/安全密钥明文", async () => {
    const r = await req("/api/settings/amap");
    must(r.status === 200, `status=${r.status}`);
    const d = r.json.data;
    must(typeof d.configured === "boolean", "缺少 configured");
    must(!("key" in d) && !("securityCode" in d), "响应仍包含 key/securityCode 字段");
    if (d.configured) {
      must(typeof d.keyHint === "string" && d.keyHint.includes("…"), `keyHint 不是脱敏值：${d.keyHint}`);
      must(d.keyHint.length <= 12, `keyHint 过长：${d.keyHint}`);
    }
    must(!JSON.stringify(d).includes("2d43d412"), "响应中出现完整 Key");
  });

  await check("只提交 Key 或缺安全密钥 → 422（不落库）", async () => {
    const r = await req("/api/settings/amap", { method: "PUT", body: { key: "0123456789abcdef0123456789abcdef" } });
    must(r.status === 422, `status=${r.status}`);
  });

  console.log("\n[7] 投资机会查询接口");
  await check("GET /api/spatial/opportunities 返回最近机会结果", async () => {
    const r = await req("/api/spatial/opportunities");
    must(r.status === 200, `status=${r.status} ${r.text.slice(0, 120)}`);
    must(Array.isArray(r.json.data.areas), "areas 非数组");
    must(typeof r.json.data.formula === "string", "缺少公式");
    return `${r.json.data.areas.length} 个机会区域`;
  });

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  if (failed > 0) {
    for (const f of failures) console.log(` - ${f}`);
    process.exitCode = 1;
  }
}

void main();
