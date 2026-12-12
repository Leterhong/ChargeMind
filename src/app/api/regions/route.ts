import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getRegion, listByLevel, listChildren, listSelectableCities, searchRegions, ancestorChain } from "@/services/region";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  q: z.string().min(1).max(40).optional(),
  parent: z.string().regex(/^\d{6}$/).optional(),
  adcode: z.string().regex(/^\d{6}$/).optional(),
  level: z.enum(["province", "city", "district"]).optional(),
  /** parent= 时返回「可选城市」而不是原始子级（直辖市自动返回自身） */
  cities: z.enum(["1", "0"]).optional(),
  levels: z.string().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

/**
 * 行政区划查询接口（城市选择器唯一数据来源）。
 *
 * - `?level=province`                → 省级列表
 * - `?parent=440000`                 → 广东省下可选城市
 * - `?parent=110000&cities=1`        → 直辖市返回自身（其下级是拆分单元）
 * - `?parent=440300`                 → 深圳市区县
 * - `?q=sz` / `?q=杭州` / `?q=4403`  → 名称/拼音/首字母/adcode 搜索
 * - `?adcode=440305`                 → 单条 + 祖先链（面包屑）
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const parsed = querySchema.parse(Object.fromEntries(url.searchParams));

    if (parsed.adcode) {
      const region = await getRegion(parsed.adcode);
      if (!region) throw Errors.notFound(`行政区划 ${parsed.adcode}`);
      return ok({ region, ancestors: await ancestorChain(parsed.adcode) });
    }

    if (parsed.q) {
      const levels = parsed.levels ? parsed.levels.split(",").filter(Boolean) : undefined;
      return ok({ items: await searchRegions(parsed.q, { limit: parsed.limit, levels }) });
    }

    if (parsed.parent) {
      if (parsed.cities === "1") return ok({ items: await listSelectableCities(parsed.parent) });
      return ok({ items: await listChildren(parsed.parent, parsed.level) });
    }

    if (parsed.level) return ok({ items: await listByLevel(parsed.level) });

    throw Errors.invalid("需要 q / parent / adcode / level 之一");
  } catch (e) {
    return handleApiError(e, "regions.list");
  }
}
