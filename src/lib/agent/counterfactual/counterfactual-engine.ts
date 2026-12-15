import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { chatWithTools, type LlmMessage } from "@/lib/ai-agent/llm";
import { buildCounterfactualContext, toCounterfactualAnalysisDto } from "./counterfactual-scenario";
import { COUNTERFACTUAL_OUTPUT_SCHEMA, type CounterfactualOutput } from "./counterfactual-schema";
import { COUNTERFACTUAL_PROMPT_VERSION, COUNTERFACTUAL_SYSTEM_PROMPT } from "./counterfactual-system-prompt";
import { validateCounterfactualOutput, type CounterfactualValidationResult } from "./counterfactual-validator";
import { normalizeCounterfactualRaw } from "./counterfactual-normalize";
import { hashJson } from "./counterfactual-metrics";
import { resolveStageOutputBudget } from "@/lib/ai-agent/token-budget";

const MAX_CONTEXT_CHARS = 200000;
const MAX_RAW_OUTPUT_CHARS = 30000;
const STAGE_OUTPUT_REQUEST_TOKENS = 8192;
const STAGE_MIN_OUTPUT_TOKENS = 1024;

export interface GenerateCounterfactualAnalysisInput {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  forceNewVersion?: boolean;
  /** 仅测试注入；生产不传，走真实 chatWithTools。 */
  chat?: typeof chatWithTools;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function extractJson(text: string): unknown | null {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}
function providerHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "[invalid-url]";
  }
}
function validationJson(result: CounterfactualValidationResult): Prisma.InputJsonValue {
  return { ok: result.ok, errors: result.errors, warnings: result.warnings } as unknown as Prisma.InputJsonValue;
}
function modelUnavailableReason(config: { enabled: boolean; protocol: string } | null): string | null {
  if (!config) return "未找到模型配置";
  if (!config.enabled) return "模型配置已停用";
  if (config.protocol !== "openai_chat_completions") return `暂不支持模型协议 ${config.protocol}`;
  return null;
}

function analysisFingerprint(input: {
  scenarioInputHash: string;
  baselineFingerprint: string;
  alternativePlan: unknown;
}): string {
  return hashJson({
    scenario: input.scenarioInputHash,
    baseline: input.baselineFingerprint,
    alternativePlan: input.alternativePlan,
    promptVersion: COUNTERFACTUAL_PROMPT_VERSION,
  });
}

async function markFailed(analysisId: string, input: { message: string; raw?: string; tokensIn?: number; tokensOut?: number; latencyMs?: number }) {
  const row = await prisma.counterfactualAnalysis.updateMany({
    where: { id: analysisId, status: "running" },
    data: {
      status: "failed",
      validationStatus: "error",
      errorMessage: input.message.slice(0, 2000),
      rawModelOutput: input.raw ? input.raw.slice(0, MAX_RAW_OUTPUT_CHARS) : null,
      inputTokens: input.tokensIn ?? null,
      outputTokens: input.tokensOut ?? null,
      latencyMs: input.latencyMs ?? null,
      finishedAt: new Date(),
    },
  });
  const analysis = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: analysisId } });
  if (row.count > 0) {
    await prisma.counterfactualScenario.updateMany({ where: { id: analysis.scenarioId }, data: { status: "failed" } });
  }
  return toCounterfactualAnalysisDto(analysis);
}

async function markValidationFailed(analysisId: string, input: {
  message: string;
  raw: string;
  parsed: unknown;
  errors: CounterfactualValidationResult["errors"];
  warnings?: CounterfactualValidationResult["warnings"];
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
}) {
  const row = await prisma.counterfactualAnalysis.updateMany({
    where: { id: analysisId, status: "running" },
    data: {
      status: "validation_failed",
      validationStatus: "validation_failed",
      validationErrors: { errors: input.errors, warnings: input.warnings ?? [] } as unknown as Prisma.InputJsonValue,
      errorMessage: input.message.slice(0, 2000),
      rawModelOutput: input.raw.slice(0, MAX_RAW_OUTPUT_CHARS),
      structuredResult: input.parsed === null ? Prisma.JsonNull : (input.parsed as Prisma.InputJsonValue),
      inputTokens: input.tokensIn,
      outputTokens: input.tokensOut,
      latencyMs: input.latencyMs,
      finishedAt: new Date(),
    },
  });
  const analysis = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: analysisId } });
  if (row.count > 0) {
    await prisma.counterfactualScenario.updateMany({ where: { id: analysis.scenarioId }, data: { status: "validation_failed" } });
  }
  return toCounterfactualAnalysisDto(analysis);
}

