/**
 * V2.10 Phase 0：真实本地 PostgreSQL 验证。
 *
 * 覆盖：
 *  A 决策历史追加保护（归档、更新、幂等、并发、删除、取消/重试共用入口、归档失败回滚）
 *  B 策略任务/工具/证据关联字段（合成夹具 + 确定性策略真实执行）
 *  C StrategyReflection / ReflectionFinding 版本、幂等、并发、历史不覆盖、AI 字段为空
 *  D 确定性指标（成功率分母、Token 缺失、证据/假设关联、目标 unknown、数据质量分维度）
 *
 * 说明：本脚本创建的 "V2.10 Phase0 " 调查/任务均为测试夹具，运行结束会清理；
 * 不会读取或修改用户历史调查的业务内容，也不会调用任何真实 AI 模型。
 *
 * 运行：npx tsx scripts/verify-v210-phase0.ts
 */
import { prisma } from "@/lib/prisma";
import { runStrategyTask } from "@/services/strategy-engine";
import {
  archiveDecisionSnapshot,
  deleteDecisionGuarded,
  updateDecisionGuarded,
} from "@/services/decision-history";
import { generateDeterministicReflection, getLatestReflection } from "@/services/strategy-reflection";
import { cancelAgentTask, retryAgentTask } from "@/lib/ai-agent/executor";
import type { AgentRequirement } from "@/lib/ai-agent/types";

let pass = 0;
let fail = 0;
const ck = (name: string, ok: boolean, detail = "") => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const PREFIX = "V2.10 Phase0 ";
const CITY = { adcode: "440300", name: "深圳市" };

