import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, audit, clientMeta } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { createStrategyExecution, listStrategyExecutions } from "@/lib/agent/execution/strategy-execution";

export const dynamic = "force-dynamic";

const createSchema = z.object({ approvalId: z.string().min(1) }).passthrough();

export async function GET(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string }> }) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId } = await ctx.params;
    return ok({ executions: await listStrategyExecutions({ taskId: id, cityAdcode: city, scenarioId }) });
  } catch (e) {
    return handleApiError(e, "agent.strategy.execution.list");
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string; scenarioId: string }> }) {
  try {
    const session = await requireAdmin(req);
    const city = await getCurrentCityKey();
    const { id, scenarioId } = await ctx.params;
    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) throw Errors.invalid(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const result = await createStrategyExecution({
      taskId: id,
      cityAdcode: city,
      scenarioId,
      approvalId: parsed.data.approvalId,
      createdBy: session.sub,
    });
    if (result.created) {
      const meta = clientMeta(req);
      await audit("strategy.execution.create", { ip: meta.ip, userAgent: meta.userAgent, detail: { taskId: id, scenarioId, approvalId: parsed.data.approvalId, executionId: result.execution.id, city, status: result.execution.status } });
    }
    return ok(result, { status: result.created ? 201 : 200 });
  } catch (e) {
    return handleApiError(e, "agent.strategy.execution.create");
  }
}
