import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getStrategyHypotheses } from "@/services/strategy-read";

export const dynamic = "force-dynamic";

/** 获取调查假设列表（含支持/反对证据与结论） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    return ok(await getStrategyHypotheses(id, city));
  } catch (e) {
    return handleApiError(e, "agent.strategy.hypotheses");
  }
}
