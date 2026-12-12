import { ok, handleApiError } from "@/lib/errors";
import { chargingDistribution, coverageAnalysis } from "@/services/spatial-analysis";

export const dynamic = "force-dynamic";

/** 充电设施分布 + 网格覆盖分析（库内真实样本计算）。 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const lng = Number(url.searchParams.get("lng") ?? "113.9535");
    const lat = Number(url.searchParams.get("lat") ?? "22.5355");
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
      return ok({ distribution: await chargingDistribution(), coverage: null });
    }
    const distribution = await chargingDistribution();
    try {
      const coverage = await coverageAnalysis({ centerLng: lng, centerLat: lat });
      return ok({ distribution, coverage });
    } catch {
      // 库内无充电站样本时仍返回分布（空态），覆盖格网为 null，不伪造计算
      return ok({ distribution, coverage: null });
    }
  } catch (e) {
    return handleApiError(e, "spatial.coverage");
  }
}