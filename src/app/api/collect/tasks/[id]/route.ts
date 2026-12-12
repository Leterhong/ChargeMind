import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getTask, retryTask } from "@/services/collection";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/** 任务详情。 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await params;
    const task = await getTask(id);
    if (!task) throw Errors.notFound("采集任务");
    return ok({ task });
  } catch (e) {
    return handleApiError(e, "collect.task.get");
  }
}

/**
 * 重试任务：interrupted 从游标续跑；failed/partial/cancelled 从 0 幂等重跑整城。
 * （失败单元可能分散在游标之前，只续跑会漏掉它们。）
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await params;
    await retryTask(id);
    return ok({ retried: id });
  } catch (e) {
    return handleApiError(e, "collect.task.retry");
  }
}

/** 取消任务（仅排队/运行中）。 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await params;
    const task = await getTask(id);
    if (!task) throw Errors.notFound("采集任务");
    if (task.status !== "queued" && task.status !== "running") throw Errors.invalid(`任务状态 ${task.status} 不可取消`);
    await prisma.collectionTask.update({ where: { id }, data: { status: "cancelled", finishedAt: new Date() } });
    return ok({ cancelled: id });
  } catch (e) {
    return handleApiError(e, "collect.task.cancel");
  }
}
