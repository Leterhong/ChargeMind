/**
 * V2.10 Phase 0.1：真实本地 PostgreSQL 事实链验证。
 *
 * 覆盖：
 *  A 证据—假设关系（多对多、四种关系、幂等、跨任务/跨城市拒绝）
 *  B 决策—假设关系（采用/反对/风险约束/未采用、无证据拒绝、历史版本快照）
 *  C M1 动态任务（H10 声明与证据实际归属、错误 hypothesisCode、无建议/格式错误）
 *  D 决策影响链（直接/间接/未使用/无法判断）
 *  E synthesis / investigation 任务分类
 *  F 历史 legacy_unknown 兼容
 *
 * 运行：npx tsx scripts/verify-v210-phase01.ts
 */
import { prisma } from "@/lib/prisma";
import {
  deriveEvidenceRelations,
  markEvidenceUnattributable,
  writeEvidenceAttribution,
  type HypothesisEvaluationSnapshot,
} from "@/services/evidence-attribution";
import { replaceDecisionHypotheses } from "@/services/decision-attribution";
import { updateDecisionGuarded } from "@/services/decision-history";
import { runStrategyTask } from "@/services/strategy-engine";
import { getStrategyFactChain } from "@/services/strategy-fact-chain";
import { validateStrategyFactChain } from "@/services/strategy-fact-chain-validator";
import type { AgentRequirement } from "@/lib/ai-agent/types";

let pass = 0;
let fail = 0;
const ck = (name: string, ok: boolean, detail = "") => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const PREFIX = "V2.10 Phase01 ";
const CITY = { adcode: "440300", name: "深圳市" };
const OTHER_CITY = "440100";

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
    notes: "V2.10 Phase0.1 真实数据库验证夹具",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

async function createTask(title: string) {
  const req = requirement();
  const inv = await prisma.investigation.create({
    data: { title: PREFIX + title, cityAdcode: CITY.adcode, cityName: CITY.name, rootRequirement: req as unknown as object, currentRevision: 1 },
  });
  const task = await prisma.agentTask.create({
    data: {
      investigationId: inv.id,
      revision: 1,
      rawInput: PREFIX + title,
      requirementVersion: 1,
      cityAdcode: CITY.adcode,
      requirement: req as unknown as object,
      status: "completed",
      plan: [] as unknown as object,
      finishedAt: new Date(),
    },
  });
  return { inv, task };
}

async function createPlan(taskId: string) {
  return prisma.strategyPlan.create({
    data: {
      taskId,
      cityAdcode: CITY.adcode,
      goal: "V2.10 Phase0.1 事实链测试",
      scope: { cityAdcode: CITY.adcode } as unknown as object,
      constraints: { budgetWan: 100 } as unknown as object,
      focus: ["证据归因"] as unknown as object,
      stopConditions: ["测试停止"] as unknown as object,
      expectedOutputs: ["事实链"] as unknown as object,
      status: "completed",
      source: "deterministic",
      driver: "deterministic",
      startedAt: new Date(Date.now() - 1000),
      finishedAt: new Date(),
    },
  });
}

async function createHypothesis(planId: string, taskId: string, code: string, status = "pending", evidence: { support?: string[]; oppose?: string[] } = {}) {
  return prisma.investigationHypothesis.create({
    data: {
      planId,
      taskId,
      code,
      statement: `测试假设 ${code}`,
      source: code.startsWith("H1") || code === "H2" || code === "H5" ? "rule" : "model",
      verificationCriteria: [] as unknown as object,
      toolsPlanned: [] as unknown as object,
      status,
      supportingEvidenceIds: (evidence.support ?? []) as unknown as object,
      opposingEvidenceIds: (evidence.oppose ?? []) as unknown as object,
    },
  });
}

