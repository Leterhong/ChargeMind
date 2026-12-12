import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { encryptSecret, keyHint } from "@/lib/crypto";
import type { ModelConfigDto } from "@/types";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  displayName: z.string().min(1).max(60),
  modelName: z.string().min(1).max(80),
  modelId: z.string().min(1).max(120),
  baseUrl: z.string().url().startsWith("https://", "Base URL 必须为 https"),
  protocol: z.enum(["openai_chat_completions"]),
  apiKey: z.string().min(8).max(300),
});

/** 脱敏视图：不含 apiKeyEnc / 明文，任何接口不回传密钥。 */
function toDto(c: {
  id: string; displayName: string; modelName: string; modelId: string; baseUrl: string;
  protocol: string; apiKeyHint: string; enabled: boolean; createdAt: Date; updatedAt: Date;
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
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export async function GET() {
  try {
    const configs = await prisma.modelConfig.findMany({ orderBy: { createdAt: "asc" } });
    return ok(configs.map(toDto));
  } catch (e) {
    return handleApiError(e, "model-config.list");
  }
}

export async function POST(req: Request) {
  try {
    const body = createSchema.parse(await req.json());
    const created = await prisma.modelConfig.create({
      data: {
        displayName: body.displayName,
        modelName: body.modelName,
        modelId: body.modelId,
        baseUrl: body.baseUrl,
        protocol: body.protocol,
        apiKeyEnc: encryptSecret(body.apiKey),
        apiKeyHint: keyHint(body.apiKey),
      },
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
});

export async function PATCH(req: Request) {
  try {
    const body = patchSchema.parse(await req.json());
    const existing = await prisma.modelConfig.findUnique({ where: { id: body.id } });
    if (!existing) throw Errors.notFound("模型配置");
    const updated = await prisma.modelConfig.update({
      where: { id: body.id },
      data: {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(body.apiKey ? { apiKeyEnc: encryptSecret(body.apiKey), apiKeyHint: keyHint(body.apiKey) } : {}),
      },
    });
    return ok(toDto(updated));
  } catch (e) {
    return handleApiError(e, "model-config.patch");
  }
}

export async function DELETE(req: Request) {
  try {
    const id = new URL(req.url).searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    await prisma.modelConfig.delete({ where: { id } });
    return ok({ deleted: id });
  } catch (e) {
    return handleApiError(e, "model-config.delete");
  }
}