import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getReflectionById } from "@/lib/agent/reflection/reflection-engine";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 读取单次复盘详情（含原始输出、校验错误与结构化结果）。 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string; reflectionId: string }> }) {
  try {
    await requireAdmin(req);
    const { id, reflectionId } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    const reflection = await getReflectionById({ reflectionId, taskId: id, cityAdcode: city });
    return ok({ reflection });
  } catch (e) {
    return handleApiError(e, "agent.reflection.detail");
  }
}
