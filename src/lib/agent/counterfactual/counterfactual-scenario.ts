import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { listToolCatalog } from "@/lib/ai-agent/tools";
import type {
  AlternativePlan,
  CounterfactualAnalysisContext,
  CounterfactualBaseline,
  CounterfactualComparisonResult,
  CounterfactualScenarioType,
} from "./counterfactual-types";
import { buildCounterfactualBaseline } from "./counterfactual-baseline";
import { buildAlternativeAndComparison, scenarioInputHash } from "./counterfactual-comparator";
import { COUNTERFACTUAL_PROMPT_VERSION } from "./counterfactual-system-prompt";

export interface CreateScenarioInput {
  taskId: string;
  cityAdcode: string;
  sourceReflectionId: string;
  scenarioType: CounterfactualScenarioType;
  title?: string;
  description?: string;
  assumptions?: string[];
  constraints?: string[];
}

const DEFAULT_TITLES: Record<CounterfactualScenarioType, string> = {
  investigation_order: "调整调查顺序",
  duplicate_elimination: "删除重复任务",
  hypothesis_validation: "提前验证关键假设",
  investigation_scope: "扩大调查范围",
  tool_selection: "替换工具选择",
  evidence_gap: "补齐证据缺口",
  strategy_branch: "策略分支比较",
};

const DEFAULT_DESCRIPTIONS: Record<CounterfactualScenarioType, string> = {
  investigation_order: "在不改变任务目标、城市和预算的前提下，比较另一种调查顺序。",
  duplicate_elimination: "只移除完全重复的工具调用，保留范围重叠/相似查询并标记待核验。",
  hypothesis_validation: "把未覆盖/未验证的假设前移验证，比较对调查路径的影响。",
  investigation_scope: "在原始范围之外增加一个核验任务，明确需要人工批准。",
  tool_selection: "用现有工具替换原工具，比较信息损失与不确定性。",
  evidence_gap: "针对缺失的经营/时效/可信度数据增加待执行调查，不伪造数据。",
  strategy_branch: "生成两个未执行的调查分支，比较其假设和风险。",
};

const DEFAULT_ASSUMPTIONS: Record<CounterfactualScenarioType, string[]> = {
  investigation_order: ["保持原任务目标、城市、预算和候选数量不变", "只改变可执行任务的顺序，不改变工具"],
  duplicate_elimination: ["完全重复调用可以被移除且不损失新信息", "范围重叠/相似查询不等于完全重复"],
  hypothesis_validation: ["未验证假设可以在现有工具能力内获得更多证据", "提前验证不会改变原目标"],
  investigation_scope: ["扩大范围能获得原范围之外的信息", "扩大范围需要额外预算或人工批准"],
  tool_selection: ["替代工具能提供足够的信息，但口径可能变粗", "工具替换不会引入原工具没有的风险"],
  evidence_gap: ["缺失的数据可以通过后续调查补齐", "在补齐前不能把缺失数据当作已获得"],
  strategy_branch: ["两个分支都未执行，只能比较计划", "分支差异来自任务顺序或去重，而不是运行结果"],
};

function cleanList(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map((v) => v.trim()).filter(Boolean))];
}

