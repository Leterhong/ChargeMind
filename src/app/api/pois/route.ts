import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";

export const dynamic = "force-dynamic";

/** POI 列表（V2.2：只返回当前城市的数据） */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const cityKey = await getCurrentCityKey();
    const pois = await prisma.poi.findMany({ where: { cityKey }, orderBy: { category: "asc" } });
    return ok(
      pois.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        lng: p.lng,
        lat: p.lat,
        adcode: p.adcode,
        cityKey: p.cityKey,
        source: p.source,
        collectedAt: p.collectedAt.toISOString(),
      })),
    );
  } catch (e) {
    return handleApiError(e, "pois");
  }
}
