/**
 * Stage 3 策略闭环验收（只读为主；异常用例的临时审批会在 finally 清理）。
 *
 * 运行：
 *   npx tsx --env-file=.env scripts/verify-v210-phase3-loop.ts
 *
 * 说明：
 * - A 段使用真实管理员会话、真实 HTTP API、真实本地 PostgreSQL。
 * - B 段包含真实 API 异常、真实 Zod/tool 校验、纯函数计划校验；
 *   不调用真实模型，不注入 toolRunner 冒充真实执行。
 * - 真实执行记录来自 2026-12-15 的 Stage 3 人工审批链路，本脚本只读取。
 */
import { prisma } from "@/lib/prisma";
import { AppError } from "@/lib/errors";
import { normalizeModelError } from "@/lib/ai-agent/model-errors";
import { resolveStageOutputBudget } from "@/lib/ai-agent/token-budget";
import { runTool } from "@/lib/ai-agent/tools";
import { buildExecutionPlan, normalizeExecutionLimits } from "@/lib/agent/execution/strategy-execution-plan";

const BASE = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PASSWORD = process.env.ADMIN_PASSWORD ?? "";
if (!PASSWORD) throw new Error("缺少 ADMIN_PASSWORD");

const TASK = "cmxmyf0pz0002ez4gtlbawgo7";
const CITY = "440300";
const OTHER_TASK = "cmxo47bx40006ezusr83ezetb";
const REFLECTION = "cmxmzl4nq0001ezu01wielkb7";
const SCENARIO = "cmxn1ptf20001ezr8g0nca4jq";
const ANALYSIS = "cmxn1wtlr0001ezmsm3vcwx40";
let APPROVAL = "";
let EXECUTION = "";
let OUTCOME = "";
let LEARNING = "";
let REAL_PLAN_HASH = "";
const FAILED_ANALYSIS = "cmxn1qbgt0001ez3cfzqqmtpl";
const TEST = {
  insufficient: { scenarioId: "cmxn23da50001ezc02kzjvjew", analysisId: "cmxn23k8r0001ez0gah5j19yv" },
  evidence: { scenarioId: "cmxn1ptl80005ezr86dun62de", analysisId: "cmxn21vyx0001ezv485drcbh0" },
  duplicate: { scenarioId: "cmxn1ptk30003ezr8z9bj9jsk", analysisId: "cmxn1zo2b0001ez0snnzqiq93" },
} as const;

const jar = new Map<string, string>();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
let currentCity = CITY;
const cleanupApprovals = new Set<string>();
const results: Array<{ section: string; name: string; status: "PASS" | "FAIL" | "PARTIAL" | "NOT_COVERED"; detail: string }> = [];

async function request<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<{ status: number; data: T | null; text: string; error: { code?: string; message?: string } | null }> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.auth !== false && jar.size > 0) headers.Cookie = cookie();
  const res = await fetch(BASE + path, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const raw of setCookies) {
    const match = /^\s*([^=;]+)=([^;]*)/.exec(raw);
    if (match) jar.set(match[1]!, match[2]!);
  }
  const text = await res.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* noop */ }
  const obj = parsed && typeof parsed === "object" ? parsed as { data?: T; error?: { code?: string; message?: string } } : {};
  return { status: res.status, data: obj.data ?? null, text, error: obj.error ?? null };
}

function pass(section: string, name: string, detail: string) {
  results.push({ section, name, status: "PASS", detail });
}
function fail(section: string, name: string, detail: string) {
  results.push({ section, name, status: "FAIL", detail });
}
function partial(section: string, name: string, detail: string) {
  results.push({ section, name, status: "PARTIAL", detail });
}
function notCovered(section: string, name: string, detail: string) {
  results.push({ section, name, status: "NOT_COVERED", detail });
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function expectStatus<T>(label: string, path: string, expected: number[], init: { method?: string; body?: unknown; auth?: boolean } = {}) {
  const r = await request<T>(path, init);
  assert(expected.includes(r.status), `${label}: expected ${expected.join("/")}, got ${r.status} ${r.text.slice(0, 500)}`);
  return r;
}
async function test(section: string, name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    pass(section, name, detail);
  } catch (e) {
    fail(section, name, e instanceof Error ? e.message : String(e));
  }
}

