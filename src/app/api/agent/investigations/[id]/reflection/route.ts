import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { generateDeterministicReflection, getLatestReflection, listReflectionVersions } from "@/services/strategy-reflection";
import { assertInvestigationAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 读取调查级最新确定性复盘（仅调查已有任务时可用）。 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    await assertInvestigationAccess(req, id, city);
    const [reflection, versions] = await Promise.all([
      getLatestReflection({ investigationId: id, cityAdcode: city }),
      listReflectionVersions({ investigationId: id, cityAdcode: city }),
    ]);
    return ok({ reflection, ...versions });
  } catch (e) {
    return handleApiError(e, "agent.investigation.reflection.get");
  }
}

/** 生成调查级确定性复盘。旧任务 investigationId 为空时只能走任务级复盘。 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    await assertInvestigationAccess(req, id, city);
    const result = await generateDeterministicReflection({ investigationId: id, cityAdcode: city, kind: "investigation_complete" });
    return ok(result);
  } catch (e) {
    return handleApiError(e, "agent.investigation.reflection.generate");
  }
}
