import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { parseNumberList, parseStringList, requireCurrentCity } from "@/lib/spatial-api-helpers";
import { runSpatialAnalysis, SPATIAL_KINDS, type SpatialKind, type SpatialParams } from "@/services/spatial-engine-service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const querySchema = z.object({
  kind: z.enum(SPATIAL_KINDS as [SpatialKind, ...SpatialKind[]]),
  cityAdcode: z.string().regex(/^\d{6}$/).optional(),
  gridM: z.coerce.number().int().optional(),
  radiusM: z.coerce.number().int().min(200).max(3000).optional(),
  radii: z.string().max(80).optional(),
  lng: z.coerce.number().optional(),
  lat: z.coerce.number().optional(),
  categories: z.string().max(300).optional(),
  force: z.enum(["0", "1"]).optional(),
  wDemand: z.coerce.number().min(0).max(1).optional(),
  wSupply: z.coerce.number().min(0).max(1).optional(),
  wCompetition: z.coerce.number().min(0).max(1).optional(),
  wCompleteness: z.coerce.number().min(0).max(1).optional(),
});

/**
 * 同步空间分析（带缓存）。
 *
 * GET /api/spatial/analysis?kind=coverage&radiusM=1000&gridM=500
 * - kind: coverage | density | competition | blindspots | opportunity
 * - 只能分析当前城市（传其他 cityAdcode → 403）
 * - 缓存键 = 城市 + 数据指纹 + 归一化参数 + 算法版本；数据更新后自然失效
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const q = querySchema.parse(Object.fromEntries(url.searchParams));
    const city = await requireCurrentCity(q.cityAdcode);

    const weights =
      q.wDemand !== undefined || q.wSupply !== undefined || q.wCompetition !== undefined || q.wCompleteness !== undefined
        ? { demand: q.wDemand ?? 0, supplyGap: q.wSupply ?? 0, competition: q.wCompetition ?? 0, completeness: q.wCompleteness ?? 0 }
        : undefined;

    const params: SpatialParams = {
      radii: parseNumberList(q.radii),
      gridM: q.gridM,
      radiusM: q.radiusM,
      target: q.lng !== undefined && q.lat !== undefined ? { lng: q.lng, lat: q.lat } : undefined,
      categories: parseStringList(q.categories),
      force: q.force === "1",
      weights,
    };

    const payload = await runSpatialAnalysis(city, q.kind, params);
    return ok(payload);
  } catch (e) {
    return handleApiError(e, "spatial.analysis");
  }
}
