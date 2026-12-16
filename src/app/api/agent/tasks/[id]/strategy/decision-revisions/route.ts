import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { listDecisionRevisions } from "@/services/decision-history";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 读取任务决策历史快照（追加式，按 revision 升序）。 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    return ok(await listDecisionRevisions(id, city));
  } catch (e) {
    return handleApiError(e, "agent.decision.revisions");
  }
}
