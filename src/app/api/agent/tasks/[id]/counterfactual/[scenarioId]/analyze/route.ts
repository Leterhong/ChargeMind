import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { generateCounterfactualAnalysis } from "@/lib/agent/counterfactual/counterfactual-engine";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const analyzeSchema = z.object({
  forceNewVersion: z.boolean().optional(),
}).passthrough();

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId } = await ctx.params;
    await assertTaskAccess(req, id);
    let body: unknown = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const parsed = analyzeSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      const { Errors } = await import("@/lib/errors");
      throw Errors.invalid(msg);
    }
    const result = await generateCounterfactualAnalysis({
      taskId: id,
      cityAdcode: city,
      scenarioId,
      forceNewVersion: parsed.data.forceNewVersion,
    });
    return ok({
      analysis: result.analysis,
      created: result.created,
      status: result.status,
      duplicate: result.duplicate,
    });
  } catch (e) {
    return handleApiError(e, "agent.counterfactual.analyze");
  }
}
