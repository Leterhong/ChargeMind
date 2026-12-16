import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdminOnly } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** 接口调用记录（验收追溯）：不含任何密钥字段。 */
export async function GET(req: Request) {
  try {
    await requireAdminOnly(req);
    const [logs, stats] = await Promise.all([
      prisma.apiCallLog.findMany({ orderBy: { createdAt: "desc" }, take: 100 }),
      prisma.apiCallLog.groupBy({ by: ["status"], _count: { _all: true } }),
    ]);
    return ok({
      stats: Object.fromEntries(stats.map((s) => [s.status, s._count._all])),
      logs: logs.map((l) => ({
        id: l.id,
        endpoint: l.endpoint,
        params: l.params,
        status: l.status,
        infocode: l.infocode,
        resultCount: l.resultCount,
        durationMs: l.durationMs,
        createdAt: l.createdAt.toISOString(),
      })),
    });
  } catch (e) {
    return handleApiError(e, "call-logs");
  }
}
