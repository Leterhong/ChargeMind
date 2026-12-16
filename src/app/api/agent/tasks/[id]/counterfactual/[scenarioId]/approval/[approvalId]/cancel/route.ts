import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { cancelStrategyApproval } from "@/lib/agent/execution/strategy-approval";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string; approvalId: string }> }) {
  try {
    const session = await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId, approvalId } = await ctx.params;
    await assertTaskAccess(req, id);
    const approval = await cancelStrategyApproval({ taskId: id, cityAdcode: city, scenarioId, approvalId });
    const meta = clientMeta(req);
    await audit("strategy.approval.cancel", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { taskId: id, scenarioId, approvalId, city } });
    return ok({ approval, cancelled: true });
  } catch (e) {
    return handleApiError(e, "agent.strategy.approval.cancel");
  }
}
