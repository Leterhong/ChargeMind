import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { requireCurrentCity } from "@/lib/spatial-api-helpers";
import type { SpatialAnalysisPayload } from "@/services/spatial-engine-service";

export const dynamic = "force-dynamic";

/**
 * 按结果 id 查询（仅当前城市可读）。
 * 返回体与 /api/spatial/analysis 保持一致（payload 平铺 + id），前端可直接复用。
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const current = await requireCurrentCity(null);
    const { id } = await params;
    const row = await prisma.spatialAnalysisResult.findUnique({ where: { id } });
    if (!row) throw Errors.notFound("空间分析结果");
    if (row.cityAdcode !== current) throw Errors.forbidden("结果不属于当前城市");

    const payload = row.result as unknown as SpatialAnalysisPayload;
    return ok({
      ...payload,
      id: row.id,
      dataFingerprint: row.dataFingerprint || payload.dataFingerprint,
      dataCompleteness: payload.dataCompleteness ?? row.completeness,
      cached: true,
      createdAt: row.createdAt,
    });
  } catch (e) {
    return handleApiError(e, "spatial.result.get");
  }
}
