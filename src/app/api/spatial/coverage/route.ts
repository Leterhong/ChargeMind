import { ok, handleApiError } from "@/lib/errors";
import { chargingDistribution, coverageAnalysis, coverageBlindspots } from "@/services/spatial-analysis";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCityStatus } from "@/services/city-status";

export const dynamic = "force-dynamic";

/**
 * 充电设施分布 + 网格覆盖 + 多半径盲区。
 * V2.2：**只使用当前城市的站点**；对"该城市无充电站数据"给出明确空态，
 * 绝不把"没有数据"包装成"没有盲区"。
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const cityKey = await getCurrentCityKey();
    const url = new URL(req.url);
    const lng = Number(url.searchParams.get("lng") ?? "NaN");
    const lat = Number(url.searchParams.get("lat") ?? "NaN");
    const spanM = Number(url.searchParams.get("spanM") ?? "3000");
    const cellM = Number(url.searchParams.get("cellM") ?? "500");
    const radiiParam = url.searchParams.get("radii") ?? "500,1000,3000";
    const radii = radiiParam
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((x) => Number.isFinite(x) && x >= 100 && x <= 10000);
    // 老调用方默认保留 distribution；选址页/盲区面板只用覆盖结果，可显式跳过全量站点，避免近 1MB 的无效传输。
    const includeDistribution = url.searchParams.get("includeDistribution") !== "0";

    const cityStatus = await getCityStatus(cityKey);
    const distribution = includeDistribution ? await chargingDistribution(cityKey) : null;
    const noStationData = cityStatus.chargingStationCount === 0;

    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
      return ok({
        cityKey,
        cityStatus,
        distribution,
        coverage: null,
        blindspots: null,
        emptyReason: noStationData ? "本城市尚无充电站 POI，覆盖与盲区均不可计算" : "缺少中心点坐标",
      });
    }

    const safeRadii = radii.length > 0 ? radii : [500, 1000, 3000];
    const safeSpan = Number.isFinite(spanM) && spanM >= 1000 && spanM <= 10000 ? spanM : 3000;
    const safeCell = Number.isFinite(cellM) && cellM >= 100 && cellM <= 500 ? cellM : 500;

    if (noStationData) {
      return ok({
        cityKey,
        cityStatus,
        distribution,
        coverage: null,
        blindspots: null,
        emptyReason: "本城市尚无充电站 POI，覆盖与盲区均不可计算（不是“没有盲区”）",
      });
    }

    const [coverage, blindspots] = await Promise.all([
      coverageAnalysis({ centerLng: lng, centerLat: lat, spanM: safeSpan, cellM: safeCell, cityKey }),
      coverageBlindspots({ centerLng: lng, centerLat: lat, spanM: safeSpan, cellM: safeCell, serviceRadii: safeRadii, cityKey }),
    ]);
    return ok({ cityKey, cityStatus, distribution, coverage, blindspots, emptyReason: null });
  } catch (e) {
    return handleApiError(e, "spatial.coverage");
  }
}
