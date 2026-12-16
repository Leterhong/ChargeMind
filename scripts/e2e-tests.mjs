/**
 * ChargeMind V2.2 端到端验收测试（真实 HTTP 调用运行中的应用）。
 *
 * 运行：AMAP_BASE=http://127.0.0.1:3000 ADMIN_PASSWORD=xxx node scripts/e2e-tests.mjs
 *
 * V2.2 新增覆盖：
 * - 认证失败关闭（登出后 SSR 页面同样 307，不只是 API 401）
 * - IP 不可伪造：换 X-Forwarded-For 无法重置登录限流
 * - 城市隔离：切换城市后看不到他城数据；跨城候选不可同批评分
 * - POI 查询状态与来源分离（success/empty/failed/not_queried/cached + source）
 * - 评分四要素：权重 / 数据完整度 / 可评估比例 / 可信度
 *
 * 注意：限流为进程内实现，重跑前需 `docker restart chargemind-web-1` 清除计数。
 */
const BASE = process.env.AMAP_BASE || "http://127.0.0.1:3000";
const PASSWORD = process.env.ADMIN_PASSWORD || "";

let passed = 0;
let failed = 0;
const results = [];
const jar = new Map();
function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function record(name, ok, detail) {
  if (ok) passed += 1;
  else failed += 1;
  results.push({ name, ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function req(path, { method = "GET", body, raw = false, headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const ch = cookieHeader();
  if (ch) headers.Cookie = ch;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  for (const sc of setCookies) {
    const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || "");
    if (m) jar.set(m[1], m[2]);
  }
  if (raw) return { status: res.status, text: await res.text(), headers: res.headers };
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json, headers: res.headers };
}

async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, true, typeof detail === "string" ? detail : "");
  } catch (e) {
    record(name, false, e instanceof Error ? e.message : String(e));
  }
}

