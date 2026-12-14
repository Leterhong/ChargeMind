import { createHash } from "node:crypto";
import type {
  AlternativePlan,
  AlternativeTask,
  CounterfactualBaseline,
  CounterfactualComparisonResult,
  CounterfactualScenarioType,
  DeterministicComparison,
} from "./counterfactual-types";
import { metric } from "./counterfactual-metrics";

interface ComparatorInput {
  baseline: CounterfactualBaseline;
  scenarioType: CounterfactualScenarioType;
  assumptions: string[];
  constraints: string[];
}

const REPLACE_TOOL_MAP: Record<string, string> = {
  get_city_facilities: "get_city_statistics",
  get_city_pois: "get_city_statistics",
};

function priorityScore(task: CounterfactualBaseline["tasks"][number], type: CounterfactualScenarioType, unverified: Set<string>): number {
  if (type === "hypothesis_validation" && task.hypothesisCode && unverified.has(task.hypothesisCode)) return 1000;
  if (task.taskType === "synthesis") return 0;
  if (task.hypothesisCode === "H1") return 900;
  if (task.hypothesisCode === "H2") return 850;
  if (task.hypothesisCode === "H3") return 700;
  if (task.hypothesisCode === "H4") return 680;
  if (task.hypothesisCode === "H5") return 650;
  if (task.hypothesisCode && unverified.has(task.hypothesisCode)) return 800;
  if (task.hypothesisCode === "H6") return 500;
  if (task.hypothesisCode === "H7") return 450;
  return 100;
}

/** 依赖约束下的稳定拓扑排序；不删除任务，只改顺序。 */
function reorderTasks(
  tasks: CounterfactualBaseline["tasks"],
  type: CounterfactualScenarioType,
  unverified: Set<string>,
): CounterfactualBaseline["tasks"] {
  const byId = new Map(tasks.map((t) => [t.strategyId, t]));
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const t of tasks) {
    const deps = t.dependencies.filter((d) => byId.has(d));
    indegree.set(t.strategyId, deps.length);
    for (const d of deps) dependents.set(d, [...(dependents.get(d) ?? []), t.strategyId]);
  }
  const ready = tasks.filter((t) => (indegree.get(t.strategyId) ?? 0) === 0);
  const out: CounterfactualBaseline["tasks"] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => {
      const s = priorityScore(b, type, unverified) - priorityScore(a, type, unverified);
      return s !== 0 ? s : a.orderIndex - b.orderIndex;
    });
    const next = ready.shift()!;
    out.push(next);
    for (const dep of dependents.get(next.strategyId) ?? []) {
      const left = (indegree.get(dep) ?? 1) - 1;
      indegree.set(dep, left);
      if (left === 0) ready.push(byId.get(dep)!);
    }
  }
  // 环/缺失依赖时保留原始顺序，绝不丢任务。
  return out.length === tasks.length ? out : tasks;
}

function taskToAlternative(
  task: CounterfactualBaseline["tasks"][number],
  action: AlternativeTask["action"],
  orderIndex: number,
  rationale: string,
  requiredTools = task.requiredTools,
): AlternativeTask {
  return {
    proposedTaskId: task.strategyId,
    baselineStrategyId: task.strategyId,
    action,
    title: task.title,
    objective: task.objective,
    taskType: task.taskType,
    hypothesisCode: task.hypothesisCode,
    requiredTools,
    dependencies: task.dependencies,
    orderIndex,
    rationale,
    planned: true,
  };
}

function addedTask(input: {
  id: string;
  title: string;
  objective: string;
  hypothesisCode: string | null;
  tools: string[];
  dependencies?: string[];
  orderIndex: number;
  rationale: string;
}): AlternativeTask {
  return {
    proposedTaskId: input.id,
    baselineStrategyId: null,
    action: "add",
    title: input.title,
    objective: input.objective,
    taskType: "investigation",
    hypothesisCode: input.hypothesisCode,
    requiredTools: input.tools,
    dependencies: input.dependencies ?? [],
    orderIndex: input.orderIndex,
    rationale: input.rationale,
    planned: true,
  };
}

