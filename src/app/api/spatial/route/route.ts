import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { Errors, handleApiError, ok } from "@/lib/errors";
import { routePlan } from "@/services/amap-webservice";

export const dynamic = "force-dynamic";

const schema = z.object({
  mode: z.enum(["driving", "walking", "bicycling", "transit"]),
  origin: z.string().regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/),
  destination: z.string().regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/),
  city: z.string().trim().min(1).max(30).optional(),
});

const LABEL = { driving: "驾车", walking: "步行", bicycling: "骑行", transit: "公交" } as const;

/** 可达性路线：驾车/步行/骑行/公交；路径坐标全部来自高德返回，不自行插值。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw Errors.invalid("路线参数不合法");
    const result = await routePlan(parsed.data.mode, parsed.data.origin, parsed.data.destination, parsed.data.city);
    if (!result || result.path.length === 0) {
      const label = LABEL[parsed.data.mode];
      throw Errors.notFound(`未找到可用的${label}路线（可能距离过短、无公共交通或上游无返回）`);
    }
    return ok(result);
  } catch (e) {
    return handleApiError(e, "spatial.route");
  }
}
