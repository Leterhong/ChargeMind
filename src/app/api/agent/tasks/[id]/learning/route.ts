import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { listStrategyLearningRecords } from "@/lib/agent/execution/strategy-learning";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const status = new URL(req.url).searchParams.get("status");
    return ok({ records: await listStrategyLearningRecords({ taskId: id, cityAdcode: city, status }) });
  } catch (e) {
    return handleApiError(e, "agent.strategy.learning.list");
  }
}
