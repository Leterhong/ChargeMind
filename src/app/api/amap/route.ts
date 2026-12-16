import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { searchPoi, searchAround, geocode, drivingRoute } from "@/services/amap-webservice";
import { requireAdminOnly } from "@/lib/auth";

export const dynamic = "force-dynamic";

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("search"),
    keywords: z.string().min(1).max(80),
    city: z.string().min(1).max(30),
    save: z.boolean().optional(),
    category: z.string().min(1).max(40).optional(),
  }),
  z.object({
    action: z.literal("around"),
    location: z.string().regex(/^\d+(\.\d+)?,\d+(\.\d+)?$/),
    types: z.string().min(1).max(60),
    radiusM: z.number().int().min(100).max(50000),
  }),
  z.object({ action: z.literal("geocode"), address: z.string().min(1).max(120), city: z.string().max(30).optional() }),
  z.object({
    action: z.literal("driving"),
    origin: z.string().regex(/^\d+(\.\d+)?,\d+(\.\d+)?$/),
    destination: z.string().regex(/^\d+(\.\d+)?,\d+(\.\d+)?$/),
  }),
]);

/** 服务端高德取数入口：Key 只存服务端；未配置返回 NOT_CONFIGURED。 */
export async function POST(req: Request) {
  try {
    await requireAdminOnly(req);
    const body = bodySchema.parse(await req.json());
    if (body.action === "search") {
      const pois = await searchPoi(body.keywords, body.city);
      if (body.save) {
        for (const p of pois) {
          const [lng, lat] = p.location.split(",").map(Number);
          if (lng === undefined || lat === undefined) continue;
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
          await prisma.poi.upsert({
            where: { id: p.id },
            update: { name: p.name, lng, lat },
            create: {
              id: p.id,
              name: p.name,
              category: body.category ?? "searched",
              lng,
              lat,
              adcode: p.adcode ?? null,
              source: "amap_webservice",
            },
          });
        }
      }
      return ok({ action: body.action, count: pois.length, pois });
    }
    if (body.action === "around") {
      const pois = await searchAround(body.location, body.types, body.radiusM);
      return ok({ action: body.action, count: pois.length, pois });
    }
    if (body.action === "geocode") {
      const geocodes = await geocode(body.address, body.city);
      return ok({ action: body.action, count: geocodes.length, geocodes });
    }
    const paths = await drivingRoute(body.origin, body.destination);
    return ok({ action: body.action, paths });
  } catch (e) {
    return handleApiError(e, "amap");
  }
}
