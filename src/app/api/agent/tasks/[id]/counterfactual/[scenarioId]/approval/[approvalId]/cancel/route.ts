import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin, audit, clientMeta } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { cancelStrategyApproval } from "@/lib/agent/execution/strategy-approval";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string; approvalId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId, approvalId } = await ctx.params;
    const approval = await cancelStrategyApproval({ taskId: id, cityAdcode: city, scenarioId, approvalId });
    const meta = clientMeta(req);
    await audit("strategy.approval.cancel", { ip: meta.ip, userAgent: meta.userAgent, detail: { taskId: id, scenarioId, approvalId, city } });
    return ok({ approval, cancelled: true });
  } catch (e) {
    return handleApiError(e, "agent.strategy.approval.cancel");
  }
}
