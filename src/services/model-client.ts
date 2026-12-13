import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/crypto";
import { Errors } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { safeHttpsPost } from "@/lib/ssrf-guard";

/**
 * 用户自配置模型调用层。
 * - 无默认供应商、无内置 Key；未配置/未启用时抛 NOT_CONFIGURED，绝不自动发起调用。
 * - 当前实现 openai_chat_completions 兼容协议；其他协议显式报错而非猜测。
 * - 出站请求统一走 ssrf-guard：https 强校验 + DNS 后 IP 校验 + 连接钉住 IP + 不跟随重定向 + 超时 + 响应体上限。
 * - API Key 只在服务端内存中使用，日志仅记录 configId / modelId / host。
 */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

function endpointHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "[invalid-url]";
  }
}

export async function chatWithUserModel(configId: string, messages: ChatMessage[]): Promise<string> {
  const cfg = await prisma.modelConfig.findUnique({ where: { id: configId } });
  if (!cfg) throw Errors.notFound("模型配置");
  if (!cfg.enabled) throw Errors.notConfigured("该模型配置已停用");
  if (cfg.protocol !== "openai_chat_completions") {
    throw Errors.invalid(`暂不支持协议 ${cfg.protocol}，当前支持 openai_chat_completions`);
  }

  const apiKey = decryptSecret(cfg.apiKeyEnc);
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  logger.info("model_call", { configId, modelId: cfg.modelId, host: endpointHost(cfg.baseUrl) });

  const { status, bodyText } = await safeHttpsPost({
    url: endpoint,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
    body: JSON.stringify({ model: cfg.modelId, messages, temperature: 0.3, max_tokens: cfg.maxTokens }),
    timeoutMs: cfg.timeoutMs,
  });

  if (status < 200 || status >= 300) {
    // 不回显上游响应体（可能包含密钥回显或内部信息）
    throw Errors.upstream("模型服务", { httpStatus: status });
  }

  let body: { choices?: Array<{ message?: { content?: string } }> };
  try {
    body = JSON.parse(bodyText) as typeof body;
  } catch {
    throw Errors.upstream("模型服务", { reason: "响应非合法 JSON" });
  }
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw Errors.upstream("模型服务", { reason: "响应缺少内容" });
  return content;
}

/** 连接测试：只发一条最小消息，返回耗时与回复片段（不记录 Key）。 */
export async function testModelConnection(configId: string): Promise<{ ok: boolean; latencyMs: number; preview: string }> {
  const started = Date.now();
  const reply = await chatWithUserModel(configId, [
    { role: "system", content: "你是连接测试助手，只回复 OK。" },
    { role: "user", content: "ping" },
  ]);
  return { ok: true, latencyMs: Date.now() - started, preview: reply.slice(0, 120) };
}

/**
 * 工具调用能力探测（不假装支持）。
 * 发送一个无副作用的 function 定义；只有上游真实返回 tool_calls 才标记 supported。
 * 若上游 4xx/200 但无 tool_calls → unsupported，并记录原因。
 */
export async function probeToolCalling(configId: string): Promise<{ supported: boolean; note: string; latencyMs: number }> {
  const cfg = await prisma.modelConfig.findUnique({ where: { id: configId } });
  if (!cfg) throw Errors.notFound("模型配置");
  if (!cfg.enabled) throw Errors.notConfigured("该模型配置已停用");
  if (cfg.protocol !== "openai_chat_completions") throw Errors.invalid(`暂不支持协议 ${cfg.protocol}`);

  const apiKey = decryptSecret(cfg.apiKeyEnc);
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const started = Date.now();
  const { status, bodyText } = await safeHttpsPost({
    url: endpoint,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    body: JSON.stringify({
      model: cfg.modelId,
      messages: [{ role: "user", content: "Call the probe tool with no arguments. Do not answer in text." }],
      tools: [
        {
          type: "function",
          function: {
            name: "probe_capability",
            description: "No-op capability probe. Call this function.",
            parameters: { type: "object", properties: {}, additionalProperties: false },
          },
        },
      ],
      tool_choice: "auto",
      max_tokens: 64,
    }),
    timeoutMs: Math.min(cfg.timeoutMs, 30000),
  });
  const latencyMs = Date.now() - started;

  let supported = false;
  let note = "";
  if (status >= 200 && status < 300) {
    try {
      const body = JSON.parse(bodyText) as {
        choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: string } }> } }>;
      };
      const calls = body.choices?.[0]?.message?.tool_calls;
      supported = Array.isArray(calls) && calls.length > 0;
      note = supported
        ? `上游返回 tool_calls（${calls?.map((c) => c.function?.name).join(",")}），可用于原生工具调用`
        : "上游 200 但未返回 tool_calls：不支持原生 Function Calling，Agent 将使用服务端确定性规划";
    } catch {
      note = "响应非合法 JSON，无法确认工具调用能力";
    }
  } else {
    note = `上游 HTTP ${status}：未确认支持工具调用（不冒充支持）`;
  }

  await prisma.modelConfig.update({
    where: { id: configId },
    data: { toolCallingSupported: supported ? "supported" : "unsupported", toolCallingCheckedAt: new Date() },
  });
  return { supported, note, latencyMs };
}
