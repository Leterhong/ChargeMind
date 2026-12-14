import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getStrategyAdjustments } from "@/services/strategy-read";

export const dynamic = "force-dynamic";

/** 获取策略调整历史（调整前后、触发证据、原因） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    return ok(await getStrategyAdjustments(id, city));
  } catch (e) {
    return handleApiError(e, "agent.strategy.adjustments");
  }
}
