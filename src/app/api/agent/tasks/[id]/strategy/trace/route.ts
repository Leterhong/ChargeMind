import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getStrategyTrace } from "@/services/strategy-read";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 获取完整调查轨迹（按时间排序：策略→任务→工具→假设→调整→决策） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    return ok(await getStrategyTrace(id, city));
  } catch (e) {
    return handleApiError(e, "agent.strategy.trace");
  }
}