function requirement(): AgentRequirement {
  return {
    cityKey: CITY.adcode,
    cityName: CITY.name,
    districts: [],
    budgetWan: 100,
    targetCount: 3,
    facilityType: "charging_station",
    categories: ["residential", "office", "mall"],
    radiusM: 1000,
    gridM: 500,
    constraints: [],
    notes: "V2.10 Phase0 真实数据库验证夹具",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

async function createTask(title: string, opts: { status?: string; investigation?: boolean } = {}) {
  const req = requirement();
  const inv = opts.investigation === false
    ? null
    : await prisma.investigation.create({
        data: { title: PREFIX + title, cityAdcode: CITY.adcode, cityName: CITY.name, rootRequirement: req as unknown as object, currentRevision: 1 },
      });
  const task = await prisma.agentTask.create({
    data: {
      investigationId: inv?.id ?? null,
      revision: 1,
      rawInput: title,
      requirementVersion: 1,
      cityAdcode: CITY.adcode,
      requirement: req as unknown as object,
      status: opts.status ?? "queued",
      plan: [] as unknown as object,
    },
  });
  return { inv, task };
}

async function createPlan(taskId: string, focus: string[], opts: { maxToolCalls?: number; blockedReason?: string | null; status?: string } = {}) {
  return prisma.strategyPlan.create({
    data: {
      taskId,
      investigationId: null,
      cityAdcode: CITY.adcode,
      goal: "V2.10 测试调查目标",
      scope: { cityAdcode: CITY.adcode } as unknown as object,
      constraints: { budgetWan: 100 } as unknown as object,
      focus: focus as unknown as object,
      stopConditions: ["测试停止条件"] as unknown as object,
      expectedOutputs: ["测试输出"] as unknown as object,
      status: opts.status ?? "completed",
      maxToolCalls: opts.maxToolCalls ?? 18,
      timeBudgetMs: 180000,
      maxStrategyCalls: 1,
      maxHypothesisCalls: 1,
      maxAdjustmentCalls: 2,
      maxChallengeCalls: 1,
      blockedReason: opts.blockedReason ?? null,
      startedAt: new Date(Date.now() - 1000),
      finishedAt: new Date(),
    },
  });
}

async function createStrategyTask(
  planId: string,
  taskId: string,
  strategyId: string,
  status: string,
  objective: string,
  extra: { evidenceIds?: string[] } = {},
) {
  return prisma.strategyTask.create({
    data: {
      planId,
      taskId,
      strategyId,
      title: `测试任务 ${strategyId}`,
      objective,
      requiredTools: ["get_city_facilities"] as unknown as object,
      dependencies: [] as unknown as object,
      priority: 50,
      status,
      successCriteria: ["测试成功条件"] as unknown as object,
      stopConditions: ["测试停止条件"] as unknown as object,
      proposedBy: "rule",
      evidenceIds: (extra.evidenceIds ?? []) as unknown as object,
      orderIndex: Number(strategyId.replace(/\D/g, "")) || 1,
      startedAt: new Date(Date.now() - 1000),
      finishedAt: status === "pending" ? null : new Date(),
    },
  });
}

async function createEvidence(opts: {
  taskId: string;
  kind: string;
  label: string;
  source?: string;
  strategyPlanId?: string | null;
  strategyTaskId?: string | null;
  summary?: unknown;
  params?: unknown;
}) {
  return prisma.agentEvidence.create({
    data: {
      taskId: opts.taskId,
      strategyPlanId: opts.strategyPlanId ?? null,
      strategyTaskId: opts.strategyTaskId ?? null,
      datasetVersion: "test-dataset-v1",
      dataFingerprint: "test-fingerprint-v1",
      kind: opts.kind,
      label: opts.label,
      source: opts.source ?? "computed",
      cityAdcode: CITY.adcode,
      summary: (opts.summary ?? {}) as unknown as object,
      params: (opts.params ?? {}) as unknown as object,
    },
  });
}

async function createDecision(taskId: string, evidenceIds: string[], decisionType = "further_investigation") {
  return prisma.agentDecision.create({
    data: {
      taskId,
      decisionType,
      recommendedCandidateId: null,
      rationale: "初始决策",
      uncertainty: [] as unknown as object,
      evidenceIds: evidenceIds as unknown as object,
      counterQuestions: [] as unknown as object,
      confidence: "low",
      conditions: [] as unknown as object,
      riskAssessment: {} as unknown as object,
      nextActions: [] as unknown as object,
    },
  });
}

async function main() {
  // 清理本脚本历史夹具（只删本脚本前缀，不碰用户历史）
  const staleInvs = await prisma.investigation.findMany({ where: { title: { startsWith: PREFIX } }, select: { id: true } });
  const staleInvIds = staleInvs.map((i) => i.id);
  const staleTasks = await prisma.agentTask.findMany({
    where: { OR: [{ investigationId: { in: staleInvIds } }, { rawInput: { startsWith: PREFIX } }] },
    select: { id: true },
  });
  const staleTaskIds = staleTasks.map((t) => t.id);
  if (staleTaskIds.length > 0) {
    await prisma.strategyReflection.deleteMany({ where: { taskId: { in: staleTaskIds } } });
    await prisma.agentTask.deleteMany({ where: { id: { in: staleTaskIds } } });
  }
  if (staleInvIds.length > 0) await prisma.investigation.deleteMany({ where: { id: { in: staleInvIds } } });

  const cleanupTasks: string[] = [];
  const cleanupInvs: string[] = [];
  const track = (x: { inv: { id: string } | null; task: { id: string } }) => {
    cleanupTasks.push(x.task.id);
    if (x.inv) cleanupInvs.push(x.inv.id);
  };

  try {
    // ===== A. 决策历史 =====
    {
      const { inv, task } = await createTask("A1 决策历史");
      track({ inv, task });
      const plan = await createPlan(task.id, ["数据是否足以支撑推荐"]);
      const [e1, e2] = await Promise.all([
        createEvidence({ taskId: task.id, kind: "data_quality", label: "质量1" }),
        createEvidence({ taskId: task.id, kind: "facilities", label: "设施1" }),
      ]);
      const h1 = await prisma.investigationHypothesis.create({
        data: {
          planId: plan.id,
          taskId: task.id,
          code: "H1",
          statement: "数据充分",
          verificationCriteria: [] as unknown as object,
          toolsPlanned: [] as unknown as object,
          status: "pending",
        },
      });
      await createDecision(task.id, [e1.id]);

      const r1 = await prisma.$transaction((tx) => archiveDecisionSnapshot(tx, task.id, "decision_updated"));
      ck("A1 首次归档产生 revision=1", r1?.revision === 1);
      ck("A1 首次归档 evidenceIds 只含本任务证据", Array.isArray(r1?.evidenceIds) && (r1.evidenceIds as string[]).includes(e1.id));
      const again = await prisma.$transaction((tx) => archiveDecisionSnapshot(tx, task.id, "decision_updated"));
      ck("A1 重复归档幂等，不产生新版本", again?.id === r1?.id && (await prisma.decisionRevision.count({ where: { taskId: task.id } })) === 1);

      await prisma.investigationHypothesis.update({ where: { id: h1.id }, data: { status: "supported", conclusion: "测试支持" } });
      await prisma.$transaction((tx) =>
        updateDecisionGuarded(tx, task.id, { rationale: "更新后的决策", evidenceIds: [e1.id, e2.id] as unknown as object }, "decision_updated"),
      );
      const revs = await prisma.decisionRevision.findMany({ where: { taskId: task.id }, orderBy: { revision: "asc" } });
      ck("A1 更新前归档生成 revision=2", revs.length === 2 && revs[1]?.revision === 2);
      ck("A1 previousDecisionId 指向前一快照", revs[1]?.previousDecisionId === revs[0]?.id);
      ck("A1 changedHypothesisCodes 记录 H1", JSON.stringify(revs[1]?.changedHypothesisCodes) === JSON.stringify(["H1"]));
      ck("A1 更新前快照仍只含旧决策证据", JSON.stringify(revs[1]?.newEvidenceIds) === JSON.stringify([]));

      const concurrent = await Promise.all([
        prisma.$transaction((tx) => archiveDecisionSnapshot(tx, task.id, "decision_updated")),
        prisma.$transaction((tx) => archiveDecisionSnapshot(tx, task.id, "decision_updated")),
      ]);
      ck("A1 并发归档只产生一个 revision", concurrent[0]?.id === concurrent[1]?.id && (await prisma.decisionRevision.count({ where: { taskId: task.id } })) === 3);
      const afterConcurrent = await prisma.decisionRevision.findMany({ where: { taskId: task.id }, orderBy: { revision: "asc" } });
      ck("A1 newEvidenceIds 在下一快照中记录 e2", JSON.stringify(afterConcurrent[2]?.newEvidenceIds) === JSON.stringify([e2.id]));

      await prisma.$transaction((tx) => deleteDecisionGuarded(tx, task.id, "decision_deleted"));
      ck("A1 删除前自动归档且旧决策被删除", (await prisma.agentDecision.count({ where: { taskId: task.id } })) === 0 && (await prisma.decisionRevision.count({ where: { taskId: task.id } })) === 3);

      const { inv: inv2, task: task2 } = await createTask("A2 归档失败回滚");
      track({ inv: inv2, task: task2 });
      const { inv: inv3, task: task3 } = await createTask("A2 外部证据任务");
      track({ inv: inv3, task: task3 });
      const badEvidence = await createEvidence({ taskId: task3.id, kind: "facilities", label: "外部证据" });
      await createDecision(task2.id, [badEvidence.id]);
      let failed = false;
      try {
        await prisma.$transaction((tx) => deleteDecisionGuarded(tx, task2.id, "decision_deleted"));
      } catch {
        failed = true;
      }
      ck("A2 归档失败时抛错", failed);
      ck("A2 归档失败时原决策仍存在", (await prisma.agentDecision.count({ where: { taskId: task2.id } })) === 1);
      ck("A2 归档失败时未写入半成品历史", (await prisma.decisionRevision.count({ where: { taskId: task2.id } })) === 0);

      const { inv: inv4, task: task4 } = await createTask("A3 取消归档", { status: "running" });
      track({ inv: inv4, task: task4 });
      await createDecision(task4.id, []);
      await cancelAgentTask(task4.id);
      ck("A3 cancelAgentTask 删除决策前已归档", (await prisma.agentDecision.count({ where: { taskId: task4.id } })) === 0 && (await prisma.decisionRevision.count({ where: { taskId: task4.id } })) === 1);
      ck("A3 取消后任务状态为 cancelled", (await prisma.agentTask.findUnique({ where: { id: task4.id } }))?.status === "cancelled");

      const { inv: inv5, task: task5 } = await createTask("A4 重试归档", { status: "failed" });
      track({ inv: inv5, task: task5 });
      await createDecision(task5.id, []);
      const realSetTimeout = global.setTimeout;
      // 隔离真实重试的异步执行，只验证 retryAgentTask 的归档事务；不改变生产代码。
      (global as unknown as { setTimeout: typeof setTimeout }).setTimeout = (() => 0) as unknown as typeof setTimeout;
      try {
        await retryAgentTask(task5.id);
      } finally {
        global.setTimeout = realSetTimeout;
      }
      ck("A4 retryAgentTask 删除旧决策前已归档", (await prisma.decisionRevision.count({ where: { taskId: task5.id } })) === 1 && (await prisma.agentDecision.count({ where: { taskId: task5.id } })) === 0);
      ck("A4 retryAgentTask 将任务置为 queued", (await prisma.agentTask.findUnique({ where: { id: task5.id } }))?.status === "queued");

      const { inv: inv6, task: task6 } = await createTask("A5 跨城市证据拒绝");
      track({ inv: inv6, task: task6 });
      const crossCityEvidence = await prisma.agentEvidence.create({
        data: { taskId: task6.id, cityAdcode: "510100", kind: "facilities", label: "跨城市证据", source: "computed", summary: {} as unknown as object, params: {} as unknown as object },
      });
      await createDecision(task6.id, [crossCityEvidence.id]);
      let crossCityRejected = false;
      try {
        await prisma.$transaction((tx) => archiveDecisionSnapshot(tx, task6.id, "decision_updated"));
      } catch {
        crossCityRejected = true;
      }
      ck("A5 跨城市证据归档被拒绝", crossCityRejected && (await prisma.decisionRevision.count({ where: { taskId: task6.id } })) === 0);

      const { inv: inv7, task: task7 } = await createTask("A6 仅可信度更新也归档");
      track({ inv: inv7, task: task7 });
      await createDecision(task7.id, []);
      await prisma.$transaction((tx) => updateDecisionGuarded(tx, task7.id, { confidence: "high" }, "decision_updated"));
      const rev7 = await prisma.decisionRevision.findFirst({ where: { taskId: task7.id } });
      const snap7 = rev7?.decisionSnapshot as { confidence?: string } | null;
      ck("A6 仅 confidence 更新也生成快照", rev7?.revision === 1 && snap7?.confidence === "low");

      const { inv: inv8, task: task8 } = await createTask("A7 确定性路径归档");
      track({ inv: inv8, task: task8 });
      await createDecision(task8.id, []);
      await prisma.agentTask.update({
        where: { id: task8.id },
        data: { mode: "deterministic", modelConfigId: null, budget: { maxRounds: 3, maxToolCalls: 18, maxMinutes: 3 } as unknown as object },
      });
      await runStrategyTask(task8.id);
      const archivedDeterministic = await prisma.decisionRevision.findFirst({ where: { taskId: task8.id, rationale: "初始决策" } });
      ck("A7 确定性策略 upsert 前归档旧决策", archivedDeterministic?.sourceOperation === "decision_updated");
    }

    // ===== B/C/D. 指标 + 复盘 =====
    let reflectionTaskId = "";
    {
      const { inv, task } = await createTask("B1 指标与复盘");
      track({ inv, task });
      reflectionTaskId = task.id;
      const plan = await createPlan(task.id, ["数据是否足以支撑推荐", "一个无法映射的目标"], {
        maxToolCalls: 3,
        blockedReason: "工具调用超过 3 次",
        status: "blocked",
      });
      const t1 = await createStrategyTask(plan.id, task.id, "S1", "completed", "数据质量评估");
      const t2 = await createStrategyTask(plan.id, task.id, "S2", "completed", "需求空间代表性分析");
      await createStrategyTask(plan.id, task.id, "S3", "failed", "竞争结构分析");
      await createStrategyTask(plan.id, task.id, "S4", "skipped", "候选比较（跳过）");
      await createStrategyTask(plan.id, task.id, "S5", "pending", "盲区数据检查");

      const quality = await createEvidence({
        taskId: task.id,
        kind: "data_quality",
        label: "数据质量与代表性",
        strategyPlanId: plan.id,
        strategyTaskId: t1.id,
        summary: {
          cityAdcode: CITY.adcode,
          facilityCount: 10,
          demandPoiCount: 20,
          demandCategories: { residential: 12, office: 8 },
          occupancy500m: 0.05,
          topGridShare: 0.8,
          districtsCovered: 2,
          cacheQueryCenters: 3,
          level: "low",
          sufficient: false,
          updatedAt: "2026-12-01T00:00:00.000Z",
          notes: ["测试数据不足"],
        },
        params: { demandCategories: ["residential", "office", "mall", "transit_hub", "consumption", "education", "sports", "parking", "gas_station"] },
      });
      const facilities = await createEvidence({ taskId: task.id, kind: "facilities", label: "充电设施", strategyPlanId: plan.id, strategyTaskId: t2.id });
      await createEvidence({ taskId: task.id, kind: "candidates", label: "历史证据无策略关联" });
      await createEvidence({ taskId: task.id, kind: "spatial_coverage", label: "空间覆盖", strategyPlanId: plan.id, strategyTaskId: t1.id });

      await prisma.investigationHypothesis.create({
        data: {
          planId: plan.id,
          taskId: task.id,
          code: "H1",
          statement: "数据充分",
          verificationCriteria: [] as unknown as object,
          toolsPlanned: [] as unknown as object,
          supportingEvidenceIds: [quality.id] as unknown as object,
          status: "supported",
          confidence: "medium",
          conclusion: "测试结论",
        },
      });
      await prisma.investigationHypothesis.create({
        data: {
          planId: plan.id,
          taskId: task.id,
          code: "H2",
          statement: "供给存在缺口",
          verificationCriteria: [] as unknown as object,
          toolsPlanned: [] as unknown as object,
          opposingEvidenceIds: [facilities.id] as unknown as object,
          status: "rejected",
        },
      });
      await prisma.investigationHypothesis.create({
        data: { planId: plan.id, taskId: task.id, code: "H3", statement: "竞争可进入", verificationCriteria: [] as unknown as object, toolsPlanned: [] as unknown as object, status: "inconclusive" },
      });
      await prisma.investigationHypothesis.create({
        data: { planId: plan.id, taskId: task.id, code: "H4", statement: "候选有差异", verificationCriteria: [] as unknown as object, toolsPlanned: [] as unknown as object, status: "pending" },
      });

      await prisma.agentToolCall.create({ data: { taskId: task.id, strategyTaskId: t1.id, tool: "get_city_dataset", args: {} as unknown as object, status: "ok", resultSummary: "ok", evidence: {} as unknown as object, sources: [] as unknown as object, durationMs: 10 } });
      await prisma.agentToolCall.create({ data: { taskId: task.id, strategyTaskId: t1.id, tool: "assess_data_quality", args: {} as unknown as object, status: "ok", resultSummary: "ok", evidence: {} as unknown as object, sources: [] as unknown as object, durationMs: 20 } });
      await prisma.agentToolCall.create({ data: { taskId: task.id, strategyTaskId: t2.id, tool: "analyze_spatial_coverage", args: {} as unknown as object, status: "ok", resultSummary: "ok", evidence: {} as unknown as object, sources: [] as unknown as object, durationMs: 30 } });
      const failedTool = await prisma.agentToolCall.create({ data: { taskId: task.id, strategyTaskId: null, tool: "get_competition", args: {} as unknown as object, status: "error", errorMessage: "测试失败", resultSummary: "", evidence: {} as unknown as object, sources: [] as unknown as object, durationMs: 40 } });
      await prisma.agentToolCall.create({ data: { taskId: task.id, tool: "simulated", args: {} as unknown as object, status: "ok", resultSummary: "sim", evidence: {} as unknown as object, sources: [] as unknown as object, isSimulated: true, durationMs: 99 } });
      await prisma.agentToolCall.create({ data: { taskId: task.id, tool: "model_risk_review", args: {} as unknown as object, status: "ok", resultSummary: "risk", evidence: {} as unknown as object, sources: [] as unknown as object, durationMs: 99 } });

      await prisma.strategyModelCall.create({
        data: { planId: plan.id, taskId: task.id, purpose: "strategy", modelConfigId: "test-config", inputSummary: {} as unknown as object, rawOutput: "{}", validationResult: { ok: true } as unknown as object, status: "ok", accepted: true, inputTokens: 120, outputTokens: 0, latencyMs: 10 },
      });
      await prisma.strategyModelCall.create({
        data: { planId: plan.id, taskId: task.id, purpose: "challenge", modelConfigId: "test-config", inputSummary: {} as unknown as object, rawOutput: "{}", validationResult: { ok: true } as unknown as object, status: "ok", accepted: true, inputTokens: 0, outputTokens: 0, latencyMs: 5 },
      });

      await createDecision(task.id, [quality.id, facilities.id], "conditional");

      const metrics = await (async () => {
        const { getDeterministicEvaluation } = await import("@/services/strategy-reflection");
        return getDeterministicEvaluation(task.id, CITY.adcode);
      })();
      ck("D1 任务成功率分母 completed+failed", metrics.taskExecution.totalTasks === 5 && metrics.taskExecution.taskSuccessRate === 0.6667);
      ck("D2 skipped/pending 不进入成功率分母", metrics.taskExecution.skippedTasks === 1 && metrics.taskExecution.pendingTasks === 1);
      ck("D3 工具成功率排除 simulated/model_risk_review", metrics.toolCalls.totalToolCalls === 4 && metrics.toolCalls.successfulToolCalls === 3 && metrics.toolCalls.toolSuccessRate === 0.75);
      ck("D4 工具失败不产生证据", (await prisma.agentEvidence.count({ where: { toolCallId: failedTool.id } })) === 0);
      ck("D5 Token 部分缺失返回已知下界+partial", metrics.cost.inputTokens === 120 && metrics.cost.inputTokensStatus === "partial");
      ck("D6 全缺失 Token 不补零冒充真实消耗", metrics.cost.outputTokens === null && metrics.cost.outputTokensStatus === "unknown");
      ck("D7 证据任务关联率", metrics.evidence.totalEvidence === 4 && metrics.evidence.evidenceLinkedToStrategyTask === 3 && metrics.evidence.evidenceWithoutStrategyTask === 1);
      ck("D8 假设覆盖率不含 pending", metrics.hypotheses.totalHypotheses === 4 && metrics.hypotheses.hypothesisCoverage === 0.75);
      ck("D9 目标覆盖 unknown 单列", metrics.goalCoverage.covered === 1 && metrics.goalCoverage.unknown === 1 && metrics.goalCoverage.coverageRate === 1, JSON.stringify(metrics.goalCoverage));
      ck("D10 数据类别完整度与空间代表性分开", metrics.dataQuality.categoryCompleteness.ratio === 0.2222 && metrics.dataQuality.spatialRepresentativeness.occupancy500m === 0.05);
      ck("D11 数据时效性 unknown，不拿评估时间冒充", metrics.dataQuality.timeliness.status === "unknown");
      ck("D12 预算耗尽可确定", metrics.cost.budgetUsage.exhausted === true);
      ck("D13 指标定义齐全", Boolean(metrics.definitions.taskSuccessRate && metrics.definitions.toolSuccessRate && metrics.definitions.hypothesisCoverage && metrics.definitions.goalCoverage));

      const first = await generateDeterministicReflection({ taskId: task.id, cityAdcode: CITY.adcode, kind: "task_complete" });
      ck("C1 任务级复盘版本=1", first.created && first.reflection.version === 1 && first.reflection.status === "draft");
      ck("C2 AI 字段保持空值", first.reflection.aiAnalysis === null && first.reflection.aiModelCallId === null);
      ck("C3 确定性发现全部 source=rule/status=proposed", first.reflection.findings.length > 0 && first.reflection.findings.every((f) => f.source === "rule" && f.status === "proposed"));
      ck("C4 数据不足/代表性/工具失败/预算耗尽发现生成", ["DATA_INSUFFICIENT", "DATA_REPRESENTATIVENESS_LOW", "TOOL_FAILURE_RATE_HIGH", "BUDGET_EXHAUSTED"].every((code) => first.reflection.findings.some((f) => f.code === code)), JSON.stringify(first.reflection.findings.map((f) => f.code)));
      ck("C5 无策略关联证据发现生成", first.reflection.findings.some((f) => f.code === "EVIDENCE_WITHOUT_STRATEGY_TASK"));

      const again = await generateDeterministicReflection({ taskId: task.id, cityAdcode: CITY.adcode, kind: "task_complete" });
      ck("C6 重复生成幂等", !again.created && again.reflection.id === first.reflection.id && (await prisma.strategyReflection.count({ where: { taskId: task.id } })) === 1);

      await createEvidence({ taskId: task.id, kind: "statistics", label: "新增统计证据" });
      const second = await generateDeterministicReflection({ taskId: task.id, cityAdcode: CITY.adcode, kind: "task_complete" });
      ck("C7 新事实产生版本=2 且 supersedes 指向 v1", second.created && second.reflection.version === 2 && second.reflection.supersedesId === first.reflection.id);
      ck("C8 历史 v1 内容不被覆盖，只标记 superseded", (await prisma.strategyReflection.findUnique({ where: { id: first.reflection.id } }))?.status === "superseded" && (await prisma.strategyReflection.findUnique({ where: { id: first.reflection.id } }))?.metrics != null);

      await createEvidence({ taskId: task.id, kind: "statistics", label: "并发新增统计证据" });
      const concurrent = await Promise.all([
        generateDeterministicReflection({ taskId: task.id, cityAdcode: CITY.adcode, kind: "task_complete" }),
        generateDeterministicReflection({ taskId: task.id, cityAdcode: CITY.adcode, kind: "task_complete" }),
      ]);
      const createdCount = concurrent.filter((r) => r.created).length;
      ck("C9 并发生成只创建一个新版本", createdCount === 1 && (await prisma.strategyReflection.count({ where: { taskId: task.id } })) === 3);
      ck("C10 并发结果版本=3", concurrent.some((r) => r.reflection.version === 3));
      ck("C11 复盘证据快照包含数据集版本", JSON.stringify(second.reflection.evidenceSnapshot).includes("test-dataset-v1"));
      ck("C12 复盘 API 读取最新版本", (await getLatestReflection({ taskId: task.id, cityAdcode: CITY.adcode }))?.version === 3);

      const beforeStatus = (await prisma.agentTask.findUnique({ where: { id: task.id } }))?.status;
      let failedGen = false;
      try {
        await generateDeterministicReflection({ taskId: "not-exist-task", cityAdcode: CITY.adcode, kind: "task_complete" });
      } catch {
        failedGen = true;
      }
      ck("C13 复盘失败不改变原任务状态", failedGen && (await prisma.agentTask.findUnique({ where: { id: task.id } }))?.status === beforeStatus);

      // 历史任务 investigationId 为空时只允许任务级复盘
      const { task: noInvTask } = await createTask("C14 历史任务无调查", { investigation: false });
      track({ inv: null, task: noInvTask });
      const noInvPlan = await createPlan(noInvTask.id, ["数据是否足以支撑推荐"]);
      await createStrategyTask(noInvPlan.id, noInvTask.id, "S1", "completed", "数据检查");
      const noInvEvidence = await createEvidence({ taskId: noInvTask.id, kind: "data_quality", label: "历史数据", strategyPlanId: noInvPlan.id, summary: { sufficient: true, occupancy500m: 0.5, topGridShare: 0.1, demandCategories: {}, updatedAt: "2026-12-01T00:00:00.000Z" }, params: { demandCategories: [] } });
      await createDecision(noInvTask.id, [noInvEvidence.id]);
      const noInvRef = await generateDeterministicReflection({ taskId: noInvTask.id, cityAdcode: CITY.adcode, kind: "task_complete" });
      ck("C14 历史任务 investigationId 为空仍可任务级复盘", noInvRef.created && noInvRef.reflection.investigationId === null && noInvRef.reflection.scopeKey === `task:${noInvTask.id}`);
    }

    // ===== B2. 确定性策略真实执行：验证关联写入入口 =====
    {
      const { inv, task } = await createTask("B2 真实确定性策略执行", { status: "queued" });
      track({ inv, task });
      await prisma.agentTask.update({
        where: { id: task.id },
        data: { mode: "deterministic", modelConfigId: null, budget: { maxRounds: 2, maxToolCalls: 6, maxMinutes: 2 } as unknown as object },
      });
      try {
        await runStrategyTask(task.id);
      } catch (e) {
        ck("B2 确定性策略执行未抛异常", false, e instanceof Error ? e.message : String(e));
      }
      const plan = await prisma.strategyPlan.findUnique({ where: { taskId: task.id }, include: { tasks: true } });
      const calls = await prisma.agentToolCall.findMany({ where: { taskId: task.id } });
      const evidence = await prisma.agentEvidence.findMany({ where: { taskId: task.id } });
      ck("B2 确定性策略产生真实任务/工具/证据", Boolean(plan) && (plan?.tasks.length ?? 0) > 0 && calls.length > 0 && evidence.length > 0);
      const linkedCalls = calls.filter((c) => c.strategyTaskId !== null);
      const linkedEvidence = evidence.filter((e) => e.strategyTaskId !== null && e.strategyPlanId === plan?.id);
      ck("B2 工具调用关联 StrategyTask", linkedCalls.length > 0 && linkedCalls.every((c) => plan?.tasks.some((t) => t.id === c.strategyTaskId)));
      ck("B2 证据关联 StrategyPlan/StrategyTask", linkedEvidence.length > 0 && linkedEvidence.every((e) => plan?.tasks.some((t) => t.id === e.strategyTaskId)));
      ck("B2 证据保留 taskId/toolCallId", linkedEvidence.every((e) => e.taskId === task.id && e.toolCallId !== null));
      ck("B2 失败工具不产生成功证据", calls.filter((c) => c.status === "error").every((c) => !evidence.some((e) => e.toolCallId === c.id)));
      ck("B2 证据数据版本快照可空/已写入", evidence.every((e) => e.datasetVersion === null || typeof e.datasetVersion === "string"));
    }
  } finally {
    if (cleanupTasks.length > 0) {
      await prisma.strategyReflection.deleteMany({ where: { taskId: { in: cleanupTasks } } });
      await prisma.agentTask.deleteMany({ where: { id: { in: cleanupTasks } } });
    }
    if (cleanupInvs.length > 0) await prisma.investigation.deleteMany({ where: { id: { in: cleanupInvs } } });
    await prisma.$disconnect();
  }

  console.log(`\n结果：${pass} 通过，${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
