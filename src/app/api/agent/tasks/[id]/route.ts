import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getAgentTaskDetail, cancelAgentTask, retryAgentTask } from "@/lib/ai-agent/executor";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    const detail = await getAgentTaskDetail(id, city);
    return ok(detail);
  } catch (e) {
    return handleApiError(e, "agent.tasks.detail");
  }
}

/** 取消任务（运行中/排队中） */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    const detail = await getAgentTaskDetail(id, city);
    if (detail.cityAdcode !== city) throw new Error("unreachable");
    const r = await cancelAgentTask(id);
    return ok(r);
  } catch (e) {
    return handleApiError(e, "agent.tasks.cancel");
  }
}

/** 重试失败/取消的任务 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    await getAgentTaskDetail(id, city);
    const r = await retryAgentTask(id);
    return ok(r);
  } catch (e) {
    return handleApiError(e, "agent.tasks.retry");
  }
}
