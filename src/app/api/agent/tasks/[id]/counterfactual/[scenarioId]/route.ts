import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCounterfactualScenario, toScenarioDto } from "@/lib/agent/counterfactual/counterfactual-scenario";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId } = await ctx.params;
    const scenario = await getCounterfactualScenario({ taskId: id, cityAdcode: city, scenarioId });
    return ok({ scenario: toScenarioDto(scenario) });
  } catch (e) {
    return handleApiError(e, "agent.counterfactual.scenario");
  }
}