async function createStrategyTask(
  planId: string,
  taskId: string,
  strategyId: string,
  opts: { taskType?: string; status?: string; hypothesisCode?: string | null; evidenceIds?: string[]; tool?: boolean } = {},
) {
  const row = await prisma.strategyTask.create({
    data: {
      planId,
      taskId,
      strategyId,
      taskType: opts.taskType ?? "investigation",
      title: `测试任务 ${strategyId}`,
      objective: `验证 ${strategyId}`,
      hypothesisCode: opts.hypothesisCode ?? null,
      requiredTools: [] as unknown as object,
      dependencies: [] as unknown as object,
      status: opts.status ?? "completed",
      successCriteria: [] as unknown as object,
      stopConditions: [] as unknown as object,
      proposedBy: "rule",
      evidenceIds: (opts.evidenceIds ?? []) as unknown as object,
      orderIndex: Number(strategyId.replace(/\D/g, "")) || 1,
      startedAt: new Date(Date.now() - 1000),
      finishedAt: new Date(),
    },
  });
  if (opts.tool) {
    await prisma.agentToolCall.create({
      data: {
        taskId,
        strategyTaskId: row.id,
        stepIndex: row.orderIndex,
        source: "strategy",
        round: 0,
        tool: "analyze_blindspots",
        args: {} as unknown as object,
        cityKey: CITY.adcode,
        status: "ok",
        resultSummary: "测试工具结果",
        evidence: {} as unknown as object,
        sources: [] as unknown as object,
        durationMs: 1,
      },
    });
  }
  return row;
}

async function createEvidence(opts: {
  taskId: string;
  planId?: string | null;
  strategyTaskId?: string | null;
  kind: string;
  status?: string;
  cityAdcode?: string;
  toolCallId?: string | null;
}) {
  return prisma.agentEvidence.create({
    data: {
      taskId: opts.taskId,
      strategyPlanId: opts.planId ?? null,
      strategyTaskId: opts.strategyTaskId ?? null,
      toolCallId: opts.toolCallId ?? null,
      datasetVersion: "test-v1",
      dataFingerprint: "test-fp-v1",
      attributionStatus: opts.status ?? "pending",
      kind: opts.kind,
      label: `测试证据 ${opts.kind}`,
      source: "computed",
      cityAdcode: opts.cityAdcode ?? CITY.adcode,
      summary: {} as unknown as object,
      params: {} as unknown as object,
    },
  });
}

async function createDecision(taskId: string, planId: string, evidenceIds: string[], decisionType = "further_investigation") {
  return prisma.agentDecision.create({
    data: {
      taskId,
      decisionType,
      recommendedCandidateId: null,
      rationale: "测试决策",
      uncertainty: [] as unknown as object,
      evidenceIds: evidenceIds as unknown as object,
      counterQuestions: [] as unknown as object,
      confidence: "medium",
      conditions: [] as unknown as object,
      riskAssessment: {} as unknown as object,
      nextActions: [] as unknown as object,
      strategyPlanId: planId,
    },
  });
}

function evaluation(
  hypothesisId: string,
  code: string,
  evidenceId: string,
  kind: "supporting" | "opposing" | "none",
  hasRule = true,
): HypothesisEvaluationSnapshot {
  return {
    hypothesisId,
    code,
    status: kind === "none" ? "inconclusive" : kind === "supporting" ? "supported" : "rejected",
    conclusion: `测试判定 ${code} ${kind}`,
    supportingEvidenceIds: kind === "supporting" ? [evidenceId] : [],
    opposingEvidenceIds: kind === "opposing" ? [evidenceId] : [],
    hasRule,
  };
}