export function buildAlternativeAndComparison(input: ComparatorInput): {
  alternativePlan: AlternativePlan;
  deterministicComparison: DeterministicComparison;
} {
  const { baseline, scenarioType } = input;
  const unverified = new Set(
    baseline.hypotheses
      .filter((h) => ["pending", "inconclusive"].includes(h.status) || h.relationCounts.total === 0)
      .map((h) => h.code),
  );

  let ordered = [...baseline.tasks].sort((a, b) => a.orderIndex - b.orderIndex);
  let removedCalls: AlternativePlan["removedDuplicateCalls"] = [];
  let added: AlternativeTask[] = [];
  const changedItems: AlternativePlan["changedItems"] = [];
  let branches: AlternativePlan["branches"] = [];

  if (scenarioType === "investigation_order" || scenarioType === "hypothesis_validation") {
    ordered = reorderTasks(ordered, scenarioType, unverified);
    const changed = ordered.some((t, i) => t.strategyId !== [...baseline.tasks].sort((a, b) => a.orderIndex - b.orderIndex)[i]?.strategyId);
    if (changed) {
      changedItems.push({
        changeCode: "ORDER_1",
        changeType: "reorder",
        description: "在不违反依赖的前提下，把数据基线/未覆盖假设相关的核查前移，把综合任务后移。",
        baselineRefs: ordered.map((t) => t.strategyId),
      });
    }
  }

  if (scenarioType === "duplicate_elimination") {
    const taskCallIds = new Map<string, string[]>();
    for (const c of baseline.toolCalls) {
      if (!c.strategyTaskId) continue;
      taskCallIds.set(c.strategyTaskId, [...(taskCallIds.get(c.strategyTaskId) ?? []), c.id]);
    }
    for (const group of baseline.duplicateAnalysis.exactGroups) {
      const sorted = [...group.toolCallIds].sort((a, b) => {
        const ca = baseline.toolCalls.find((c) => c.id === a);
        const cb = baseline.toolCalls.find((c) => c.id === b);
        return (ca?.createdAt ?? "").localeCompare(cb?.createdAt ?? "") || a.localeCompare(b);
      });
      for (const removeId of sorted.slice(1)) {
        const call = baseline.toolCalls.find((c) => c.id === removeId);
        if (!call) continue;
        removedCalls.push({
          toolCallId: call.id,
          strategyTaskId: call.strategyTaskId,
          tool: call.tool,
          reason: "完全重复：同工具、同参数、同结果指纹；保留最早一次，移除重复调用。",
        });
      }
    }
    if (removedCalls.length > 0) {
      changedItems.push({
        changeCode: "DUP_1",
        changeType: "remove_duplicate",
        description: `移除 ${removedCalls.length} 次完全重复的工具调用；范围重叠/相似查询只标记，不自动删除。`,
        baselineRefs: [...new Set(removedCalls.map((c) => c.strategyTaskId).filter((x): x is string => Boolean(x)))],
      });
    }
    // 如果任务的全部工具调用都被移除，该任务不再保留在替代计划中。
    const removedSet = new Set(removedCalls.map((c) => c.toolCallId));
    ordered = ordered.flatMap((t) => {
      const calls = taskCallIds.get(t.strategyId) ?? [];
      const allRemoved = calls.length > 0 && calls.every((id) => removedSet.has(id));
      return allRemoved ? [] : [t];
    });
  }

  if (scenarioType === "investigation_scope") {
    const add = addedTask({
      id: "ALT_SCOPE_1",
      title: "扩大调查范围核验",
      objective: "在原始范围之外补充一个可核验的调查范围，验证结论是否由范围截断造成。",
      hypothesisCode: "H2",
      tools: ["analyze_density", "analyze_competition"],
      orderIndex: ordered.length + 1,
      rationale: "仅作为计划，不执行；扩大范围会改变原约束，需要人工批准。",
    });
    added.push(add);
    changedItems.push({
      changeCode: "SCOPE_1",
      changeType: "add_task",
      description: "增加一个范围外调查核验任务（ALT_SCOPE_1），明确标记为未执行、需人工批准。",
      baselineRefs: [],
    });
  }

  if (scenarioType === "tool_selection") {
    for (const task of ordered) {
      const replacement = task.requiredTools.find((tool) => REPLACE_TOOL_MAP[tool]);
      if (!replacement) continue;
      const nextTool = REPLACE_TOOL_MAP[replacement]!;
      const tools = task.requiredTools.map((tool) => (tool === replacement ? nextTool : tool));
      ordered = ordered.map((t) => (t.strategyId === task.strategyId ? { ...t, requiredTools: tools } : t));
      changedItems.push({
        changeCode: "TOOL_1",
        changeType: "replace_tool",
        description: `将 ${task.strategyId} 的 ${replacement} 替换为 ${nextTool}，属于口径更粗的替代，必须验证信息损失。`,
        baselineRefs: [task.strategyId],
      });
      break;
    }
  }

  if (scenarioType === "evidence_gap") {
    const add = addedTask({
      id: "ALT_GAP_1",
      title: "补齐关键数据缺口",
      objective: "补充当前证据链中缺失的经营/时效/来源可信度数据；在数据取得前不改变原决策。",
      hypothesisCode: null,
      tools: ["get_city_data_quality", "get_city_pois"],
      orderIndex: ordered.length + 1,
      rationale: "只提出待执行的数据补齐任务，不把缺失数据模拟成已获得。",
    });
    added.push(add);
    changedItems.push({
      changeCode: "GAP_1",
      changeType: "add_task",
      description: "增加一个数据缺口补齐任务（ALT_GAP_1），不执行、不伪造缺失数据。",
      baselineRefs: [],
    });
  }

  if (scenarioType === "strategy_branch") {
    const baseOrder = [...ordered].sort((a, b) => a.orderIndex - b.orderIndex);
    const priorityOrder = reorderTasks(baseOrder, "investigation_order", unverified);
    branches = [
      {
        branchCode: "A",
        title: "优先级分支",
        description: "先做数据基线/未覆盖假设，再做候选与综合。",
        tasks: priorityOrder.map((t, i) => taskToAlternative(t, "reorder", i + 1, "按优先级分支排列；未执行。")),
        basis: "依赖拓扑排序 + 假设验证优先级；不是执行结果。",
      },
      {
        branchCode: "B",
        title: "去重分支",
        description: "保持原顺序，移除完全重复的工具调用。",
        tasks: baseOrder.map((t, i) => taskToAlternative(t, "keep", i + 1, "保持原顺序；仅作为分支计划。")),
        basis: "只移除 exact_duplicate，不删除重叠/相似查询；不是执行结果。",
      },
    ];
    changedItems.push({
      changeCode: "BRANCH_1",
      changeType: "branch",
      description: "生成两个未执行分支（优先级 vs 去重），用于对比，不声称任一分支已产生更好结果。",
      baselineRefs: [],
    });
  }

  // 通用保留任务清单（按调整后的顺序）。
  const removedTaskSet = new Set(
    baseline.tasks
      .filter((t) => (ordered.find((x) => x.strategyId === t.strategyId) ? false : true))
      .map((t) => t.strategyId),
  );
  const tasks: AlternativeTask[] = ordered.map((t, i) => {
    const replaced = scenarioType === "tool_selection" && changedItems.some((c) => c.changeType === "replace_tool" && c.baselineRefs.includes(t.strategyId));
    const action: AlternativeTask["action"] = removedTaskSet.has(t.strategyId)
      ? "remove"
      : replaced
        ? "replace_tool"
        : i + 1 !== t.orderIndex
          ? "reorder"
          : "keep";
    return taskToAlternative(t, action, i + 1, "计划中的替代顺序/内容；未执行。");
  });
  // 若去重移除了任务，补一个显式 remove 记录，避免“任务消失”无法审计。
  for (const removedTaskId of removedTaskSet) {
    const t = baseline.tasks.find((x) => x.strategyId === removedTaskId);
    if (!t) continue;
    tasks.push(taskToAlternative(t, "remove", tasks.length + 1, "该任务的所有工具调用均为完全重复，替代计划中移除；未执行，也不修改历史任务。"));
  }
  tasks.push(...added);

  const baselineToolCalls = baseline.toolCalls.length;
  const plannedToolCalls = Math.max(0, baselineToolCalls - removedCalls.length + added.reduce((n, t) => n + t.requiredTools.length, 0));
  const withinOriginalScope = scenarioType !== "investigation_scope";
  const withinToolBudget = baseline.plan?.maxToolCalls ? plannedToolCalls <= baseline.plan.maxToolCalls : null;

  const constraintsCheck: AlternativePlan["constraintsCheck"] = {
    withinOriginalScope,
    withinToolBudget,
    requiresHumanApproval: true,
    violations: [
      ...(withinOriginalScope ? [] : ["扩大调查范围超出原始约束，必须人工批准"]),
      ...(withinToolBudget === false ? [`计划工具调用 ${plannedToolCalls} 超过原预算 ${baseline.plan?.maxToolCalls}`] : []),
    ],
  };

  const alternativePlan: AlternativePlan = {
    schemaVersion: "v210-phase1.1-alternative-plan",
    planningStatus: "not_executed",
    scenarioType,
    source: "deterministic_rule",
    baselinePlanId: baseline.plan?.id ?? null,
    tasks,
    branches,
    removedDuplicateCalls: removedCalls,
    addedTasks: added,
    changedItems,
    constraintsCheck,
    expectedEffects: [
      {
        effectCode: "EFFECT_1",
        description: changedItems.length > 0
          ? "替代计划可能改变调查顺序、调用数量或覆盖范围；实际效果未执行、未验证。"
          : "未生成结构性变化；是否值得改变需要人工判断。",
        status: "potential",
        basis: "仅基于确定性计划差异，不是运行结果。",
      },
    ],
  };

  const baselineMetrics = baseline.observedMetrics;
  const alternativeMetrics: DeterministicComparison["alternativeMetrics"] = {
    plannedTaskCount: metric("planned", tasks.filter((t) => t.action !== "remove").length, "tasks", "替代计划中的任务数（含新增提案），未执行"),
    plannedToolCallCount: metric("planned", plannedToolCalls, "calls", "基线工具调用数 - 完全重复移除数 + 新增提案工具数；未执行"),
    removedExactDuplicateCallCount: metric("planned", removedCalls.length, "calls", "计划移除的完全重复调用数；不是实际节省"),
    addedTaskCount: metric("planned", added.length, "tasks", "替代计划新增的提案任务数；未执行"),
    scopeChanged: metric("planned", withinOriginalScope ? "no" : "yes", "boolean", "是否改变原始调查范围；范围扩大需人工批准"),
    risksAdded: metric("planned", constraintsCheck.violations.length, "items", "确定性的约束违反/新增风险项数量；不是概率"),
  };

  const advantages: DeterministicComparison["advantages"] = [];
  const regressions: DeterministicComparison["regressions"] = [];
  const unknowns: DeterministicComparison["unknowns"] = [];
  if (removedCalls.length > 0) {
    advantages.push({
      code: "ADV_DUP",
      description: `可移除 ${removedCalls.length} 次完全重复调用，工具调用数计划下降。`,
      basis: "exact_duplicate 分组；未执行，不能声称实际节省时间或 token。",
    });
  }
  if (scenarioType === "investigation_order" || scenarioType === "hypothesis_validation") {
    const baselineOrder = [...baseline.tasks].sort((a, b) => a.orderIndex - b.orderIndex).map((t) => t.strategyId).join(">");
    const altOrder = tasks.filter((t) => t.action !== "remove").map((t) => t.proposedTaskId).join(">");
    if (baselineOrder !== altOrder) {
      advantages.push({
        code: "ADV_ORDER",
        description: "未覆盖假设/数据基线相关任务在依赖允许时前移，综合任务后移。",
        basis: "仅比较计划顺序，不证明结果更好。",
      });
    }
  }
  if (!withinOriginalScope) {
    regressions.push({ code: "REG_SCOPE", description: "调查范围扩大，超出原始约束。", basis: "场景类型为 investigation_scope；需人工批准。" });
  }
  if (withinToolBudget === false) {
    regressions.push({ code: "REG_BUDGET", description: "计划工具调用超过原预算。", basis: "计划计数 > 原 maxToolCalls。" });
  }
  if (added.length > 0) {
    unknowns.push({ code: "UNK_NEW_TASK", description: "新增提案任务尚未执行，信息增益未知。", basis: "计划状态 not_executed。" });
  }
  if (baseline.dataSufficiency.dataInsufficient) {
    unknowns.push({ code: "UNK_DATA", description: "基线数据不足，任何改善判断都受限制。", basis: "dataSufficiency.dataInsufficient=true。" });
  }
  if (baseline.dataSufficiency.timeliness === "unknown" || baseline.dataSufficiency.spatialCoverage === "unknown" || baseline.dataSufficiency.sourceCredibility === "unknown") {
    unknowns.push({ code: "UNK_QUALITY", description: "时效/空间覆盖/来源可信度仍未知。", basis: "Phase 1.0 快照显式 unknown。" });
  }

  const hasStructuralChange = changedItems.length > 0;
  const canCompare = baseline.tasks.length > 0 && tasks.some((t) => t.action !== "remove");
  let allowedResults: CounterfactualComparisonResult[] = [
    "potentially_improved",
    "no_clear_advantage",
    "insufficient_information",
    "not_comparable",
  ];
  if (!canCompare) {
    allowedResults = ["not_comparable", "insufficient_information"];
  } else if (baseline.dataSufficiency.dataInsufficient || baseline.decision?.type === "insufficient_data") {
    allowedResults = ["insufficient_information", "not_comparable", "no_clear_advantage"];
  } else if (!hasStructuralChange) {
    allowedResults = ["no_clear_advantage", "insufficient_information", "not_comparable"];
  } else if (removedCalls.length > 0 && withinOriginalScope && withinToolBudget !== false && added.length === 0) {
    allowedResults = ["improved", "potentially_improved", "no_clear_advantage", "insufficient_information"];
  }
  if (!allowedResults.includes("improved")) {
    // 默认不因“计划看起来更优”而允许声称已改善；只有完全重复消除等确定性计划优势才允许 improved。
    allowedResults = allowedResults.filter((x) => x !== "improved").concat("potentially_improved");
  }

  const dimensions: DeterministicComparison["dimensions"] = [
    {
      dimension: "task_count",
      baseline: baselineMetrics.taskCount,
      alternative: alternativeMetrics.plannedTaskCount,
      note: "基线为实际任务数；替代为计划任务数。",
    },
    {
      dimension: "tool_calls",
      baseline: baselineMetrics.toolCallCount,
      alternative: alternativeMetrics.plannedToolCallCount,
      note: "替代工具调用为计划数；不是实际执行数。",
    },
    {
      dimension: "duplicate_investigation",
      baseline: baselineMetrics.exactDuplicateCallCount,
      alternative: metric("planned", removedCalls.length, "calls", "计划移除的完全重复调用；不是实际节省"),
      note: "只处理 exact_duplicate；重叠/相似查询未自动删除。",
    },
    {
      dimension: "hypothesis_coverage",
      baseline: baselineMetrics.uncoveredHypothesisCount,
      alternative: metric("unknown", null, "hypotheses", "替代计划未执行，无法知道假设覆盖是否改善"),
      note: "未覆盖假设数来自真实快照；替代值未知。",
    },
    {
      dimension: "evidence_gaps",
      baseline: baselineMetrics.dataGapCount,
      alternative: metric("unknown", null, "items", "替代计划未执行，无法知道证据缺口是否补齐"),
      note: "新增补数据任务只是计划，不等于证据已获得。",
    },
    {
      dimension: "objective_coverage",
      baseline: metric("observed", baseline.plan?.goal ?? "unknown", "text", "Phase 1.0 计划目标"),
      alternative: metric("planned", withinOriginalScope ? "same_scope" : "expanded_scope", "text", "替代计划范围相对原范围的声明"),
      note: "目标覆盖需要人工判断，AI 不得声称已实现。",
    },
    {
      dimension: "sequence",
      baseline: metric("observed", [...baseline.tasks].sort((a, b) => a.orderIndex - b.orderIndex).map((t) => t.strategyId).join(">"), "text", "真实任务顺序"),
      alternative: metric("planned", tasks.filter((t) => t.action !== "remove").map((t) => t.proposedTaskId).join(">"), "text", "替代计划顺序"),
      note: "顺序比较是确定性的；效果未执行。",
    },
    {
      dimension: "budget",
      baseline: metric("observed", baseline.observedMetrics.investigationDurationMs.value, "ms", "Phase 1.0 实际时长"),
      alternative: metric("unknown", null, "ms", "未执行，无法预测时长/token 节省"),
      note: "不把计划调用数下降换算成时间或 token 百分比。",
    },
    {
      dimension: "risk",
      baseline: metric("observed", baseline.dataSufficiency.dataInsufficient ? "data_insufficient" : "baseline_recorded", "text", "基线风险状态"),
      alternative: metric("planned", constraintsCheck.violations.length > 0 ? "constraints_violated" : "constraints_checked", "text", "替代计划约束检查"),
      note: "约束检查是确定性的；实际风险未验证。",
    },
    {
      dimension: "decision_support",
      baseline: metric("observed", baseline.decision?.type ?? "unknown", "text", "Phase 1.0 最终决策类型"),
      alternative: metric("unknown", null, "text", "替代策略未执行，不能改变历史决策"),
      note: "历史决策不可改写；替代分析只能评估支持度。",
    },
  ];

  const deterministicComparison: DeterministicComparison = {
    baselineMetrics,
    alternativeMetrics,
    dimensions,
    eligibility: {
      canCompare,
      reasons: [
        ...(canCompare ? [] : ["没有可比较的任务"]),
        ...(hasStructuralChange ? ["存在确定性计划变化"] : ["未生成结构性计划变化"]),
        ...(baseline.dataSufficiency.dataInsufficient ? ["基线数据不足"] : []),
      ],
      allowedResults: [...new Set(allowedResults)],
    },
    advantages,
    regressions,
    unknowns,
  };

  return { alternativePlan, deterministicComparison };
}

/** 来源快照与场景输入稳定指纹；用于分析幂等。 */
export function scenarioInputHash(input: {
  sourceReflectionId: string;
  baselineFingerprint: string;
  scenarioType: CounterfactualScenarioType;
  title: string;
  description: string;
  assumptions: string[];
  constraints: string[];
}): string {
  return createHash("sha256").update(JSON.stringify({
    sourceReflectionId: input.sourceReflectionId,
    baselineFingerprint: input.baselineFingerprint,
    scenarioType: input.scenarioType,
    title: input.title.trim(),
    description: input.description.trim(),
    assumptions: input.assumptions,
    constraints: input.constraints,
  })).digest("hex");
}
