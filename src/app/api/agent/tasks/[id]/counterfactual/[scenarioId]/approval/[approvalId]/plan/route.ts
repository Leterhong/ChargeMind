import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getApprovedExecutionPlan } from "@/lib/agent/execution/strategy-approval";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string; approvalId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId, approvalId } = await ctx.params;
    await assertTaskAccess(req, id);
    const plan = await getApprovedExecutionPlan({ taskId: id, cityAdcode: city, scenarioId, approvalId });
    return ok({ plan });
  } catch (e) {
    return handleApiError(e, "agent.strategy.approval.plan");
  }
}
