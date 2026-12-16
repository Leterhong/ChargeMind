import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getStrategyFactChain } from "@/services/strategy-fact-chain";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 读取任务级策略事实链：任务 → 工具 → 证据 → 假设 → 决策，并给出完整性检查。 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    return ok(await getStrategyFactChain(id, city));
  } catch (e) {
    return handleApiError(e, "agent.strategy.fact_chain");
  }
}
