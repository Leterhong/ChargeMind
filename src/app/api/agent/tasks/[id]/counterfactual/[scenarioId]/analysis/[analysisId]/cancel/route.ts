import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { cancelCounterfactualAnalysis } from "@/lib/agent/counterfactual/counterfactual-engine";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ reason: z.string().max(500).optional() }).passthrough();

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string; analysisId: string }> }) {
  try {
    const session = await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId, analysisId } = await ctx.params;
    await assertTaskAccess(req, id);
    let body: unknown = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      throw Errors.invalid(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    const analysis = await cancelCounterfactualAnalysis({
      taskId: id,
      cityAdcode: city,
      scenarioId,
      analysisId,
      reason: parsed.data.reason,
      actor: session.sub,
    });
    return ok({ analysis, cancelled: true });
  } catch (e) {
    return handleApiError(e, "agent.counterfactual.cancel");
  }
}
