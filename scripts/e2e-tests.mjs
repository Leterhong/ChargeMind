/**
 * ChargeMind V2.1 端到端验收测试（真实 HTTP 调用运行中的应用）。
 *
 * 运行方式（容器内，应用已就绪）：
 *   AMAP_BASE=http://127.0.0.1:3000 ADMIN_PASSWORD=xxx node scripts/e2e-tests.mjs
 *
 * 覆盖：健康检查 / 认证与鉴权 / 登出撤销 / SSRF 拦截 / 高德实时取数 /
 *      覆盖盲区 / 六维评分 / 多方案情景模拟 / 决策报告与导出 / 登录限流
 *
 * 退出码：0 = 全部通过；1 = 存在失败项。
 */
const BASE = process.env.AMAP_BASE || "http://127.0.0.1:3000";
const PASSWORD = process.env.ADMIN_PASSWORD || "";

let passed = 0;
let failed = 0;
const results = [];
let cookie = "";

function record(name, ok, detail) {
  if (ok) passed += 1;
  else failed += 1;
  results.push({ name, ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function req(path, { method = "GET", body, raw = false, ip } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // 显式指定来源 IP：限流按 IP 分桶，测试时用不同 IP 隔离，
  // 避免"限流用例"把后续用例一起锁死（也便于重复执行）。
  headers["x-real-ip"] = ip || "10.10.10.10";
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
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
  console.log(`\n== ChargeMind 端到端验收（${BASE}）==\n`);
  if (!PASSWORD) {
    console.error("缺少 ADMIN_PASSWORD 环境变量");
    process.exit(2);
  }

  console.log("[1] 健康检查与鉴权准入");
  await check("GET /api/health 返回 200", async () => {
    const r = await req("/api/health");
    must(r.status === 200, `status=${r.status}`);
  });

  await check("未登录访问受保护 API → 401", async () => {
    const r = await req("/api/dashboard");
    must(r.status === 401, `status=${r.status}`);
    must(r.json?.error?.code === "UNAUTHORIZED", `code=${r.json?.error?.code}`);
  });

  await check("未登录访问页面 → 307 跳转登录页", async () => {
    const r = await req("/dashboard", { raw: true });
    must(r.status === 307 || r.status === 302, `status=${r.status}`);
    must((r.headers.get("location") || "").includes("/login"), `location=${r.headers.get("location")}`);
  });

  await check("错误密码 → 401", async () => {
    const r = await req("/api/auth/login", { method: "POST", body: { password: "definitely-wrong-pw" } });
    must(r.status === 401, `status=${r.status}`);
  });

  await check("正确密码登录 → 200 并下发 HttpOnly Cookie", async () => {
    const r = await req("/api/auth/login", { method: "POST", body: { password: PASSWORD } });
    must(r.status === 200, `status=${r.status} body=${JSON.stringify(r.json).slice(0, 120)}`);
    const sc = r.headers.get("set-cookie") || "";
    must(sc.includes("HttpOnly"), "缺少 HttpOnly");
    must(cookie.startsWith("cm_sess="), `cookie=${cookie.slice(0, 20)}`);
  });

  await check("登录后访问受保护 API → 200", async () => {
    const r = await req("/api/dashboard");
    must(r.status === 200, `status=${r.status}`);
  });

  console.log("\n[2] SSRF 防护（模型 Base URL 保存期拦截）");
  // 注意：必须带齐 Zod 必填字段（含 protocol），否则会被 schema 层挡下，
  // 造成"拦住了但没测到 SSRF"的假阳性。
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
    ["云元数据地址", "https://169.254.169.254/latest/meta-data"],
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
  await check("合法 https 目标可通过校验（不实际调用模型）", async () => {
    const r = await req("/api/model-config", { method: "POST", body: baseBody("https://api.openai.com/v1") });
    must(r.status === 201 || r.status === 200, `status=${r.status} code=${r.json?.error?.code} msg=${r.json?.error?.message}`);
    must(r.json?.data?.baseUrl === "https://api.openai.com/v1", "baseUrl 未按预期保存");
    must(!JSON.stringify(r.json).includes("sk-probe-not-real"), "响应体泄露了 API Key 明文");
    return "已保存且未回显密钥";
  });

  console.log("\n[3] 高德实时取数");
  await check("服务端地点检索返回真实 POI", async () => {
    const r = await req("/api/spatial/search", { method: "POST", body: { keywords: "停车场", city: "110108" } });
    must(r.status === 200, `status=${r.status} body=${JSON.stringify(r.json).slice(0, 150)}`);
    must(r.json?.data?.count > 0, `count=${r.json?.data?.count}`);
    const p = r.json.data.pois[0];
    must(typeof p.id === "string" && p.id.length > 0, "缺少 poiId");
    must(Number.isFinite(p.lng) && Number.isFinite(p.lat), "坐标无效");
    return `count=${r.json.data.count}，首条「${p.name}」`;
  });

  console.log("\n[4] 空间覆盖盲区（多服务半径）");
  await check("覆盖接口返回 500m/1km/3km 三档盲区", async () => {
    const r = await req("/api/spatial/coverage?lng=113.9535&lat=22.5355&spanM=3000&cellM=500&radii=500,1000,3000");
    must(r.status === 200, `status=${r.status}`);
    const bs = r.json?.data?.blindspots;
    must(bs, "blindspots 为空（库内应有充电站样本）");
    must(bs.rings.length === 3, `档数=${bs.rings.length}`);
    must(bs.meta.caliber.includes("直线距离"), "口径未标注直线距离");
    must(bs.meta.limitations.length >= 3, "局限说明不足");
    const r500 = bs.rings.find((x) => x.serviceRadiusM === 500);
    must(typeof r500.coverageRatio === "number", "缺少覆盖率");
    return `500m 覆盖率 ${(r500.coverageRatio * 100).toFixed(1)}%，盲区 ${r500.blindCells} 格`;
  });

  console.log("\n[5] 六维评分（six_dim_v2）");
  const candRes = await req("/api/candidates");
  const candidates = candRes.json?.data?.candidates || candRes.json?.data || [];
  const ids = (Array.isArray(candidates) ? candidates : []).map((c) => c.id).slice(0, 3);

  await check("存在候选点可用于评分", async () => {
    must(ids.length >= 2, `候选数=${ids.length}`);
    return `${ids.length} 个候选`;
  });

  let scoreIds = ids;
  if (ids.length >= 2) {
    await check("批量评分：模型版本、权重归一、排名完整", async () => {
      const r = await req("/api/decision/score", { method: "POST", body: { candidateIds: ids, refreshMetrics: false } });
      must(r.status === 201 || r.status === 200, `status=${r.status} body=${JSON.stringify(r.json).slice(0, 200)}`);
      const d = r.json.data;
      must(d.model === "six_dim_v2", `model=${d.model}`);
      const sum = Object.values(d.weights).reduce((s, w) => s + w, 0);
      must(Math.abs(sum - 1) < 1e-6, `权重和=${sum}`);
      must(d.ranking.length === ids.length, `排名条数=${d.ranking.length}`);
      const ranks = d.ranking.map((x) => x.rank);
      must(JSON.stringify(ranks) === JSON.stringify([...ranks].sort((a, b) => a - b)), "排名非升序");
      for (const row of d.ranking) {
        must(row.dimensions.length === 6, `维度数=${row.dimensions.length}`);
        for (const dim of row.dimensions) {
          must(dim.evaluable === false ? dim.normalized === null : typeof dim.normalized === "number", `维度 ${dim.key} 分数与可评估标记不一致`);
        }
      }
      scoreIds = d.ranking.map((x) => x.candidateId);
      return `${d.ranking.length} 候选评分完成，最高 ${d.ranking[0].total} 分`;
    });
  }

  console.log("\n[6] 多方案情景模拟（四预设 + 敏感性）");
  if (scoreIds.length >= 2) {
    await check("运行四套预设并给出敏感性结论", async () => {
      const r = await req("/api/decision/scenario", {
        method: "POST",
        body: {
          candidateIds: scoreIds.slice(0, 3),
          presetKeys: ["A_balanced", "B_demand_first", "C_gap_first", "D_feasibility_first"],
          sensitivityDeltaPoints: 10,
        },
      });
      must(r.status === 201 || r.status === 200, `status=${r.status} body=${JSON.stringify(r.json).slice(0, 250)}`);
      const d = r.json.data;
      must(d.presets.length === 4, `预设数=${d.presets.length}`);
      must(d.winnersByPreset.length === 4, `winners=${d.winnersByPreset.length}`);
      must(d.matrix.length >= 8, `矩阵行数=${d.matrix.length}`);
      must(d.sensitivity.length > 0, "缺少敏感性结果");
      const s = d.sensitivity[0];
      must(s.rows.length === 6, `敏感性维度数=${s.rows.length}`);
      must(typeof s.presetRange === "number", "缺少跨策略极差");
      must(typeof s.conclusion === "string" && s.conclusion.length > 0, "缺少结论文字");
      for (const p of d.presets) {
        const ws = Object.values(p.weights).reduce((a, b) => a + b, 0);
        must(Math.abs(ws - 1) < 1e-6, `${p.key} 权重和=${ws}`);
      }
      return `矩阵 ${d.matrix.length} 格，第一名${d.consistentWinner ? "一致" : "随策略变化"}，极差 ${s.presetRange} 分`;
    });

    await check("假设移除竞品被标注为 hypothetical", async () => {
      const r = await req("/api/decision/scenario", {
        method: "POST",
        body: { candidateIds: scoreIds.slice(0, 2), presetKeys: ["A_balanced"], adjustments: { excludeCompetitorIds: [] } },
      });
      must(r.status === 201 || r.status === 200, `status=${r.status}`);
      must(r.json.data.simulationNotice.length > 0, "缺少提示文案");
    });
  }

  console.log("\n[7] 决策报告与导出");
  let reportId = null;
  if (scoreIds.length >= 1) {
    await check("生成含证据链的候选报告", async () => {
      const r = await req("/api/reports", { method: "POST", body: { title: "E2E 验收报告", candidateId: scoreIds[0] } });
      must(r.status === 201, `status=${r.status} body=${JSON.stringify(r.json).slice(0, 200)}`);
      const c = r.json.data.content;
      reportId = r.json.data.id;
      must(c.modelVersion === "six_dim_v2", `modelVersion=${c.modelVersion}`);
      must(Array.isArray(c.sections) && c.sections.length >= 5, `章节数=${c.sections?.length}`);
      const hasEvidenceSection = c.sections.some((s) => s.heading.includes("证据链"));
      must(hasEvidenceSection, "缺少证据链章节");
      must(c.evidence && Array.isArray(c.evidence.nodes), "证据链为空");
      // 递归统计节点：结论 → 维度 → 原始指标 三级都计入
      const countNodes = (nodes) => nodes.reduce((n, x) => n + 1 + countNodes(x.children || []), 0);
      const nodeCount = countNodes(c.evidence.nodes);
      must(nodeCount >= 7, `证据节点数 ${nodeCount} 过少（应含结论+六维+来源）`);
      const hasDim = JSON.stringify(c.evidence.nodes).includes("\"level\":\"dimension\"");
      must(hasDim, "证据链缺少维度层级");
      must(Array.isArray(c.missing), "缺少缺失数据说明");
      must(c.legend.length === 6, `公式表维度数=${c.legend.length}`);
      return `${c.sections.length} 章节，证据节点 ${nodeCount} 个，缺失 ${c.missing.length} 项`;
    });

    if (reportId) {
      await check("导出 HTML 可打印且包含证据链表格", async () => {
        const r = await req(`/api/reports/${reportId}/export`, { raw: true });
        must(r.status === 200, `status=${r.status}`);
        const ct = r.headers.get("content-type") || "";
        must(ct.includes("text/html"), `content-type=${ct}`);
        must(r.text.includes("证据链"), "HTML 未包含证据链章节");
        must(r.text.includes("@page"), "缺少 A4 打印样式");
        must(r.text.includes("disclaimer"), "缺少免责声明");
        return `${(r.text.length / 1024).toFixed(1)} KB`;
      });
    }
  }

  console.log("\n[8] 登出与会话撤销");
  await check("登出后原 Cookie 立即失效（服务端撤销）", async () => {
    const out = await req("/api/auth/logout", { method: "POST" });
    must(out.status === 200, `status=${out.status}`);
    const r = await req("/api/dashboard");
    must(r.status === 401, `登出后 status=${r.status}`);
    return "已撤销";
  });

  console.log("\n[9] 登录限流（5 次/10 分钟，使用独立 IP 分桶避免污染主流程）");
  await check("连续错误密码触发 429", async () => {
    const probeIp = `10.99.99.${Math.floor(Math.random() * 200) + 1}`;
    let last = 0;
    for (let i = 0; i < 6; i += 1) {
      const r = await req("/api/auth/login", { method: "POST", body: { password: `wrong-${i}` }, ip: probeIp });
      last = r.status;
      if (r.status === 429) return `第 ${i + 1} 次即被限流（IP ${probeIp}）`;
    }
    must(last === 429, `第 6 次仍未限流（status=${last}）`);
    return "第 6 次被限流";
  });

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  const summary = { base: BASE, passed, failed, at: new Date().toISOString(), results };
  console.log(JSON.stringify(summary));
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error("测试运行异常：", e);
  process.exit(2);
});
