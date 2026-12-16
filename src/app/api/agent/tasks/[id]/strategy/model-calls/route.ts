import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getStrategyModelCalls } from "@/services/strategy-read";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 获取 AI 策略调用审计（原始输出、校验结果、是否采纳、token、耗时） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    return ok(await getStrategyModelCalls(id, city));
  } catch (e) {
    return handleApiError(e, "agent.strategy.model-calls");
  }
}
