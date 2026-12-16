import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdminOnly } from "@/lib/auth";
import { getTask, retryTask } from "@/services/collection";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/** 任务详情：检查点/尝试/日志/Worker/配额。 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdminOnly(req);
    const { id } = await params;
    const task = await getTask(id);
    if (!task) throw Errors.notFound("采集任务");
    const [checkpoints, attempts, logs, worker, quota] = await Promise.all([
      prisma.collectionCheckpoint.findMany({ where: { taskId: id }, orderBy: { unitIndex: "asc" }, take: 200 }),
      prisma.collectionAttempt.findMany({ where: { taskId: id }, orderBy: { startedAt: "desc" }, take: 20 }),
      prisma.collectionLog.findMany({ where: { taskId: id }, orderBy: { createdAt: "desc" }, take: 100 }),
      task.workerId ? prisma.collectionWorker.findUnique({ where: { id: task.workerId } }) : null,
      prisma.dataSourceQuota.findUnique({ where: { id: "amap_webservice" } }),
    ]);
    return ok({ task, checkpoints, attempts, logs, worker, quota });
  } catch (e) {
    return handleApiError(e, "collect.task.get");
  }
}

const actionSchema = z.object({ action: z.enum(["retry", "pause", "resume"]).default("retry") });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdminOnly(req);
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const { action } = actionSchema.parse(body);
    const task = await getTask(id);
    if (!task) throw Errors.notFound("采集任务");
    if (action === "pause") {
      if (!["queued", "running", "waiting_quota"].includes(task.status)) throw Errors.invalid(`任务状态 ${task.status} 不可暂停`);
      await prisma.collectionTask.update({ where: { id }, data: { status: "paused", stopReason: "paused by admin" } });
      return ok({ paused: id });
    }
    if (action === "resume") {
      if (task.status !== "paused") throw Errors.invalid(`任务状态 ${task.status} 不可恢复`);
      await prisma.collectionTask.update({ where: { id }, data: { status: "queued", stopReason: null, lastError: null, attempts: 0 } });
      return ok({ resumed: id });
    }
    await retryTask(id);
    return ok({ retried: id });
  } catch (e) {
    return handleApiError(e, "collect.task.action");
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdminOnly(req);
    const { id } = await params;
    const task = await getTask(id);
    if (!task) throw Errors.notFound("采集任务");
    if (!["queued", "running", "waiting_quota", "paused"].includes(task.status)) throw Errors.invalid(`任务状态 ${task.status} 不可取消`);
    await prisma.collectionTask.update({ where: { id }, data: { status: "cancelled", finishedAt: new Date(), workerId: null, leaseUntil: null } });
    return ok({ cancelled: id });
  } catch (e) {
    return handleApiError(e, "collect.task.cancel");
  }
}
