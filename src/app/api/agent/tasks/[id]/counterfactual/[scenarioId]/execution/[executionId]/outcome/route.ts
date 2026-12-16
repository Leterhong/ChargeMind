import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getStrategyExecution } from "@/lib/agent/execution/strategy-execution";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string; executionId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId, executionId } = await ctx.params;
    await assertTaskAccess(req, id);
    const result = await getStrategyExecution({ taskId: id, cityAdcode: city, scenarioId, executionId });
    return ok({ outcome: result.outcome, effectiveness: result.effectiveness, learningRecords: result.learningRecords });
  } catch (e) {
    return handleApiError(e, "agent.strategy.execution.outcome");
  }
}
