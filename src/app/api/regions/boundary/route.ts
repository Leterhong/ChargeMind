import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { ensureBoundary, getBoundary, getRegion } from "@/services/region";
import { AmapDistrictError } from "@/services/amap-district";

export const dynamic = "force-dynamic";

const schema = z.object({
  adcode: z.string().regex(/^\d{6}$/),
  /** refresh=1 强制回源（用于判断上游是否真的拿不到边界） */
  refresh: z.enum(["0", "1"]).optional(),
});

/**
 * 行政边界（真实 polyline，GCJ02）。
 *
 * - 命中缓存直接返回；未命中则请求高德并落库（省级单条可达 0.5 MB）。
 * - `available=false` 表示上游确认没有该层级边界（如部分港澳辖区），
 *   `error` 表示请求失败 —— 两者必须区分，不能把"失败"当成"没有边界"。
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const { adcode, refresh } = schema.parse(Object.fromEntries(url.searchParams));

    const region = await getRegion(adcode);
    if (!region) throw Errors.notFound(`行政区划 ${adcode}`);
    if (region.dataConfidence !== "full") {
      // 受限地区仍可尝试取边界，但要把原因一并返回，界面需提示
    }

    if (refresh !== "1") {
      const cached = await getBoundary(adcode);
      if (cached) return ok({ ...cached, available: true, error: null, reason: null });
    }

    try {
      const b = await ensureBoundary(adcode);
      if (!b) {
        return ok({
          adcode,
          level: region.level,
          polyline: null,
          pointCount: 0,
          byteSize: 0,
          fromCache: false,
          fetchedAt: null,
          available: false,
          error: null,
          reason: `${region.name}：高德未返回该层级边界`,
        });
      }
      return ok({ ...b, available: true, error: null, reason: null });
    } catch (e) {
      const message =
        e instanceof AmapDistrictError
          ? e.message
          : e instanceof Error
            ? e.message
            : "边界请求失败";
      // 请求失败 ≠ 没有边界：明确回传 error，界面显示"加载失败"而不是"无边界"
      return ok({
        adcode,
        level: region.level,
        polyline: null,
        pointCount: 0,
        byteSize: 0,
        fromCache: false,
        fetchedAt: null,
        available: false,
        error: message,
        reason: null,
      });
    }
  } catch (e) {
    return handleApiError(e, "regions.boundary");
  }
}
