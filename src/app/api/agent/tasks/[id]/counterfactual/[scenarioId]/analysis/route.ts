import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { assertTaskAccess } from "@/lib/access-control";
import {
  getCounterfactualAnalysis,
  listCounterfactualAnalyses,
} from "@/lib/agent/counterfactual/counterfactual-scenario";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  version: z.coerce.number().int().min(1).max(1_000_000).optional(),
});

export async function GET(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId } = await ctx.params;
    await assertTaskAccess(req, id);
    const parsed = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams.entries()));
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      const { Errors } = await import("@/lib/errors");
      throw Errors.invalid(msg);
    }
    const analysis = await getCounterfactualAnalysis({
      taskId: id,
      cityAdcode: city,
      scenarioId,
      version: parsed.data.version,
    });
    const versions = await listCounterfactualAnalyses({ taskId: id, cityAdcode: city, scenarioId });
    return ok({ analysis, versions });
  } catch (e) {
    return handleApiError(e, "agent.counterfactual.analysis");
  }
}
