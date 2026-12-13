import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { requireCurrentCity } from "@/lib/spatial-api-helpers";
import type { OpportunityResult } from "@/lib/spatial-engine";
import type { SpatialAnalysisPayload } from "@/services/spatial-engine-service";

export const dynamic = "force-dynamic";

/**
 * 投资机会区域查询（当前城市最近一次 opportunity 结果）。
 * 不在此接口重新计算：无结果时返回 404 + 指引，由前端触发分析。
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const current = await requireCurrentCity(null);
    const row = await prisma.spatialAnalysisResult.findFirst({
      where: { cityAdcode: current, kind: "opportunity" },
      orderBy: { createdAt: "desc" },
    });
    if (!row) throw Errors.notFound("尚无投资机会分析结果，请先运行一次机会分析");

    const payload = row.result as unknown as SpatialAnalysisPayload;
    const result = payload.result as OpportunityResult;
    const persisted = await prisma.spatialOpportunityArea.findMany({
      where: { resultId: row.id },
      orderBy: { score: "desc" },
      take: 50,
    });

    return ok({
      resultId: row.id,
      cityAdcode: row.cityAdcode,
      algorithmVersion: row.algorithmVersion,
      dataFingerprint: row.dataFingerprint,
      completeness: row.completeness,
      createdAt: row.createdAt,
      areas: result.areas,
      persisted: persisted.map((p) => ({
        id: p.id,
        score: p.score,
        grade: p.grade,
        confidence: p.confidence,
        centerLng: p.centerLng,
        centerLat: p.centerLat,
        metrics: p.metrics,
      })),
      weights: result.weights,
      formula: result.formula,
      meta: result.meta,
    });
  } catch (e) {
    return handleApiError(e, "spatial.opportunities");
  }
}
