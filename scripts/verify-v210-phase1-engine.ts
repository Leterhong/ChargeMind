/**
 * V2.10 Phase 1.0：AI 复盘引擎真实 PostgreSQL 验证。
 *
 * 使用真实任务 cmxmy8f3e0002ezv4jz8xf8p1（V2.9 真实 DeepSeek 运行，已有真实计划/证据/决策），
 * 模型调用通过注入 chat 完成；数据库、事实快照、校验与持久化全部真实。
 *
 * 运行：npx tsx --env-file=.env scripts/verify-v210-phase1-engine.ts
 */
export {};

import { prisma } from "@/lib/prisma";
import { buildReflectionContext } from "@/lib/agent/reflection/reflection-context";
import { generateAiReflection, getReflectionById } from "@/lib/agent/reflection/reflection-engine";
import { REFLECTION_OUTPUT_SCHEMA } from "@/lib/agent/reflection/reflection-schema";
import { validateReflectionOutput } from "@/lib/agent/reflection/reflection-validator";

const TASK_ID = "cmxmy8f3e0002ezv4jz8xf8p1";
const CITY = "440300";
const createdIds: string[] = [];
let pass = 0;
let fail = 0;

function ck(name: string, ok: boolean, detail = "") {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function validOutput(ctx: Awaited<ReturnType<typeof buildReflectionContext>>["context"]) {
  const support = ctx.evidence.find((e) => e.relations.some((r) => r.relationType === "supporting"));
  const hypothesis = support?.relations.find((r) => r.relationType === "supporting")?.hypothesisCode;
  const evidence = support ?? ctx.evidence[0];
  if (!evidence) throw new Error("test task has no evidence");
  const taskRef = evidence.strategyTaskId ?? ctx.task.id;
  const tool = ctx.factInventory.registeredToolNames.includes("get_city_dataset")
    ? "get_city_dataset"
    : (ctx.factInventory.toolNames[0] ?? "");
  const output = {
    summary: "真实任务复盘：调查已完成，证据可以支持继续调查，但不能支持直接推荐。",
    objective_review: {
      restated_decision_question: "深圳市充电设施投资机会是否达到可决策程度",
      constraints_identified: ["只使用已采集的证据和真实工具输出"],
      scope_assessment: "任务城市与事实快照城市一致，范围未漂移。",
      uninvestigated_questions: ["经营数据与真实利用率尚未验证"],
      objective_drift: "未发现目标漂移。",
    },
    strategy_review: {
      initial_plan_assessment: "计划覆盖调查、综合和决策环节。",
      duplication: [],
      sequencing: "任务依赖顺序基本合理。",
      dependency_issues: [],
      over_investigation: "未发现明显过度调查。",
      missing_investigations: ["经营数据"],
      adjustment_quality: "存在策略调整记录，需结合调整原因复核。",
    },
    hypothesis_review: ctx.hypotheses.slice(0, 3).map((h) => ({
      hypothesisCode: h.code,
      assessment: "按现有证据进行审查。",
      verifiability: h.validationCapability.status,
      evidence_sufficiency: h.relationCounts.total > 0 ? "insufficient" : "unknown",
      issues: [],
      decision_involvement: h.decisionInvolvement.usageType ?? "not_recorded",
      limitation: h.validationCapability.status === "unavailable" ? "当前没有可执行验证规则" : "",
    })),
    evidence_review: {
      sufficiency: "证据足以支持继续调查，但不足以直接推荐。",
      source_concentration: "来源以空间分析工具为主。",
      attribution_issues: [],
      opposing_evidence_handling: "保留了与结论不一致的证据。",
      conclusion_evidence_match: "继续调查的决策与证据不足相匹配。",
      timeliness: "数据更新时效未知。",
      spatial_bias: "空间覆盖比例未知。",
    },
    decision_review: {
      decisionType: ctx.decisions.selected?.decisionType ?? "insufficient_data",
      evidence_support: "部分证据支持继续调查。",
      within_data_capability: "没有超出数据能力。",
      optimism_bias: "未发现明显乐观偏差。",
      risk_consideration: "已记录主要风险。",
      should_remain: "应维持继续调查。",
      further_investigation_needed: "需要补充经营数据。",
    },
    data_gaps: [],
    findings: [
      {
        findingCode: "TEST_FINDING_1",
        category: "evidence",
        severity: "medium",
        title: "证据与假设关系可以被审计",
        description: hypothesis
          ? `证据 ${evidence.id} 在事实快照中与 ${hypothesis} 为 supporting 关系。`
          : `证据 ${evidence.id} 可用于事实核查。`,
        relatedTaskIds: [taskRef],
        relatedEvidenceIds: [evidence.id],
        relatedHypothesisCodes: hypothesis ? [hypothesis] : [],
        relatedDecisionRevisionIds: [],
        factualBasis: `事实快照记录证据状态为 ${evidence.attributionStatus}，本发现不改变系统归因。`,
        confidence: "medium",
        limitation: "不把历史未知项补成确定关系。",
      },
    ],
    next_investigation_recommendations: [
      {
        recommendationCode: "TEST_REC_1",
        priority: "high",
        target: "经营数据",
        reason: "验证真实需求与收益，不把空间代理指标当作投资结论。",
        proposedAction: "建议补充经营数据调查，尚未执行。",
        proposedTool: tool,
        toolAvailability: tool ? "available" : "unavailable",
        relatedTaskIds: [],
        relatedEvidenceIds: [evidence.id],
        relatedHypothesisCodes: hypothesis ? [hypothesis] : [],
        expectedInformationGain: {
          type: "qualitative_ai_expectation",
          description: "帮助判断需求真实性，属于定性 AI 预期。",
        },
        successCriteria: ["取得可核验的经营数据"],
        risk: "经营数据可能无法获取。",
        limitation: "不承诺精确收益。",
      },
    ],
    limitations: ["数据更新时效与空间覆盖比例不可验证。"],
    model_metadata: { promptVersion: "reflection-v1" },
  };
  return output;
}

function injected(content: string) {
  return async () => ({
    content,
    toolCalls: [],
    finishReason: "stop",
    usage: { promptTokens: 120, completionTokens: 240 },
    latencyMs: 5,
  });
}

async function generate(ctx: Awaited<ReturnType<typeof buildReflectionContext>>["context"], mutate: (o: any) => void = () => {}, options: { force?: boolean; revisionId?: string | null } = {}) {
  const output = validOutput(ctx);
  mutate(output);
  const res = await generateAiReflection({
    taskId: TASK_ID,
    cityAdcode: CITY,
    forceNewVersion: options.force ?? true,
    decisionRevisionId: options.revisionId ?? null,
    chat: injected(JSON.stringify(output)),
  });
  createdIds.push(res.reflection.id);
  return res;
}

async function main() {
  const existing = await prisma.strategyReflection.count({ where: { taskId: TASK_ID, kind: "ai_reflection" } });
  ck("P1-E0 测试任务没有既有 AI 复盘，避免清理真实数据", existing === 0, String(existing));

  try {
    const built = await buildReflectionContext({ taskId: TASK_ID, cityAdcode: CITY, decisionRevisionId: null });
    const again = await buildReflectionContext({ taskId: TASK_ID, cityAdcode: CITY, decisionRevisionId: null });
    ck("P1-E1 事实快照包含完整任务/工具/证据/假设/决策", built.context.plan?.counts.tasks === 14 && built.context.evidence.length === 18 && built.context.execution.toolCalls.length === 18 && built.context.hypotheses.length === 10 && built.context.decisions.selected?.decisionType === "further_investigation");
    ck("P1-E2 同一事实输入指纹稳定", built.fingerprint === again.fingerprint, built.fingerprint.slice(0, 12));
    ck("P1-E3 历史未知/时效/覆盖/可信度显式保留", built.context.dataSufficiency.timeliness.status === "unknown" && built.context.dataSufficiency.spatialCoverage.status === "unknown" && built.context.dataSufficiency.sourceCredibility.status === "unknown");

    const first = await generate(built.context, () => {}, { force: true });
    ck("P1-E4 注入模型返回合法结构化复盘并完成", first.status === "completed" && first.reflection.findings.length >= 1 && first.reflection.validationStatus === "ok" && Boolean(first.reflection.structuredResult));
    ck("P1-E5 模型审计字段落库", first.reflection.engine === "ai" && Boolean(first.reflection.modelProvider) && first.reflection.promptVersion === "v210-phase1.0-reflection-v1" && (first.reflection.inputTokens ?? 0) > 0 && (first.reflection.outputTokens ?? 0) > 0);
    ck("P1-E6 findings 保留事实依据和关联 ID", first.reflection.findings.every((f) => Boolean(f.factualBasis) && f.relatedEvidenceIds.length > 0));

    const idem = await generateAiReflection({ taskId: TASK_ID, cityAdcode: CITY, forceNewVersion: false, chat: injected(JSON.stringify(validOutput(built.context))) });
    ck("P1-E7 同一事实输入重复请求幂等", idem.created === false && idem.reflection.id === first.reflection.id && idem.status === "completed");

    const second = await generate(built.context, () => {}, { force: true });
    ck("P1-E8 forceNewVersion 生成新版本", second.created === true && second.reflection.version > first.reflection.version && second.reflection.id !== first.reflection.id);
    const old = await prisma.strategyReflection.findUnique({ where: { id: first.reflection.id }, select: { status: true } });
    ck("P1-E9 旧成功版本仍保留，只标记 superseded", old?.status === "superseded");

    const fake = await generate(built.context, (o) => {
      o.findings[0].relatedEvidenceIds = ["not-a-real-evidence"];
      o.findings[0].relatedHypothesisCodes = [];
      o.findings[0].description = "证据不存在但被描述为支持。";
    });
    ck("P1-E10 不存在的 evidenceId 被 validation_failed", fake.status === "validation_failed" && JSON.stringify(fake.reflection.validationErrors).includes("UNKNOWN_EVIDENCE_ID") && fake.reflection.findings.length === 0);

    const invalidJson = await generateAiReflection({ taskId: TASK_ID, cityAdcode: CITY, forceNewVersion: true, chat: injected("这不是 JSON") });
    createdIds.push(invalidJson.reflection.id);
    ck("P1-E11 非 JSON 输出被 validation_failed 并保留原始输出", invalidJson.status === "validation_failed" && invalidJson.reflection.rawModelOutput === "这不是 JSON" && JSON.stringify(invalidJson.reflection.validationErrors).includes("INVALID_JSON"));

    const badSchema = await generateAiReflection({ taskId: TASK_ID, cityAdcode: CITY, forceNewVersion: true, chat: injected(JSON.stringify({ summary: "缺字段" })) });
    createdIds.push(badSchema.reflection.id);
    ck("P1-E12 schema 不完整被 validation_failed", badSchema.status === "validation_failed" && JSON.stringify(badSchema.reflection.validationErrors).includes("SCHEMA_INVALID"));

    const modelError = await generateAiReflection({
      taskId: TASK_ID,
      cityAdcode: CITY,
      forceNewVersion: true,
      chat: async () => {
        throw new Error("injected model failure");
      },
    });
    createdIds.push(modelError.reflection.id);
    ck("P1-E13 模型调用失败被 failed 并保留审计行", modelError.status === "failed" && modelError.reflection.validationStatus === "error" && (modelError.reflection.errorMessage ?? "").includes("injected model failure"));

    const retryCtx = await buildReflectionContext({ taskId: "cmxmwjgvf0002ezz4uio6z5hj", cityAdcode: CITY, decisionRevisionId: null });
    const failedAttempt = await generateAiReflection({ taskId: "cmxmwjgvf0002ezz4uio6z5hj", cityAdcode: CITY, forceNewVersion: false, chat: injected("第一次失败") });
    createdIds.push(failedAttempt.reflection.id);
    const retryAttempt = await generateAiReflection({ taskId: "cmxmwjgvf0002ezz4uio6z5hj", cityAdcode: CITY, forceNewVersion: false, chat: injected(JSON.stringify(validOutput(retryCtx.context))) });
    createdIds.push(retryAttempt.reflection.id);
    const oldFailed = await prisma.strategyReflection.findUnique({ where: { id: failedAttempt.reflection.id }, select: { status: true, rawModelOutput: true } });
    ck("P1-E13b 失败重试生成新 attempt，不覆盖旧失败审计", oldFailed?.status === "validation_failed" && oldFailed?.rawModelOutput === "第一次失败" && retryAttempt.status === "completed" && retryAttempt.reflection.id !== failedAttempt.reflection.id && retryAttempt.reflection.version > failedAttempt.reflection.version);

    const mutation = await generate(built.context, (o) => {
      o.decision_review.decisionType = "recommended";
    });
    ck("P1-E14 AI 改写决策类型被拒绝", mutation.status === "validation_failed" && JSON.stringify(mutation.reflection.validationErrors).includes("DECISION_TYPE_MUTATED"));

    const revision = built.context.decisions.revisions[0];
    if (revision) {
      const revCtx = await buildReflectionContext({ taskId: TASK_ID, cityAdcode: CITY, decisionRevisionId: revision.revisionId });
      const revRes = await generateAiReflection({ taskId: TASK_ID, cityAdcode: CITY, decisionRevisionId: revision.revisionId, forceNewVersion: true, chat: injected(JSON.stringify(validOutput(revCtx.context))) });
      createdIds.push(revRes.reflection.id);
      ck("P1-E15 指定决策历史版本进入快照", revCtx.context.decisions.selected?.source === "revision" && revRes.status === "completed");
    } else {
      ck("P1-E15 指定决策历史版本进入快照", false, "测试任务没有 DecisionRevision");
    }

    const notUsed = built.context.evidence.find((e) => e.attributionStatus === "not_used");
    if (notUsed) {
      const output = validOutput(built.context);
      output.findings[0]!.relatedEvidenceIds = [notUsed.id];
      output.findings[0]!.relatedHypothesisCodes = [];
      output.findings[0]!.description = `证据 ${notUsed.id} 支持最终决策。`;
      output.findings[0]!.factualBasis = `证据 ${notUsed.id} 被描述为确定支持。`;
      const parsed = REFLECTION_OUTPUT_SCHEMA.parse(output);
      const result = validateReflectionOutput(parsed, built.context);
      ck("P1-E16 not_used 证据不得描述为支持", !result.ok && result.errors.some((e) => e.code === "NOT_USED_EVIDENCE_AS_CONFIRMED"));
    } else {
      ck("P1-E16 not_used 证据不得描述为支持", false, "该任务没有 not_used 证据");
    }

    const unknownTool = validOutput(built.context);
    unknownTool.next_investigation_recommendations[0]!.proposedTool = "not_a_real_tool";
    unknownTool.next_investigation_recommendations[0]!.toolAvailability = "available";
    const unknownToolParsed = REFLECTION_OUTPUT_SCHEMA.parse(unknownTool);
    const unknownToolResult = validateReflectionOutput(unknownToolParsed, built.context);
    ck("P1-E17 不存在的工具被拒绝", !unknownToolResult.ok && unknownToolResult.errors.some((e) => e.code === "UNKNOWN_TOOL"));

    const fakeNumber = validOutput(built.context);
    fakeNumber.findings[0]!.factualBasis = "事实快照显示样本量为 999999。";
    const fakeNumberParsed = REFLECTION_OUTPUT_SCHEMA.parse(fakeNumber);
    const fakeNumberResult = validateReflectionOutput(fakeNumberParsed, built.context);
    ck("P1-E18 事实快照中不存在的数字被拒绝", !fakeNumberResult.ok && fakeNumberResult.errors.some((e) => e.code === "UNSUPPORTED_NUMBER"));

    const forbidden = await getReflectionById({ reflectionId: first.reflection.id, taskId: "cmxmyf0pz0002ez4gtlbawgo7", cityAdcode: CITY }).then(() => false).catch(() => true);
    ck("P1-E19 复盘详情不能跨任务读取", forbidden);

    const legacyBuilt = await buildReflectionContext({ taskId: "cmxmwjgvf0002ezz4uio6z5hj", cityAdcode: CITY, decisionRevisionId: null });
    ck("P1-E20 历史任务 legacy_unknown 保持历史未知", legacyBuilt.context.plan?.counts.evidence === 15 && legacyBuilt.context.evidence.length === 15 && legacyBuilt.context.dataSufficiency.evidenceCompleteness.legacy_unknown === 15 && legacyBuilt.context.dataSufficiency.timeliness.status === "unknown");
    const legacyOutput = validOutput(legacyBuilt.context);
    legacyOutput.findings[0]!.relatedEvidenceIds = [legacyBuilt.context.evidence[0]!.id];
    legacyOutput.findings[0]!.relatedHypothesisCodes = [];
    legacyOutput.findings[0]!.description = `legacy_unknown 历史证据 ${legacyBuilt.context.evidence[0]!.id} 支持最终决策。`;
    legacyOutput.findings[0]!.factualBasis = "历史事实被 AI 当成确定支持。";
    const legacyResult = validateReflectionOutput(REFLECTION_OUTPUT_SCHEMA.parse(legacyOutput), legacyBuilt.context);
    ck("P1-E21 历史 legacy_unknown 不得被写成已确认", !legacyResult.ok && legacyResult.errors.some((e) => e.code === "LEGACY_EVIDENCE_AS_CONFIRMED"));

    const noModelError = await generateAiReflection({ taskId: "cmxmyil9e00kdezzg987wm63q", cityAdcode: CITY, chat: injected("{}") }).then(() => null).catch((e) => e as { status?: number; code?: string; message?: string });
    ck("P1-E22 没有 modelConfigId 的历史任务拒绝 AI 复盘", noModelError?.status === 409 && String(noModelError?.message ?? "").includes("模型"));
  } finally {
    if (createdIds.length > 0) {
      await prisma.strategyReflection.deleteMany({ where: { id: { in: Array.from(new Set(createdIds)) } } });
    }
    await prisma.$disconnect();
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  if (createdIds.length > 0) await prisma.strategyReflection.deleteMany({ where: { id: { in: Array.from(new Set(createdIds)) } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
