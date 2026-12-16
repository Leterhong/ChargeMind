import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { requireCurrentCity } from "@/lib/spatial-api-helpers";
import { cancelSpatialTask, retrySpatialTask } from "@/services/spatial-engine-service";
import { assertOwned, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

async function loadTask(id: string, currentCity: string) {
  const task = await prisma.spatialAnalysisTask.findUnique({ where: { id } });
  if (!task) throw Errors.notFound("空间分析任务");
  if (task.cityAdcode !== currentCity) throw Errors.forbidden("任务不属于当前城市");
  return task;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin(req);
    const current = await requireCurrentCity(null);
    const { id } = await params;
    const task = await loadTask(id, current);
    assertOwned(session, await requireOwnerKey(req), task.ownerKey, "无权访问该空间分析任务");
    return ok({ task });
  } catch (e) {
    return handleApiError(e, "spatial.task.get");
  }
}

/** 重试：失败/取消的任务重新入队 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin(req);
    const current = await requireCurrentCity(null);
    const { id } = await params;
    const loaded = await loadTask(id, current);
    assertOwned(session, await requireOwnerKey(req), loaded.ownerKey, "无权访问该空间分析任务");
    const task = await retrySpatialTask(id);
    return ok({ task });
  } catch (e) {
    return handleApiError(e, "spatial.task.retry");
  }
}

/** 取消：排队/运行中的任务（计算是同步 CPU 任务，取消在计算前后生效） */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin(req);
    const current = await requireCurrentCity(null);
    const { id } = await params;
    const loaded = await loadTask(id, current);
    assertOwned(session, await requireOwnerKey(req), loaded.ownerKey, "无权访问该空间分析任务");
    const task = await cancelSpatialTask(id);
    return ok({ task });
  } catch (e) {
    return handleApiError(e, "spatial.task.cancel");
  }
}
