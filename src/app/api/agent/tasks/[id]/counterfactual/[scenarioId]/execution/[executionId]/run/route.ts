import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { runStrategyExecution } from "@/lib/agent/execution/strategy-execution";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string; executionId: string }> }) {
  try {
    const session = await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId, executionId } = await ctx.params;
    await assertTaskAccess(req, id);
    const result = await runStrategyExecution({ taskId: id, cityAdcode: city, scenarioId, executionId });
    if (result.executed) {
      const meta = clientMeta(req);
      await audit("strategy.execution.run", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { taskId: id, scenarioId, executionId, city, status: result.execution.status } });
    }
    return ok(result);
  } catch (e) {
    return handleApiError(e, "agent.strategy.execution.run");
  }
}
