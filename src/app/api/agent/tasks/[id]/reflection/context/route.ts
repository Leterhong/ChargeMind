import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { buildReflectionContext } from "@/lib/agent/reflection/reflection-context";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  decisionRevisionId: z.string().min(1).max(80).optional(),
});

/** 读取 AI 复盘所使用的确定性事实快照（只读，不调用模型）。 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    const parsed = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams.entries()));
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      const { Errors } = await import("@/lib/errors");
      throw Errors.invalid(msg);
    }
    const result = await buildReflectionContext({
      taskId: id,
      cityAdcode: city,
      decisionRevisionId: parsed.data.decisionRevisionId ?? null,
    });
    return ok({
      taskId: result.taskId,
      strategyPlanId: result.strategyPlanId,
      inputFingerprint: result.fingerprint,
      selectedDecisionId: result.selectedDecisionId,
      selectedDecisionRevisionId: result.selectedDecisionRevisionId,
      context: result.context,
    });
  } catch (e) {
    return handleApiError(e, "agent.reflection.context");
  }
}
