import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { requireCurrentCity } from "@/lib/spatial-api-helpers";
import { resultToCsv, resultToGeoJson, type SpatialAnalysisPayload } from "@/services/spatial-engine-service";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  resultId: z.string().min(1).max(64),
  format: z.enum(["csv", "geojson"]).default("csv"),
});

/**
 * 导出空间分析结果（CSV / GeoJSON）。
 * - 只导出当前城市的结果；
 * - CSV 带 BOM（Excel 友好），并在表头注释里携带口径与限制；
 * - 文件名包含城市 adcode 与算法版本，便于归档。
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const current = await requireCurrentCity(null);
    const url = new URL(req.url);
    const q = querySchema.parse(Object.fromEntries(url.searchParams));

    const row = await prisma.spatialAnalysisResult.findUnique({ where: { id: q.resultId } });
    if (!row) throw Errors.notFound("空间分析结果");
    if (row.cityAdcode !== current) throw Errors.forbidden("结果不属于当前城市");

    const payload = row.result as unknown as SpatialAnalysisPayload;
    const baseName = `chargemind_${row.kind}_${row.cityAdcode}_${row.algorithmVersion}`;

    if (q.format === "csv") {
      const csv = resultToCsv(payload);
      return new Response(csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${baseName}.csv"`,
        },
      });
    }

    const geojson = resultToGeoJson(payload);
    return new Response(JSON.stringify(geojson, null, 2), {
      headers: {
        "Content-Type": "application/geo+json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${baseName}.geojson"`,
      },
    });
  } catch (e) {
    return handleApiError(e, "spatial.export");
  }
}
