/**
 * V2.8 独立采集 Worker。必须由服务器进程运行，不依赖浏览器/Next.js 请求。
 * 运行：npx tsx scripts/collection-worker.ts
 */
import { runWorkerLoop, requestWorkerStop } from "@/services/collection-worker";
import { logger } from "@/lib/logger";

process.on("SIGTERM", () => {
  logger.info("collection_worker_sigterm");
  requestWorkerStop();
});
process.on("SIGINT", () => {
  logger.info("collection_worker_sigint");
  requestWorkerStop();
});

runWorkerLoop().catch((e) => {
  logger.error("collection_worker_crashed", { err: e });
  process.exitCode = 1;
});
