import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { haversineM } from "@/services/scoring";
import { requireAdmin } from "@/lib/auth";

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

/** 批量添加候选（地图选点/区域筛选/手工清单均可走此接口）。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = batchSchema.parse(await req.json());
    const created = [];
    for (const item of body.items) {
      const c = await prisma.candidate.create({ data: item });
      created.push({ id: c.id, name: c.name, lng: c.lng, lat: c.lat, status: c.status, note: c.note, createdAt: c.createdAt.toISOString() });
    }
    return ok({ count: created.length, candidates: created }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "candidates.batch");
  }
}

const filterSchema = z.object({
  centerLng: z.number(),
  centerLat: z.number(),
  radiusM: z.number().int().min(100).max(20000),
});

/** 区域筛选：按中心+半径筛出区域内候选与库内 POI 锚点（供批量评分选择）。 */
export async function PUT(req: Request) {
  try {
    await requireAdmin(req);
    const body = filterSchema.parse(await req.json());
    const [candidates, pois] = await Promise.all([prisma.candidate.findMany(), prisma.poi.findMany()]);
    const inRange = <T extends { lng: number; lat: number }>(x: T) =>
      haversineM(body.centerLng, body.centerLat, x.lng, x.lat) <= body.radiusM;
    const cs = candidates.filter(inRange);
    const ps = pois.filter(inRange);
    if (cs.length === 0 && ps.length === 0) throw Errors.notFound("区域内候选或POI");
    return ok({
      candidates: cs.map((c) => ({ id: c.id, name: c.name, lng: c.lng, lat: c.lat, distanceM: Math.round(haversineM(body.centerLng, body.centerLat, c.lng, c.lat)) })),
      anchors: ps.map((p) => ({ id: p.id, name: p.name, category: p.category, distanceM: Math.round(haversineM(body.centerLng, body.centerLat, p.lng, p.lat)) })),
      caliber: "球面直线距离筛选（非驾车范围）",
    });
  } catch (e) {
    return handleApiError(e, "candidates.filter");
  }
}