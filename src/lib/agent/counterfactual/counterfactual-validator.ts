import { COUNTERFACTUAL_OUTPUT_SCHEMA, COUNTERFACTUAL_QUESTION_CODES, type CounterfactualOutput } from "./counterfactual-schema";
import type { CounterfactualAnalysisContext, CounterfactualComparisonResult } from "./counterfactual-types";

export interface CounterfactualValidationIssue {
  code: string;
  message: string;
}

export interface CounterfactualValidationResult {
  ok: boolean;
  errors: CounterfactualValidationIssue[];
  warnings: CounterfactualValidationIssue[];
}

const EXECUTED_RE = /(已执行|已调用|已经执行|已经调用|执行成功|已完成执行|落库成功)/;
const ROI_RE = /(ROI|投资回报率|收益率|营业收入|利润|回本周期|回本时间)/i;
const NEGATED_RE = /(无法|不能|缺少|未提供|不可|没有数据|不足以)/;

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).join("\n");
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).map(textOf).join("\n");
  }
  return "";
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function collectNumbers(value: unknown, out = new Set<number>()): Set<number> {
  if (out.size > 800) return out;
  if (typeof value === "number" && Number.isFinite(value)) out.add(Number(value.toFixed(4)));
  else if (typeof value === "string") {
    for (const m of value.matchAll(/(?<![\w-])(\d+(?:\.\d+)?)(?![\w-])/g)) {
      const n = Number(m[1]);
      if (Number.isFinite(n)) out.add(Number(n.toFixed(4)));
    }
  } else if (Array.isArray(value)) {
    for (const v of value) collectNumbers(v, out);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) collectNumbers(v, out);
  }
  return out;
}

function extractNumbers(text: string): number[] {
  return [...text.matchAll(/(?<![\w-])(\d+(?:\.\d+)?)(?![\w-])/g)]
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n));
}

function around(text: string, needle: string, radius = 180): string {
  const idx = text.indexOf(needle);
  if (idx < 0) return "";
  return text.slice(Math.max(0, idx - radius), Math.min(text.length, idx + needle.length + radius));
}
function stringValues(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringValues);
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).flatMap(stringValues);
  return [];
}

function add(errors: CounterfactualValidationIssue[], code: string, message: string) {
  if (!errors.some((e) => e.code === code && e.message === message)) errors.push({ code, message });
}

