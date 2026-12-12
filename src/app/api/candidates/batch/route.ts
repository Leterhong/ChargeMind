import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { haversineM } from "@/services/scoring";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";

export const dynamic = "force-dynamic";

const itemSchema = z.object({
  name: z.string().min(1).max(80),
  lng: z.number().min(-180).max(180),
  lat: z.number().min(-90).max(90),
  note: z.string().max(300).optional(),
});

const batchSchema = z.object({
  items: z.array(itemSchema).min(1).max(20),
});

/** 批量添加候选（V2.2：统一打上当前城市归属）。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = batchSchema.parse(await req.json());
    const cityKey = await getCurrentCityKey();
    const created = [];
    for (const item of body.items) {
      const c = await prisma.candidate.create({ data: { ...item, cityKey } });
      created.push({ id: c.id, name: c.name, lng: c.lng, lat: c.lat, cityKey: c.cityKey, status: c.status, note: c.note, createdAt: c.createdAt.toISOString() });
    }
    return ok({ count: created.length, cityKey, candidates: created }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "candidates.batch");
  }
}

const filterSchema = z.object({
  centerLng: z.number(),
  centerLat: z.number(),
  radiusM: z.number().int().min(100).max(20000),
});

/** 区域筛选：按中心+半径筛出**本城**候选与 POI 锚点（V2.2 隔离）。 */
export async function PUT(req: Request) {
  try {
    await requireAdmin(req);
    const body = filterSchema.parse(await req.json());
    const cityKey = await getCurrentCityKey();
    const [candidates, pois] = await Promise.all([
      prisma.candidate.findMany({ where: { cityKey } }),
      prisma.poi.findMany({ where: { cityKey } }),
    ]);
    const inRange = <T extends { lng: number; lat: number }>(x: T) =>
      haversineM(body.centerLng, body.centerLat, x.lng, x.lat) <= body.radiusM;
    const cs = candidates.filter(inRange);
    const ps = pois.filter(inRange);
    if (cs.length === 0 && ps.length === 0) throw Errors.notFound("区域内候选或POI");
    return ok({
      cityKey,
      candidates: cs.map((c) => ({ id: c.id, name: c.name, lng: c.lng, lat: c.lat, distanceM: Math.round(haversineM(body.centerLng, body.centerLat, c.lng, c.lat)) })),
      anchors: ps.map((p) => ({ id: p.id, name: p.name, category: p.category, distanceM: Math.round(haversineM(body.centerLng, body.centerLat, p.lng, p.lat)) })),
      caliber: "球面直线距离筛选（非驾车范围）；仅含当前城市数据",
    });
  } catch (e) {
    return handleApiError(e, "candidates.filter");
  }
}