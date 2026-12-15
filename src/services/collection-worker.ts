import os from "node:os";
import { prisma } from "@/lib/prisma";
import { processTask, createTask } from "@/services/collection";
import { getQuota } from "@/services/collection-quota";
import { logger } from "@/lib/logger";

const LEASE_MS = 5 * 60 * 1000;
const WORKER_POLL_MS = 2000;
const HEARTBEAT_MS = 20_000;
let stopRequested = false;

export function requestWorkerStop() {
  stopRequested = true;
}

export async function registerWorker(workerId: string) {
  return prisma.collectionWorker.upsert({
    where: { id: workerId },
    update: { status: "running", heartbeatAt: new Date(), pid: process.pid, hostname: os.hostname() },
    create: { id: workerId, name: `worker-${workerId.slice(0, 8)}`, hostname: os.hostname(), pid: process.pid, status: "running" },
  });
}

export async function workerHeartbeat(workerId: string, currentTaskId?: string | null) {
  await prisma.collectionWorker.update({ where: { id: workerId }, data: { heartbeatAt: new Date(), status: "running", currentTaskId: currentTaskId ?? null } }).catch(() => undefined);
  if (currentTaskId) {
    await prisma.collectionTask.updateMany({
      where: { id: currentTaskId, workerId, status: "running" },
      data: { leaseUntil: new Date(Date.now() + LEASE_MS), heartbeatAt: new Date() },
    }).catch(() => undefined);
  }
}

/** 回收租约过期的 running 任务；旧版本无租约的 running 任务标记 interrupted。 */
export async function recoverExpiredLeases(): Promise<number> {
  const now = new Date();
  const stale = await prisma.collectionTask.findMany({
    where: { status: "running", OR: [{ leaseUntil: { lt: now } }, { leaseUntil: null, heartbeatAt: { lt: new Date(Date.now() - LEASE_MS) } }] },
    select: { id: true, cursor: true, doneUnits: true, totalUnits: true },
  });
  if (stale.length === 0) return 0;
  for (const t of stale) {
    await prisma.collectionTask.update({
      where: { id: t.id },
      data: { status: "queued", workerId: null, leaseUntil: null, lastError: "worker lease expired; requeued at checkpoint", errorSummary: [{ note: `租约过期，自动从 checkpoint 恢复（cursor=${t.cursor}/${t.totalUnits}）` }] },
    });
  }
  return stale.length;
}

/** 原子领取一个待执行任务。多 Worker 通过 SKIP LOCKED 不会领取同一任务。 */
export async function claimTask(workerId: string): Promise<{ id: string } | null> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    WITH candidate AS (
      SELECT id FROM "CollectionTask"
      WHERE status IN ('queued', 'waiting_quota')
        AND ("leaseUntil" IS NULL OR "leaseUntil" < now())
        AND (attempts < "maxAttempts" OR status = 'waiting_quota')
      ORDER BY priority DESC, "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "CollectionTask" t
    SET status = 'running',
        "workerId" = ${workerId},
        "leaseUntil" = now() + interval '5 minutes',
        "heartbeatAt" = now(),
        attempts = attempts + 1,
        "startedAt" = COALESCE(t."startedAt", now()),
        "lastError" = NULL
    FROM candidate
    WHERE t.id = candidate.id
    RETURNING t.id
  `;
  return rows[0] ?? null;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 按计划创建采集任务（只创建 queued，仍由 Worker 领取）。 */
export async function createDueScheduledTasks(limit = 3): Promise<number> {
  const due = await prisma.collectionSchedule.findMany({ where: { enabled: true, nextRunAt: { lte: new Date() } }, orderBy: { nextRunAt: "asc" }, take: limit });
  let created = 0;
  for (const s of due) {
    try {
      await createTask({ cityAdcode: s.cityAdcode, districtAdcode: s.districtAdcode ?? undefined, categories: (s.categories as string[]) ?? [] });
      const next = new Date();
      if (s.cadence === "weekly") next.setDate(next.getDate() + 7);
      else next.setDate(next.getDate() + 1);
      await prisma.collectionSchedule.update({ where: { id: s.id }, data: { lastRunAt: new Date(), nextRunAt: next } });
      created += 1;
    } catch (e) {
      await prisma.collectionSchedule.update({ where: { id: s.id }, data: { lastRunAt: new Date(), nextRunAt: new Date(Date.now() + 3600_000) } }).catch(() => undefined);
      logger.warn("collection_schedule_create_failed", { id: s.id, err: e });
    }
  }
  return created;
}

export async function runWorkerLoop(opts?: { once?: boolean }): Promise<void> {
  const workerId = `${os.hostname()}-${process.pid}`;
  await registerWorker(workerId);
  let current: string | null = null;
  const heartbeat = setInterval(() => void workerHeartbeat(workerId, current), HEARTBEAT_MS);
  try {
    while (!stopRequested) {
      await recoverExpiredLeases().catch(() => undefined);
      await createDueScheduledTasks().catch(() => undefined);
      const task = await claimTask(workerId);
      if (!task) {
        if (opts?.once) break;
        await sleep(WORKER_POLL_MS);
        continue;
      }
      current = task.id;
      const attemptNo = await prisma.collectionTask.findUnique({ where: { id: task.id }, select: { attempts: true } }).then((t) => t?.attempts ?? 1);
      const attempt = await prisma.collectionAttempt.create({ data: { taskId: task.id, workerId, attemptNo, status: "running" } });
      await workerHeartbeat(workerId, current);
      try {
        await processTask(task.id);
        const t = await prisma.collectionTask.findUnique({ where: { id: task.id }, select: { status: true } });
        await prisma.collectionAttempt.update({ where: { id: attempt.id }, data: { status: t?.status === "succeeded" || t?.status === "partial" ? "completed" : t?.status ?? "unknown", finishedAt: new Date() } });
        await prisma.collectionWorker.update({ where: { id: workerId }, data: { processed: { increment: 1 } } });
      } catch (e) {
        const msg = e instanceof Error ? e.message : "worker task error";
        logger.error("collection_worker_task_error", { taskId: task.id, err: e });
        await prisma.collectionTask.update({ where: { id: task.id }, data: { status: "failed", lastError: msg, finishedAt: new Date(), workerId: null, leaseUntil: null } }).catch(() => undefined);
        await prisma.collectionAttempt.update({ where: { id: attempt.id }, data: { status: "failed", error: msg, finishedAt: new Date() } }).catch(() => undefined);
      }
      current = null;
      if (opts?.once) break;
    }
  } finally {
    clearInterval(heartbeat);
    if (current && stopRequested) {
      await prisma.collectionTask.updateMany({ where: { id: current, workerId }, data: { status: "queued", workerId: null, leaseUntil: null, lastError: "worker graceful shutdown" } }).catch(() => undefined);
    }
    await prisma.collectionWorker.update({ where: { id: workerId }, data: { status: "stopped", currentTaskId: null } }).catch(() => undefined);
  }
}

export async function workerStatus() {
  const [workers, quota, queue] = await Promise.all([
    prisma.collectionWorker.findMany({ orderBy: { heartbeatAt: "desc" }, take: 5 }),
    getQuota(),
    prisma.collectionTask.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  return {
    workers: workers.map((w) => ({ ...w, heartbeatAt: w.heartbeatAt.toISOString(), startedAt: w.startedAt.toISOString(), updatedAt: w.updatedAt.toISOString() })),
    quota,
    queue: Object.fromEntries(queue.map((q) => [q.status, q._count._all])),
    healthy: workers.some((w) => w.status === "running" && Date.now() - w.heartbeatAt.getTime() < 60_000),
  };
}
