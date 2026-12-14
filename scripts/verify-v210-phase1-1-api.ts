/**
 * V2.10 Phase 1.1：反事实 API 真实 HTTP 验证。
 *
 * 需要 `npm run build && npm start -p 3000` 正在运行，且 .env 中有 ADMIN_PASSWORD。
 * 默认使用已经完成的真实反事实分析，不重复消耗模型调用。
 */
export {};

import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { createCounterfactualScenario } from "@/lib/agent/counterfactual/counterfactual-scenario";
import { generateCounterfactualAnalysis } from "@/lib/agent/counterfactual/counterfactual-engine";

const BASE = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PW = process.env.ADMIN_PASSWORD ?? "";
const TASK_ID = "cmxmyf0pz0002ez4gtlbawgo7";
const SOURCE_AI = "cmxmzl4nq0001ezu01wielkb7";
const SOURCE_DETERMINISTIC = "cmxmzmbpu00rjezzgvi6db9ix";
const SCENARIO = "cmxn1ptf20001ezr8g0nca4jq";
const ANALYSIS = "cmxn1wtlr0001ezmsm3vcwx40";

if (!PW) {
  console.error("缺少 ADMIN_PASSWORD");
  process.exit(1);
}
let pass = 0;
let fail = 0;
function ck(name: string, ok: boolean, detail = "") {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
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

async function main() {
  const createdIds: string[] = [];
  try {
    const login = await req("/api/auth/login", { method: "POST", body: { password: PW } });
    ck("P1.1-API1 管理员登录", login.status === 200, String(login.status));
    const city = await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
    ck("P1.1-API1b 切换深圳", city.status === 200, String(city.status));

    const unauthorized = await fetch(BASE + `/api/agent/tasks/${TASK_ID}/counterfactual`);
    ck("P1.1-API2 未登录拒绝访问", unauthorized.status === 401, String(unauthorized.status));

    const list = await req(`/api/agent/tasks/${TASK_ID}/counterfactual`);
    const scenarios = list.json?.data?.scenarios;
    ck(
      "P1.1-API3 场景列表返回真实场景与基线指纹",
      list.status === 200 && Array.isArray(scenarios) && scenarios.some((s: any) => s.id === SCENARIO && s.baselineFingerprint?.length === 64),
      `${list.status} count=${scenarios?.length}`,
    );

    const detail = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}`);
    const scenario = detail.json?.data?.scenario;
    ck(
      "P1.1-API4 场景详情含来源复盘/假设/约束/分析摘要",
      detail.status === 200 && scenario?.id === SCENARIO && scenario?.sourceReflectionId === SOURCE_AI &&
        Array.isArray(scenario?.assumptions) && Array.isArray(scenario?.constraints) && Array.isArray(scenario?.analyses),
      `${detail.status}`,
    );

    const tools = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/tools`);
    const toolNames = (tools.json?.data?.tools ?? []).map((t: any) => t.name);
    ck(
      "P1.1-API5 工具清单只返回真实注册工具",
      tools.status === 200 && toolNames.includes("get_city_data_quality") && toolNames.includes("get_city_pois") && !toolNames.includes("fake_tool"),
      `${tools.status} count=${toolNames.length}`,
    );

    const analysis = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/analysis`);
    const a = analysis.json?.data?.analysis;
    ck(
      "P1.1-API6 分析详情返回 completed/ok/structuredResult/版本列表",
      analysis.status === 200 && a?.id === ANALYSIS && a?.status === "completed" && a?.validationStatus === "ok" &&
        Boolean(a?.structuredResult) && Array.isArray(analysis.json?.data?.versions) && analysis.json.data.versions.length >= 1,
      `${analysis.status} versions=${analysis.json?.data?.versions?.length}`,
    );
    ck(
      "P1.1-API7 分析详情对比结果为 potentially_improved",
      a?.comparisonResult === "potentially_improved",
      String(a?.comparisonResult),
    );

    const version = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/analysis?version=1`);
    ck(
      "P1.1-API8 可按 version 读取分析",
      version.status === 200 && version.json?.data?.analysis?.version === 1,
      `${version.status} version=${version.json?.data?.analysis?.version}`,
    );
    const badVersion = await req(`/api/agent/tasks/${TASK_ID}/counterfactual/${SCENARIO}/analysis?version=0`);
    ck("P1.1-API9 非法 version 返回 400/422", [400, 422].includes(badVersion.status), String(badVersion.status));

    const duplicate = await (async () => {
      // 预置一个 idempotent（force=false）的 completed 分析，避免 API 测试重复调用真实模型。
      const temp = await createCounterfactualScenario({
        taskId: TASK_ID, cityAdcode: "440300", sourceReflectionId: SOURCE_AI,
        scenarioType: "investigation_order", title: `P1.1 API analyze ${Date.now()}`,
        description: "API 分析幂等测试，未执行。",
      });
      createdIds.push(temp.scenario.id);
      const base = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: ANALYSIS } });
      const output = base.structuredResult;
      const seeded = await generateCounterfactualAnalysis({
        taskId: TASK_ID, cityAdcode: "440300", scenarioId: temp.scenario.id,
        chat: (async () => ({ content: JSON.stringify(output), usage: { promptTokens: 10, completionTokens: 20 }, latencyMs: 1 })) as never,
      });
      assert.equal(seeded.status, "completed");
      return req(`/api/agent/tasks/${TASK_ID}/counterfactual/${temp.scenario.id}/analyze`, { method: "POST", body: {} });
    })();
    ck(
      "P1.1-API10 已有 completed 分析时默认分析幂等，不再调用模型",
      duplicate.status === 200 && duplicate.json?.data?.duplicate === true && duplicate.json?.data?.analysis?.status === "completed",
      `${duplicate.status} duplicate=${duplicate.json?.data?.duplicate}`,
    );

    const unique = `P1.1 API 测试 ${Date.now()}`;
    const createBody = {
      sourceReflectionId: SOURCE_AI,
      scenarioType: "tool_selection",
      title: unique,
      description: "API 幂等测试，未执行。",
      assumptions: ["测试假设"],
      constraints: ["测试约束"],
    };
    const create1 = await req(`/api/agent/tasks/${TASK_ID}/counterfactual`, { method: "POST", body: createBody });
    const created = create1.json?.data?.scenario;
    if (created?.id) createdIds.push(created.id);
    ck("P1.1-API11 创建场景", create1.status === 200 && create1.json?.data?.created === true && Boolean(created?.id), `${create1.status}`);
    const create2 = await req(`/api/agent/tasks/${TASK_ID}/counterfactual`, { method: "POST", body: createBody });
    ck(
      "P1.1-API12 同输入重复创建返回已有场景",
      create2.status === 200 && create2.json?.data?.created === false && create2.json?.data?.scenario?.id === created?.id,
    );

    const invalidType = await req(`/api/agent/tasks/${TASK_ID}/counterfactual`, {
      method: "POST",
      body: { sourceReflectionId: SOURCE_AI, scenarioType: "invalid_type" },
    });
    ck("P1.1-API13 非法场景类型返回 400/422", [400, 422].includes(invalidType.status), String(invalidType.status));

    const deterministic = await req(`/api/agent/tasks/${TASK_ID}/counterfactual`, {
      method: "POST",
      body: { sourceReflectionId: SOURCE_DETERMINISTIC, scenarioType: "investigation_order" },
    });
    ck("P1.1-API14 确定性复盘来源返回 400/422", [400, 422].includes(deterministic.status), String(deterministic.status));

    const crossTask = await req(`/api/agent/tasks/cmx_not_a_task/counterfactual/${SCENARIO}`);
    ck("P1.1-API15 跨任务读取返回 403/404", [403, 404].includes(crossTask.status), String(crossTask.status));

    const crossAnalyze = await req(`/api/agent/tasks/cmx_not_a_task/counterfactual/${SCENARIO}/analyze`, { method: "POST", body: {} });
    ck("P1.1-API16 跨任务分析返回 403/404", [403, 404].includes(crossAnalyze.status), String(crossAnalyze.status));

    console.log(`\n结果：${pass} passed, ${fail} failed`);
    if (fail > 0) process.exitCode = 1;
  } finally {
    if (createdIds.length > 0) {
      await prisma.counterfactualAnalysis.deleteMany({ where: { scenarioId: { in: createdIds } } });
      await prisma.counterfactualScenario.deleteMany({ where: { id: { in: createdIds } } });
    }
  }
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });
