import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/crypto";
import { Errors } from "@/lib/errors";
import { logger } from "@/lib/logger";

/**
 * 用户自配置模型调用层。
 * - 无默认供应商、无内置 Key；未配置/未启用时抛出 NOT_CONFIGURED，绝不自动发起调用。
 * - 当前实现 openai_chat_completions 兼容协议；其他协议显式报错而非猜测。
 */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export async function chatWithUserModel(configId: string, messages: ChatMessage[]): Promise<string> {
  const cfg = await prisma.modelConfig.findUnique({ where: { id: configId } });
  if (!cfg) throw Errors.notFound("模型配置");
  if (!cfg.enabled) throw Errors.notConfigured("该模型配置已停用");
  if (cfg.protocol !== "openai_chat_completions") {
    throw Errors.invalid(`暂不支持协议 ${cfg.protocol}，当前支持 openai_chat_completions`);
  }
  const apiKey = decryptSecret(cfg.apiKeyEnc); // 仅服务端内存中使用，绝不返回前端
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  logger.info("model_call", { configId, modelId: cfg.modelId, endpoint: cfg.baseUrl });
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: cfg.modelId, messages, temperature: 0.3 }),
      signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    throw Errors.upstream("模型服务", { reason: e instanceof Error ? e.message : "network" });
  }
  if (!res.ok) {
    throw Errors.upstream("模型服务", { httpStatus: res.status });
  }
  const body = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw Errors.upstream("模型服务", { reason: "响应缺少内容" });
  return content;
}