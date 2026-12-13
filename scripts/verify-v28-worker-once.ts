import { prisma } from "@/lib/prisma";
import { createTask } from "@/services/collection";
import { runWorkerLoop } from "@/services/collection-worker";

async function main() {
  const city = "440300";
  const district = process.env.TEST_DISTRICT ?? "440304";
  const task = await createTask({ cityAdcode: city, districtAdcode: district, categories: ["charging_station"] });
  console.log("created", task.id, task.totalUnits, task.status);
  await runWorkerLoop({ once: true });
  const after = await prisma.collectionTask.findUnique({ where: { id: task.id } });
  const checkpoints = await prisma.collectionCheckpoint.count({ where: { taskId: task.id } });
  console.log("after", { status: after?.status, cursor: after?.cursor, total: after?.totalUnits, done: after?.doneUnits, failed: after?.failedUnits, upserted: after?.poiUpserted, checkpoints });
  const worker = await prisma.collectionWorker.findFirst({ orderBy: { startedAt: "desc" } });
  console.log("worker", worker?.status, worker?.processed, worker?.heartbeatAt?.toISOString());
  await prisma.$disconnect();
}
void main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exitCode = 1; });
