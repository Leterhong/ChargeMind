import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const pois = await prisma.poi.findMany({ orderBy: { category: "asc" } });
    return ok(
      pois.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        lng: p.lng,
        lat: p.lat,
        adcode: p.adcode,
        source: p.source,
      })),
    );
  } catch (e) {
    return handleApiError(e, "pois");
  }
}