async function persistSuccess(analysisId: string, output: CounterfactualOutput, validation: CounterfactualValidationResult, input: {
  raw: string;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
}) {
  const updated = await prisma.counterfactualAnalysis.updateMany({
    where: { id: analysisId, status: "running" },
    data: {
      status: "completed",
      validationStatus: "ok",
      validationErrors: validationJson(validation),
      comparisonResult: output.comparison.result,
      structuredResult: output as unknown as Prisma.InputJsonValue,
      rawModelOutput: input.raw.slice(0, MAX_RAW_OUTPUT_CHARS),
      inputTokens: input.tokensIn,
      outputTokens: input.tokensOut,
      latencyMs: input.latencyMs,
      finishedAt: new Date(),
      errorMessage: null,
    },
  });
  const analysis = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: analysisId } });
  if (updated.count === 0) {
    if (analysis.status === "cancelled") throw Errors.invalid("分析已被用户取消，不再写入成功结果");
    throw Errors.invalid(`分析状态 ${analysis.status} 不允许写入成功结果`);
  }
  await prisma.counterfactualScenario.updateMany({ where: { id: analysis.scenarioId }, data: { status: "completed" } });
  return toCounterfactualAnalysisDto(analysis);
}

type PreparedAnalysis =
  | { existing: ReturnType<typeof toCounterfactualAnalysisDto>; created: false; status: string }
  | { id: string; created: boolean; status: string };

async function prepareAnalysis(input: GenerateCounterfactualAnalysisInput, contextData: Awaited<ReturnType<typeof buildCounterfactualContext>>, fingerprint: string): Promise<PreparedAnalysis> {
  const scenarioId = input.scenarioId;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CounterfactualScenario" WHERE "id" = ${scenarioId} FOR UPDATE`;
    const scenario = await tx.counterfactualScenario.findUniqueOrThrow({ where: { id: scenarioId } });
    if (scenario.taskId !== input.taskId || scenario.cityAdcode !== input.cityAdcode) throw Errors.forbidden("场景不属于当前任务或城市");

    // 先检查运行中的 attempt：force 也不能并行消耗同一场景的模型预算。
    const running = await tx.counterfactualAnalysis.findFirst({
      where: { scenarioId, status: "running" },
      orderBy: { version: "desc" },
    });
    if (running) return { existing: toCounterfactualAnalysisDto(running), created: false as const, status: "running" };

    // 普通请求：同一稳定 inputFingerprint 的最近成功版本直接复用。
    if (!input.forceNewVersion) {
      const completed = await tx.counterfactualAnalysis.findFirst({
        where: { scenarioId, inputFingerprint: fingerprint, status: "completed" },
        orderBy: { version: "desc" },
      });
      if (completed) return { existing: toCounterfactualAnalysisDto(completed), created: false as const, status: "completed" };
    }

    // 失败重试/force：创建新的 attempt；inputFingerprint 保持稳定，唯一性由 attempt 保证。
    const latestVersion = await tx.counterfactualAnalysis.findFirst({
      where: { scenarioId },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const latestAttempt = await tx.counterfactualAnalysis.findFirst({
      where: { scenarioId },
      orderBy: { attempt: "desc" },
      select: { attempt: true },
    });
    const analysis = await tx.counterfactualAnalysis.create({
      data: {
        scenarioId,
        status: "running",
        attempt: (latestAttempt?.attempt ?? 0) + 1,
        version: (latestVersion?.version ?? 0) + 1,
        inputFingerprint: fingerprint,
        baselineSnapshotId: scenario.baselineSnapshotId,
        baselineMetrics: contextData.baseline.observedMetrics as unknown as Prisma.InputJsonValue,
        alternativePlan: contextData.alternativePlan as unknown as Prisma.InputJsonValue,
        deterministicComparison: contextData.context.deterministicComparison as unknown as Prisma.InputJsonValue,
        promptVersion: COUNTERFACTUAL_PROMPT_VERSION,
        startedAt: new Date(),
        validationStatus: "pending",
      },
    });
    await tx.counterfactualScenario.update({ where: { id: scenarioId }, data: { status: "running" } });
    return { id: analysis.id, created: true as const, status: "running" as const };
  });
}