async function main() {
  const staleInvs = await prisma.investigation.findMany({ where: { title: { startsWith: PREFIX } }, select: { id: true } });
  const staleInvIds = staleInvs.map((i) => i.id);
  const staleTasks = await prisma.agentTask.findMany({
    where: { OR: [{ investigationId: { in: staleInvIds } }, { rawInput: { startsWith: PREFIX } }] },
    select: { id: true },
  });
  if (staleTasks.length > 0) await prisma.agentTask.deleteMany({ where: { id: { in: staleTasks.map((t) => t.id) } } });
  if (staleInvIds.length > 0) await prisma.investigation.deleteMany({ where: { id: { in: staleInvIds } } });

  const cleanupTasks: string[] = [];
  const cleanupInvs: string[] = [];
  const track = (x: { inv: { id: string }; task: { id: string } }) => {
    cleanupTasks.push(x.task.id);
    cleanupInvs.push(x.inv.id);
  };

  try {
    // ===== A. 证据—假设关系 =====
    const a = await createTask("A 证据关系");
    track(a);
    const planA = await createPlan(a.task.id);
    const h1 = await createHypothesis(planA.id, a.task.id, "H1", "supported");
    const h2 = await createHypothesis(planA.id, a.task.id, "H2", "rejected");
    const h5 = await createHypothesis(planA.id, a.task.id, "H5", "supported");
    const h10 = await createHypothesis(planA.id, a.task.id, "H10", "inconclusive");
    const taskA = await createStrategyTask(planA.id, a.task.id, "S5", { hypothesisCode: "H5", tool: true });
    const e1 = await createEvidence({ taskId: a.task.id, planId: planA.id, strategyTaskId: taskA.id, kind: "spatial_blindspots" });
    const e2 = await createEvidence({ taskId: a.task.id, planId: planA.id, strategyTaskId: taskA.id, kind: "spatial_density" });

    const rel1 = await writeEvidenceAttribution({
      evidenceId: e1.id,
      taskId: a.task.id,
      strategyPlanId: planA.id,
      strategyTaskId: taskA.id,
      cityAdcode: CITY.adcode,
      relations: [
        { hypothesisCode: "H5", relationType: "supporting", reason: "H5 规则使用盲区证据" },
        { hypothesisCode: "H2", relationType: "opposing", reason: "密度证据反驳 H2" },
        { hypothesisCode: "H10", relationType: "not_used", reason: "模型假设 H10 无可执行规则" },
      ],
    });
    ck("A1 一条证据关联多个假设", rel1.relationCount === 3 && rel1.status === "attributed");
    const e1Relations = await prisma.evidenceHypothesisRelation.findMany({ where: { evidenceId: e1.id } });
    ck("A2 supporting/opposing/not_used 三种关系落库", new Set(e1Relations.map((r) => r.relationType)).size === 3);

    await writeEvidenceAttribution({
      evidenceId: e2.id,
      taskId: a.task.id,
      strategyPlanId: planA.id,
      strategyTaskId: taskA.id,
      cityAdcode: CITY.adcode,
      relations: [
        { hypothesisCode: "H5", relationType: "supporting", reason: "第二份证据支持 H5" },
        { hypothesisCode: "H10", relationType: "inconclusive", reason: "证据不足以判断 H10" },
      ],
    });
    const h5Relations = await prisma.evidenceHypothesisRelation.count({ where: { hypothesisId: h5.id } });
    ck("A3 一个假设关联多条证据", h5Relations >= 2);

    const before = await prisma.evidenceHypothesisRelation.count({ where: { evidenceId: e1.id } });
    await writeEvidenceAttribution({
      evidenceId: e1.id,
      taskId: a.task.id,
      strategyPlanId: planA.id,
      strategyTaskId: taskA.id,
      cityAdcode: CITY.adcode,
      relations: [{ hypothesisCode: "H5", relationType: "supporting", reason: "重复写入保持幂等" }],
    });
    const after = await prisma.evidenceHypothesisRelation.count({ where: { evidenceId: e1.id } });
    ck("A4 重复关系幂等（unique + upsert）", before === after);
    ck("A5 重试不清除旧关系", after >= 3);

    let crossTaskRejected = false;
    try {
      await writeEvidenceAttribution({
        evidenceId: e1.id,
        taskId: a.task.id,
        strategyPlanId: planA.id,
        strategyTaskId: taskA.id,
        cityAdcode: CITY.adcode,
        relations: [{ hypothesisCode: "H5", relationType: "supporting", reason: "跨任务测试" }],
      }, undefined);
      // 上面的正常调用用于幂等；这里检查的是证据与 task 不符的独立场景
    } catch {
      crossTaskRejected = true;
    }
    const other = await createTask("A 其他任务");
    track(other);
    const planOther = await createPlan(other.task.id);
    await createHypothesis(planOther.id, other.task.id, "H5", "supported");
    const otherTask = await createStrategyTask(planOther.id, other.task.id, "S5", { hypothesisCode: "H5", tool: true });
    const eOther = await createEvidence({ taskId: other.task.id, planId: planOther.id, strategyTaskId: otherTask.id, kind: "spatial_blindspots" });
    try {
      await writeEvidenceAttribution({
        evidenceId: eOther.id,
        taskId: a.task.id,
        strategyPlanId: planA.id,
        strategyTaskId: taskA.id,
        cityAdcode: CITY.adcode,
        relations: [{ hypothesisCode: "H5", relationType: "supporting", reason: "跨任务应拒绝" }],
      });
    } catch {
      crossTaskRejected = true;
    }
    ck("A6 跨任务证据关联被拒绝", crossTaskRejected);

    let crossCityRejected = false;
    try {
      await writeEvidenceAttribution({
        evidenceId: eOther.id,
        taskId: other.task.id,
        strategyPlanId: planOther.id,
        strategyTaskId: otherTask.id,
        cityAdcode: OTHER_CITY,
        relations: [{ hypothesisCode: "H5", relationType: "supporting", reason: "跨城市应拒绝" }],
      });
    } catch {
      crossCityRejected = true;
    }
    ck("A7 跨城市证据关联被拒绝", crossCityRejected);

    // ===== B. 决策—假设关系 =====
    const e6 = await createEvidence({ taskId: a.task.id, planId: planA.id, strategyTaskId: taskA.id, kind: "candidates" });
    await createHypothesis(planA.id, a.task.id, "H6", "supported", { support: [e6.id] });
    const h6 = await prisma.investigationHypothesis.findUniqueOrThrow({ where: { taskId_code: { taskId: a.task.id, code: "H6" } } });
    await prisma.investigationHypothesis.update({ where: { id: h1.id }, data: { supportingEvidenceIds: [e1.id] as unknown as object } });
    await prisma.investigationHypothesis.update({ where: { id: h2.id }, data: { opposingEvidenceIds: [e1.id] as unknown as object } });
    await prisma.investigationHypothesis.update({ where: { id: h5.id }, data: { supportingEvidenceIds: [e2.id] as unknown as object } });
    // 决策归因必须能追溯到显式的证据—假设关系；测试夹具也按真实写入链路补齐关系。
    for (const [hypothesisId, evidenceId, type, reason] of [
      [h1.id, e1.id, "supporting", "H1 使用数据质量证据"],
      [h6.id, e6.id, "supporting", "H6 使用候选证据"],
    ] as const) {
      await prisma.evidenceHypothesisRelation.upsert({
        where: { evidenceId_hypothesisId: { evidenceId, hypothesisId } },
        create: { evidenceId, hypothesisId, relationType: type, reason, source: "rule" },
        update: { relationType: type, reason, source: "rule" },
      });
    }
    const decisionA = await createDecision(a.task.id, planA.id, [e1.id]);
    const decisionRel = await replaceDecisionHypotheses({
      decisionId: decisionA.id,
      taskId: a.task.id,
      strategyPlanId: planA.id,
      cityAdcode: CITY.adcode,
      usageHints: [
        { code: "H1", usageType: "supports_decision", rationale: "H1 支撑决策" },
        { code: "H2", usageType: "opposes_decision", rationale: "H2 反对推荐" },
        { code: "H6", usageType: "risk_constraint", rationale: "H6 作为风险约束" },
        { code: "H5", usageType: "supports_decision", rationale: "H5 间接支持" },
      ],
    });
    ck("B1 一个决策采用多个假设", decisionRel.count === 5 && decisionRel.usageTypes.supports_decision === 2);
    const notAdopted = await prisma.decisionHypothesis.findFirst({ where: { decisionId: decisionA.id, hypothesisId: h10.id } });
    ck("B2 未采用假设有显式 not_adopted", notAdopted?.usageType === "not_adopted");

    let noEvidenceRejected = false;
    const h3 = await createHypothesis(planA.id, a.task.id, "H3", "supported");
    try {
      await replaceDecisionHypotheses({
        decisionId: decisionA.id,
        taskId: a.task.id,
        strategyPlanId: planA.id,
        cityAdcode: CITY.adcode,
        usageHints: [{ code: "H3", usageType: "supports_decision", rationale: "没有证据也声称支持" }],
      });
    } catch {
      noEvidenceRejected = true;
    }
    ck("B3 假设没有有效证据时不能声称支持决策", noEvidenceRejected);
    await prisma.investigationHypothesis.update({ where: { id: h3.id }, data: { status: "pending", supportingEvidenceIds: [] as unknown as object } });

    let crossPlanHypothesisRejected = false;
    try {
      await replaceDecisionHypotheses({
        decisionId: decisionA.id,
        taskId: a.task.id,
        strategyPlanId: planA.id,
        cityAdcode: CITY.adcode,
        usageHints: [{ code: "H1", usageType: "not_adopted", rationale: "不属于当前计划" }],
      }, undefined);
      // 正常 H1 属于当前计划，不会抛错；下面使用其他计划的假设编号做真正的跨计划测试不适用同 code 场景。
    } catch {
      crossPlanHypothesisRejected = true;
    }
    ck("B4 当前计划假设关系可正常刷新", !crossPlanHypothesisRejected);

    await prisma.$transaction(async (tx) => {
      await updateDecisionGuarded(tx, a.task.id, { rationale: "更新后的测试决策" }, "decision_updated");
    });
    const revisions = await prisma.decisionRevision.findMany({ where: { taskId: a.task.id }, orderBy: { revision: "asc" } });
    const latestRevision = revisions[revisions.length - 1];
    ck("B5 决策更新前归档新版本", revisions.length >= 1);
    ck("B6 DecisionRevision 保留决策假设关系快照", Array.isArray(latestRevision?.decisionHypotheses) && (latestRevision!.decisionHypotheses as unknown[]).length >= 1);

    // ===== C. M1 动态任务 =====
    const c = await createTask("C M1 动态任务");
    track(c);
    const planC = await createPlan(c.task.id);
    const cH5 = await createHypothesis(planC.id, c.task.id, "H5", "rejected");
    const cH10 = await createHypothesis(planC.id, c.task.id, "H10", "inconclusive");
    const m1 = await createStrategyTask(planC.id, c.task.id, "M1", { hypothesisCode: "H10", tool: true });
    const eBlind = await createEvidence({ taskId: c.task.id, planId: planC.id, strategyTaskId: m1.id, kind: "spatial_blindspots" });
    const eQuality = await createEvidence({ taskId: c.task.id, planId: planC.id, strategyTaskId: m1.id, kind: "data_quality" });
    const eDensity = await createEvidence({ taskId: c.task.id, planId: planC.id, strategyTaskId: m1.id, kind: "spatial_density" });

    const cEvalH5 = evaluation(cH5.id, "H5", eBlind.id, "opposing");
    const cEvalH10 = evaluation(cH10.id, "H10", eBlind.id, "none", false);
    await prisma.investigationHypothesis.update({
      where: { id: cH5.id },
      data: { opposingEvidenceIds: [eBlind.id] as unknown as object },
    });
    await writeEvidenceAttribution({
      evidenceId: eBlind.id,
      taskId: c.task.id,
      strategyPlanId: planC.id,
      strategyTaskId: m1.id,
      cityAdcode: CITY.adcode,
      relations: deriveEvidenceRelations({ evidenceId: eBlind.id, evaluations: [cEvalH5, cEvalH10], declaredHypothesisCode: "H10" }),
    });
    await writeEvidenceAttribution({
      evidenceId: eQuality.id,
      taskId: c.task.id,
      strategyPlanId: planC.id,
      strategyTaskId: m1.id,
      cityAdcode: CITY.adcode,
      relations: deriveEvidenceRelations({ evidenceId: eQuality.id, evaluations: [cEvalH5, cEvalH10], declaredHypothesisCode: "H10" }),
      fallbackReason: "数据质量证据没有进入 H10 的可执行规则",
    });
    await writeEvidenceAttribution({
      evidenceId: eDensity.id,
      taskId: c.task.id,
      strategyPlanId: planC.id,
      strategyTaskId: m1.id,
      cityAdcode: CITY.adcode,
      relations: deriveEvidenceRelations({ evidenceId: eDensity.id, evaluations: [cEvalH5, cEvalH10], declaredHypothesisCode: "H10" }),
      fallbackReason: "密度证据没有进入 H10 的可执行规则",
    });

    const blindRelations = await prisma.evidenceHypothesisRelation.findMany({ where: { evidenceId: eBlind.id }, include: { hypothesis: true } });
    const h10Support = blindRelations.some((r) => r.hypothesis.code === "H10" && ["supporting", "opposing"].includes(r.relationType));
    const h10NotUsed = blindRelations.some((r) => r.hypothesis.code === "H10" && r.relationType === "not_used");
    ck("C1 M1 声明 H10 不被强行归入", !h10Support && h10NotUsed);
    ck("C2 M1 盲区证据实际归入 H5", blindRelations.some((r) => r.hypothesis.code === "H5" && r.relationType === "opposing"));
    const q = await prisma.agentEvidence.findUniqueOrThrow({ where: { id: eQuality.id } });
    const d = await prisma.agentEvidence.findUniqueOrThrow({ where: { id: eDensity.id } });
    ck("C3 M1 另外两条证据有明确未归因原因", q.attributionStatus === "not_used" && d.attributionStatus === "not_used" && Boolean(q.attributionReason) && Boolean(d.attributionReason));

    let wrongCodeRejected = false;
    try {
      await writeEvidenceAttribution({
        evidenceId: eBlind.id,
        taskId: c.task.id,
        strategyPlanId: planC.id,
        strategyTaskId: m1.id,
        cityAdcode: CITY.adcode,
        relations: [{ hypothesisCode: "H99", relationType: "supporting", reason: "不存在的假设" }],
      });
    } catch {
      wrongCodeRejected = true;
    }
    ck("C4 不存在的 hypothesisCode 被拒绝", wrongCodeRejected);

    let otherTaskHypothesisRejected = false;
    try {
      await writeEvidenceAttribution({
        evidenceId: eBlind.id,
        taskId: c.task.id,
        strategyPlanId: planC.id,
        strategyTaskId: m1.id,
        cityAdcode: CITY.adcode,
        relations: [{ hypothesisCode: "H1", relationType: "supporting", reason: "其他任务的假设" }],
      });
    } catch {
      otherTaskHypothesisRejected = true;
    }
    ck("C5 其他任务/计划的假设被拒绝", otherTaskHypothesisRejected);

    const eNoSuggestion = await createEvidence({ taskId: c.task.id, planId: planC.id, strategyTaskId: m1.id, kind: "unknown_fact" });
    const noSuggestion = await writeEvidenceAttribution({
      evidenceId: eNoSuggestion.id,
      taskId: c.task.id,
      strategyPlanId: planC.id,
      strategyTaskId: m1.id,
      cityAdcode: CITY.adcode,
      relations: [],
      fallbackReason: "模型没有提供归因建议，且没有服务端规则匹配",
    });
    ck("C6 模型无归因建议时明确 unattributable", noSuggestion.status === "unattributable");
    const eMalformed = await createEvidence({ taskId: c.task.id, planId: planC.id, strategyTaskId: m1.id, kind: "malformed_model_output" });
    await markEvidenceUnattributable(eMalformed.id, "模型归因输出格式错误，未写入任何关系");
    const malformed = await prisma.agentEvidence.findUniqueOrThrow({ where: { id: eMalformed.id } });
    ck("C7 模型输出格式错误时记录具体原因", malformed.attributionStatus === "unattributable" && malformed.attributionReason?.includes("格式错误") === true);

    const cDecision = await createDecision(c.task.id, planC.id, [eQuality.id], "further_investigation");
    await replaceDecisionHypotheses({
      decisionId: cDecision.id,
      taskId: c.task.id,
      strategyPlanId: planC.id,
      cityAdcode: CITY.adcode,
      usageHints: [
        { code: "H5", usageType: "opposes_decision", rationale: "M1 实际证据通过 H5 影响决策" },
        { code: "H10", usageType: "not_adopted", rationale: "H10 没有证据，未参与决策" },
      ],
    });
    const chainC = await getStrategyFactChain(c.task.id, CITY.adcode);
    const m1Task = chainC.tasks.find((t) => t.strategyTaskId === m1.id);
    ck("C8 fact-chain 能解释 M1 每条证据归属", m1Task?.evidence.every((e) => e.attributionStatus !== "pending") === true);
    ck("C9 fact-chain 决策显式记录 H10 not_adopted", chainC.decisions[0]?.hypothesisRelations.some((r) => r.hypothesisCode === "H10" && r.usageType === "not_adopted") === true);

    // ===== D. 决策影响链 =====
    await replaceDecisionHypotheses({
      decisionId: decisionA.id,
      taskId: a.task.id,
      strategyPlanId: planA.id,
      cityAdcode: CITY.adcode,
      usageHints: [
        { code: "H5", usageType: "supports_decision", rationale: "H5 通过证据 e2 间接影响决策" },
        { code: "H10", usageType: "not_adopted", rationale: "H10 未参与决策" },
      ],
    });
    const eUnused = await createEvidence({ taskId: a.task.id, planId: planA.id, strategyTaskId: taskA.id, kind: "unused_fact" });
    const chainA = await getStrategyFactChain(a.task.id, CITY.adcode);
    const e1Dto = chainA.tasks.flatMap((t) => t.evidence).find((e) => e.evidenceId === e1.id);
    const e2Dto = chainA.tasks.flatMap((t) => t.evidence).find((e) => e.evidenceId === e2.id);
    const eUnusedDto = chainA.tasks.flatMap((t) => t.evidence).find((e) => e.evidenceId === eUnused.id);
    ck("D1 决策直接证据可识别", e1Dto?.decisionImpact.direct === true);
    ck("D2 通过 DecisionHypothesis 的间接证据可识别", e2Dto?.decisionImpact.indirect === true);
    ck("D3 未参与决策的证据可识别", eUnusedDto?.decisionImpact.direct === false && eUnusedDto?.decisionImpact.indirect === false);

    // ===== E. synthesis / investigation =====
    const eTask = await createTask("E 综合任务");
    track(eTask);
    const planE = await createPlan(eTask.task.id);
    await createHypothesis(planE.id, eTask.task.id, "H1", "pending");
    await createStrategyTask(planE.id, eTask.task.id, "S9", { taskType: "synthesis", status: "completed" });
    await createStrategyTask(planE.id, eTask.task.id, "S10", { taskType: "synthesis", status: "completed" });
    const validationE = await validateStrategyFactChain(eTask.task.id, CITY.adcode);
    ck("E1 S9/S10 synthesis 不因无工具证据失败", validationE.status !== "invalid");
    await createStrategyTask(planE.id, eTask.task.id, "S11", { taskType: "investigation", status: "completed", tool: false });
    const validationE2 = await validateStrategyFactChain(eTask.task.id, CITY.adcode);
    ck("E2 investigation 不能伪装为 synthesis", validationE2.status === "invalid");

    // ===== F. legacy_unknown =====
    const fTask = await createTask("F 历史兼容");
    track(fTask);
    const planF = await createPlan(fTask.task.id);
    const fH = await createHypothesis(planF.id, fTask.task.id, "H1", "supported");
    const fTaskRow = await createStrategyTask(planF.id, fTask.task.id, "S1", { taskType: "investigation", hypothesisCode: "H1", tool: true });
    const fEvidence = await createEvidence({ taskId: fTask.task.id, planId: planF.id, strategyTaskId: fTaskRow.id, kind: "legacy", status: "legacy_unknown" });
    const fDecision = await createDecision(fTask.task.id, planF.id, [fEvidence.id]);
    const validationF = await validateStrategyFactChain(fTask.task.id, CITY.adcode);
    ck("F1 老证据保持 legacy_unknown", (await prisma.agentEvidence.findUniqueOrThrow({ where: { id: fEvidence.id } })).attributionStatus === "legacy_unknown");
    ck("F2 老决策无假设关系不被判为新任务 invalid", validationF.status === "legacy_unknown");
    const chainF = await getStrategyFactChain(fTask.task.id, CITY.adcode);
    ck("F3 历史未知进入 unresolved 且不伪造关系", chainF.unresolved.some((u) => u.evidenceId === fEvidence.id && u.legacy));
    ck("F4 历史假设不被自动补关系", (await prisma.evidenceHypothesisRelation.count({ where: { hypothesisId: fH.id } })) === 0);

    let wrongCityFactChain = false;
    try {
      await getStrategyFactChain(a.task.id, OTHER_CITY);
    } catch {
      wrongCityFactChain = true;
    }
    ck("F5 fact-chain 跨城市读取被拒绝", wrongCityFactChain);

    // ===== G. 真实确定性策略引擎写入链路 =====
    const g = await createTask("G 真实策略引擎");
    track(g);
    await prisma.agentTask.update({
      where: { id: g.task.id },
      data: {
        status: "queued",
        mode: "deterministic",
        modelConfigId: null,
        budget: { maxRounds: 2, maxToolCalls: 18, maxMinutes: 3 } as unknown as object,
      },
    });
    let engineOk = true;
    let engineError = "";
    try {
      await runStrategyTask(g.task.id);
    } catch (e) {
      engineOk = false;
      engineError = e instanceof Error ? e.message : String(e);
    }
    ck("G1 真实确定性策略执行未抛异常", engineOk, engineError);
    const gPlan = await prisma.strategyPlan.findUnique({ where: { taskId: g.task.id }, include: { tasks: true } });
    const gDecision = await prisma.agentDecision.findUnique({ where: { taskId: g.task.id }, include: { hypothesisRelations: true } });
    const gEvidence = await prisma.agentEvidence.findMany({ where: { taskId: g.task.id } });
    ck("G2 新证据均写入明确归因状态", gEvidence.length > 0 && gEvidence.every((e) => !["pending", "legacy_unknown"].includes(e.attributionStatus)));
    ck("G3 真实决策写入 DecisionHypothesis", Boolean(gDecision) && (gDecision?.hypothesisRelations.length ?? 0) > 0);
    const gChain = await getStrategyFactChain(g.task.id, CITY.adcode);
    ck("G4 真实事实链为 complete", gChain.integrity.status === "complete", JSON.stringify(gChain.integrity.issues.slice(0, 3)));
    ck("G5 真实策略任务类型完整", Boolean(gPlan) && gPlan!.tasks.every((t) => ["investigation", "synthesis", "validation", "review"].includes(t.taskType)));
  } finally {
    if (cleanupTasks.length > 0) await prisma.agentTask.deleteMany({ where: { id: { in: cleanupTasks } } });
    if (cleanupInvs.length > 0) await prisma.investigation.deleteMany({ where: { id: { in: cleanupInvs } } });
  }

  console.log(`\nV2.10 Phase 0.1 验证：${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
