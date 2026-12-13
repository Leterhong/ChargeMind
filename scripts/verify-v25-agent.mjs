/**
 * V2.5 AI 选址智能体验收（真实 HTTP，对运行中的服务）。
 * 运行：ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/verify-v25-agent.mjs
 */
const BASE = process.env.AMAP_BASE ?? "http://127.0.0.1:3000";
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
  return { status: res.status, json, text };
}

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}
async function poll(taskId, timeoutMs = 120000) {
  const started = Date.now();
  let detail = null;
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 1000));
    const q = await req(`/api/agent/tasks/${taskId}`);
    detail = q.json?.data ?? null;
    if (detail && ["succeeded", "failed", "cancelled"].includes(detail.status)) break;
  }
  return detail;
}

await req("/api/auth/login", { method: "POST", body: { password: PW } });
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
console.log("[1] 需求理解与追问");
const missing = await req("/api/agent/investigate", { method: "POST", body: { message: "帮我在深圳找适合建充电站的区域" } });
check("缺预算/数量 → 返回追问且不建任务", missing.status === 200 && Array.isArray(missing.json?.data?.missing) && missing.json.data.missing.includes("预算"), `missing=${JSON.stringify(missing.json?.data?.missing)}`);

const msg = "我准备在深圳市建设新能源汽车充电站，预算 100 万元，希望寻找三个值得进一步考察的区域，优先考虑住宅区和商业区";
const parsed = await req("/api/agent/investigate", { method: "POST", body: { message: msg } });
const requirement = parsed.json?.data?.requirement;
check("预算/数量/城市/场景提取正确", requirement?.budgetWan === 100 && requirement?.targetCount === 3 && requirement?.cityKey === "440300" && requirement?.categories?.includes("residential") && requirement?.categories?.includes("mall"), JSON.stringify({ b: requirement?.budgetWan, c: requirement?.targetCount, cats: requirement?.categories }));
check("明确条件与默认条件可区分", requirement?.sources?.budgetWan === "explicit" && requirement?.sources?.radiusM === "default", JSON.stringify(requirement?.sources));

console.log("\n[2] 深圳真实数据完整分析");
const started = await req("/api/agent/investigate", { method: "POST", body: { message: msg, confirmed: true, requirement } });
const taskId = started.json?.data?.taskId;
check("确认后创建任务", started.status === 201 && Boolean(taskId), `taskId=${taskId}`);
const detail = await poll(taskId);
const tools = (detail?.toolCalls ?? []).map((t) => t.tool);
check("任务成功且进度 100", detail?.status === "succeeded" && detail?.progress === 100, `status=${detail?.status}`);
check("真实调用五类 V2.4 分析工具", ["analyze_coverage", "analyze_density", "analyze_competition", "analyze_blindspots", "analyze_opportunities"].every((t) => tools.includes(t)), tools.join(","));
check("生成候选区域（非凑数）", (detail?.candidates?.length ?? 0) >= 1 && (detail?.candidates?.length ?? 0) <= 3, `candidates=${detail?.candidates?.length}`);
check("候选指标为真实数值", (detail?.candidates ?? []).every((c) => Number.isFinite(c.centerLng) && Number.isFinite(c.centerLat) && c.score >= 0 && c.score <= 100), JSON.stringify((detail?.candidates ?? []).map((c) => [c.rank, c.score, c.grade])));
check("存在决策与不确定性", Boolean(detail?.decision?.rationale) && (detail?.decision?.uncertainty?.length ?? 0) > 0, detail?.decision?.rationale?.slice(0, 60));
check("证据链 >= 6 且含空间结果 ID", (detail?.evidence?.length ?? 0) >= 6 && detail.evidence.some((e) => e.source === "SpatialAnalysisResult" && e.sourceId), `evidence=${detail?.evidence?.length}`);
check("报告已生成", Boolean(detail?.reportId), detail?.reportId ?? "");

// 候选指标与机会结果逐项对账
const oppEvidence = detail?.evidence?.find((e) => e.kind === "spatial_opportunity");
if (oppEvidence?.sourceId) {
  const raw = await req(`/api/spatial/results/${oppEvidence.sourceId}`);
  const areas = raw.json?.data?.result?.areas ?? [];
  const top = detail.candidates?.[0];
  const match = areas.find((a) => Math.abs(a.centerLng - top.centerLng) < 1e-6 && Math.abs(a.centerLat - top.centerLat) < 1e-6);
  check("候选指标与 V2.4 机会结果一致", Boolean(match) && Math.abs(match.score - top.score) < 0.6 && Math.abs(match.metrics.demandScore - Number(top.metrics.demandScore)) <= 1, `api=${match?.score} agent=${top.score}`);
} else {
  check("候选指标与 V2.4 机会结果一致", false, "缺少机会证据 sourceId");
}

