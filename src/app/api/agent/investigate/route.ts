import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireCity } from "@/lib/city";
import { parseRequirement, mergeRequirement } from "@/lib/ai-agent/requirements";
import { startAgentTask } from "@/lib/ai-agent/executor";
import { assertOwnedModelConfig } from "@/lib/model-config-access";
import { isAdminSession, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const schema = z.object({
  message: z.string().min(2).max(2000).default("请分析当前城市的充电站选址机会"),
  conversationId: z.string().min(1).optional().nullable(),
  /** V2.7：已有调查 → 创建下一版本 */
  investigationId: z.string().min(1).optional().nullable(),
  /** V2.7：用户原始输入（服务端保存） */
  rawInput: z.string().min(2).max(4000).optional().nullable(),
  /** 用户确认/编辑后的结构化需求（确认阶段必须携带） */
  requirement: z.record(z.string(), z.unknown()).optional().nullable(),
  /** 上一轮结构化需求：多轮补充时只覆盖新明确的条件 */
  previousRequirement: z.record(z.string(), z.unknown()).optional().nullable(),
  confirmed: z.boolean().optional(),
  modelConfigId: z.string().min(1).optional().nullable(),
  budget: z
    .object({
      maxModelCalls: z.number().int().min(1).max(12).optional(),
      maxToolCalls: z.number().int().min(4).max(30).optional(),
      maxInputTokens: z.number().int().min(5000).max(200000).optional(),
      maxMinutes: z.number().int().min(1).max(10).optional(),
    })
    .optional()
    .nullable(),
});

export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const body = schema.parse(await req.json());
    const cityAdcode = await getCurrentCityKey();
    const city = await requireCity(cityAdcode);
    const ownerKey = await requireOwnerKey(req);
    const admin = isAdminSession(session);
    await assertOwnedModelConfig(req, body.modelConfigId);

    if (body.confirmed) {
      if (!body.requirement) throw Errors.invalid("确认分析需要携带结构化需求");
      const started = await startAgentTask({
        message: body.message || "用户确认的选址需求",
        conversationId: body.conversationId ?? null,
        requirement: body.requirement as never,
        modelConfigId: body.modelConfigId ?? null,
        budget: body.budget ?? null,
        investigationId: body.investigationId ?? null,
        rawInput: body.rawInput ?? body.message,
        ownerKey,
        isAdmin: admin,
      });
      await audit("agent_task.start", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { taskId: started.taskId ?? null, investigationId: started.investigationId ?? null, revision: started.revision ?? null, city: cityAdcode } });
      return ok(started, { status: 201 });
    }

    const parsed = await parseRequirement(body.message, city.adcode);
    if (parsed.cityMismatch) {
      throw Errors.invalid(`当前城市为「${parsed.cityMismatch.current}」，需求中提到「${parsed.cityMismatch.requested}」。请先在顶栏切换城市后再发起分析。`);
    }
    // 多轮：保留上一轮条件，只覆盖本轮明确的字段（预算/数量/场景/半径）
    const requirement =
      body.previousRequirement && typeof body.previousRequirement === "object"
        ? mergeRequirement(body.previousRequirement as unknown as typeof parsed.requirement, parsed.requirement)
        : parsed.requirement;
    return ok({
      needsConfirmation: true,
      city: { adcode: city.adcode, name: city.name },
      requirement,
      questions: requirement.questions,
      missing: requirement.missing,
      merged: Boolean(body.previousRequirement),
    });
  } catch (e) {
    return handleApiError(e, "agent.investigate");
  }
}
