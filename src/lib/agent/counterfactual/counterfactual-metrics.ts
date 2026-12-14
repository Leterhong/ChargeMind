import { createHash } from "node:crypto";
import { haversineM } from "@/lib/spatial-engine";
import type {
  CounterfactualMetrics,
  DuplicateAnalysis,
  DuplicateClassification,
  DuplicatePair,
  MetricValue,
} from "./counterfactual-types";

export function stableStringify(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => [k, normalize(x)]),
      );
    }
    return v;
  };
  return JSON.stringify(normalize(value));
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hashJson(value: unknown): string {
  return sha256(stableStringify(value));
}

export function normalizeToolArgs(args: unknown): string {
  if (args === null || args === undefined) return "null";
  return stableStringify(args);
}

export function metric(status: MetricValue["status"], value: number | string | null, unit: string, basis: string): MetricValue {
  return { status, value, unit, basis };
}

interface Scope {
  lng: number;
  lat: number;
  radii: number[];
}

function numberValue(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function scopeOf(args: unknown): Scope | null {
  if (!args || typeof args !== "object") return null;
  const a = args as Record<string, unknown>;
  const target = a.target && typeof a.target === "object" ? (a.target as Record<string, unknown>) : null;
  const lng = numberValue(a.lng) ?? (target ? numberValue(target.lng) : null);
  const lat = numberValue(a.lat) ?? (target ? numberValue(target.lat) : null);
  if (lng === null || lat === null) return null;
  const radii: number[] = [];
  if (Array.isArray(a.radii)) {
    for (const r of a.radii) {
      const n = numberValue(r);
      if (n !== null) radii.push(n);
    }
  }
  const radiusM = numberValue(a.radiusM);
  if (radiusM !== null) radii.push(radiusM);
  return { lng, lat, radii: radii.length > 0 ? radii : [1000] };
}

function sameDatasetVersion(a: string[], b: string[]): boolean | null {
  const aa = [...new Set(a.filter(Boolean))].sort();
  const bb = [...new Set(b.filter(Boolean))].sort();
  if (aa.length === 0 || bb.length === 0) return null;
  return aa.join("|") === bb.join("|");
}

export interface DuplicateCandidate {
  id: string;
  tool: string;
  strategyTaskId: string | null;
  args: unknown;
  normalizedArgs: string;
  argsHash: string;
  resultFingerprint: string | null;
  evidenceIds: string[];
  datasetVersions: string[];
}

/** 确定性分类：同工具调用之间的完全重复、范围重叠、相似查询。 */
export function classifyDuplicateCalls(calls: DuplicateCandidate[]): DuplicateAnalysis {
  const pairs: DuplicatePair[] = [];
  const summary: Record<DuplicateClassification, number> = {
    exact_duplicate: 0,
    overlapping_scope: 0,
    similar_query: 0,
    not_duplicate: 0,
    unknown: 0,
  };

  for (let i = 0; i < calls.length; i += 1) {
    for (let j = i + 1; j < calls.length; j += 1) {
      const left = calls[i]!;
      const right = calls[j]!;
      if (left.tool !== right.tool) continue;

      let classification: DuplicateClassification;
      let reason: string;
      const leftScope = scopeOf(left.args);
      const rightScope = scopeOf(right.args);
      const sameVersion = sameDatasetVersion(left.datasetVersions, right.datasetVersions);

      if (left.argsHash === right.argsHash) {
        if (left.resultFingerprint && right.resultFingerprint && left.resultFingerprint === right.resultFingerprint && sameVersion !== false) {
          classification = "exact_duplicate";
          reason = "同工具、同参数、同结果指纹" + (sameVersion === true ? "、同数据集版本" : "");
        } else if (sameVersion === false) {
          classification = "similar_query";
          reason = "同工具、同参数，但数据集版本不同，不能当作完全重复";
        } else if (!left.resultFingerprint || !right.resultFingerprint) {
          classification = "unknown";
          reason = "同工具、同参数，但缺少足够结果指纹，不能确认完全重复";
        } else {
          classification = "similar_query";
          reason = "同工具、同参数，但结果指纹不同，可能是数据变化或执行差异";
        }
      } else if (leftScope && rightScope) {
        const distance = haversineM(
          { lng: leftScope.lng, lat: leftScope.lat },
          { lng: rightScope.lng, lat: rightScope.lat },
        );
        const maxRadius = Math.max(...leftScope.radii, ...rightScope.radii);
        if (distance <= maxRadius) {
          classification = "overlapping_scope";
          reason = `同工具、分析范围重叠（中心距离 ${Math.round(distance)}m，最大半径 ${maxRadius}m）`;
        } else {
          classification = "similar_query";
          reason = "同工具、参数不同，分析范围不重叠，但查询语义相近";
        }
      } else if (sameVersion === false) {
        classification = "similar_query";
        reason = "同工具、参数不同、数据集版本不同，属于相似查询而非完全重复";
      } else if (leftScope || rightScope) {
        classification = "unknown";
        reason = "同工具，仅一侧含可比较的空间范围，无法确认是否重复";
      } else {
        classification = "similar_query";
        reason = "同工具、参数不同，缺少空间范围字段，按相似查询处理";
      }

      summary[classification] += 1;
      pairs.push({
        leftToolCallId: left.id,
        rightToolCallId: right.id,
        tool: left.tool,
        classification,
        reason,
        leftTaskId: left.strategyTaskId,
        rightTaskId: right.strategyTaskId,
        evidenceIds: [...new Set([...left.evidenceIds, ...right.evidenceIds])],
        datasetVersions: [...new Set([...left.datasetVersions, ...right.datasetVersions])],
      });
    }
  }

  const groupMap = new Map<string, DuplicateAnalysis["exactGroups"][number]>();
  for (const pair of pairs.filter((p) => p.classification === "exact_duplicate")) {
    const left = calls.find((c) => c.id === pair.leftToolCallId)!;
    const right = calls.find((c) => c.id === pair.rightToolCallId)!;
    const key = `${left.tool}:${left.argsHash}:${left.resultFingerprint ?? ""}`;
    const group = groupMap.get(key) ?? {
      tool: left.tool,
      argsHash: left.argsHash,
      toolCallIds: [],
      strategyTaskIds: [],
      evidenceIds: [],
      datasetVersions: [],
    };
    group.toolCallIds = [...new Set([...group.toolCallIds, left.id, right.id])];
    group.strategyTaskIds = [...new Set([...group.strategyTaskIds, ...(left.strategyTaskId ? [left.strategyTaskId] : []), ...(right.strategyTaskId ? [right.strategyTaskId] : [])])];
    group.evidenceIds = [...new Set([...group.evidenceIds, ...pair.evidenceIds])];
    group.datasetVersions = [...new Set([...group.datasetVersions, ...pair.datasetVersions])];
    groupMap.set(key, group);
  }

  return { pairs, exactGroups: [...groupMap.values()], summary };
}

export function removableExactDuplicateCalls(analysis: DuplicateAnalysis): number {
  return analysis.exactGroups.reduce((sum, g) => sum + Math.max(0, g.toolCallIds.length - 1), 0);
}

export function buildObservedMetrics(input: {
  tasks: Array<{ status: string }>;
  toolCalls: Array<{ status: string }>;
  hypotheses: Array<{ status: string; relationCounts: { total: number }; decisionInvolvement: { usedInDecision: boolean } }>;
  evidence: Array<{ attributionStatus: string }>;
  plan: { modelInputTokens: number; modelOutputTokens: number; startedAt: string | null; finishedAt: string | null } | null;
  task: { startedAt: string | null; finishedAt: string | null };
  duplicateAnalysis: DuplicateAnalysis;
}): CounterfactualMetrics {
  const byTask = (s: string) => input.tasks.filter((t) => t.status === s).length;
  const byTool = (s: string) => input.toolCalls.filter((t) => t.status === s).length;
  const durationFromPlan = input.plan?.startedAt && input.plan.finishedAt
    ? Math.max(0, new Date(input.plan.finishedAt).getTime() - new Date(input.plan.startedAt).getTime())
    : null;
  const durationFromTask = input.task.startedAt && input.task.finishedAt
    ? Math.max(0, new Date(input.task.finishedAt).getTime() - new Date(input.task.startedAt).getTime())
    : null;
  const duration = durationFromPlan ?? durationFromTask;
  const uncovered = input.hypotheses.filter(
    (h) => ["pending", "inconclusive"].includes(h.status) || h.relationCounts.total === 0,
  ).length;
  const unresolved = input.evidence.filter((e) => e.attributionStatus !== "attributed").length;

  return {
    taskCount: metric("observed", input.tasks.length, "tasks", "事实快照中的 StrategyTask 数量"),
    completedTaskCount: metric("observed", byTask("completed"), "tasks", "StrategyTask.status=completed"),
    failedTaskCount: metric("observed", byTask("failed"), "tasks", "StrategyTask.status=failed"),
    toolCallCount: metric("observed", input.toolCalls.length, "calls", "事实快照中的 AgentToolCall 数量"),
    successfulToolCallCount: metric("observed", byTool("ok"), "calls", "AgentToolCall.status=ok"),
    failedToolCallCount: metric("observed", byTool("error") + byTool("failed"), "calls", "AgentToolCall.status=error/failed"),
    strategyInputTokens: input.plan && input.plan.modelInputTokens > 0
      ? metric("observed", input.plan.modelInputTokens, "tokens", "StrategyPlan 已记录的模型输入 token；不是全任务所有模型调用的总和")
      : metric("unknown", null, "tokens", "StrategyPlan 未记录可用的模型输入 token"),
    strategyOutputTokens: input.plan && input.plan.modelOutputTokens > 0
      ? metric("observed", input.plan.modelOutputTokens, "tokens", "StrategyPlan 已记录的模型输出 token；不是全任务所有模型调用的总和")
      : metric("unknown", null, "tokens", "StrategyPlan 未记录可用的模型输出 token"),
    investigationDurationMs: duration === null
      ? metric("unknown", null, "ms", "缺少完整的开始/结束时间")
      : metric("observed", duration, "ms", "StrategyPlan 开始到结束的墙钟时长"),
    uncoveredHypothesisCount: metric("observed", uncovered, "hypotheses", "pending/inconclusive 或没有任何证据关系的假设数量"),
    unresolvedEvidenceCount: metric("observed", unresolved, "evidence", "attributionStatus 不是 attributed 的证据数量"),
    dataGapCount: metric("observed", unresolved + uncovered, "items", "未解决证据数 + 未覆盖假设数（不把未知映射成具体数值）"),
    exactDuplicateCallCount: metric("observed", removableExactDuplicateCalls(input.duplicateAnalysis), "calls", "可移除的完全重复调用数（每组保留一次）"),
    overlappingScopePairCount: metric("observed", input.duplicateAnalysis.summary.overlapping_scope, "pairs", "范围重叠的同工具调用对数量"),
    similarQueryPairCount: metric("observed", input.duplicateAnalysis.summary.similar_query, "pairs", "相似但非完全重复的同工具调用对数量"),
  };
}
