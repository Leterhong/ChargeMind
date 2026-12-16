import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { encryptSecret, keyHint } from "@/lib/crypto";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { assertSafeUrl } from "@/lib/ssrf-guard";
import type { ModelConfigDto } from "@/types";
import { visitorIdFromRequest } from "@/lib/visitor";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  displayName: z.string().min(1).max(60),
  modelName: z.string().min(1).max(80),
  modelId: z.string().min(1).max(120),
  baseUrl: z.string().url().startsWith("https://", "Base URL 必须为 https"),
  protocol: z.enum(["openai_chat_completions"]),
  apiKey: z.string().min(8).max(300),
  timeoutMs: z.number().int().min(3000).max(120000).optional(),
  maxTokens: z.number().int().min(128).max(32000).optional(),
  toolCalling: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
  contextWindow: z.number().int().min(1000).max(2000000).optional(),
  notes: z.string().max(300).optional(),
});

/** 脱敏视图：不含 apiKeyEnc / 明文，任何接口不回传密钥。 */
function toDto(c: {
  id: string; displayName: string; modelName: string; modelId: string; baseUrl: string;
  protocol: string; apiKeyHint: string; enabled: boolean; timeoutMs: number; maxTokens: number;
  toolCalling: boolean; toolCallingSupported: string; toolCallingCheckedAt: Date | null; capabilities: unknown; lastProbeAt: Date | null; temperature: number; contextWindow: number | null; notes: string | null;
  createdAt: Date; updatedAt: Date;
}): ModelConfigDto {
  return {
    id: c.id,
    displayName: c.displayName,
    modelName: c.modelName,
    modelId: c.modelId,
    baseUrl: c.baseUrl,
    protocol: c.protocol,
    apiKeyHint: c.apiKeyHint,
    enabled: c.enabled,
    timeoutMs: c.timeoutMs,
    maxTokens: c.maxTokens,
    toolCalling: c.toolCalling,
    toolCallingSupported: (c.toolCallingSupported as ModelConfigDto["toolCallingSupported"]) ?? "unknown",
    toolCallingCheckedAt: c.toolCallingCheckedAt?.toISOString() ?? null,
    capabilities: c.capabilities ?? null,
    lastProbeAt: c.lastProbeAt?.toISOString() ?? null,
    temperature: c.temperature,
    contextWindow: c.contextWindow,
    notes: c.notes,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/** 列表（含 baseUrl 等拓扑信息，仅管理员可见）。 */
export async function GET(req: Request) {
  try {
    const session = await requireAdmin(req);
    const visitorId = await visitorIdFromRequest(req);
    if (!visitorId) return ok([]);
    const configs = await prisma.modelConfig.findMany({ where: { visitorId, scope: "visitor" }, orderBy: { createdAt: "asc" } });
    return ok(configs.map(toDto));
  } catch (e) {
    return handleApiError(e, "model-config.list");
  }
}

export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const visitorId = await visitorIdFromRequest(req);
    if (!visitorId) throw Errors.invalid("访问者标识缺失，请刷新页面后重试");
    const body = createSchema.parse(await req.json());
    // 保存前即拦截内网/保留地址（DNS 层校验在每次实际调用时执行）
    assertSafeUrl(body.baseUrl);

    const created = await prisma.modelConfig.create({
      data: {
        displayName: body.displayName,
        modelName: body.modelName,
        modelId: body.modelId,
        baseUrl: body.baseUrl,
        protocol: body.protocol,
        apiKeyEnc: encryptSecret(body.apiKey),
        apiKeyHint: keyHint(body.apiKey),
        visitorId,
        scope: "visitor",
        timeoutMs: body.timeoutMs ?? 30000,
        maxTokens: body.maxTokens ?? 2000,
        toolCalling: body.toolCalling ?? false,
        temperature: body.temperature ?? 0.3,
        contextWindow: body.contextWindow ?? null,
        notes: body.notes ?? null,
      },
    });
    await audit("model_config.create", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      actor: actorOf(session),
      detail: { id: created.id, modelId: created.modelId, host: (() => { try { return new URL(body.baseUrl).host; } catch { return null; } })() },
    });
    return ok(toDto(created), { status: 201 });
  } catch (e) {
    return handleApiError(e, "model-config.create");
  }
}

const patchSchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean().optional(),
  displayName: z.string().min(1).max(60).optional(),
  apiKey: z.string().min(8).max(300).optional(),
  timeoutMs: z.number().int().min(3000).max(120000).optional(),
  maxTokens: z.number().int().min(128).max(32000).optional(),
  toolCalling: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
  contextWindow: z.number().int().min(1000).max(2000000).optional(),
  notes: z.string().max(300).optional(),
});

export async function PATCH(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const visitorId = await visitorIdFromRequest(req);
    const body = patchSchema.parse(await req.json());
    const existing = await prisma.modelConfig.findUnique({ where: { id: body.id } });
    if (!existing) throw Errors.notFound("模型配置");
    if (!visitorId || existing.visitorId !== visitorId || existing.scope !== "visitor") {
      throw Errors.forbidden("只能修改当前浏览器自己的模型配置");
    }
    const updated = await prisma.modelConfig.update({
      where: { id: body.id },
      data: {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(body.apiKey ? { apiKeyEnc: encryptSecret(body.apiKey), apiKeyHint: keyHint(body.apiKey) } : {}),
        ...(body.timeoutMs !== undefined ? { timeoutMs: body.timeoutMs } : {}),
        ...(body.maxTokens !== undefined ? { maxTokens: body.maxTokens } : {}),
        ...(body.toolCalling !== undefined ? { toolCalling: body.toolCalling } : {}),
        ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
        ...(body.contextWindow !== undefined ? { contextWindow: body.contextWindow } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
      },
    });
    await audit("model_config.update", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      actor: actorOf(session),
      detail: { id: body.id, changed: Object.keys(body).filter((k) => k !== "id") },
    });
    return ok(toDto(updated));
  } catch (e) {
    return handleApiError(e, "model-config.patch");
  }
}

export async function DELETE(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const visitorId = await visitorIdFromRequest(req);
    const id = new URL(req.url).searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    const existing = await prisma.modelConfig.findUnique({ where: { id } });
    if (!existing) throw Errors.notFound("模型配置");
    if (!visitorId || existing.visitorId !== visitorId || existing.scope !== "visitor") {
      throw Errors.forbidden("只能删除当前浏览器自己的模型配置");
    }
    await prisma.modelConfig.delete({ where: { id } });
    await audit("model_config.delete", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { id } });
    return ok({ deleted: id });
  } catch (e) {
    return handleApiError(e, "model-config.delete");
  }
}
