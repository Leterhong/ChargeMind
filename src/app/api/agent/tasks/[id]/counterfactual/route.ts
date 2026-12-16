import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { COUNTERFACTUAL_SCENARIO_TYPES } from "@/lib/agent/counterfactual/counterfactual-types";
import { assertTaskAccess } from "@/lib/access-control";
import {
  createCounterfactualScenario,
  listCounterfactualScenarios,
  toScenarioDto,
} from "@/lib/agent/counterfactual/counterfactual-scenario";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  sourceReflectionId: z.string().min(1).max(80),
  scenarioType: z.enum(COUNTERFACTUAL_SCENARIO_TYPES),
  title: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  assumptions: z.array(z.string().max(1000)).max(20).optional(),
  constraints: z.array(z.string().max(1000)).max(20).optional(),
});

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const rows = await listCounterfactualScenarios({ taskId: id, cityAdcode: city });
    return ok({ taskId: id, cityAdcode: city, scenarios: rows.map(toScenarioDto) });
  } catch (e) {
    return handleApiError(e, "agent.counterfactual.list");
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    let body: unknown = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      const { Errors } = await import("@/lib/errors");
      throw Errors.invalid(msg);
    }
    const result = await createCounterfactualScenario({
      taskId: id,
      cityAdcode: city,
      sourceReflectionId: parsed.data.sourceReflectionId,
      scenarioType: parsed.data.scenarioType,
      title: parsed.data.title,
      description: parsed.data.description,
      assumptions: parsed.data.assumptions,
      constraints: parsed.data.constraints,
    });
    return ok({ scenario: toScenarioDto(result.scenario), created: result.created });
  } catch (e) {
    return handleApiError(e, "agent.counterfactual.create");
  }
}
