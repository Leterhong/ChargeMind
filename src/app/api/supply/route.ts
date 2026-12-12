import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const snapshots = await prisma.supplySnapshot.findMany({ orderBy: { collectedAt: "desc" } });
    return ok(
      snapshots.map((s) => ({
        id: s.id,
        areaName: s.areaName,
        centerLng: s.centerLng,
        centerLat: s.centerLat,
        radiusM: s.radiusM,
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