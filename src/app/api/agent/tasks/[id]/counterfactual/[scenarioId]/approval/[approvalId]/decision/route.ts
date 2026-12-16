import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { decideStrategyApproval } from "@/lib/agent/execution/strategy-approval";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const decisionSchema = z.object({
  action: z.enum(["approve", "reject"]),
  note: z.string().max(2000).optional(),
}).passthrough();

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string; approvalId: string }> }) {
  try {
    const session = await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId, approvalId } = await ctx.params;
    await assertTaskAccess(req, id);
    const body = await req.json().catch(() => null);
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) throw Errors.invalid(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const result = await decideStrategyApproval({
      taskId: id,
      cityAdcode: city,
      scenarioId,
      approvalId,
      action: parsed.data.action,
      note: parsed.data.note,
      decidedBy: session.sub,
    });
    if (result.changed) {
      const meta = clientMeta(req);
      await audit("strategy.approval.decision", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { taskId: id, scenarioId, approvalId, action: parsed.data.action, city } });
    }
    return ok(result);
  } catch (e) {
    return handleApiError(e, "agent.strategy.approval.decision");
  }
}