function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function main() {
  console.log(`\n== ChargeMind V2.2 端到端验收（${BASE}）==\n`);
  if (!PASSWORD) {
    console.error("缺少 ADMIN_PASSWORD 环境变量");
    process.exit(2);
  }

  console.log("[1] 健康检查、安全响应头与鉴权准入");
  await check("GET /api/health 返回 200", async () => {
    const r = await req("/api/health");
    must(r.status === 200, `status=${r.status}`);
  });

  await check("匿名健康检查仅返回最小存活状态，不泄露配置/安全诊断", async () => {
    const r = await req("/api/health");
    const d = r.json?.data;
    must(d?.database && typeof d.database.connected === "boolean", "缺少 database.connected");
    must(!JSON.stringify(d).toLowerCase().includes("password"), "健康检查疑似泄露口令信息");
    must(!d?.security, "匿名请求不应返回 security 状态块");
    must(d?.config?.encryptionKey === undefined && d?.config?.adminPasswordConfigured === undefined, "匿名请求不应返回密钥/口令配置状态");
    return `connected=${d.database.connected}`;
  });

  await check("安全响应头齐全（nosniff / DENY / referrer）", async () => {
    const r = await req("/api/health");
    must(r.headers.get("x-content-type-options") === "nosniff", "缺少 X-Content-Type-Options");
    must((r.headers.get("x-frame-options") || "") === "DENY", "缺少 X-Frame-Options");
    must(Boolean(r.headers.get("referrer-policy")), "缺少 Referrer-Policy");
  });

  await check("未登录访问受保护 API → 401", async () => {
    const r = await req("/api/dashboard");
    must(r.status === 401, `status=${r.status}`);
  });

  await check("未登录访问页面 → 307 跳转登录", async () => {
    const r = await req("/dashboard", { raw: true });
    must(r.status === 307 || r.status === 302, `status=${r.status}`);
    must((r.headers.get("location") || "").includes("/login"), "未跳转 /login");
  });

  await check("错误密码 → 401", async () => {
    const r = await req("/api/auth/login", { method: "POST", body: { password: "definitely-wrong-pw" } });
    must(r.status === 401, `status=${r.status}`);
  });

  await check("正确密码登录 → 200 且 Cookie 含 HttpOnly", async () => {
    const r = await req("/api/auth/login", { method: "POST", body: { password: PASSWORD } });
    must(r.status === 200, `status=${r.status} body=${JSON.stringify(r.json).slice(0, 150)}`);
    must((r.headers.get("set-cookie") || "").includes("HttpOnly"), "缺少 HttpOnly");
    must(jar.get("cm_sess"), "会话 Cookie 未设置");
  });

  console.log("\n[2] SSRF 防护（保存期拦截）");
  const baseBody = (baseUrl) => ({
    displayName: "ssrf-probe",
    modelName: "gpt",
    modelId: "gpt-4o-mini",
    protocol: "openai_chat_completions",
    apiKey: "sk-probe-not-real",
    baseUrl,
  });
  const ssrfCases = [
    ["http:// 协议", "http://api.openai.com/v1"],
    ["localhost", "https://localhost/v1"],
    ["内网 IP", "https://192.168.1.10/v1"],
    ["环回 IPv4", "https://127.0.0.1/v1"],
    ["IPv6 环回", "https://[::1]/v1"],
    ["云元数据", "https://169.254.169.254/latest/meta-data"],
    ["含 userinfo", "https://user:pass@api.openai.com/v1"],
    ["特权端口", "https://api.openai.com:22/v1"],
  ];
  for (const [label, baseUrl] of ssrfCases) {
    await check(`拦截 ${label}`, async () => {
      const r = await req("/api/model-config", { method: "POST", body: baseBody(baseUrl) });
      must(r.status === 400 || r.status === 422, `status=${r.status}（应被拦截）`);
      must(r.json?.ok === false, "未返回失败");
      const code = r.json?.error?.code;
      must(code === "BLOCKED_TARGET" || code === "INVALID_INPUT", `code=${code}`);
      return `code=${code}`;
    });
  }
  await check("合法 https 可保存且不回显密钥", async () => {
    const r = await req("/api/model-config", { method: "POST", body: baseBody("https://api.openai.com/v1") });
    must(r.status === 201 || r.status === 200, `status=${r.status} ${r.json?.error?.message ?? ""}`);
    must(!JSON.stringify(r.json).includes("sk-probe-not-real"), "响应泄露密钥");
  });

  console.log("\n[3] 高德实时取数与查询状态");
  await check("地点检索返回真实 POI（含地址字段）", async () => {
    const r = await req("/api/spatial/search", { method: "POST", body: { keywords: "停车场", city: "110108" } });
    must(r.status === 200, `status=${r.status}`);
    must(r.json?.data?.count > 0, `count=${r.json?.data?.count}`);
    const p = r.json.data.pois[0];
    must("address" in p, "缺少 address 字段");
    return `count=${r.json.data.count}`;
  });

  await check("周边分析每类都有 status 与 source（十类）", async () => {
    const r = await req("/api/spatial/nearby", { method: "POST", body: { lng: 113.9535, lat: 22.5355, radii: [500, 1000] } });
    must(r.status === 200, `status=${r.status}`);
    const cats = r.json?.data?.byCategory ?? [];
    must(cats.length === 10, `类目数=${cats.length}（应为 10）`);
    for (const c of cats) {
      must(typeof c.status === "string", `${c.key} 缺少 status`);
      must(["success", "empty", "failed", "not_queried", "cached"].includes(c.status), `${c.key} status 非法：${c.status}`);
      must(typeof c.source === "string", `${c.key} 缺少 source`);
      must(typeof c.fromCache === "boolean", `${c.key} 缺少 fromCache`);
    }
    const cached = cats.filter((c) => c.status === "cached").length;
    return `10 类全部带状态；缓存命中 ${cached} 类`;
  });

  console.log("\n[4] 覆盖盲区（本城口径）");
  await check("返回 500/1000/3000 三档且带 cityKey", async () => {
    const r = await req("/api/spatial/coverage?lng=113.9535&lat=22.5355&radii=500,1000,3000");
    must(r.status === 200, `status=${r.status}`);
    const d = r.json?.data;
    must(d?.cityKey, "缺少 cityKey");
    must(d.blindspots, `blindspots 为空：${d?.emptyReason ?? ""}`);
    must(d.blindspots.rings.length === 3, `档数=${d.blindspots.rings.length}`);
    must(d.blindspots.meta.caliber.includes("直线距离"), "口径未标注直线距离");
    const r500 = d.blindspots.rings.find((x) => x.serviceRadiusM === 500);
    return `${d.cityKey} 500m 覆盖率 ${Math.round(r500.coverageRatio * 100)}%`;
  });

  console.log("\n[5] 六维评分四要素");
  const candRes = await req("/api/candidates");
  const candidates = Array.isArray(candRes.json?.data) ? candRes.json.data : [];
  const ids = candidates.map((c) => c.id).slice(0, 3);

  await check("候选列表属于当前城市并带完整度", async () => {
    must(ids.length >= 2, `候选数=${ids.length}`);
    const first = candidates[0];
    must(first.cityKey === "440300", `cityKey=${first.cityKey}（V2.3 起统一为市级 adcode）`);
    must("dataCompleteness" in first, "缺少 dataCompleteness");
    return `${ids.length} 个候选（${first.cityKey}）`;
  });

  let scoreOk = false;
  await check("评分返回权重/完整度/可评估比例/可信度（四者独立）", async () => {
    const r = await req("/api/decision/score", { method: "POST", body: { candidateIds: ids, refreshMetrics: false } });
    must(r.status === 201 || r.status === 200, `status=${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
    const d = r.json.data;
    must(d.model === "six_dim_v2", `model=${d.model}`);
    const sum = Object.values(d.weights).reduce((s, w) => s + w, 0);
    must(Math.abs(sum - 1) < 1e-6, `权重和=${sum}`);
    for (const row of d.ranking) {
      must(typeof row.dataCompleteness === "number", `${row.candidateName} 缺少 dataCompleteness`);
      must(typeof row.evaluableRatio === "number", `${row.candidateName} 缺少 evaluableRatio`);
      must(["high", "medium", "low"].includes(row.confidence), `${row.candidateName} confidence 非法`);
      must(["complete", "partial", "insufficient"].includes(row.dataStatus), `${row.candidateName} dataStatus 非法`);
      must(row.dimensions.length === 6, "维度数不为 6");
      for (const dim of row.dimensions) {
        must(Array.isArray(dim.inputs?.required), `维度 ${dim.key} 缺少 inputs.required`);
        if (!dim.evaluable && dim.partial) must(typeof dim.provisionalScore === "number", `维度 ${dim.key} 部分取数应有参考分`);
      }
    }
    scoreOk = true;
    const top = d.ranking[0];
    return `完整度 ${Math.round(top.dataCompleteness * 100)}% · 可评估比例 ${Math.round(top.evaluableRatio * 100)}% · 可信度 ${top.confidence}`;
  });

  console.log("\n[6] 多方案情景模拟（同城）");
  if (scoreOk) {
    await check("四预设矩阵 + 敏感性（仅本城候选）", async () => {
      const r = await req("/api/decision/scenario", {
        method: "POST",
        body: { candidateIds: ids.slice(0, 3), presetKeys: ["A_balanced", "B_demand_first", "C_gap_first", "D_feasibility_first"] },
      });
      must(r.status === 201 || r.status === 200, `status=${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
      const d = r.json.data;
      must(d.presets.length === 4, "预设数不为 4");
      must(d.sensitivity.length > 0, "缺少敏感性结果");
      return `矩阵 ${d.matrix.length} 格，极差 ${d.sensitivity[0]?.presetRange ?? "—"} 分`;
    });
  }

  console.log("\n[7] 城市隔离（V2.2 核心）");
  await check("切换到成都：返回该城市数据到位情况", async () => {
    // 故意仍传旧业务键，验证 V2.3 的旧值兼容（归一为 510100）
    const r = await req("/api/city/switch", { method: "POST", body: { cityKey: "chengdu" } });
    must(r.status === 200, `status=${r.status}`);
    const d = r.json.data;
    must(d.cityKey === "510100", `cityKey=${d.cityKey}（旧键 chengdu 应归一为 510100）`);
    must(typeof d.hasData === "boolean", "缺少 hasData");
    must(Array.isArray(d.missing) && d.missing.length > 0, "缺少 missing 清单");
    return `hasData=${d.hasData}，缺失 ${d.missing.length} 项`;
  });

  await check("成都看不到深圳候选（不跨城复用数据）", async () => {
    const r = await req("/api/candidates");
    must(r.status === 200, `status=${r.status}`);
    const list = Array.isArray(r.json.data) ? r.json.data : [];
    must(list.every((c) => c.cityKey === "510100"), "返回了其他城市的候选");
    must(list.length === 0, `成都应无候选，实际 ${list.length} 条`);
    return "候选 0 条（隔离生效）";
  });

  await check("成都看不到深圳 POI", async () => {
    const r = await req("/api/pois");
    const list = Array.isArray(r.json?.data) ? r.json.data : [];
    must(list.length === 0, `成都应无 POI，实际 ${list.length} 条`);
    return "POI 0 条";
  });

  await check("在成都提交深圳候选评分 → 422 拒绝", async () => {
    const r = await req("/api/decision/score", { method: "POST", body: { candidateIds: ids.slice(0, 2) } });
    must(r.status === 422, `status=${r.status}（应 422）`);
    must((r.json?.error?.message || "").includes("城市"), `错误信息未提及城市：${r.json?.error?.message}`);
    return "跨城评分被拒绝";
  });

  await check("成都在无数据状态下不产出盲区结论", async () => {
    const r = await req("/api/spatial/coverage?lng=104.0657&lat=30.5723&radii=500,1000,3000");
    must(r.status === 200, `status=${r.status}`);
    const d = r.json.data;
    must(d.cityKey === "510100", `cityKey=${d.cityKey}`);
    must(d.blindspots === null, "成都无站点却返回了盲区数据");
    must(Boolean(d.emptyReason), "缺少空态原因");
    return `空态：${d.emptyReason}`;
  });

  await check("切回深圳：数据恢复且候选回来", async () => {
    const r = await req("/api/city/switch", { method: "POST", body: { cityKey: "shenzhen" } });
    must(r.status === 200, `status=${r.status}`);
    const c = await req("/api/candidates");
    must((c.json.data || []).length > 0, "切回深圳后仍无候选");
    return `候选 ${c.json.data.length} 个`;
  });

  await check("受限地区（台湾 710400）不可作为分析城市 → 422", async () => {
    const r = await req("/api/city/switch", { method: "POST", body: { cityKey: "710400" } });
    must(r.status === 422, `status=${r.status}（应 422）`);
    must((r.json?.error?.message || "").includes("受限"), `错误信息未说明受限：${r.json?.error?.message}`);
    return "710400 被拒绝且说明原因";
  });

  await check("采集任务拒绝跨城/受限区县（不消耗配额）", async () => {
    const cross = await req("/api/collect/tasks", { method: "POST", body: { cityAdcode: "440300", districtAdcode: "510104", categories: ["charging_station"] } });
    must(cross.status === 422, `跨城区县 status=${cross.status}（应 422）`);
    const limited = await req("/api/collect/tasks", { method: "POST", body: { cityAdcode: "710400", categories: ["charging_station"] } });
    must(limited.status === 422, `受限城市 status=${limited.status}（应 422）`);
    return "跨城区县与受限城市均被 422 拒绝";
  });

  console.log("\n[8] 决策报告（含城市绑定）");
  let reportId = null;
  if (scoreOk) {
    await check("报告正文绑定城市且含证据链", async () => {
      const r = await req("/api/reports", { method: "POST", body: { title: "E2E V2.2 报告", candidateId: ids[0] } });
      must(r.status === 201, `status=${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
      const c = r.json.data.content;
      reportId = r.json.data.id;
      must(c.city?.key === "440300", `报告城市=${c.city?.key}`);
      must(c.sections.some((s) => s.heading.includes("证据链")), "缺少证据链章节");
      must(c.legend.length === 6, "公式表维度数不为 6");
      return `${c.sections.length} 章节，城市 ${c.city.name}`;
    });
  }
  if (reportId) {
    await check("导出 HTML 可打印", async () => {
      const r = await req(`/api/reports/${reportId}/export`, { raw: true });
      must(r.status === 200, `status=${r.status}`);
      must((r.headers.get("content-type") || "").includes("text/html"), "content-type 非 html");
      must(r.text.includes("@page"), "缺少 A4 打印样式");
      must(r.text.includes("证据链"), "缺少证据链章节");
    });
  }

  console.log("\n[8b] 投资测算（候选 → 投资回报）");
  await check("投资测算返回 NPV/IRR/情景/敏感性", async () => {
    const r = await req("/api/investment/analyze", { method: "POST", body: { candidateId: ids[0], save: false } });
    must(r.status === 200, `status=${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
    const d = r.json.data.result;
    must(d && typeof d.capex?.totalWan === "number" && d.capex.totalWan > 0, "缺少正值总投资");
    must(typeof d.returns?.npvWan === "number", "缺少 NPV");
    must(d.scenarios?.length === 3, `情景数=${d.scenarios?.length}`);
    must(d.sensitivity?.length === 6, `敏感性数=${d.sensitivity?.length}`);
    must(Array.isArray(d.warnings) && d.warnings.length > 0, "缺少风险提示");
    return `总投资 ${d.capex.totalWan} 万 · NPV ${d.returns.npvWan} 万 · 回收期 ${d.returns.paybackYears ?? "未回收"}`;
  });

  await check("投资测算页面可渲染", async () => {
    jar.set("cm_city", "440300");
    const r = await req("/investment-analysis", { raw: true });
    must(r.status === 200, `status=${r.status}`);
    must(r.text.includes("投资测算"), "缺少页面标题");
    must(!r.text.includes("Application error"), "页面出现服务端异常");
    return "页面 200";
  });

  console.log("\n[9] V2.3 页面与城市上下文（SSR 真实渲染）");
  const PAGES = ["/dashboard", "/site-selection", "/business-analysis", "/competitor-analysis", "/scenario-simulation", "/ai-agent", "/decision-reports", "/cities"];
  await check("8 个业务页面 + 全国城市数据中心均 200（当前深圳）", async () => {
    jar.set("cm_city", "440300");
    const bad = [];
    for (const p of PAGES) {
      const r = await req(p, { raw: true });
      if (r.status !== 200) bad.push(`${p}=${r.status}`);
    }
    must(bad.length === 0, `非 200：${bad.join(", ")}`);
    return `${PAGES.length} 个页面全部 200`;
  });

  await check("全国城市数据中心包含真实概览与深圳行", async () => {
    const r = await req("/cities", { raw: true });
    must(r.status === 200, `status=${r.status}`);
    must(r.text.includes("全国城市数据中心"), "缺少页面标题");
    must(r.text.includes("深圳市"), "缺少深圳市行");
    must(r.text.includes("行政区划代码") || r.text.includes("adcode"), "缺少行政区划代码列");
    must(r.text.includes("共"), "缺少城市计数文案");
    // React 会在文本节点间插入 <!-- --> 注释，先去掉再匹配
    const visible = r.text.replace(/<!--.*?-->/g, "");
    must(/共\s*369\s*个城市/.test(visible), "可分析城市数不是 369（港澳台应被排除）");
    must(!visible.includes("台北市"), "受限地区（台北市）不应出现在可分析城市列表");
    return "概览 369 城、深圳行已渲染、无港澳台";
  });

  await check("切到成都后页面显示成都，且 SSR 中无深圳候选残留", async () => {
    jar.set("cm_city", "510100");
    const r = await req("/site-selection", { raw: true });
    must(r.status === 200, `status=${r.status}`);
    must(r.text.includes("成都"), "页面未显示成都");
    must(!r.text.includes("候选C1 · 高新园地铁站片区"), "SSR 中残留深圳候选数据");
    must(!r.text.includes("深圳湾科技生态园"), "SSR 中残留深圳 POI 数据");
    // 地图中心必须来自行政区划表（成都 104.066301 / 30.572961），而不是硬编码深圳
    must(r.text.includes("104.066301"), "地图中心未使用成都市真实中心经度");
    must(r.text.includes("30.572961"), "地图中心未使用成都市真实中心纬度");
    const d = await req("/dashboard", { raw: true });
    must(d.text.includes("尚未建立数据"), "缺少无数据空态提示");
    must(d.text.includes("成都"), "总览页未显示成都");
    return "成都页面无深圳残留，地图中心=成都行政区划中心，空态已提示";
  });

  await check("无效城市 Cookie → 回退到明确可用状态（页面不 500）", async () => {
    jar.set("cm_city", "999999");
    const r = await req("/dashboard", { raw: true });
    must(r.status === 200, `status=${r.status}（应回退而非 500）`);
    must(r.text.includes("城市已回退"), "缺少回退提示");
    must(r.text.includes("深圳市"), "未回退到默认城市");
    jar.set("cm_city", "440300");
    return "无效 999999 已回退并提示";
  });

  await check("AI Agent 拒绝跨城市任务（必须先切换城市）", async () => {
    jar.set("cm_city", "440300");
    const res = await fetch(`${BASE}/api/agent/chat`, {
      method: "POST",
      headers: { Cookie: cookieHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ input: "帮我分析成都高新区的充电站选址", withAiInterpretation: false }),
    });
    const text = await res.text();
    must(res.status === 200, `status=${res.status}`);
    must(text.includes("请先在顶栏切换"), `未拒绝跨城任务：${text.slice(0, 240)}`);
    must(text.includes("成都"), "错误信息未指出目标城市");
    return "跨城任务被拒绝并给出切换指引";
  });

  console.log("\n[10] 登出撤销（API 与 SSR 一致）");
  await check("登出后 API 401", async () => {
    const out = await req("/api/auth/logout", { method: "POST" });
    must(out.status === 200, `status=${out.status}`);
    const r = await req("/api/dashboard");
    must(r.status === 401, `登出后 status=${r.status}`);
  });

  await check("登出后 SSR 页面同样 307（不是只有 API 拦截）", async () => {
    const r = await req("/dashboard", { raw: true });
    must(r.status === 307 || r.status === 302, `登出后页面 status=${r.status}（应跳转登录）`);
    must((r.headers.get("location") || "").includes("/login"), "未跳转 /login");
    return "页面与 API 判定一致";
  });

  console.log("\n[11] 登录限流（伪造 X-Forwarded-For 无效）");
  await check("换不同 X-Forwarded-For 仍触发 429", async () => {
    let last = 0;
    for (let i = 0; i < 8; i += 1) {
      const r = await req("/api/auth/login", {
        method: "POST",
        body: { password: `wrong-${i}` },
        headers: { "x-forwarded-for": `10.99.${i}.${i + 1}` },
      });
      last = r.status;
      if (r.status === 429) return `第 ${i + 1} 次即被限流（伪造 IP 未能重置计数）`;
    }
    must(last === 429, `8 次仍未限流（status=${last}），限流可能可被绕过`);
    return "第 8 次被限流";
  });

  console.log("\n[12] 邮箱注册与登录（独立会话）");
  const emailJar = new Map();
  async function emailReq(path, { method = "GET", body } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const cookie = [...emailJar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    for (const sc of typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""]) {
      const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || "");
      if (m) emailJar.set(m[1], m[2]);
    }
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    return { status: res.status, json };
  }

  const e2eEmail = `e2e-${Date.now()}@example.com`;
  const e2ePassword = "E2ePassword123!";
  await check("邮箱注册成功并建立账号会话", async () => {
    const r = await emailReq("/api/auth/register", { method: "POST", body: { email: e2eEmail, password: e2ePassword, name: "E2E 用户" } });
    must(r.status === 200, `status=${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
    must(r.json?.data?.user?.email === e2eEmail, "返回邮箱不一致");
    const me = await emailReq("/api/auth/me");
    must(me.json?.data?.authenticated === true && me.json?.data?.email === e2eEmail, "注册后 /api/auth/me 未识别账号");
    return e2eEmail;
  });

  await check("重复邮箱注册被 409 拒绝", async () => {
    const r = await emailReq("/api/auth/register", { method: "POST", body: { email: e2eEmail.toUpperCase(), password: e2ePassword } });
    must(r.status === 409 && r.json?.error?.code === "EMAIL_TAKEN", `status=${r.status} code=${r.json?.error?.code}`);
    return "EMAIL_TAKEN";
  });

  await check("邮箱密码登录：错误密码 401，正确密码 200", async () => {
    const bad = await emailReq("/api/auth/email/login", { method: "POST", body: { email: e2eEmail, password: "wrong-password" } });
    must(bad.status === 401, `wrong status=${bad.status}`);
    const ok = await emailReq("/api/auth/email/login", { method: "POST", body: { email: e2eEmail.toUpperCase(), password: e2ePassword } });
    must(ok.status === 200 && ok.json?.data?.user?.email === e2eEmail, `ok status=${ok.status}`);
    return "case-insensitive login";
  });

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  console.log(JSON.stringify({ base: BASE, passed, failed, at: new Date().toISOString(), results }));
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error("测试运行异常：", e);
  process.exit(2);
});