export async function cancelCounterfactualAnalysis(input: {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  analysisId: string;
  reason?: string;
  actor?: string;
}): Promise<ReturnType<typeof toCounterfactualAnalysisDto>> {
  const scenario = await prisma.counterfactualScenario.findUnique({ where: { id: input.scenarioId } });
  if (!scenario) throw Errors.notFound("反事实场景");
  if (scenario.taskId !== input.taskId || scenario.cityAdcode !== input.cityAdcode) {
    throw Errors.forbidden("场景不属于当前任务或城市");
  }
  const analysis = await prisma.counterfactualAnalysis.findUnique({ where: { id: input.analysisId } });
  if (!analysis || analysis.scenarioId !== input.scenarioId) throw Errors.notFound("反事实分析");
  if (analysis.status === "cancelled") return toCounterfactualAnalysisDto(analysis);
  if (analysis.status !== "running") throw Errors.invalid(`分析状态 ${analysis.status} 不可取消`);

  const message = `用户主动取消${input.actor ? `（${input.actor}）` : ""}${input.reason ? `：${input.reason}` : ""}`;
  const updated = await prisma.counterfactualAnalysis.updateMany({
    where: { id: input.analysisId, scenarioId: input.scenarioId, status: "running" },
    data: {
      status: "cancelled",
      validationStatus: "cancelled",
      errorMessage: message.slice(0, 2000),
      validationErrors: {
        errors: [{ code: "ANALYSIS_CANCELLED", message }],
        warnings: [],
      } as unknown as Prisma.InputJsonValue,
      finishedAt: new Date(),
    },
  });
  if (updated.count === 0) {
    const current = await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: input.analysisId } });
    if (current.status === "cancelled") return toCounterfactualAnalysisDto(current);
    throw Errors.invalid(`分析状态 ${current.status} 不可取消`);
  }
  await prisma.counterfactualScenario.updateMany({ where: { id: input.scenarioId }, data: { status: "cancelled" } });
  return toCounterfactualAnalysisDto(await prisma.counterfactualAnalysis.findUniqueOrThrow({ where: { id: input.analysisId } }));
}

