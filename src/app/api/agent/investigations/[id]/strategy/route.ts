import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { prisma } from "@/lib/prisma";
import { getStrategyDetail } from "@/services/strategy-read";
import { assertInvestigationAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 获取投资调查最新版本的策略详情（跨版本入口；历史版本用任务级接口） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    await assertInvestigationAccess(req, id, city);
    const inv = await prisma.investigation.findUnique({ where: { id }, select: { cityAdcode: true } });
    if (!inv) throw Errors.notFound("投资调查");
    if (inv.cityAdcode !== city) throw Errors.forbidden("调查不属于当前城市");
    const task = await prisma.agentTask.findFirst({
      where: { investigationId: id, strategyPlan: { isNot: null } },
      orderBy: { revision: "desc" },
      select: { id: true },
    });
    if (!task) throw Errors.notFound("该调查尚无策略计划");
    return ok({ taskId: task.id, ...(await getStrategyDetail(task.id, city)) });
  } catch (e) {
    return handleApiError(e, "agent.investigation.strategy");
  }
}
