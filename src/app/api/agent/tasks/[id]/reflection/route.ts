import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { generateDeterministicReflection, getLatestReflection, listReflectionVersions } from "@/services/strategy-reflection";

export const dynamic = "force-dynamic";

/** 读取任务级最新确定性复盘（不存在时返回 null，不自动生成）。 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    const [reflection, versions] = await Promise.all([
      getLatestReflection({ taskId: id, cityAdcode: city }),
      listReflectionVersions({ taskId: id, cityAdcode: city }),
    ]);
    return ok({ reflection, ...versions });
  } catch (e) {
    return handleApiError(e, "agent.reflection.get");
  }
}

/** 生成任务级确定性复盘。重复请求同输入幂等；不接受前端指定 version/evidenceIds。 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    const result = await generateDeterministicReflection({ taskId: id, cityAdcode: city, kind: "task_complete" });
    return ok(result);
  } catch (e) {
    return handleApiError(e, "agent.reflection.generate");
  }
}