export async function generateCounterfactualAnalysis(input: GenerateCounterfactualAnalysisInput): Promise<{
  analysis: ReturnType<typeof toCounterfactualAnalysisDto>;
  created: boolean;
  status: string;
  duplicate: boolean;
}> {
  const scenario = await prisma.counterfactualScenario.findUnique({
    where: { id: input.scenarioId },
    include: { task: { select: { id: true, cityAdcode: true, status: true, modelConfigId: true, budget: true } } },
  });
  if (!scenario) throw Errors.notFound("反事实场景");
  if (scenario.taskId !== input.taskId || scenario.cityAdcode !== input.cityAdcode) throw Errors.forbidden("场景不属于当前任务或城市");
  if (scenario.task.status === "queued" || scenario.task.status === "running") throw Errors.invalid("任务尚未结束，不能进行反事实分析");

  const built = await buildCounterfactualContext(input.scenarioId);
  const { context } = built;
  const task = scenario.task;
  if (!task.modelConfigId) throw Errors.notConfigured("反事实分析模型（请在任务中选择模型）");
  const config = await prisma.modelConfig.findUnique({ where: { id: task.modelConfigId } });
  const unavailable = modelUnavailableReason(config);
  if (!config || unavailable) throw Errors.notConfigured(`反事实分析模型：${unavailable ?? "不可用"}`);
  const outputBudget = resolveStageOutputBudget({
    stageName: "反事实分析",
    modelMaxTokens: config.maxTokens,
    stageRequestedTokens: STAGE_OUTPUT_REQUEST_TOKENS,
    stageMinimumTokens: STAGE_MIN_OUTPUT_TOKENS,
  });

  const contextJson = JSON.stringify(context);
  if (contextJson.length > MAX_CONTEXT_CHARS) throw Errors.invalid(`反事实分析上下文过大（${contextJson.length} 字符），拒绝截断事实后调用模型`);
  const budget = asObject(task.budget);
  const maxInputTokens = asNumber(budget?.maxInputTokens) ?? 80000;
  if (Math.ceil(contextJson.length / 2) > maxInputTokens) {
    throw Errors.invalid(`反事实分析上下文估计 token 超过任务输入预算（${maxInputTokens}）`);
  }

  const fingerprint = analysisFingerprint({
    scenarioInputHash: scenario.inputHash,
    baselineFingerprint: built.baseline.baselineFingerprint,
    alternativePlan: built.alternativePlan,
  });
  const prepared = await prepareAnalysis(input, built, fingerprint);
  if ("existing" in prepared) {
    return { analysis: prepared.existing, created: false, status: prepared.status, duplicate: true };
  }

  const started = Date.now();
  let raw = "";
  let tokensIn = 0;
  let tokensOut = 0;
  try {
    const messages: LlmMessage[] = [
      { role: "system", content: COUNTERFACTUAL_SYSTEM_PROMPT },
      { role: "user", content: `deterministic_json_context:\n${contextJson}` },
    ];
    const response = await (input.chat ?? chatWithTools)(config.id, messages, [], {
      temperature: 0.2,
      maxTokens: outputBudget.effectiveMaxTokens,
      timeoutMs: Math.min(config.timeoutMs || 60000, 90000),
    });
    raw = response.content ?? "";
    tokensIn = response.usage?.promptTokens ?? 0;
    tokensOut = response.usage?.completionTokens ?? 0;
    const latencyMs = response.latencyMs || Date.now() - started;
    const parsed = extractJson(raw);
    if (!parsed) {
      logger.warn("counterfactual_invalid_json", { analysisId: prepared.id, scenarioId: input.scenarioId });
      return {
        analysis: await markValidationFailed(prepared.id, {
          raw,
          parsed: null,
          errors: [{ code: "INVALID_JSON", message: "模型输出不是合法 JSON" }],
          message: "模型输出不是合法 JSON",
          tokensIn,
          tokensOut,
          latencyMs,
        }),
        created: prepared.created,
        status: "validation_failed",
        duplicate: false,
      };
    }
    const schema = COUNTERFACTUAL_OUTPUT_SCHEMA.safeParse(normalizeCounterfactualRaw(parsed, context));
    if (!schema.success) {
      return {
        analysis: await markValidationFailed(prepared.id, {
          raw,
          parsed,
          errors: schema.error.issues.map((issue) => ({ code: "SCHEMA_INVALID", message: `${issue.path.join(".")}: ${issue.message}` })),
          message: "模型输出结构校验失败",
          tokensIn,
          tokensOut,
          latencyMs,
        }),
        created: prepared.created,
        status: "validation_failed",
        duplicate: false,
      };
    }
    const validation = validateCounterfactualOutput(schema.data, context);
    if (outputBudget.limitedByModelConfig) {
      validation.warnings.push({
        code: "OUTPUT_BUDGET_LIMITED",
        message: `输出预算受模型配置限制：配置 ${outputBudget.modelMaxTokens} tokens，阶段请求 ${outputBudget.stageRequestedTokens} tokens；未突破用户配置`,
      });
    }
    if (!validation.ok) {
      logger.warn("counterfactual_validation_failed", {
        analysisId: prepared.id,
        scenarioId: input.scenarioId,
        errors: validation.errors.map((e) => e.code),
      });
      const analysis = await markValidationFailed(prepared.id, {
        raw,
        parsed,
        errors: validation.errors,
        warnings: validation.warnings,
        message: "模型输出未通过反事实事实校验",
        tokensIn,
        tokensOut,
        latencyMs,
      });
      return {
        analysis,
        created: prepared.created,
        status: analysis.status === "cancelled" ? "cancelled" : "validation_failed",
        duplicate: false,
      };
    }
    return {
      analysis: await persistSuccess(prepared.id, schema.data, validation, { raw, tokensIn, tokensOut, latencyMs }),
      created: prepared.created,
      status: "completed",
      duplicate: false,
    };
  } catch (e) {
    logger.error("counterfactual_model_failed", { analysisId: prepared.id, scenarioId: input.scenarioId, err: e });
    const analysis = await markFailed(prepared.id, { message: errorText(e), raw, tokensIn, tokensOut, latencyMs: Date.now() - started });
    return {
      analysis,
      created: prepared.created,
      status: analysis.status === "cancelled" ? "cancelled" : "failed",
      duplicate: false,
    };
  }
}
