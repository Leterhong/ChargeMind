import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireCity } from "@/lib/city";
import { prisma } from "@/lib/prisma";
import { understandRequirementWithModel, fallbackUnderstand } from "@/lib/ai-agent/requirement-ai";
import type { AgentRequirement } from "@/lib/ai-agent/types";
import { assertOwnedModelConfig } from "@/lib/model-config-access";
import { assertInvestigationAccess, isAdminSession, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const schema = z.object({
  rawInput: z.string().min(2).max(4000),
  modelConfigId: z.string().min(1).optional().nullable(),
  investigationId: z.string().min(1).optional().nullable(),
  /** 用户主动选择规则解析（模型失败/未配置时的受控降级） */
  fallback: z.boolean().optional().default(false),
});

/**
 * AI 需求理解：只有用户主动点击才调用；不创建任务、不调用工具。
 * 返回结构化草案 + 不确定项 + 问题 + 假设，等待用户编辑确认。
 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const body = schema.parse(await req.json());
    const city = await requireCity(await getCurrentCityKey());

    let previous: AgentRequirement | null = null;
    if (body.investigationId) {
      await assertInvestigationAccess(req, body.investigationId, city.adcode);
      const latest = await prisma.agentTask.findFirst({
        where: { investigationId: body.investigationId },
        orderBy: { revision: "desc" },
        select: { requirement: true },
      });
      previous = (latest?.requirement as unknown as AgentRequirement | null) ?? null;
    }

    if (body.fallback) {
      const result = await fallbackUnderstand(body.rawInput, city.adcode, previous);
      await audit("agent.requirement.fallback", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { city: city.adcode } });
      return ok(result);
    }

    if (!body.modelConfigId) throw Errors.notConfigured("AI 模型（请先在设置中配置并选择模型）");
    await assertOwnedModelConfig(req, body.modelConfigId);
    const result = await understandRequirementWithModel({
      rawInput: body.rawInput,
      cityAdcode: city.adcode,
      modelConfigId: body.modelConfigId,
      previousRequirement: previous,
    });
    await audit("agent.requirement.understand", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      actor: actorOf(session),
      detail: { city: city.adcode, modelConfigId: body.modelConfigId, source: result.source, missing: result.missingInformation.length, ruleVersion: result.ruleVersion },
    });
    return ok(result);
  } catch (e) {
    return handleApiError(e, "agent.requirement.understand");
  }
}
