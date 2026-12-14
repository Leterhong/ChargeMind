import type { CounterfactualAnalysisContext } from "./counterfactual-types";

/**
 * 模型偶尔使用同义字段（fact/description/note/refs）。
 * 这里只做“字段别名归一化”，不补造事实：所有 ID 仍由校验器检查，未知字段原样丢弃。
 */
export function normalizeCounterfactualRaw(value: unknown, context: CounterfactualAnalysisContext): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const obj = value as Record<string, unknown>;
  const baseline = context.baseline;
  const taskIds = new Set<string>([baseline.taskId, ...baseline.tasks.map((t) => t.strategyId)]);
  const evidenceIds = new Set(baseline.evidence.map((e) => e.id));
  const hypothesisCodes = new Set(baseline.hypotheses.map((h) => h.code));
  const findingCodes = new Set(context.sourceReflection.findings.map((f) => f.code));
  const revisionIds = new Set([
    ...(baseline.decision?.revisionIds ?? []),
    ...(baseline.decision?.selectedRevisionId ? [baseline.decision.selectedRevisionId] : []),
  ]);
  const taskById = new Map(baseline.tasks.map((t) => [t.strategyId, t]));

  const classifyRefs = (value: unknown) => {
    const refs = Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
    return {
      relatedTaskIds: refs.filter((x) => taskIds.has(x)),
      relatedEvidenceIds: refs.filter((x) => evidenceIds.has(x)),
      relatedHypothesisCodes: refs.filter((x) => hypothesisCodes.has(x)),
      relatedFindingCodes: refs.filter((x) => findingCodes.has(x)),
      relatedDecisionRevisionIds: refs.filter((x) => revisionIds.has(x)),
    };
  };
  const refsOf = (item: Record<string, unknown>) => {
    const canonical = {
      relatedTaskIds: item.relatedTaskIds,
      relatedEvidenceIds: item.relatedEvidenceIds,
      relatedHypothesisCodes: item.relatedHypothesisCodes,
      relatedFindingCodes: item.relatedFindingCodes,
      relatedDecisionRevisionIds: item.relatedDecisionRevisionIds,
    };
    if (Object.values(canonical).some(Array.isArray)) return canonical;
    return classifyRefs(item.refs ?? item.relatedIds ?? item.relatedEvidence ?? []);
  };

  const out: Record<string, unknown> = { ...obj };

  if (Array.isArray(obj.observed_facts)) {
    out.observed_facts = obj.observed_facts.map((raw, i) => {
      const f = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      return {
        factCode: f.factCode ?? f.code ?? `FACT_${i + 1}`,
        statement: f.statement ?? f.fact ?? f.description ?? "模型未提供事实文本",
        ...(f.observed ? { observed: f.observed } : {}),
        ...refsOf(f),
      };
    });
  }

  if (Array.isArray(obj.counterfactual_assumptions)) {
    out.counterfactual_assumptions = obj.counterfactual_assumptions.map((raw, i) => {
      const a = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      return {
        assumptionCode: a.assumptionCode ?? a.code ?? `ASSUME_${i + 1}`,
        statement: a.statement ?? a.assumption ?? "模型未提供假设文本",
        rationale: a.rationale ?? a.note ?? a.statement ?? a.assumption ?? "未验证假设",
        constraints: Array.isArray(a.constraints) ? a.constraints : [],
        ...refsOf(a),
      };
    });
  }

  if (obj.alternative_plan && typeof obj.alternative_plan === "object" && !Array.isArray(obj.alternative_plan)) {
    const p = obj.alternative_plan as Record<string, unknown>;
    const rawTasks = Array.isArray(p.taskChanges) ? p.taskChanges : [];
    const taskChanges = rawTasks.map((raw, i) => {
      const t = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const baselineId = typeof t.baselineStrategyId === "string" ? t.baselineStrategyId : null;
      const base = baselineId ? taskById.get(baselineId) : null;
      const tools = Array.isArray(t.requiredTools)
        ? t.requiredTools.map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? String((x as Record<string, unknown>).name ?? "") : "")).filter(Boolean)
        : base?.requiredTools ?? [];
      return {
        baselineStrategyId: baselineId,
        proposedTaskId: t.proposedTaskId ?? baselineId ?? (typeof t.proposedTaskId === "string" ? t.proposedTaskId : `ALT_${i + 1}`),
        action: t.action ?? "keep",
        title: t.title ?? base?.title ?? String(t.proposedTaskId ?? baselineId ?? `任务 ${i + 1}`),
        rationale: t.rationale ?? t.description ?? "替代计划未执行",
        requiredTools: tools,
        hypothesisCode: t.hypothesisCode ?? base?.hypothesisCode ?? null,
      };
    });
    out.alternative_plan = {
      planningStatus: p.planningStatus ?? "planned_not_executed",
      planSummary: p.planSummary ?? p.summary ?? "替代计划未执行，仅用于比较。",
      taskChanges,
      expectedEffects: Array.isArray(p.expectedEffects) && p.expectedEffects.length > 0
        ? p.expectedEffects
        : [{
            effectCode: "EFFECT_1",
            description: p.expectedEffect ?? "替代计划可能改变调查路径；效果未执行、未验证。",
            status: "potential",
            basis: "未执行计划。",
          }],
      risks: Array.isArray(p.risks) ? p.risks : [],
    };
  }

  if (obj.comparison && typeof obj.comparison === "object" && !Array.isArray(obj.comparison)) {
    const c = obj.comparison as Record<string, unknown>;
    if (Array.isArray(c.dimensions)) {
      c.dimensions = c.dimensions.map((raw) => {
        const d = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
        return {
          dimension: d.dimension,
          observed: d.observed ?? d.baseline,
          alternative: d.alternative,
          assessment: d.assessment ?? d.note ?? "未提供评估",
          basis: d.basis ?? d.note ?? "未提供依据",
          ...refsOf(d),
        };
      });
    }
  }

  if (obj.decision_check && typeof obj.decision_check === "object" && !Array.isArray(obj.decision_check)) {
    const d = obj.decision_check as Record<string, unknown>;
    d.explanation = d.explanation ?? d.note ?? "替代策略不能改写历史决策。";
  }

  if (Array.isArray(obj.simulated_outcomes)) {
    out.simulated_outcomes = obj.simulated_outcomes.map((raw, i) => {
      const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      return {
        outcomeCode: s.outcomeCode ?? s.code ?? `SIM_${i + 1}`,
        statement: s.statement ?? s.description ?? s.outcome ?? "模型未提供模拟文本",
        outcomeType: s.outcomeType === "qualitative" ? "qualitative_simulation" : (s.outcomeType ?? "qualitative_simulation"),
        basis: s.basis ?? "未执行模拟",
        confidence: s.confidence ?? "low",
        limitation: s.limitation ?? "未执行，不能当作证据",
        observedFactsUsed: Array.isArray(s.observedFactsUsed) ? s.observedFactsUsed : [],
        assumptionsUsed: Array.isArray(s.assumptionsUsed) ? s.assumptionsUsed : [],
        ...refsOf(s),
      };
    });
  }

  if (Array.isArray(obj.recommendations)) {
    out.recommendations = obj.recommendations.map((raw, i) => {
      const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const cost = r.estimatedCost && typeof r.estimatedCost === "object" ? (r.estimatedCost as Record<string, unknown>) : {};
      return {
        recommendationCode: r.recommendationCode ?? r.code ?? `REC_${i + 1}`,
        recommendationId: r.recommendationId ?? r.recommendationCode ?? r.code ?? `REC_${i + 1}`,
        title: r.title ?? r.objective ?? `建议 ${i + 1}`,
        priority: r.priority ?? "medium",
        objective: r.objective ?? "未提供目标",
        currentProblem: r.currentProblem ?? r.evidenceBasis ?? r.basis ?? "未提供当前问题",
        proposedChange: r.proposedChange ?? r.change ?? "未提供建议",
        expectedBenefit: r.expectedBenefit ?? r.benefit ?? "未提供收益判断",
        evidenceBasis: r.evidenceBasis ?? r.basis ?? "未提供依据",
        ...refsOf(r),
        proposedTool: r.proposedTool ?? null,
        toolAvailability: r.toolAvailability ?? (r.proposedTool ? "available" : "unavailable"),
        estimatedCost: {
          status: cost.status ?? "unknown",
          value: cost.value ?? null,
          unit: cost.unit ?? "unknown",
          basis: cost.basis ?? "未提供成本估计",
        },
        estimationStatus: r.estimationStatus ?? cost.status ?? "unknown",
        risks: Array.isArray(r.risks) ? r.risks : [],
        limitation: r.limitation ?? "未执行，不能当作结果",
        requiresHumanApproval: r.requiresHumanApproval ?? true,
      };
    });
  }

  return out;
}