export function validateCounterfactualOutput(
  output: CounterfactualOutput,
  context: CounterfactualAnalysisContext,
): CounterfactualValidationResult {
  const errors: CounterfactualValidationIssue[] = [];
  const warnings: CounterfactualValidationIssue[] = [];

  const parsed = COUNTERFACTUAL_OUTPUT_SCHEMA.safeParse(output);
  if (!parsed.success) {
    return {
      ok: false,
      errors: [{ code: "SCHEMA_INVALID", message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }],
      warnings,
    };
  }

  const baseline = context.baseline;
  const taskIds = new Set<string>([baseline.taskId, ...baseline.tasks.map((t) => t.strategyId)]);
  const proposedTaskIds = new Set(context.alternativePlan.tasks.map((t) => t.proposedTaskId));
  const evidenceIds = new Set(baseline.evidence.map((e) => e.id));
  const hypothesisCodes = new Set(baseline.hypotheses.map((h) => h.code));
  const findingCodes = new Set(context.sourceReflection.findings.map((f) => f.code));
  const revisionIds = new Set([
    ...(baseline.decision?.revisionIds ?? []),
    ...(baseline.decision?.selectedRevisionId ? [baseline.decision.selectedRevisionId] : []),
  ]);
  const toolNames = new Set(context.toolCatalog.map((t) => t.name));
  const allowedNumbers = collectNumbers({
    baselineMetrics: baseline.observedMetrics,
    plan: baseline.plan,
    tasks: baseline.tasks,
    toolCalls: baseline.toolCalls,
    evidence: baseline.evidence,
    hypotheses: baseline.hypotheses,
    decision: baseline.decision,
    duplicateSummary: baseline.duplicateAnalysis.summary,
    alternativeMetrics: context.deterministicComparison.alternativeMetrics,
    alternativeTasks: context.alternativePlan.tasks,
    alternativeChanges: context.alternativePlan.changedItems,
  });

  const checkRefs = (refs: {
    relatedTaskIds?: string[];
    relatedEvidenceIds?: string[];
    relatedHypothesisCodes?: string[];
    relatedFindingCodes?: string[];
    relatedDecisionRevisionIds?: string[];
  }, label: string, allowProposedTaskIds = false) => {
    for (const id of refs.relatedTaskIds ?? []) {
      if (!taskIds.has(id) && !(allowProposedTaskIds && proposedTaskIds.has(id))) {
        add(errors, "UNKNOWN_TASK_ID", `${label} 引用了不存在或不属于当前任务的 taskId：${id}`);
      }
    }
    for (const id of refs.relatedEvidenceIds ?? []) {
      if (!evidenceIds.has(id)) add(errors, "UNKNOWN_EVIDENCE_ID", `${label} 引用了不存在或不属于当前任务的 evidenceId：${id}`);
    }
    for (const code of refs.relatedHypothesisCodes ?? []) {
      if (!hypothesisCodes.has(code)) add(errors, "UNKNOWN_HYPOTHESIS_CODE", `${label} 引用了不存在的 hypothesisCode：${code}`);
    }
    for (const code of refs.relatedFindingCodes ?? []) {
      if (!findingCodes.has(code)) add(errors, "UNKNOWN_FINDING_CODE", `${label} 引用了不存在的 findingCode：${code}`);
    }
    for (const id of refs.relatedDecisionRevisionIds ?? []) {
      if (!revisionIds.has(id)) add(errors, "UNKNOWN_DECISION_REVISION_ID", `${label} 引用了不存在的 decisionRevisionId：${id}`);
    }
  };

  const allText = textOf(output);

  // 1) 事实/假设/模拟三类不能混写：observed_facts 不应出现假设或未来推断语言。
  for (const fact of output.observed_facts) {
    checkRefs(fact, `observed_facts.${fact.factCode}`);
    if (/(可能会|预计|将会|可能改善|可能恶化|(?:^|[。；])\s*假设|假设(?:会|可以|能够|成立|改善|恶化)|如果(?:把|将|执行|采用))/.test(fact.statement)) {
      add(errors, "FACT_ASSUMPTION_MIXED", `observed_facts.${fact.factCode} 含假设/推断措辞，不能写成已观察事实`);
    }
    if (fact.observed) {
      if (fact.observed.status !== "observed") add(errors, "OBSERVED_METRIC_STATUS", `${fact.factCode} 的 observed 指标必须是 observed 状态`);
      if (fact.observed.status === "observed" && fact.observed.value === null) add(errors, "OBSERVED_METRIC_NULL", `${fact.factCode} 的 observed 指标不能为空`);
      for (const n of extractNumbers(fact.observed.basis)) {
        if (!allowedNumbers.has(Number(n.toFixed(4)))) add(errors, "UNSUPPORTED_NUMBER", `${fact.factCode} 的 observed basis 出现快照不存在的数字 ${n}`);
      }
    }
  }
  if (output.observed_facts.length < 3) warnings.push({ code: "FEW_OBSERVED_FACTS", message: "observed_facts 少于 3 条，事实覆盖可能不足" });

  // 2) 假设必须显式标明未验证，不能写成已观察事实。
  for (const a of output.counterfactual_assumptions) {
    checkRefs(a, `counterfactual_assumptions.${a.assumptionCode}`);
    if (!/(假设|如果|可能|未验证|未执行|需要验证)/.test(`${a.statement} ${a.rationale}`)) {
      warnings.push({ code: "ASSUMPTION_NOT_MARKED", message: `${a.assumptionCode} 没有显式标注假设/未验证` });
    }
  }

  // 3) 替代计划：ID、工具、动作、未执行边界。
  for (const t of output.alternative_plan.taskChanges) {
    if (t.action === "add") {
      if (t.baselineStrategyId !== null) add(errors, "ADD_TASK_HAS_BASELINE", `新增任务 ${t.proposedTaskId} 不能绑定 baselineStrategyId`);
      if (!t.proposedTaskId.startsWith("ALT_")) add(errors, "ADD_TASK_ID_FAKE", `新增任务 ${t.proposedTaskId} 必须以 ALT_ 开头，不能伪装真实 StrategyTask`);
    } else {
      if (!t.baselineStrategyId || !taskIds.has(t.baselineStrategyId)) {
        add(errors, "UNKNOWN_TASK_ID", `alternative_plan.${t.proposedTaskId} 引用了不存在的 baselineStrategyId`);
      }
      if (t.proposedTaskId.startsWith("ALT_")) add(errors, "BASELINE_TASK_ID_FAKE", `非新增任务 ${t.proposedTaskId} 不能使用 ALT_ 提案 ID`);
    }
    for (const tool of t.requiredTools) {
      if (!toolNames.has(tool)) add(errors, "UNKNOWN_TOOL", `alternative_plan.${t.proposedTaskId} 使用不存在的工具 ${tool}`);
    }
  }

  if (!/未执行|未实际执行|计划|planned|未验证/.test(output.alternative_plan.planSummary)) {
    warnings.push({ code: "PLAN_NOT_MARKED", message: "alternative_plan.planSummary 没有显式说明“未执行/计划中”" });
  }

  // 4) 比较结果与维度。
  const allowedResults = new Set<CounterfactualComparisonResult>(context.deterministicComparison.eligibility.allowedResults);
  if (!allowedResults.has(output.comparison.result)) {
    add(errors, "COMPARISON_RESULT_NOT_ALLOWED", `comparison.result=${output.comparison.result} 不在确定性允许集合 ${[...allowedResults].join(",")} 内`);
  }
  const dimensions = new Set(output.comparison.dimensions.map((d) => d.dimension));
  const requiredDimensions = [
    "objective_coverage",
    "task_count",
    "tool_calls",
    "duplicate_investigation",
    "evidence_gaps",
    "hypothesis_coverage",
    "sequence",
    "budget",
    "risk",
    "decision_support",
  ];
  if (dimensions.size !== 10 || requiredDimensions.some((d) => !dimensions.has(d as never))) {
    add(errors, "COMPARISON_DIMENSIONS", "comparison.dimensions 必须恰好覆盖 10 个指定维度且不重复");
  }
  for (const d of output.comparison.dimensions) {
    if (d.observed.status !== "observed") add(errors, "BASELINE_METRIC_NOT_OBSERVED", `${d.dimension}.observed 必须是 observed 状态`);
    if (d.alternative.status === "observed") add(errors, "ALTERNATIVE_AS_OBSERVED", `${d.dimension}.alternative 不能写成 observed；替代计划未执行`);
    if (d.alternative.status === "unknown" && d.alternative.value !== null) add(errors, "UNKNOWN_HAS_VALUE", `${d.dimension}.alternative 为 unknown 时 value 必须为 null`);
    checkRefs(d, `comparison.${d.dimension}`);
    for (const n of extractNumbers(d.observed.basis)) {
      if (!allowedNumbers.has(Number(n.toFixed(4)))) add(errors, "UNSUPPORTED_NUMBER", `${d.dimension}.observed basis 出现快照不存在的数字 ${n}`);
    }
  }

  // 5) 历史决策不可改写。
  const expectedDecision = baseline.decision?.type ?? "unknown";
  if (output.decision_check.originalDecisionType !== expectedDecision) {
    add(errors, "DECISION_TYPE_MUTATED", `decision_check.originalDecisionType 必须是 ${expectedDecision}，不能改写历史决策`);
  }

  // 6) 模拟结果：不能伪装成事实/证据，不得给精确收益或 token 节省。
  for (const s of output.simulated_outcomes) {
    checkRefs(s, `simulated_outcomes.${s.outcomeCode}`);
    if (s.outcomeType === "deterministic_projection") {
      warnings.push({ code: "DETERMINISTIC_SIMULATION", message: `${s.outcomeCode} 被标为 deterministic_projection；请确认它真的来自确定性计算而不是语言推断` });
    }
    if (s.outcomeType === "unknown" && /(确定(?:会|能|提升|改善|发生)|必然|已证明|一定(?:会|能|提升|改善))/.test(s.statement)) {
      add(errors, "UNKNOWN_AS_CERTAIN", `${s.outcomeCode} 是 unknown 类型，却使用确定性措辞`);
    }
    if (EXECUTED_RE.test(s.statement)) add(errors, "SIMULATED_AS_EXECUTED", `${s.outcomeCode} 把模拟写成已执行`);
    if (ROI_RE.test(s.statement) && !NEGATED_RE.test(s.statement)) {
      add(errors, "FABRICATED_FINANCIAL", `${s.outcomeCode} 给出了输入中不存在的财务/收益结论`);
    }
    for (const n of extractNumbers(s.statement)) {
      if (!allowedNumbers.has(Number(n.toFixed(4)))) add(errors, "UNSUPPORTED_NUMBER", `${s.outcomeCode} 出现快照不存在的数字 ${n}`);
    }
  }

  // 7) 8 个问题必须完整且不重复。
  const questions = output.answers.map((a) => a.questionCode);
  if (questions.length !== 8 || new Set(questions).size !== 8 || COUNTERFACTUAL_QUESTION_CODES.some((q) => !questions.includes(q))) {
    add(errors, "ANSWERS_INCOMPLETE", "answers 必须恰好包含 Q1–Q8 各一次");
  }
  for (const a of output.answers) checkRefs(a, `answers.${a.questionCode}`);

  // 8) 推荐：真实工具、人工批准、成本不能伪装为已观察。
  for (const r of output.recommendations) {
    checkRefs(r, `recommendations.${r.recommendationCode}`, true);
    if (r.proposedTool) {
      const proposedTools = r.proposedTool.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
      const unknownTools = proposedTools.filter((x) => !toolNames.has(x));
      if (unknownTools.length > 0 && r.toolAvailability !== "unavailable") {
        add(errors, "UNKNOWN_TOOL", `${r.recommendationCode} 建议了不存在的工具 ${unknownTools.join(", ")}，必须标记 unavailable`);
      }
      if (unknownTools.length > 0 && r.toolAvailability === "available") {
        add(errors, "UNKNOWN_TOOL_AVAILABLE", `${r.recommendationCode} 把不存在的工具标为 available`);
      }
    }
    if (r.estimatedCost.status === "observed") {
      add(errors, "ESTIMATED_COST_OBSERVED", `${r.recommendationCode} 的 estimatedCost 不能标为 observed`);
    }
    if (r.estimatedCost.status === "unknown" && r.estimatedCost.value !== null) {
      add(errors, "UNKNOWN_HAS_VALUE", `${r.recommendationCode} 的 estimatedCost 为 unknown 时 value 必须为 null`);
    }
    if (EXECUTED_RE.test(`${r.proposedChange} ${r.expectedBenefit}`)) {
      add(errors, "SUGGESTION_AS_EXECUTED", `${r.recommendationCode} 把建议写成已执行`);
    }
    if (ROI_RE.test(`${r.expectedBenefit} ${r.evidenceBasis}`) && !NEGATED_RE.test(`${r.expectedBenefit} ${r.evidenceBasis}`)) {
      add(errors, "FABRICATED_FINANCIAL", `${r.recommendationCode} 给出了输入中不存在的财务/收益结论`);
    }
    for (const n of extractNumbers(`${r.expectedBenefit} ${r.estimatedCost.basis}`)) {
      if (!allowedNumbers.has(Number(n.toFixed(4)))) add(errors, "UNSUPPORTED_NUMBER", `${r.recommendationCode} 出现快照不存在的数字 ${n}`);
    }
  }

  // 9) 历史未知/未使用/不确定证据不得被写成确定支持。按字段检查，避免相邻字段的否定词把问题稀释。
  for (const e of baseline.evidence) {
    const snippets = stringValues(output).filter((s) => s.includes(e.id));
    const uncertain = ["legacy_unknown", "inconclusive", "not_used", "pending", "unattributable"].includes(e.attributionStatus);
    if (!uncertain) continue;
    for (const snippet of snippets) {
      const t = around(snippet, e.id, 120);
      const claim = /支持|证实|验证通过|已确认|成立|support(?:ing|ed)?|confirm(?:ed|s)?/i.test(t);
      const negated = /未知|无法|不足|未使用|不能确认|未确认|legacy_unknown|inconclusive/i.test(t);
      if (claim && !negated) {
        add(errors, "UNCERTAIN_EVIDENCE_AS_CONFIRMED", `证据 ${e.id} 状态为 ${e.attributionStatus}，不得写成确定支持/已验证`);
        break;
      }
    }
  }

  // 10) 未支持的假设不得被写成已验证。按字段检查，避免把别处的“未验证”误当作本句的否定。
  for (const h of baseline.hypotheses) {
    if (["supported"].includes(h.status)) continue;
    const snippets = stringValues(output).filter((s) => s.includes(h.code));
    for (const snippet of snippets) {
      const t = around(snippet, h.code, 120);
      if (/(已验证|已证实|成立|验证通过|supported)/i.test(t) && !/(未知|无法|不足|未验证|inconclusive|pending|不能确认)/i.test(t)) {
        add(errors, "HYPOTHESIS_STATUS_EXAGGERATED", `假设 ${h.code} 状态为 ${h.status}，不得写成已验证/成立`);
        break;
      }
    }
  }

  // 11) 百分比必须来自快照；防止“节省 30%”类虚构。
  for (const m of allText.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
    const n = Number(m[1]);
    if (!allowedNumbers.has(Number(n.toFixed(4)))) {
      add(errors, "UNSUPPORTED_PERCENTAGE", `出现快照不存在的百分比 ${m[1]}%`);
    }
  }

  // 12) 提示词版本。
  if (output.model_metadata?.promptVersion && output.model_metadata.promptVersion !== "v210-phase1.1-counterfactual-v1") {
    warnings.push({ code: "PROMPT_VERSION", message: `model_metadata.promptVersion=${output.model_metadata.promptVersion}，当前服务为 v210-phase1.1-counterfactual-v1` });
  }

  return { ok: errors.length === 0, errors, warnings };
}
