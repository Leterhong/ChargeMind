import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { Errors, handleApiError, ok } from "@/lib/errors";
import { inputTips } from "@/services/amap-webservice";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";

export const dynamic = "force-dynamic";

const schema = z.object({
  keywords: z.string().trim().min(1).max(80),
  city: z.string().trim().min(1).max(30),
});

/** 输入提示：只做地址检索建议，不自动入库；当前城市由前端传入，与搜索框口径一致。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw Errors.invalid("请输入 1~80 个字符的关键字与城市");
    const shape = (tip: { id?: string | null; name?: string | null; district?: string | null; adcode?: string | null; location?: string | null; address?: string | string[] | null; typecode?: string | null }) => ({
        id: tip.id ?? null,
        name: tip.name ?? "",
        district: tip.district ?? "",
        adcode: tip.adcode ?? null,
        location: tip.location ?? null,
        address: Array.isArray(tip.address) ? tip.address.join(" ") : (tip.address ?? null),
        typecode: tip.typecode ?? null,
      });
    try {
      const tips = await inputTips(parsed.data.keywords, parsed.data.city);
      return ok({ tips: tips.slice(0, 10).map(shape).filter((tip) => tip.name) });
    } catch {
      // 输入提示只是辅助；高德日配额耗尽时退回库内 POI 名称，让搜索框不产生 502 噪音。
      const cityKey = await getCurrentCityKey();
      const rows = await prisma.poi.findMany({
        where: {
          cityKey,
          OR: [
            { name: { contains: parsed.data.keywords, mode: "insensitive" } },
            { address: { contains: parsed.data.keywords, mode: "insensitive" } },
          ],
        },
        orderBy: { name: "asc" },
        take: 8,
        select: { id: true, name: true, address: true, adcode: true, lng: true, lat: true },
      });
      return ok({
        tips: rows
          .map((row) => shape({ id: row.id, name: row.name, address: row.address, adcode: row.adcode, location: `${row.lng},${row.lat}` }))
          .filter((tip) => tip.name),
        fallback: true,
      });
    }
  } catch (e) {
    return handleApiError(e, "spatial.inputtips");
  }
}