if (detail?.reportId) {
  const report = await req(`/api/reports/${detail.reportId}`);
  const sections = report.json?.data?.content?.sections ?? [];
  const headings = sections.map((s) => s.heading);
  check("报告含候选/证据/限制章节", headings.some((h) => h.includes("候选")) && headings.some((h) => h.includes("证据清单")) && headings.some((h) => h.includes("尚未获取")), headings.join(" | ").slice(0, 160));
  const exported = await fetch(`${BASE}/api/reports/${detail.reportId}/export`, { headers: { Cookie: cookie() } });
  const html = await exported.text();
  check("HTML 导出可用且含免责声明", exported.status === 200 && html.includes("不代表投资收益") && html.includes("证据清单"), `status=${exported.status}`);
}

console.log("\n[3] 取消与重试");
const c = await req("/api/agent/investigate", { method: "POST", body: { message: msg, confirmed: true, requirement } });
const cancelId = c.json?.data?.taskId;
await new Promise((r) => setTimeout(r, 700));
const del = await req(`/api/agent/tasks/${cancelId}`, { method: "DELETE" });
check("运行中可取消", del.status === 200 && del.json?.data?.status === "cancelled", `status=${del.status} ${JSON.stringify(del.json?.data ?? del.json?.error)}`);
const cancelled = await poll(cancelId, 30000);
check("取消后状态为 cancelled 且无候选/报告", cancelled?.status === "cancelled" && (cancelled?.candidates?.length ?? 0) === 0 && !cancelled?.reportId, `candidates=${cancelled?.candidates?.length} report=${cancelled?.reportId}`);
const retry = await req(`/api/agent/tasks/${cancelId}`, { method: "POST" });
check("取消任务可重试", retry.status === 200 && retry.json?.data?.status === "queued", `status=${retry.status}`);
const retried = await poll(cancelId);
check("重试后成功产出候选", retried?.status === "succeeded" && (retried?.candidates?.length ?? 0) > 0, `status=${retried?.status} candidates=${retried?.candidates?.length}`);

console.log("\n[4] 成都数据不足");
await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
const cdMsg = "我准备在成都市建设新能源汽车充电站，预算 80 万元，希望寻找两个值得考察的区域";
const cdParsed = await req("/api/agent/investigate", { method: "POST", body: { message: cdMsg } });
const cdReq = cdParsed.json?.data?.requirement;
const cdStart = await req("/api/agent/investigate", { method: "POST", body: { message: cdMsg, confirmed: true, requirement: cdReq } });
const cdDetail = await poll(cdStart.json?.data?.taskId);
check("成都任务成功结束但不生成候选", cdDetail?.status === "succeeded" && (cdDetail?.candidates?.length ?? 0) === 0, `status=${cdDetail?.status} candidates=${cdDetail?.candidates?.length}`);
check("明确说明数据不足、拒绝虚假推荐", /数据不足/.test(cdDetail?.decision?.rationale ?? "") && (cdDetail?.decision?.recommendedCandidateId ?? null) === null, cdDetail?.decision?.rationale?.slice(0, 80));
check("数据不足仍生成说明报告", Boolean(cdDetail?.reportId), cdDetail?.reportId ?? "");

console.log("\n[5] 跨城市与权限");
const crossParse = await req("/api/agent/investigate", { method: "POST", body: { message: "帮我分析深圳的选址" } });
check("成都上下文提深圳 → 422", crossParse.status === 422 && /切换城市/.test(crossParse.json?.error?.message ?? ""), `status=${crossParse.status}`);
const crossDetail = await req(`/api/agent/tasks/${taskId}`);
check("跨城读取深圳任务 → 403", crossDetail.status === 403, `status=${crossDetail.status}`);
const crossList = await req("/api/agent/tasks");
check("任务列表按城市隔离", !(crossList.json?.data ?? []).some((t) => t.id === taskId), `count=${(crossList.json?.data ?? []).length}`);

console.log("\n[6] 安全与模型配置");
await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
const cfg = await req("/api/model-config");
check("模型配置列表不含密钥字段", cfg.status === 200 && !JSON.stringify(cfg.json).includes("apiKeyEnc") && !/\"apiKey\":/.test(JSON.stringify(cfg.json)), `status=${cfg.status}`);
const badTest = await req("/api/model-config/test", { method: "POST", body: { id: "not-exist", mode: "chat" } });
check("不存在的模型测试 → 404（不自动调用）", badTest.status === 404, `status=${badTest.status}`);
const tasks = await req("/api/agent/tasks");
check("任务列表包含历史任务", tasks.status === 200 && Array.isArray(tasks.json?.data) && tasks.json.data.length > 0, `count=${tasks.json?.data?.length}`);
const toolsCat = await req("/api/agent/tools");
check("工具注册中心清单可读（>=12 个）", toolsCat.status === 200 && (toolsCat.json?.data?.tools?.length ?? 0) >= 12, `tools=${toolsCat.json?.data?.tools?.length}`);

console.log(`\n== 结果：通过 ${pass}，失败 ${fail} ==`);
if (fail > 0) process.exitCode = 1;
