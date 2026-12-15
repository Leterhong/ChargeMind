import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { chatWithTools, type LlmMessage } from "@/lib/ai-agent/llm";
import { resolveStageOutputBudget } from "@/lib/ai-agent/token-budget";
import { buildReflectionContext, type ReflectionContext } from "./reflection-context";
import { REFLECTION_OUTPUT_SCHEMA, type ReflectionOutput } from "./reflection-schema";
import { REFLECTION_SYSTEM_PROMPT } from "./reflection-system-prompt";
import { validateReflectionOutput, type ReflectionValidationResult } from "./reflection-validator";
import { toReflectionDto, type ReflectionDto } from "@/services/strategy-reflection";

/**
 * V2.10 Phase 1.0：真正的 AI 策略复盘引擎。
 *
 * 一次复盘 = 一个确定性事实快照 + 一次受预算/超时约束的模型调用 + 一次严格事实校验。
 * 任何失败/校验不通过都保留原始输出与错误，不写 findings，不覆盖历史成功版本。
 */

export const AI_REFLECTION_KIND = "ai_reflection";
export const REFLECTION_PROMPT_VERSION = "v210-phase1.0-reflection-v1";
const MAX_CONTEXT_CHARS = 160000;
const MAX_RAW_OUTPUT_CHARS = 30000;
/**
 * 复盘输出包含结构化审查区块；阶段请求 8192 tokens，但必须先尊重用户模型配置的 maxTokens。
 * 若配置不足，调用前返回明确错误，不暗中抬高配置、不自动重试消耗额外 Token。
 */
const REFLECTION_STAGE_OUTPUT_REQUEST_TOKENS = 8192;
const REFLECTION_STAGE_MIN_OUTPUT_TOKENS = 1024;

export interface GenerateAiReflectionInput {
  taskId: string;
  cityAdcode: string;
  decisionRevisionId?: string | null;
  forceNewVersion?: boolean;
  /** 仅测试注入；生产不传，走真实 chatWithTools。 */
  chat?: typeof chatWithTools;
}

interface PreparedReflection {
  id: string;
  created: boolean;
  status: string;
  context: ReflectionContext;
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function hashInput(fingerprint: string, forceNewVersion: boolean): string {
  return createHash("sha256").update(`${fingerprint}|ai-reflection|${forceNewVersion ? `force:${randomUUID()}` : "idempotent"}`).digest("hex");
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function providerHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "[invalid-url]";
  }
}

function validationJson(result: ReflectionValidationResult): Prisma.InputJsonValue {
  return {
    ok: result.ok,
    errors: result.errors,
    warnings: result.warnings,
  } as unknown as Prisma.InputJsonValue;
}

function contextCounts(context: ReflectionContext) {
  return {
    taskId: context.task.id,
    strategyPlanId: context.plan?.id ?? null,
    tasks: context.plan?.counts.tasks ?? 0,
    evidence: context.evidence.length,
    hypotheses: context.hypotheses.length,
    toolCalls: context.execution.toolCalls.length,
    decisionRevisions: context.decisions.totalRevisions,
    dataInsufficient: context.dataSufficiency.dataInsufficient,
    legacyEvidence: context.dataSufficiency.evidenceCompleteness.legacy_unknown,
  };
}

async function loadFullReflection(id: string): Promise<ReflectionDto> {
  const row = await prisma.strategyReflection.findUniqueOrThrow({
    where: { id },
    include: { findings: { orderBy: { code: "asc" } } },
  });
  return toReflectionDto(row);
}

function modelUnavailableReason(config: {
  enabled: boolean;
  protocol: string;
} | null): string | null {
  if (!config) return "未找到模型配置";
  if (!config.enabled) return "模型配置已停用";
  if (config.protocol !== "openai_chat_completions") return `暂不支持模型协议 ${config.protocol}`;
  return null;
}

/**
 * 创建/复用复盘行。锁 AgentTask 行，保证同一任务同一时刻只有一个 running AI 复盘。
 */
