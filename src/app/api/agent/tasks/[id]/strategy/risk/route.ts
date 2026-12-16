import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getStrategyRisk } from "@/services/strategy-read";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 获取风险研判（优势/劣势/风险/反向证据/未验证事项） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    return ok(await getStrategyRisk(id, city));
  } catch (e) {
    return handleApiError(e, "agent.strategy.risk");
  }
}
