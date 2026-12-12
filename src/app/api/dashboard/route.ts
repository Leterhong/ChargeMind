import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { getServerEnv } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";
import { requireAdmin } from "@/lib/auth";
import type { DashboardSummary } from "@/types";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const env = getServerEnv();
    const [poiCount, chargingStations, candidateCount, scoredCount, supplySnapshots, modelCount, latest] =
      await Promise.all([
        prisma.poi.count(),
        prisma.poi.count({ where: { category: "charging_station" } }),
        prisma.candidate.count(),
        prisma.score.groupBy({ by: ["candidateId"] }).then((r) => r.length),
        prisma.supplySnapshot.count(),
        prisma.modelConfig.count({ where: { enabled: true } }),
        prisma.supplySnapshot.findFirst({ orderBy: { collectedAt: "desc" } }),
      ]);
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
    return ok(data);
  } catch (e) {
    return handleApiError(e, "dashboard");
  }
}