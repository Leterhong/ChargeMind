/**
 * ChargeMind 参赛版阶段一：策略 / 空间 / 证据 / 需求规则版本登记。
 *
 * 目的不是引入 Skill 框架，而是把分散在 strategy-engine、strategy-advisor、
 * requirement-ai、model-runner 里的硬约束显式化：
 * - 哪一套规则在生效；
 * - 本次调查实际使用了哪一套；
 * - 审计时能回答“这条结论是按哪版规则得出的”。
 *
 * 规则文本仍然留在原模块（不搬家、不重构 Prompt），这里只登记版本与适用范围。
 */

export const STRATEGY_RULES_VERSION = "chargemind-strategy-rules@1.0.0";
export const SPATIAL_RULES_VERSION = "chargemind-spatial-rules@1.0.0";
export const EVIDENCE_RULES_VERSION = "chargemind-evidence-rules@1.0.0";
export const REQUIREMENT_RULES_VERSION = "chargemind-requirement-rules@1.0.0";

/** 任务类型 → 实际使用的规则集。类型由 executor 的路由决定，不由前端声明。 */
export type TaskRuleProfile = "strategy_investigation" | "legacy_model_tools" | "deterministic_legacy";

export interface TaskRuleVersions {
  profile: TaskRuleProfile;
  strategy: string;
  spatial: string;
  evidence: string;
  requirement: string;
  /** 记录写入时间（服务端），用于审计“本任务实际使用的版本” */
  recordedAt: string;
}

/**
 * 规则版本与生效位置（便于代码审查，不影响运行时）：
 * - strategy：H1-H7 / S1-S10 种子、依赖与预算、insert_task 上限、关键任务不可跳过、
 *   假设无证据必须 inconclusive（strategy-engine.ts / strategy-advisor.ts）。
 * - spatial：GCJ02、半径/格网边界、数据代表性降置信度、机会分非收益、
 *   候选最少间距 1500m、地图 bbox 外扩 5km 与每类 800 点（tools.ts / spatial-engine-service.ts / map context）。
 * - evidence：证据必须属于本任务、伪造证据拒绝、无证据不得下结论、
 *   evidence / hypothesis / decision 变化未知即 unknown（strategy-advisor.ts / decision 服务）。
 * - requirement：城市/预算/数量不得猜测、explicit 与 inferred 分离、服务端校验非法值拒绝（requirement-ai.ts）。
 */
export function rulesForTask(profile: TaskRuleProfile): TaskRuleVersions {
  return {
    profile,
    strategy: STRATEGY_RULES_VERSION,
    spatial: SPATIAL_RULES_VERSION,
    evidence: EVIDENCE_RULES_VERSION,
    requirement: REQUIREMENT_RULES_VERSION,
    recordedAt: new Date().toISOString(),
  };
}

/** 从 StrategyPlan.constraints 读取实际记录的规则版本；历史计划没有记录时返回 null（不猜测）。 */
export function readRuleVersions(constraints: unknown): TaskRuleVersions | null {
  if (!constraints || typeof constraints !== "object") return null;
  const rules = (constraints as { rules?: unknown }).rules;
  if (!rules || typeof rules !== "object") return null;
  const r = rules as Partial<TaskRuleVersions>;
  if (!r.strategy || !r.spatial || !r.evidence || !r.requirement || !r.profile) return null;
  return {
    profile: r.profile as TaskRuleProfile,
    strategy: r.strategy,
    spatial: r.spatial,
    evidence: r.evidence,
    requirement: r.requirement,
    recordedAt: r.recordedAt ?? "",
  };
}
