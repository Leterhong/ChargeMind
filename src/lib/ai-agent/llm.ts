import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/crypto";
import { Errors } from "@/lib/errors";
import { safeHttpsPost } from "@/lib/ssrf-guard";
import { logger } from "@/lib/logger";
import type { ModelToolDef } from "@/lib/ai-agent/model-tools";
import { modelBadResponse, modelHttpError, normalizeModelError } from "@/lib/ai-agent/model-errors";

export type LlmRole = "system" | "user" | "assistant" | "tool";

export interface LlmMessage {
  role: LlmRole;
  content: string | null;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
  name?: string;
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface LlmUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface LlmResponse {
  content: string;
  toolCalls: LlmToolCall[];
  finishReason: string | null;
  usage: LlmUsage | null;
  latencyMs: number;
}

export interface ChatOpts {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

interface RawChoice {
  message?: {
    content?: string | null;
    tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
  };
  finish_reason?: string;
}

interface RawBody {
  choices?: RawChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

async function loadConfig(configId: string) {
  const cfg = await prisma.modelConfig.findUnique({ where: { id: configId } });
  if (!cfg) throw Errors.notFound("模型配置");
  if (!cfg.enabled) throw Errors.notConfigured("该模型配置已停用");
  if (cfg.protocol !== "openai_chat_completions") throw Errors.invalid(`暂不支持协议 ${cfg.protocol}`);
  return cfg;
}

/** 带 Tool Calling 的模型调用（非流式；工具循环使用）。 */
export async function chatWithTools(configId: string, messages: LlmMessage[], tools: ModelToolDef[], opts: ChatOpts = {}): Promise<LlmResponse> {
  const cfg = await loadConfig(configId);
  const apiKey = decryptSecret(cfg.apiKeyEnc);
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const started = Date.now();
  const body = {
    model: cfg.modelId,
    messages,
    ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
    temperature: opts.temperature ?? cfg.temperature,
    max_tokens: opts.maxTokens ?? cfg.maxTokens,
  };

  const res = await safeHttpsPost({
    url: endpoint,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    body: JSON.stringify(body),
    timeoutMs: opts.timeoutMs ?? cfg.timeoutMs,
  }).catch((e: unknown) => {
    throw normalizeModelError(e);
  });
  if (res.status < 200 || res.status >= 300) {
    throw modelHttpError(res.status);
  }
  let parsed: RawBody;
  try {
    parsed = JSON.parse(res.bodyText) as RawBody;
  } catch {
    throw modelBadResponse("响应非合法 JSON");
  }
  const choice = parsed.choices?.[0];
  const toolCalls: LlmToolCall[] = (choice?.message?.tool_calls ?? [])
    .map((c) => ({ id: c.id ?? `call_${Math.random().toString(36).slice(2, 10)}`, name: c.function?.name ?? "", arguments: c.function?.arguments ?? "{}" }))
    .filter((c) => c.name.length > 0);
  const usage: LlmUsage | null = parsed.usage
    ? {
        promptTokens: parsed.usage.prompt_tokens,
        completionTokens: parsed.usage.completion_tokens,
        totalTokens: parsed.usage.total_tokens,
      }
    : null;
  logger.info("llm_tool_call", {
    configId,
    modelId: cfg.modelId,
    host: (() => { try { return new URL(cfg.baseUrl).host; } catch { return "invalid"; } })(),
    toolCalls: toolCalls.length,
    latencyMs: Date.now() - started,
  });
  return {
    content: choice?.message?.content ?? "",
    toolCalls,
    finishReason: choice?.finish_reason ?? null,
    usage,
    latencyMs: Date.now() - started,
  };
}

/** 能力探测用：允许自定义 stream / response_format / 不带工具。 */
export async function probeChat(
  configId: string,
  payload: Record<string, unknown>,
  timeoutMs?: number,
): Promise<{ status: number; bodyText: string; latencyMs: number }> {
  const cfg = await loadConfig(configId);
  const apiKey = decryptSecret(cfg.apiKeyEnc);
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const started = Date.now();
  const res = await safeHttpsPost({
    url: endpoint,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    body: JSON.stringify({ model: cfg.modelId, ...payload }),
    timeoutMs: timeoutMs ?? Math.min(cfg.timeoutMs, 45000),
  }).catch((e: unknown) => {
    throw normalizeModelError(e);
  });
  return { ...res, latencyMs: Date.now() - started };
}
