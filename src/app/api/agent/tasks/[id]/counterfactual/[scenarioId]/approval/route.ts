import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { createStrategyApproval, listStrategyApprovals } from "@/lib/agent/execution/strategy-approval";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  analysisId: z.string().min(1),
  executionLimits: z.object({
    allowScopeExpansion: z.boolean().optional(),
    maxToolCalls: z.number().int().min(1).max(28).optional(),
    maxDurationMs: z.number().int().min(30_000).max(600_000).optional(),
  }).optional(),
  expiresAt: z.string().datetime().optional(),
}).passthrough();

export async function GET(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId } = await ctx.params;
    await assertTaskAccess(req, id);
    return ok({ approvals: await listStrategyApprovals({ taskId: id, cityAdcode: city, scenarioId }) });
  } catch (e) {
    return handleApiError(e, "agent.strategy.approval.list");
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string }> }) {
  try {
    const session = await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId } = await ctx.params;
    await assertTaskAccess(req, id);
    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) throw Errors.invalid(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const result = await createStrategyApproval({
      taskId: id,
      cityAdcode: city,
      scenarioId,
      analysisId: parsed.data.analysisId,
      requestedBy: session.sub,
      executionLimits: parsed.data.executionLimits,
      expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
    });
    if (result.created) {
      const meta = clientMeta(req);
      await audit("strategy.approval.create", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { taskId: id, scenarioId, approvalId: result.approval.id, analysisId: result.approval.analysisId, city } });
    }
    return ok(result, { status: result.created ? 201 : 200 });
  } catch (e) {
    return handleApiError(e, "agent.strategy.approval.create");
  }
}
