import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getStrategyLearningRecord } from "@/lib/agent/execution/strategy-learning";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string; learningId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, learningId } = await ctx.params;
    return ok({ record: await getStrategyLearningRecord({ taskId: id, cityAdcode: city, learningId }) });
  } catch (e) {
    return handleApiError(e, "agent.strategy.learning.detail");
  }
}
