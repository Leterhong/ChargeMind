import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { prisma } from "@/lib/prisma";
import { retryAgentTask } from "@/lib/ai-agent/executor";
import { getStrategyDetail } from "@/services/strategy-read";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 获取策略详情（计划/任务/假设/调整/决策/轨迹） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    return ok(await getStrategyDetail(id, city));
  } catch (e) {
    return handleApiError(e, "agent.strategy.detail");
  }
}

/**
 * 创建/重建策略并执行。
 * - 运行中/排队中：拒绝重复执行（防止重复写候选/证据）
 * - 失败/取消：按原任务重试（服务端重新生成策略计划）
 * - 已成功：返回既有策略，不重复跑
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    const task = await prisma.agentTask.findUnique({ where: { id }, select: { id: true, cityAdcode: true, status: true } });
    if (!task) throw Errors.notFound("智能体任务");
    if (task.cityAdcode !== city) throw Errors.forbidden("任务不属于当前城市");
    if (["queued", "running"].includes(task.status)) {
      throw Errors.invalid(`任务当前状态 ${task.status}，已在执行中，不能重复创建策略`);
    }
    if (task.status === "succeeded") {
      const detail = await getStrategyDetail(id, city);
      return ok({ executed: false, reason: "任务已完成，返回既有策略", detail });
    }
    const r = await retryAgentTask(id);
    return ok({ executed: true, status: r.status });
  } catch (e) {
    return handleApiError(e, "agent.strategy.create");
  }
}
