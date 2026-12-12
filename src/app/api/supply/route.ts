import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";

export const dynamic = "force-dynamic";

/** 供给快照列表（V2.2：按当前城市过滤） */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const cityKey = await getCurrentCityKey();
    const snapshots = await prisma.supplySnapshot.findMany({
      where: { cityKey },
      orderBy: { collectedAt: "desc" },
    });
    return ok(
      snapshots.map((s) => ({
        id: s.id,
        areaName: s.areaName,
        centerLng: s.centerLng,
        centerLat: s.centerLat,
        radiusM: s.radiusM,
        cityKey: s.cityKey,
        categoryCounts: s.categoryCounts,
        subjectCounts: s.subjectCounts,
        note: s.note,
        collectedAt: s.collectedAt.toISOString(),
      })),
    );
  } catch (e) {
    return handleApiError(e, "supply");
  }
}