function defaults(input: CreateScenarioInput) {
  return {
    title: (input.title?.trim() || DEFAULT_TITLES[input.scenarioType]).slice(0, 200),
    description: (input.description?.trim() || DEFAULT_DESCRIPTIONS[input.scenarioType]).slice(0, 2000),
    assumptions: cleanList(input.assumptions).length > 0 ? cleanList(input.assumptions) : DEFAULT_ASSUMPTIONS[input.scenarioType],
    constraints: cleanList(input.constraints),
  };
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export async function createCounterfactualScenario(input: CreateScenarioInput) {
  const task = await prisma.agentTask.findUnique({
    where: { id: input.taskId },
    select: { id: true, cityAdcode: true, status: true, modelConfigId: true },
  });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.cityAdcode !== input.cityAdcode) throw Errors.forbidden("任务不属于当前城市");

  const source = await prisma.strategyReflection.findUnique({
    where: { id: input.sourceReflectionId },
    include: { findings: { select: { code: true, title: true, kind: true, severity: true, factualBasis: true } } },
  });
  if (!source) throw Errors.notFound("来源 AI 复盘");
  if (source.taskId !== input.taskId || source.cityAdcode !== input.cityAdcode) throw Errors.forbidden("来源复盘不属于当前任务或城市");
  if (source.engine !== "ai" || source.kind !== "ai_reflection" || source.status !== "completed" || source.validationStatus !== "ok") {
    throw Errors.invalid("来源复盘必须是已通过事实校验的 completed AI 复盘");
  }
  if (!source.inputSnapshot || !source.inputFingerprint) throw Errors.invalid("来源复盘缺少事实快照或指纹，不能建立反事实场景");

  const baseline = await buildCounterfactualBaseline({
    id: source.id,
    taskId: source.taskId,
    cityAdcode: source.cityAdcode,
    version: source.version,
    inputFingerprint: source.inputFingerprint,
    inputSnapshot: source.inputSnapshot,
  });
  const d = defaults(input);
  const inputHash = scenarioInputHash({
    sourceReflectionId: source.id,
    baselineFingerprint: baseline.baselineFingerprint,
    scenarioType: input.scenarioType,
    title: d.title,
    description: d.description,
    assumptions: d.assumptions,
    constraints: d.constraints,
  });

  const existing = await prisma.counterfactualScenario.findUnique({
    where: { taskId_inputHash: { taskId: input.taskId, inputHash } },
  });
  if (existing) return { scenario: existing, baseline, created: false as const };

  try {
    const scenario = await prisma.counterfactualScenario.create({
      data: {
        taskId: input.taskId,
        sourceReflectionId: source.id,
        cityAdcode: input.cityAdcode,
        baselineSnapshotId: source.id,
        baselineFingerprint: baseline.baselineFingerprint,
        scenarioType: input.scenarioType,
        title: d.title,
        description: d.description,
        assumptions: d.assumptions,
        constraints: d.constraints,
        status: "ready",
        version: 1,
        inputHash,
      },
    });
    return { scenario, baseline, created: true as const };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const row = await prisma.counterfactualScenario.findUnique({
        where: { taskId_inputHash: { taskId: input.taskId, inputHash } },
      });
      if (row) return { scenario: row, baseline, created: false as const };
    }
    throw e;
  }
}

export async function getCounterfactualScenario(input: { taskId: string; cityAdcode: string; scenarioId: string }) {
  const scenario = await prisma.counterfactualScenario.findUnique({
    where: { id: input.scenarioId },
    include: {
      analyses: { orderBy: { version: "desc" } },
    },
  });
  if (!scenario) throw Errors.notFound("反事实场景");
  if (scenario.taskId !== input.taskId || scenario.cityAdcode !== input.cityAdcode) throw Errors.forbidden("场景不属于当前任务或城市");
  return scenario;
}

export async function listCounterfactualScenarios(input: { taskId: string; cityAdcode: string }) {
  const task = await prisma.agentTask.findUnique({ where: { id: input.taskId }, select: { cityAdcode: true } });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.cityAdcode !== input.cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  return prisma.counterfactualScenario.findMany({
    where: { taskId: input.taskId },
    include: { analyses: { orderBy: { version: "desc" }, take: 3 } },
    orderBy: { createdAt: "desc" },
  });
}

