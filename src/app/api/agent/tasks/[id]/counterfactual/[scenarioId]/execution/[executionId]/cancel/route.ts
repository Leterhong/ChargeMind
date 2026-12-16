import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { cancelStrategyExecution } from "@/lib/agent/execution/strategy-execution";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string; executionId: string }> }) {
  try {
    const session = await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId, executionId } = await ctx.params;
    await assertTaskAccess(req, id);
    const execution = await cancelStrategyExecution({ taskId: id, cityAdcode: city, scenarioId, executionId });
    const meta = clientMeta(req);
    await audit("strategy.execution.cancel", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { taskId: id, scenarioId, executionId, city } });
    return ok({ execution, cancelled: true });
  } catch (e) {
    return handleApiError(e, "agent.strategy.execution.cancel");
  }
}
