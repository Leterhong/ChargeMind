import { ok, handleApiError } from "@/lib/errors";
import { chargingDistribution, coverageAnalysis, coverageBlindspots } from "@/services/spatial-analysis";
import { requireAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * 充电设施分布 + 网格覆盖分析 + 多半径盲区识别。
 * 参数：lng / lat / spanM / cellM / radii（逗号分隔，默认 500,1000,3000）
 * 全部结果携带 caliber 与 limitations，前端必须原样展示口径。
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const lng = Number(url.searchParams.get("lng") ?? "113.9535");
    const lat = Number(url.searchParams.get("lat") ?? "22.5355");
    const spanM = Number(url.searchParams.get("spanM") ?? "3000");
    const cellM = Number(url.searchParams.get("cellM") ?? "500");
    const radiiParam = url.searchParams.get("radii") ?? "500,1000,3000";
    const radii = radiiParam
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((x) => Number.isFinite(x) && x >= 100 && x <= 10000);

    const distribution = await chargingDistribution();
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
      return ok({ distribution, coverage: null, blindspots: null });
    }
    const safeRadii = radii.length > 0 ? radii : [500, 1000, 3000];
    const safeSpan = Number.isFinite(spanM) && spanM >= 1000 && spanM <= 10000 ? spanM : 3000;
    const safeCell = Number.isFinite(cellM) && cellM >= 100 && cellM <= 1000 ? cellM : 500;

    try {
      const [coverage, blindspots] = await Promise.all([
        coverageAnalysis({ centerLng: lng, centerLat: lat, spanM: safeSpan, cellM: safeCell }),
        coverageBlindspots({ centerLng: lng, centerLat: lat, spanM: safeSpan, cellM: safeCell, serviceRadii: safeRadii }),
      ]);
      return ok({ distribution, coverage, blindspots });
    } catch {
      // 库内无充电站样本时仍返回分布（空态），覆盖与盲区为 null，不伪造计算
      return ok({ distribution, coverage: null, blindspots: null });
    }
  } catch (e) {
    return handleApiError(e, "spatial.coverage");
  }
}