export async function buildCounterfactualContext(scenarioId: string): Promise<{
  context: CounterfactualAnalysisContext;
  baseline: CounterfactualBaseline;
  alternativePlan: AlternativePlan;
}> {
  const scenario = await prisma.counterfactualScenario.findUnique({
    where: { id: scenarioId },
    include: {
      task: { select: { id: true, cityAdcode: true, status: true, modelConfigId: true } },
      sourceReflection: {
        include: { findings: { select: { code: true, title: true, kind: true, severity: true, factualBasis: true } } },
      },
    },
  });
  if (!scenario) throw Errors.notFound("反事实场景");
  if (scenario.task.status === "queued" || scenario.task.status === "running") {
    throw Errors.invalid("任务尚未结束，不能进行反事实分析");
  }
  if (!scenario.sourceReflection.inputSnapshot || !scenario.sourceReflection.inputFingerprint) {
    throw Errors.invalid("来源复盘缺少事实快照，不能进行反事实分析");
  }
  if (scenario.sourceReflection.status !== "completed" || scenario.sourceReflection.validationStatus !== "ok") {
    throw Errors.invalid("来源复盘不是已通过校验的 completed 状态");
  }

  const baseline = await buildCounterfactualBaseline({
    id: scenario.sourceReflection.id,
    taskId: scenario.sourceReflection.taskId,
    cityAdcode: scenario.sourceReflection.cityAdcode,
    version: scenario.sourceReflection.version,
    inputFingerprint: scenario.sourceReflection.inputFingerprint,
    inputSnapshot: scenario.sourceReflection.inputSnapshot,
  });
  if (baseline.baselineFingerprint !== scenario.baselineFingerprint) {
    throw Errors.invalid("反事实场景的基线指纹与来源复盘不一致，已拒绝");
  }

  const assumptions = stringArray(scenario.assumptions);
  const constraints = stringArray(scenario.constraints);
  const { alternativePlan, deterministicComparison } = buildAlternativeAndComparison({
    baseline,
    scenarioType: scenario.scenarioType as CounterfactualScenarioType,
    assumptions,
    constraints,
  });

  const sourceReflection = {
    id: scenario.sourceReflection.id,
    version: scenario.sourceReflection.version,
    taskId: scenario.sourceReflection.taskId ?? scenario.taskId,
    cityAdcode: scenario.sourceReflection.cityAdcode,
    inputFingerprint: scenario.sourceReflection.inputFingerprint,
    modelConfigId: scenario.sourceReflection.modelConfigId,
    modelProvider: scenario.sourceReflection.modelProvider,
    modelName: scenario.sourceReflection.modelName,
    promptVersion: scenario.sourceReflection.promptVersion,
    summary: typeof (scenario.sourceReflection.structuredResult as { summary?: unknown } | null)?.summary === "string"
      ? (scenario.sourceReflection.structuredResult as { summary: string }).summary
      : null,
    findings: scenario.sourceReflection.findings.map((f) => ({
      code: f.code,
      title: f.title ?? f.code,
      kind: f.kind,
      severity: f.severity,
      factualBasis: f.factualBasis,
    })),
  };

  const context: CounterfactualAnalysisContext = {
    schemaVersion: "v210-phase1.1-counterfactual-context",
    taskId: scenario.taskId,
    cityAdcode: scenario.cityAdcode,
    scenario: {
      id: scenario.id,
      scenarioType: scenario.scenarioType as CounterfactualScenarioType,
      title: scenario.title,
      description: scenario.description,
      assumptions,
      constraints,
      baselineSnapshotId: scenario.baselineSnapshotId,
      baselineFingerprint: scenario.baselineFingerprint,
    },
    sourceReflection,
    baseline,
    alternativePlan,
    deterministicComparison,
    toolCatalog: listToolCatalog().map((t) => ({ name: t.name, description: t.description, availability: "available" as const })),
  };

  return { context, baseline, alternativePlan };
}