async function prepareReflection(input: GenerateAiReflectionInput, context: ReflectionContext, inputFingerprint: string): Promise<PreparedReflection | { existing: ReflectionDto; created: false; status: string }> {
  const scopeKey = `task:${input.taskId}`;
  let inputHash = hashInput(inputFingerprint, Boolean(input.forceNewVersion));
  const force = Boolean(input.forceNewVersion);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "AgentTask" WHERE "id" = ${input.taskId} FOR UPDATE`;

    const existing = await tx.strategyReflection.findUnique({
      where: { scopeKey_kind_inputHash: { scopeKey, kind: AI_REFLECTION_KIND, inputHash } },
      include: { findings: { orderBy: { code: "asc" } } },
    });
    if (existing && !force) {
      if (existing.status === "completed") return { existing: toReflectionDto(existing), created: false as const, status: existing.status };
      if (existing.status === "running") return { existing: toReflectionDto(existing), created: false as const, status: existing.status };
      // 失败/校验失败的同输入重试：不覆盖旧失败审计，生成新的 attempt 行。
      if (["failed", "validation_failed", "cancelled"].includes(existing.status)) {
        inputHash = hashInput(inputFingerprint, true);
      }
    }

    // forceNewVersion 之后，普通请求仍应识别“同一事实输入已有成功版本”，避免无意义重复版本。
    if (!force) {
      const completedByFingerprint = await tx.strategyReflection.findFirst({
        where: { scopeKey, kind: AI_REFLECTION_KIND, inputFingerprint, status: "completed" },
        orderBy: { version: "desc" },
        include: { findings: { orderBy: { code: "asc" } } },
      });
      if (completedByFingerprint) return { existing: toReflectionDto(completedByFingerprint), created: false as const, status: "completed" };
    }

    // forceNewVersion 也不允许两个 running 复盘并存；避免重复烧模型预算。
    const running = await tx.strategyReflection.findFirst({
      where: { scopeKey, kind: AI_REFLECTION_KIND, status: "running" },
      include: { findings: { orderBy: { code: "asc" } } },
    });
    if (running) return { existing: toReflectionDto(running), created: false as const, status: "running" };

    const latest = await tx.strategyReflection.findFirst({
      where: { scopeKey, kind: AI_REFLECTION_KIND },
      orderBy: { version: "desc" },
    });
    const version = (latest?.version ?? 0) + 1;
    const task = await tx.agentTask.findUniqueOrThrow({ where: { id: input.taskId }, select: { modelConfigId: true } });
    const config = task.modelConfigId
      ? await tx.modelConfig.findUnique({ where: { id: task.modelConfigId }, select: { id: true, modelName: true, baseUrl: true } })
      : null;
    const created = await tx.strategyReflection.create({
      data: {
        taskId: input.taskId,
        cityAdcode: input.cityAdcode,
        scopeKey,
        kind: AI_REFLECTION_KIND,
        engine: "ai",
        version,
        supersedesId: latest?.id ?? null,
        status: "running",
        investigationId: context.task.investigationId,
        metrics: { contextCounts: contextCounts(context) } as unknown as Prisma.InputJsonValue,
        assumptionSummary: {} as Prisma.InputJsonValue,
        validation: { status: "pending", contextFingerprint: inputFingerprint } as unknown as Prisma.InputJsonValue,
        inputSnapshot: context as unknown as Prisma.InputJsonValue,
        inputFingerprint,
        inputHash,
        modelConfigId: config?.id ?? task.modelConfigId,
        modelProvider: config ? providerHost(config.baseUrl) : null,
        modelName: config?.modelName ?? null,
        promptVersion: REFLECTION_PROMPT_VERSION,
        validationStatus: "pending",
        startedAt: new Date(),
      } as Prisma.StrategyReflectionUncheckedCreateInput,
      include: { findings: { orderBy: { code: "asc" } } },
    });
    return { id: created.id, created: true, status: "running", context };
  });
}

async function markValidationFailed(
  reflectionId: string,
  input: { raw: string; parsed: unknown | null; errors: ReflectionValidationResult["errors"]; warnings?: ReflectionValidationResult["warnings"]; message: string; tokensIn: number; tokensOut: number; latencyMs: number },
): Promise<ReflectionDto> {
  await prisma.strategyReflection.updateMany({
    where: { id: reflectionId, status: "running" },
    data: {
      status: "validation_failed",
      validationStatus: "validation_failed",
      validationErrors: { errors: input.errors, warnings: input.warnings ?? [] } as unknown as Prisma.InputJsonValue,
      errorMessage: input.message,
      rawModelOutput: input.raw.slice(0, MAX_RAW_OUTPUT_CHARS),
      structuredResult: (input.parsed ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
      aiAnalysis: { rawOutput: input.raw.slice(0, MAX_RAW_OUTPUT_CHARS), parsed: input.parsed, errors: input.errors } as unknown as Prisma.InputJsonValue,
      inputTokens: input.tokensIn,
      outputTokens: input.tokensOut,
      latencyMs: input.latencyMs,
      finishedAt: new Date(),
    },
  });
  return loadFullReflection(reflectionId);
}

async function markFailed(reflectionId: string, input: { message: string; raw?: string; latencyMs: number }): Promise<ReflectionDto> {
  await prisma.strategyReflection.updateMany({
    where: { id: reflectionId, status: "running" },
    data: {
      status: "failed",
      validationStatus: "error",
      errorMessage: input.message.slice(0, 2000),
      rawModelOutput: input.raw ? input.raw.slice(0, MAX_RAW_OUTPUT_CHARS) : null,
      finishedAt: new Date(),
      latencyMs: input.latencyMs,
    },
  });
  return loadFullReflection(reflectionId);
}

async function persistSuccess(reflectionId: string, output: ReflectionOutput, validation: ReflectionValidationResult, input: { raw: string; tokensIn: number; tokensOut: number; latencyMs: number }): Promise<ReflectionDto> {
  const findingData = output.findings.map((finding, index) => ({
    reflectionId,
    kind: finding.category,
    code: `${finding.findingCode}${index > 0 && output.findings.slice(0, index).some((f) => f.findingCode === finding.findingCode) ? `#${index + 1}` : ""}`.slice(0, 120),
    severity: finding.severity,
    statement: finding.description,
    evidenceIds: finding.relatedEvidenceIds as unknown as Prisma.InputJsonValue,
    impact: finding.limitation || "见 AI 复盘发现",
    suggestion: "",
    title: finding.title,
    description: finding.description,
    relatedTaskIds: finding.relatedTaskIds as unknown as Prisma.InputJsonValue,
    relatedHypothesisCodes: finding.relatedHypothesisCodes as unknown as Prisma.InputJsonValue,
    relatedDecisionRevisionIds: finding.relatedDecisionRevisionIds as unknown as Prisma.InputJsonValue,
    factualBasis: finding.factualBasis,
    confidence: finding.confidence,
    limitation: finding.limitation || null,
    source: "model",
    status: "proposed",
  }));

  await prisma.$transaction(async (tx) => {
    await tx.reflectionFinding.deleteMany({ where: { reflectionId } });
    if (findingData.length > 0) await tx.reflectionFinding.createMany({ data: findingData });
    await tx.strategyReflection.updateMany({
      where: { id: reflectionId, status: "running" },
      data: {
        status: "completed",
        validationStatus: "ok",
        validationErrors: Prisma.JsonNull,
        errorMessage: null,
        structuredResult: output as unknown as Prisma.InputJsonValue,
        aiAnalysis: output as unknown as Prisma.InputJsonValue,
        rawModelOutput: input.raw.slice(0, MAX_RAW_OUTPUT_CHARS),
        inputTokens: input.tokensIn,
        outputTokens: input.tokensOut,
        latencyMs: input.latencyMs,
        finishedAt: new Date(),
        validation: validationJson(validation),
      },
    });
    const current = await tx.strategyReflection.findUniqueOrThrow({ where: { id: reflectionId }, select: { supersedesId: true } });
    if (current.supersedesId) {
      await tx.strategyReflection.updateMany({
        where: { id: current.supersedesId, kind: AI_REFLECTION_KIND, status: "completed" },
        data: { status: "superseded" },
      });
    }
  });
  return loadFullReflection(reflectionId);
}

export async function generateAiReflection(input: GenerateAiReflectionInput): Promise<{ reflection: ReflectionDto; created: boolean; status: string; duplicate: boolean }> {
  const built = await buildReflectionContext({
    taskId: input.taskId,
    cityAdcode: input.cityAdcode,
    decisionRevisionId: input.decisionRevisionId ?? null,
  });
  const context = built.context;

  if (["queued", "running"].includes(context.task.status)) {
    throw Errors.invalid("任务尚未结束，不能进行事后 AI 复盘");
  }

  const task = await prisma.agentTask.findUniqueOrThrow({
    where: { id: input.taskId },
    select: { modelConfigId: true, budget: true },
  });
  if (!task.modelConfigId) throw Errors.notConfigured("AI 复盘模型（请在任务中选择模型）");
  const config = await prisma.modelConfig.findUnique({ where: { id: task.modelConfigId } });
  const unavailable = modelUnavailableReason(config);
  if (unavailable || !config) throw Errors.notConfigured(`AI 复盘模型：${unavailable ?? "不可用"}`);
  const outputBudget = resolveStageOutputBudget({
    stageName: "AI 复盘",
    modelMaxTokens: config.maxTokens,
    stageRequestedTokens: REFLECTION_STAGE_OUTPUT_REQUEST_TOKENS,
    stageMinimumTokens: REFLECTION_STAGE_MIN_OUTPUT_TOKENS,
  });

  const contextJson = JSON.stringify(context);
  if (contextJson.length > MAX_CONTEXT_CHARS) {
    throw Errors.invalid(`复盘事实快照过大（${contextJson.length} 字符），拒绝截断事实后调用模型`);
  }
  const budget = asObject(task.budget);
  const maxInputTokens = asNumber(budget?.maxInputTokens) ?? 80000;
  if (Math.ceil(contextJson.length / 2) > maxInputTokens) {
    throw Errors.invalid(`复盘事实快照估计 token 超过任务输入预算（${maxInputTokens}）`);
  }

  const prepared = await prepareReflection(input, context, built.fingerprint);
  if ("existing" in prepared) {
    return { reflection: prepared.existing, created: false, status: prepared.status, duplicate: true };
  }

  const started = Date.now();
  let raw = "";
  let tokensIn = 0;
  let tokensOut = 0;
  try {
    const messages: LlmMessage[] = [
      { role: "system", content: REFLECTION_SYSTEM_PROMPT },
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
      logger.warn("ai_reflection_invalid_json", { reflectionId: prepared.id, taskId: input.taskId });
      return {
        reflection: await markValidationFailed(prepared.id, {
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
    const parsedResult = REFLECTION_OUTPUT_SCHEMA.safeParse(parsed);
    if (!parsedResult.success) {
      logger.warn("ai_reflection_schema_failed", { reflectionId: prepared.id, taskId: input.taskId, issues: parsedResult.error.issues.length });
      return {
        reflection: await markValidationFailed(prepared.id, {
          raw,
          parsed,
          errors: parsedResult.error.issues.map((issue) => ({ code: "SCHEMA_INVALID", message: `${issue.path.join(".")}: ${issue.message}`, path: issue.path.join(".") })),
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
    const validation = validateReflectionOutput(parsedResult.data, context);
    if (outputBudget.limitedByModelConfig) {
      validation.warnings.push({
        code: "OUTPUT_BUDGET_LIMITED",
        message: `输出预算受模型配置限制：配置 ${outputBudget.modelMaxTokens} tokens，阶段请求 ${outputBudget.stageRequestedTokens} tokens；未突破用户配置`,
      });
    }
    if (!validation.ok) {
      logger.warn("ai_reflection_fact_validation_failed", { reflectionId: prepared.id, taskId: input.taskId, errors: validation.errors.length });
      return {
        reflection: await markValidationFailed(prepared.id, {
          raw,
          parsed,
          errors: validation.errors,
          warnings: validation.warnings,
          message: "模型输出未通过事实一致性校验",
          tokensIn,
          tokensOut,
          latencyMs,
        }),
        created: prepared.created,
        status: "validation_failed",
        duplicate: false,
      };
    }

    const reflection = await persistSuccess(prepared.id, parsedResult.data, validation, { raw, tokensIn, tokensOut, latencyMs });
    logger.info("ai_reflection_completed", { reflectionId: prepared.id, taskId: input.taskId, tokensIn, tokensOut, latencyMs, findings: parsedResult.data.findings.length });
    return { reflection, created: prepared.created, status: "completed", duplicate: false };
  } catch (e) {
    const latencyMs = Date.now() - started;
    logger.warn("ai_reflection_failed", { reflectionId: prepared.id, taskId: input.taskId, error: errorText(e) });
    return {
      reflection: await markFailed(prepared.id, { message: errorText(e), raw, latencyMs }),
      created: prepared.created,
      status: "failed",
      duplicate: false,
    };
  }
}

export async function getReflectionById(input: { reflectionId: string; taskId: string; cityAdcode: string }): Promise<ReflectionDto> {
  const row = await prisma.strategyReflection.findUnique({
    where: { id: input.reflectionId },
    include: { findings: { orderBy: { code: "asc" } } },
  });
  if (!row) throw Errors.notFound("复盘记录");
  if (row.taskId !== input.taskId || row.cityAdcode !== input.cityAdcode) throw Errors.forbidden("复盘记录不属于当前任务或城市");
  return toReflectionDto(row);
}

export async function getLatestAiReflection(input: { taskId: string; cityAdcode: string }): Promise<ReflectionDto | null> {
  const task = await prisma.agentTask.findUnique({ where: { id: input.taskId }, select: { cityAdcode: true } });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.cityAdcode !== input.cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const row = await prisma.strategyReflection.findFirst({
    where: { taskId: input.taskId, kind: AI_REFLECTION_KIND },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    include: { findings: { orderBy: { code: "asc" } } },
  });
  return row ? toReflectionDto(row) : null;
}

export async function listAiReflectionVersions(input: { taskId: string; cityAdcode: string }) {
  const task = await prisma.agentTask.findUnique({ where: { id: input.taskId }, select: { cityAdcode: true } });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.cityAdcode !== input.cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const rows = await prisma.strategyReflection.findMany({
    where: { taskId: input.taskId, kind: AI_REFLECTION_KIND },
    orderBy: { version: "asc" },
    select: { id: true, version: true, status: true, engine: true, createdAt: true, validationStatus: true },
  });
  return { versions: rows };
}
