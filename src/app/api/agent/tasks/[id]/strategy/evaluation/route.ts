import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getDeterministicEvaluation } from "@/services/strategy-reflection";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 读取任务级确定性策略指标（不落库、不调用 AI）。 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    return ok(await getDeterministicEvaluation(id, city));
  } catch (e) {
    return handleApiError(e, "agent.strategy.evaluation");
  }
}
