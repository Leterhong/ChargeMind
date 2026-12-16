import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { searchText, parseLocation } from "@/services/amap-poi";
import { categoryByCode } from "@/config/poi-categories";
import { requireAdmin, requireAdminOnly } from "@/lib/auth";
import { cityFromAdcode, cityFromCoords } from "@/lib/city";

export const dynamic = "force-dynamic";

const schema = z.object({
  keywords: z.string().min(1).max(80),
  city: z.string().min(1).max(30),
});

/** 地点搜索（服务端代理，Key 不下发）；结果可一键入库为分析锚点。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = schema.parse(await req.json());
    const pois = await searchText(body.keywords, body.city);
    return ok({
      count: pois.length,
      pois: pois.map((p) => {
        const loc = parseLocation(p.location);
        const cat = p.typecode ? categoryByCode(p.typecode) : undefined;
        return {
          id: p.id,
          name: p.name,
          address: typeof p.address === "string" ? p.address : (Array.isArray(p.address) ? (p.address[0] ?? "") : ""),
          lng: loc?.lng ?? null,
          lat: loc?.lat ?? null,
          typecode: p.typecode ?? null,
          categoryKey: cat?.key ?? "searched",
          adcode: p.adcode ?? null,
        };
      }),
    });
  } catch (e) {
    return handleApiError(e, "spatial.search");
  }
}

const saveSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  lng: z.number(),
  lat: z.number(),
  categoryKey: z.string().min(1).max(40),
  adcode: z.string().nullable().optional(),
});

/** 搜索/选点结果入库（来源标记 amap_webservice；V2.2：必须能归属到城市）。 */
export async function PUT(req: Request) {
  try {
    await requireAdminOnly(req);
    const body = saveSchema.parse(await req.json());

    // 城市归属：优先 adcode 推导，其次按坐标推断；两者都得不到则拒绝（避免脏数据）
    // 显式传入的 adcode 必须存在于行政区划表且能归到可分析城市，防止写入 999999 这类脏值。
    let derived: string | null = null;
    if (body.adcode) {
      derived = await cityFromAdcode(body.adcode);
      if (!derived) throw Errors.invalid(`adcode ${body.adcode} 不存在或不属于可分析城市`);
    } else {
      derived = await cityFromCoords(body.lng, body.lat);
    }
    if (!derived) throw Errors.invalid("无法确定该 POI 所属城市（缺少 adcode 且坐标不在已注册城市范围）");

    const poi = await prisma.poi.upsert({
      where: { id: body.id },
      update: { name: body.name, lng: body.lng, lat: body.lat, cityKey: derived, adcode: body.adcode ?? null },
      create: {
        id: body.id,
        name: body.name,
        category: body.categoryKey,
        lng: body.lng,
        lat: body.lat,
        adcode: body.adcode ?? null,
        cityKey: derived,
        source: "amap_webservice",
      },
    });
    return ok({ id: poi.id, source: poi.source, cityKey: poi.cityKey, adcode: poi.adcode });
  } catch (e) {
    return handleApiError(e, "spatial.search.save");
  }
}
