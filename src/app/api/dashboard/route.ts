import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { getServerEnv } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";
import { requireAdmin } from "@/lib/auth";
import { visitorIdFromRequest } from "@/lib/visitor";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCityStatus } from "@/services/city-status";
import type { DashboardSummary } from "@/types";

export const dynamic = "force-dynamic";

/** 总览指标（V2.2：全部按当前城市过滤，并附带该城市数据到位情况） */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const env = getServerEnv();
    const cityKey = await getCurrentCityKey();

    const [poiCount, chargingStations, candidateCount, supplySnapshots, modelCount, latest, cityStatus] =
      await Promise.all([
        prisma.poi.count({ where: { cityKey } }),
        prisma.poi.count({ where: { cityKey, category: "charging_station" } }),
        prisma.candidate.count({ where: { cityKey } }),
        prisma.supplySnapshot.count({ where: { cityKey } }),
        prisma.modelConfig.count({ where: { enabled: true, visitorId: (await visitorIdFromRequest(req)) ?? "__none__", scope: "visitor" } }),
        prisma.supplySnapshot.findFirst({ where: { cityKey }, orderBy: { collectedAt: "desc" } }),
        getCityStatus(cityKey),
      ]);

    // 已评分候选：以六维评分记录为准，且限定本城候选
    const scoredCount = (
      await prisma.decisionScore.findMany({
        where: { candidate: { cityKey } },
        select: { candidateId: true },
        distinct: ["candidateId"],
      })
    ).length;

    const jsapi = await getAmapJsapiSetting();
    const data: DashboardSummary = {
      poiCount,
      chargingStations,
      candidateCount,
      scoredCount,
      supplySnapshots,
      modelConfigured: modelCount > 0,
      webserviceConfigured: Boolean(env.AMAP_WEBSERVICE_KEY),
      jsapiConfigured: jsapi.source !== "none",
      latestSnapshot: latest
        ? {
            id: latest.id,
            areaName: latest.areaName,
            centerLng: latest.centerLng,
            centerLat: latest.centerLat,
            radiusM: latest.radiusM,
            categoryCounts: latest.categoryCounts as Record<string, number>,
            subjectCounts: latest.subjectCounts as Record<string, number> | null,
            note: latest.note,
            collectedAt: latest.collectedAt.toISOString(),
          }
        : null,
    };
    return ok({ ...data, city: cityStatus });
  } catch (e) {
    return handleApiError(e, "dashboard");
  }
}