export function toScenarioDto(row: {
  id: string; taskId: string; sourceReflectionId: string; cityAdcode: string; baselineSnapshotId: string;
  baselineFingerprint: string; scenarioType: string; title: string; description: string; assumptions: unknown;
  constraints: unknown; status: string; version: number; createdAt: Date; updatedAt: Date;
  analyses?: Array<{ id: string; status: string; attempt: number; version: number; comparisonResult: string | null; validationStatus: string; createdAt: Date }>;
}) {
  return {
    id: row.id,
    taskId: row.taskId,
    sourceReflectionId: row.sourceReflectionId,
    cityAdcode: row.cityAdcode,
    baselineSnapshotId: row.baselineSnapshotId,
    baselineFingerprint: row.baselineFingerprint,
    scenarioType: row.scenarioType,
    title: row.title,
    description: row.description,
    assumptions: stringArray(row.assumptions),
    constraints: stringArray(row.constraints),
    status: row.status,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    analyses: (row.analyses ?? []).map((a) => ({
      id: a.id,
      status: a.status,
      attempt: a.attempt,
      version: a.version,
      comparisonResult: a.comparisonResult,
      validationStatus: a.validationStatus,
      createdAt: a.createdAt,
    })),
  };
}

export function toCounterfactualAnalysisDto(row: {
  id: string; scenarioId: string; status: string; attempt: number; version: number; inputFingerprint: string;
  baselineSnapshotId: string; baselineMetrics: unknown; alternativePlan: unknown;
  deterministicComparison: unknown; comparisonResult: string | null; structuredResult: unknown;
  rawModelOutput: string | null; modelConfigId: string | null; modelProvider: string | null;
  modelName: string | null; promptVersion: string | null; inputTokens: number | null;
  outputTokens: number | null; latencyMs: number | null; validationStatus: string;
  validationErrors: unknown; errorMessage: string | null; startedAt: Date | null;
  finishedAt: Date | null; createdAt: Date;
}) {
  return {
    id: row.id,
    scenarioId: row.scenarioId,
    status: row.status,
    attempt: row.attempt,
    version: row.version,
    inputFingerprint: row.inputFingerprint,
    baselineSnapshotId: row.baselineSnapshotId,
    baselineMetrics: row.baselineMetrics,
    alternativePlan: row.alternativePlan,
    deterministicComparison: row.deterministicComparison,
    comparisonResult: row.comparisonResult as CounterfactualComparisonResult | null,
    structuredResult: row.structuredResult,
    rawModelOutput: row.rawModelOutput,
    modelConfigId: row.modelConfigId,
    modelProvider: row.modelProvider,
    modelName: row.modelName,
    promptVersion: row.promptVersion,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    latencyMs: row.latencyMs,
    validationStatus: row.validationStatus,
    validationErrors: row.validationErrors,
    errorMessage: row.errorMessage,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
  };
}

async function assertScenarioScope(input: { taskId: string; cityAdcode: string; scenarioId: string }) {
  const scenario = await prisma.counterfactualScenario.findUnique({
    where: { id: input.scenarioId },
    select: { id: true, taskId: true, cityAdcode: true },
  });
  if (!scenario) throw Errors.notFound("反事实场景");
  if (scenario.taskId !== input.taskId || scenario.cityAdcode !== input.cityAdcode) throw Errors.forbidden("场景不属于当前任务或城市");
  return scenario;
}

export async function getCounterfactualAnalysis(input: {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  version?: number;
}) {
  await assertScenarioScope(input);
  const analysis = await prisma.counterfactualAnalysis.findFirst({
    where: { scenarioId: input.scenarioId, ...(input.version ? { version: input.version } : {}) },
    orderBy: { version: "desc" },
  });
  if (!analysis) throw Errors.notFound("反事实分析");
  return toCounterfactualAnalysisDto(analysis);
}

export async function listCounterfactualAnalyses(input: { taskId: string; cityAdcode: string; scenarioId: string }) {
  await assertScenarioScope(input);
  const rows = await prisma.counterfactualAnalysis.findMany({
    where: { scenarioId: input.scenarioId },
    select: { id: true, attempt: true, version: true, status: true, comparisonResult: true, validationStatus: true, createdAt: true },
    orderBy: { version: "asc" },
  });
  return rows;
}

export { COUNTERFACTUAL_PROMPT_VERSION };
