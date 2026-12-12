import { NextResponse } from "next/server";
import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { CITY_COOKIE } from "@/lib/city-context";
import { isValidCityKey, cityByKey } from "@/lib/city";
import { getCityStatus } from "@/services/city-status";
import { audit, clientMeta } from "@/lib/auth";
import { getCookieOptions } from "@/lib/cookie-options";

export const dynamic = "force-dynamic";

const schema = z.object({ cityKey: z.string().min(1).max(40) });

/**
 * 切换当前城市：校验 → 写 Cookie → 返回该城市数据到位情况。
 * 前端收到后 `router.refresh()`，由服务端按新城市重新取数（不会残留旧城市数据）。
 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = schema.parse(await req.json());
    if (!isValidCityKey(body.cityKey)) throw Errors.invalid(`未知城市：${body.cityKey}`);

    const status = await getCityStatus(body.cityKey);
    const meta = clientMeta(req);
    await audit("city.switch", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { cityKey: body.cityKey, cityName: cityByKey(body.cityKey)?.name ?? null },
    });

    const res = NextResponse.json({ ok: true, data: status });
    res.cookies.set(CITY_COOKIE, body.cityKey, getCookieOptions());
    return res;
  } catch (e) {
    return handleApiError(e, "city.switch");
  }
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const raw = url.searchParams.get("cityKey");
    const cityKey = isValidCityKey(raw) ? raw : (req.headers.get("x-city-key") ?? "");
    if (!isValidCityKey(cityKey)) throw Errors.invalid("需要合法的 cityKey");
    return ok(await getCityStatus(cityKey));
  } catch (e) {
    return handleApiError(e, "city.status");
  }
}