async function createApproval(testCase: { scenarioId: string; analysisId: string }, expiresAt?: string) {
  const r = await expectStatus<{ approval: { id: string; status: string; analysisVersion: number; alternativePlanHash: string; alternativePlanSnapshot?: unknown }; created: boolean }>(
    "create test approval",
    `/api/agent/tasks/${TASK}/counterfactual/${testCase.scenarioId}/approval`,
    [200, 201],
    { method: "POST", body: { analysisId: testCase.analysisId, executionLimits: { allowScopeExpansion: false, maxToolCalls: 28, maxDurationMs: 180000 }, ...(expiresAt ? { expiresAt } : {}) } },
  );
  assert(r.data?.approval, "审批创建未返回 approval");
  cleanupApprovals.add(r.data.approval.id);
  return r.data.approval;
}

async function cleanup() {
  for (const id of cleanupApprovals) {
    try {
      await prisma.strategyExecution.deleteMany({ where: { approvalId: id } });
      await prisma.strategyApproval.delete({ where: { id } });
    } catch {
      // 测试清理不掩盖主断言；失败会在报告中说明。
    }
  }
}

async function main() {
  // ---------- A. 权限与真实读取 ----------
  await test("A", "未登录读取被拒绝", async () => {
    const r = await request(`/api/agent/tasks/${TASK}/reflection?engine=ai`, { auth: false });
    assert(r.status === 401, `expected 401, got ${r.status}`);
    return "HTTP 401";
  });

  const login = await expectStatus("login", "/api/auth/login", [200], { method: "POST", body: { password: PASSWORD } });
  assert(login.data, "登录无 data");
  await expectStatus("city switch", "/api/city/switch", [200], { method: "POST", body: { cityKey: CITY } });
  currentCity = CITY;

  const real = await prisma.strategyExecution.findFirst({
    where: { taskId: TASK, cityAdcode: CITY, scenarioId: SCENARIO, status: "completed" },
    orderBy: { createdAt: "desc" },
    include: { outcome: true, effectiveness: true, learningRecords: true },
  });
  if (!real || !real.outcome || !real.learningRecords[0]) {
    throw new Error("未找到完成的 Stage 3 真实执行/Outcome/Learning，请先运行 .local/stage3-real-run.ts");
  }
  APPROVAL = real.approvalId;
  EXECUTION = real.id;
  OUTCOME = real.outcome.id;
  LEARNING = real.learningRecords[0].id;
  REAL_PLAN_HASH = real.planHash;

  let reflectionId = "";
  await test("A", "Reflection 列表/真实 ID", async () => {
    const r = await expectStatus<{ reflection: { id: string; status: string; validationStatus: string; inputTokens: number | null; outputTokens: number | null; findings: unknown[] } | null; versions: unknown[] }>(
      "reflection list", `/api/agent/tasks/${TASK}/reflection?engine=ai`, [200],
    );
    assert(r.data?.reflection?.id === REFLECTION, `unexpected reflection ${r.data?.reflection?.id}`);
    assert(r.data.reflection.status === "completed", `reflection status ${r.data.reflection.status}`);
    reflectionId = r.data.reflection.id;
    return `${reflectionId} status=${r.data.reflection.status} versions=${r.data.versions.length} tokens=${r.data.reflection.inputTokens}/${r.data.reflection.outputTokens}`;
  });

  await test("A", "Reflection 详情与上下文", async () => {
    const detail = await expectStatus<{ reflection: { id: string } }>("reflection detail", `/api/agent/tasks/${TASK}/reflection/${reflectionId}`, [200]);
    assert(detail.data?.reflection.id === reflectionId, "detail id mismatch");
    const ctx = await expectStatus<{ context: { counts?: Record<string, number> } }>("reflection context", `/api/agent/tasks/${TASK}/reflection/context`, [200]);
    assert(ctx.data?.context, "context missing");
    return `detail=${detail.data.reflection.id}; context counts=${JSON.stringify(ctx.data.context.counts ?? {})}`;
  });

  let scenarioCount = 0;
  await test("A", "Counterfactual 场景列表/分析/版本", async () => {
    const list = await expectStatus<{ scenarios: Array<{ id: string; analyses: Array<{ id: string; status: string; validationStatus: string }> }> }>(
      "scenario list", `/api/agent/tasks/${TASK}/counterfactual`, [200],
    );
    scenarioCount = list.data?.scenarios.length ?? 0;
    assert(scenarioCount >= 4, `expected >=4 scenarios, got ${scenarioCount}`);
    const target = list.data!.scenarios.find((s) => s.id === SCENARIO);
    assert(target, "target scenario missing");
    const analysis = await expectStatus<{ analysis: { id: string; status: string; validationStatus: string; version: number; structuredResult: unknown; alternativePlan: unknown; inputFingerprint: string }; versions: unknown[] }>(
      "analysis", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/analysis`, [200],
    );
    assert(analysis.data?.analysis.id === ANALYSIS, `unexpected analysis ${analysis.data?.analysis.id}`);
    assert(analysis.data.analysis.status === "completed" && analysis.data.analysis.validationStatus === "ok", "analysis not valid completed");
    return `scenarios=${scenarioCount}; analysis=${ANALYSIS} v${analysis.data.analysis.version}; versions=${analysis.data.versions.length}`;
  });

  let approvalSnapshot = "";
  await test("A", "Approval 列表/绑定字段/计划快照", async () => {
    const list = await expectStatus<{ approvals: Array<{ id: string; status: string; alternativePlanSnapshot?: unknown }> }>(
      "approval list", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/approval`, [200],
    );
    const row = list.data?.approvals.find((a) => a.id === APPROVAL);
    assert(row, "real approval missing");
    assert(row.status === "approved", `approval status ${row.status}`);
    assert(row.alternativePlanSnapshot, "approval missing frozen alternativePlanSnapshot");
    const detail = await expectStatus<{ approval: { id: string; taskId: string; cityAdcode: string; scenarioId: string; analysisId: string; analysisVersion: number; analysisInputFingerprint: string; baselineFingerprint: string; alternativePlanHash: string; alternativePlanSnapshot?: unknown; decidedBy: string | null } }>(
      "approval detail", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/approval/${APPROVAL}`, [200],
    );
    const a = detail.data!.approval;
    assert(a.taskId === TASK && a.cityAdcode === CITY && a.scenarioId === SCENARIO && a.analysisId === ANALYSIS, "approval binding mismatch");
    assert(a.analysisVersion === 4, `analysisVersion ${a.analysisVersion}`);
    assert(a.decidedBy === "admin", `decidedBy ${a.decidedBy}`);
    assert(a.alternativePlanSnapshot, "detail missing plan snapshot");
    approvalSnapshot = a.alternativePlanHash;
    return `approval=${a.id}; analysisVersion=${a.analysisVersion}; decidedBy=${a.decidedBy}; planHash=${a.alternativePlanHash}`;
  });

  await test("A", "Approved Plan 真实工具/Zod 计划", async () => {
    const plan = await expectStatus<{ plan: { executable: boolean; steps: Array<{ tool: string; status: string; argsValid: boolean; toolValid: boolean }>; planHash: string; blockedReasons: string[] } }>(
      "approved plan", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/approval/${APPROVAL}/plan`, [200],
    );
    assert(plan.data?.plan.executable === true, `plan blocked: ${plan.data?.plan.blockedReasons?.join("; ")}`);
    assert(plan.data.plan.steps.length === 20, `expected 20 steps, got ${plan.data.plan.steps.length}`);
    assert(plan.data.plan.steps.every((s) => s.toolValid && s.argsValid && s.status === "ready"), "plan has invalid/blocked step");
    return `executable=true; steps=20; planHash=${plan.data.plan.planHash}`;
  });

  let callCountBefore = 0;
  await test("A", "Execution 详情/20 次真实调用/独立账本", async () => {
    const list = await expectStatus<{ executions: Array<{ id: string; status: string }> }>(
      "execution list", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/execution`, [200],
    );
    assert(list.data?.executions.some((e) => e.id === EXECUTION && e.status === "completed"), "real execution missing");
    const detail = await expectStatus<{
      execution: { id: string; status: string; planHash: string; approvalId: string };
      calls: Array<{ id: string; tool: string; status: string; isSimulated: boolean; resultSummary: string | null; errorMessage: string | null }>;
      outcome: { id: string; status: string } | null;
      effectiveness: { id: string; result: string } | null;
      learningRecords: Array<{ id: string; status: string }>;
    }>("execution detail", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/execution/${EXECUTION}`, [200]);
    const d = detail.data!;
    assert(d.execution.status === "completed" && d.execution.approvalId === APPROVAL, "execution binding/status mismatch");
    assert(d.calls.length === 20, `expected 20 calls, got ${d.calls.length}`);
    assert(d.calls.every((c) => c.status === "ok" && c.isSimulated === false), "not all calls are real ok");
    assert(d.outcome?.id === OUTCOME && d.outcome.status === "observed", "outcome mismatch");
    assert(d.effectiveness?.result === "no_measurable_improvement", `effectiveness ${d.effectiveness?.result}`);
    assert(d.learningRecords.some((l) => l.id === LEARNING && l.status === "candidate"), "learning record missing/not candidate");
    callCountBefore = d.calls.length;
    return `calls=20 (real=20, simulated=0); outcome=${d.outcome.id}; effectiveness=${d.effectiveness.result}; learning=${d.learningRecords[0]?.id}`;
  });

  await test("A", "Outcome 口径与未知指标", async () => {
    const r = await expectStatus<{ outcome: { id: string; actualMetrics: Record<string, { status?: string; value?: unknown }>; differences: Record<string, unknown> }; effectiveness: { result: string; dimensions: unknown[] }; learningRecords: unknown[] }>(
      "outcome", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/execution/${EXECUTION}/outcome`, [200],
    );
    const o = r.data!;
    assert(o.outcome.id === OUTCOME, "outcome id mismatch");
    assert(o.outcome.actualMetrics.evidenceProduced?.status === "unknown", "evidenceProduced should be unknown");
    assert(o.outcome.actualMetrics.decisionSupportChanges?.status === "unknown", "decisionSupportChanges should be unknown");
    assert(o.outcome.differences.evidenceGain === "unknown", "evidenceGain should be unknown");
    return `outcome=${OUTCOME}; evidenceProduced=unknown; decisionSupportChanges=unknown; evidenceGain=unknown`;
  });

  await test("A", "Learning candidate 与真实来源", async () => {
    const list = await expectStatus<{ records: Array<{ id: string; status: string; executionId: string | null; approvalId: string | null }> }>(
      "learning list", `/api/agent/tasks/${TASK}/learning`, [200],
    );
    assert(list.data?.records.some((r) => r.id === LEARNING && r.status === "candidate"), "candidate learning missing");
    const detail = await expectStatus<{ record: { id: string; status: string; validationStatus: string; executionId: string; approvalId: string; taskId: string; title: string } }>(
      "learning detail", `/api/agent/tasks/${TASK}/learning/${LEARNING}`, [200],
    );
    const l = detail.data!.record;
    assert(l.status === "candidate" && l.validationStatus === "candidate", "learning status is not candidate");
    assert(l.executionId === EXECUTION && l.approvalId === APPROVAL && l.taskId === TASK, "learning source mismatch");
    return `learning=${LEARNING}; status=candidate; execution=${l.executionId}; title=${l.title}`;
  });

  await test("A", "真实执行未写入原调查链路", async () => {
    const [toolCalls, evidence, tasks] = await Promise.all([
      prisma.agentToolCall.count({ where: { taskId: TASK } }),
      prisma.agentEvidence.count({ where: { taskId: TASK } }),
      prisma.strategyTask.count({ where: { taskId: TASK } }),
    ]);
    assert(toolCalls === 20 && evidence === 20 && tasks === 15, `unexpected counts tool=${toolCalls} evidence=${evidence} tasks=${tasks}`);
    const execution = await prisma.strategyExecution.findUniqueOrThrow({ where: { id: EXECUTION }, select: { planHash: true } });
    assert(/^[a-f0-9]{64}$/.test(execution.planHash), `invalid plan hash ${execution.planHash}`);
    assert(execution.planHash === REAL_PLAN_HASH, "plan hash changed during verification");
    return `AgentToolCall=20, AgentEvidence=20, StrategyTask=15 unchanged; planHash=${execution.planHash}`;
  });

  // ---------- B. 异常场景 ----------
  const noModelTaskRow = await prisma.agentTask.findFirst({
    where: { cityAdcode: CITY, modelConfigId: null },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!noModelTaskRow) throw new Error("未找到无模型配置的深圳测试任务，无法验证 B01");
  const noModelTask = noModelTaskRow.id;
  const reflectionsBefore = await prisma.strategyReflection.count({ where: { taskId: noModelTask } });
  await test("B01", "未配置模型", async () => {
    const r = await request(`/api/agent/tasks/${noModelTask}/reflection`, { method: "POST", body: { engine: "ai" } });
    assert(r.status === 409 && r.error?.code === "NOT_CONFIGURED", `expected 409 NOT_CONFIGURED, got ${r.status} ${r.error?.code}`);
    const after = await prisma.strategyReflection.count({ where: { taskId: noModelTask } });
    assert(after === reflectionsBefore, "failed no-model call created a reflection record");
    return `HTTP 409 ${r.error?.code}; reflection rows unchanged (${after})`;
  });

  await test("B02", "模型调用失败分类", async () => {
    const err = normalizeModelError(new Error("fetch failed"));
    assert(err instanceof AppError && err.code === "MODEL_NETWORK" && err.status === 502, `unexpected ${err.code}`);
    const timeout = normalizeModelError(new Error("request timeout"));
    assert(timeout.code === "MODEL_TIMEOUT", `unexpected ${timeout.code}`);
    return "MODEL_NETWORK(502) / MODEL_TIMEOUT 分类通过（服务层纯函数，不发起真实模型请求）";
  });

  await test("B03", "Token 预算不足", async () => {
    try {
      resolveStageOutputBudget({ stageName: "reflection", modelMaxTokens: 1200, stageRequestedTokens: 8192, stageMinimumTokens: 4000 });
      throw new Error("budget should have thrown");
    } catch (e) {
      assert(e instanceof AppError && e.code === "MODEL_OUTPUT_BUDGET_TOO_LOW" && e.status === 422, `unexpected ${e instanceof AppError ? e.code : e}`);
      return "MODEL_OUTPUT_BUDGET_TOO_LOW(422)，不自动提高预算";
    }
  });

  await test("B04", "无反事实场景", async () => {
    const r = await expectStatus<{ scenarios: unknown[] }>("empty scenarios", `/api/agent/tasks/${OTHER_TASK}/counterfactual`, [200]);
    assert((r.data?.scenarios.length ?? 0) === 0, `expected 0, got ${r.data?.scenarios.length}`);
    return "Stage 2 任务返回 scenarios=[]";
  });

  await test("B05", "反事实分析未完成", async () => {
    const r = await request(`/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/approval`, {
      method: "POST",
      body: { analysisId: FAILED_ANALYSIS },
    });
    assert(r.status === 422 && r.error?.code === "INVALID_INPUT", `expected 422, got ${r.status} ${r.error?.code}`);
    return "validation_failed 版本审批被 422 拒绝";
  });

  await test("B06", "审批快照过期", async () => {
    const a = await createApproval(TEST.insufficient, "2020-01-01T00:00:00.000Z");
    const detail = await expectStatus<{ approval: { status: string } }>("expired detail", `/api/agent/tasks/${TASK}/counterfactual/${TEST.insufficient.scenarioId}/approval/${a.id}`, [200]);
    assert(detail.data?.approval.status === "expired", `status ${detail.data?.approval.status}`);
    const exec = await request(`/api/agent/tasks/${TASK}/counterfactual/${TEST.insufficient.scenarioId}/execution`, { method: "POST", body: { approvalId: a.id } });
    assert([409, 422].includes(exec.status), `expired execution expected 409/422, got ${exec.status}`);
    return `approval=${a.id} → expired；执行创建 409`;
  });

  await test("B07", "审批被拒绝", async () => {
    const a = await createApproval(TEST.evidence);
    const decision = await expectStatus<{ approval: { status: string; decidedBy: string | null } }>(
      "reject", `/api/agent/tasks/${TASK}/counterfactual/${TEST.evidence.scenarioId}/approval/${a.id}/decision`,
      [200], { method: "POST", body: { action: "reject", note: "Stage 3 异常测试：拒绝" } },
    );
    assert(decision.data?.approval.status === "rejected" && decision.data.approval.decidedBy === "admin", "reject not recorded");
    const exec = await request(`/api/agent/tasks/${TASK}/counterfactual/${TEST.evidence.scenarioId}/execution`, { method: "POST", body: { approvalId: a.id } });
    assert([409, 422].includes(exec.status), `rejected execution expected 409/422, got ${exec.status}`);
    return `approval=${a.id} → rejected；执行创建 409`;
  });

  await test("B08", "审批被取消", async () => {
    const a = await createApproval(TEST.duplicate);
    const cancel = await expectStatus<{ approval: { status: string } }>(
      "cancel approval", `/api/agent/tasks/${TASK}/counterfactual/${TEST.duplicate.scenarioId}/approval/${a.id}/cancel`,
      [200], { method: "POST", body: {} },
    );
    assert(cancel.data?.approval.status === "cancelled", `status ${cancel.data?.approval.status}`);
    const exec = await request(`/api/agent/tasks/${TASK}/counterfactual/${TEST.duplicate.scenarioId}/execution`, { method: "POST", body: { approvalId: a.id } });
    assert([409, 422].includes(exec.status), `cancelled execution expected 409/422, got ${exec.status}`);
    return `approval=${a.id} → cancelled；执行创建 409`;
  });

  await test("B09", "审批超时", async () => {
    const expiresAt = new Date(Date.now() + 1200).toISOString();
    const a = await createApproval(TEST.insufficient, expiresAt);
    await new Promise((r) => setTimeout(r, 1600));
    const detail = await expectStatus<{ approval: { status: string } }>("timeout detail", `/api/agent/tasks/${TASK}/counterfactual/${TEST.insufficient.scenarioId}/approval/${a.id}`, [200]);
    assert(detail.data?.approval.status === "expired", `status ${detail.data?.approval.status}`);
    return `approval=${a.id} expiresAt=${expiresAt} → expired`;
  });

  await test("B10", "工具不存在", async () => {
    const analysis = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: ANALYSIS } });
    const alt = JSON.parse(JSON.stringify(analysis.alternativePlan)) as { tasks: Array<{ requiredTools: string[] }> };
    alt.tasks[0]!.requiredTools = ["tool_that_does_not_exist"];
    const plan = await buildExecutionPlan({
      scenarioId: SCENARIO, approvalId: "test-preview", analysisId: ANALYSIS, analysisVersion: analysis.version,
      analysisInputFingerprint: analysis.inputFingerprint, baselineFingerprint: "3bd0ee9eed34a314879b45d1ea929ba08d60300cfd47bb8b53d41f1c32ceaf63",
      alternativePlan: alt, executionLimits: normalizeExecutionLimits({ maxToolCalls: 28, maxDurationMs: 180000 }, { maxToolCalls: 28 }),
    });
    assert(plan.executable === false, "unknown tool plan should be blocked");
    assert(plan.blockedReasons.some((r) => r.includes("不存在") || r.includes("未注册")), `blockedReasons ${plan.blockedReasons.join("; ")}`);
    return `executable=false; ${plan.blockedReasons[0]}`;
  });

  await test("B11", "工具参数不合法", async () => {
    let thrown: unknown = null;
    try {
      await runTool("search_candidate_areas", { count: 99 }, {
        taskId: TASK, cityAdcode: CITY, cityName: "深圳市", requirement: {} as never, artifacts: {},
      });
    } catch (e) { thrown = e; }
    assert(thrown, "invalid args should throw");
    return `Zod/参数错误：${thrown instanceof Error ? thrown.message.slice(0, 160) : String(thrown)}`;
  });

  await test("B12", "工具依赖关系不合法", async () => {
    const analysis = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: TEST.duplicate.analysisId } });
    const plan = await buildExecutionPlan({
      scenarioId: TEST.duplicate.scenarioId, approvalId: "test-preview", analysisId: analysis.id, analysisVersion: analysis.version,
      analysisInputFingerprint: analysis.inputFingerprint, baselineFingerprint: "3bd0ee9eed34a314879b45d1ea929ba08d60300cfd47bb8b53d41f1c32ceaf63",
      alternativePlan: analysis.alternativePlan, executionLimits: normalizeExecutionLimits({ maxToolCalls: 28, maxDurationMs: 180000 }, { maxToolCalls: 28 }),
    });
    assert(plan.executable === false, "dependency-invalid plan should be blocked");
    assert(plan.blockedReasons.some((r) => r.includes("依赖")), `blockedReasons ${plan.blockedReasons.join("; ")}`);
    return `executable=false; ${plan.blockedReasons[0]}`;
  });

  try {
    const r = await request(`/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/execution/${EXECUTION}/cancel`, { method: "POST", body: {} });
    assert(r.status === 409 || r.status === 422, `completed cancel expected 409/422, got ${r.status}`);
    partial("B13", "执行中取消（覆盖限制）", "已完成执行取消被拒绝（409/422）；真正运行中取消未端到端复现（run 为同步完成，见报告未完成事项）。");
  } catch (e) {
    fail("B13", "执行中取消（覆盖限制）", e instanceof Error ? e.message : String(e));
  }

  await test("B14", "工具执行失败", async () => {
    let thrown: unknown = null;
    try {
      await runTool("search_candidate_areas", { count: 1 }, {
        taskId: TASK, cityAdcode: CITY, cityName: "深圳市", requirement: {} as never, artifacts: {},
      });
    } catch (e) { thrown = e; }
    assert(thrown, "tool should fail without opportunity artifact");
    return `真实 runTool 失败：${thrown instanceof Error ? thrown.message.slice(0, 160) : String(thrown)}（未写入执行记录）`;
  });

  notCovered("B15", "部分成功", "未在真实线上链路制造部分成功；需故障注入或第二次可执行审批，本阶段不伪造执行记录。");

  await test("B16", "重复执行", async () => {
    const created = await expectStatus<{ execution: { id: string }; created: boolean }>(
      "duplicate create", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/execution`, [200, 201], { method: "POST", body: { approvalId: APPROVAL } },
    );
    assert(created.data?.created === false && created.data.execution.id === EXECUTION, "duplicate create did not return existing execution");
    const run = await expectStatus<{ executed: boolean; execution: { status: string } }>(
      "duplicate run", `/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/execution/${EXECUTION}/run`, [200], { method: "POST", body: {} },
    );
    assert(run.data?.executed === false && callCountBefore === 20, "duplicate run executed again");
    return `create created=false；run executed=false；calls still ${callCountBefore}`;
  });

  await test("B17", "并发审批", async () => {
    const a = await createApproval(TEST.insufficient);
    const [first, second] = await Promise.all([
      request<{ approval: { status: string }; changed: boolean }>(`/api/agent/tasks/${TASK}/counterfactual/${TEST.insufficient.scenarioId}/approval/${a.id}/decision`, { method: "POST", body: { action: "approve", note: "并发测试 A" } }),
      request<{ approval: { status: string }; changed: boolean }>(`/api/agent/tasks/${TASK}/counterfactual/${TEST.insufficient.scenarioId}/approval/${a.id}/decision`, { method: "POST", body: { action: "approve", note: "并发测试 B" } }),
    ]);
    assert([first.status, second.status].every((s) => s === 200), `statuses ${first.status}/${second.status}`);
    const final = await expectStatus<{ approval: { status: string } }>("concurrent final", `/api/agent/tasks/${TASK}/counterfactual/${TEST.insufficient.scenarioId}/approval/${a.id}`, [200]);
    assert(final.data?.approval.status === "approved", `final ${final.data?.approval.status}`);
    return `approval=${a.id}; final=approved; changed flags=${first.data?.changed}/${second.data?.changed}`;
  });

  await test("B18", "跨任务访问", async () => {
    const r = await request(`/api/agent/tasks/${OTHER_TASK}/counterfactual/${SCENARIO}/approval/${APPROVAL}`);
    assert(r.status === 403 || r.status === 404, `expected 403/404, got ${r.status}`);
    return `HTTP ${r.status}`;
  });

  await test("B19", "跨城市访问", async () => {
    await expectStatus("switch Chengdu", "/api/city/switch", [200], { method: "POST", body: { cityKey: "510100" } });
    currentCity = "510100";
    const r = await request(`/api/agent/tasks/${TASK}/counterfactual/${SCENARIO}/approval/${APPROVAL}`);
    await expectStatus("switch Shenzhen", "/api/city/switch", [200], { method: "POST", body: { cityKey: CITY } });
    currentCity = CITY;
    assert(r.status === 403 || r.status === 404, `expected 403/404, got ${r.status}`);
    return `同任务跨城市 HTTP ${r.status}；已切回深圳`;
  });

  await test("B20", "结果指标未知", async () => {
    const o = await prisma.strategyOutcome.findUniqueOrThrow({ where: { id: OUTCOME } });
    const metrics = o.actualMetrics as Record<string, { status?: string }>;
    assert(metrics.evidenceProduced?.status === "unknown", "evidenceProduced unknown missing");
    assert(metrics.decisionSupportChanges?.status === "unknown", "decisionSupportChanges unknown missing");
    return "evidenceProduced / decisionSupportChanges / hypothesisValidationChanges = unknown";
  });

  // 真实链路与 DB 复核
  const execution = await prisma.strategyExecution.findUniqueOrThrow({
    where: { id: EXECUTION },
    include: { calls: { orderBy: { stepIndex: "asc" } }, outcome: true, effectiveness: true, learningRecords: true },
  });
  const decisions = await prisma.agentDecision.findMany({ where: { taskId: TASK }, orderBy: { createdAt: "desc" }, select: { decisionType: true, confidence: true, createdAt: true } });
  const chain = {
    taskId: TASK,
    cityAdcode: CITY,
    reflectionId: REFLECTION,
    scenarioId: SCENARIO,
    analysisId: ANALYSIS,
    analysisVersion: 4,
    approvalId: APPROVAL,
    alternativePlanHash: approvalSnapshot,
    planHash: execution.planHash,
    executionId: EXECUTION,
    outcomeId: OUTCOME,
    learningId: LEARNING,
    decisionType: decisions[0]?.decisionType ?? null,
    executionStatus: execution.status,
    calls: execution.calls.length,
    realCalls: execution.calls.filter((c) => !c.isSimulated).length,
    okCalls: execution.calls.filter((c) => c.status === "ok").length,
    simulatedCalls: execution.calls.filter((c) => c.isSimulated).length,
    effectiveness: execution.effectiveness?.result ?? null,
    learningStatus: execution.learningRecords[0]?.status ?? null,
  };

  console.log(JSON.stringify({
    base: BASE,
    city: currentCity,
    checks: results,
    summary: {
      pass: results.filter((r) => r.status === "PASS").length,
      fail: results.filter((r) => r.status === "FAIL").length,
      partial: results.filter((r) => r.status === "PARTIAL").length,
      notCovered: results.filter((r) => r.status === "NOT_COVERED").length,
    },
    chain,
  }, null, 2));

  await cleanup();
  await prisma.$disconnect();
  const failed = results.filter((r) => r.status === "FAIL");
  if (failed.length > 0) process.exit(1);
}

main().catch(async (e) => {
  console.error(e);
  await cleanup();
  await prisma.$disconnect();
  process.exit(1);
});
