import { NextResponse } from "next/server";
import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { CITY_COOKIE } from "@/lib/city-context";
import { resolveCity } from "@/lib/city";
import { getCityStatus } from "@/services/city-status";
import { audit, clientMeta, actorOf } from "@/lib/auth";
import { getCookieOptions } from "@/lib/cookie-options";

export const dynamic = "force-dynamic";

const schema = z.object({ cityKey: z.string().min(1).max(40) });

/**
 * 切换当前城市：校验（区划必须真实存在且为地级市）→ 写 Cookie（adcode）→ 返回数据到位情况。
 * 前端收到后 `router.refresh()`，由服务端按新城市重新取数（不会残留旧城市数据）。
 */
export async function POST(req: Request) {
  try {
    const session = await requireAdmin(req);
    const body = schema.parse(await req.json());

    // 存在性校验走行政区划表：格式对但库里没有的码一律拒绝（不再"格式过就放行"）
    const city = await resolveCity(body.cityKey);
    if (!city) throw Errors.invalid(`未知城市或该行政区划未启用：${body.cityKey}`);
    if (city.dataConfidence !== "full") {
      throw Errors.invalid(`${city.name} 数据受限（港澳台），仅可浏览行政区划，不能作为分析城市`);
    }

    const status = await getCityStatus(city.adcode);
    const meta = clientMeta(req);
    await audit("city.switch", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      actor: actorOf(session),
      detail: { adcode: city.adcode, cityName: city.name, province: city.provinceName },
    });

    const res = NextResponse.json({
      ok: true,
      data: { ...status, cityKey: city.adcode, cityName: city.name, provinceName: city.provinceName },
    });
    res.cookies.set(CITY_COOKIE, city.adcode, getCookieOptions());
    return res;
  } catch (e) {
    return handleApiError(e, "city.switch");
  }
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const raw = url.searchParams.get("cityKey") ?? req.headers.get("x-city-key") ?? "";
    const city = await resolveCity(raw);
    if (!city) throw Errors.invalid("需要合法的城市 adcode（6 位）");
    return ok({ ...(await getCityStatus(city.adcode)), cityName: city.name, provinceName: city.provinceName });
  } catch (e) {
    return handleApiError(e, "city.status");
  }
}
