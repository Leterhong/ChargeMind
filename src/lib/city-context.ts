import { cookies } from "next/headers";
import { DEFAULT_CITY_KEY, isValidCityKey } from "@/lib/city";

/**
 * 当前城市上下文（唯一事实来源：Cookie `cm_city`）。
 *
 * 为什么用 Cookie 而不是 query 参数：
 * - 页面（SSR）、API、客户端三者必须看到**同一个**城市，否则会出现
 *   "页面展示深圳、接口按成都计算"的错配；
 * - 切换城市通过 `POST /api/city/switch` 写 Cookie 后 `router.refresh()`，
 *   服务端重新取数，天然保证"切换后不展示上一个城市的数据"。
 */
export const CITY_COOKIE = "cm_city";

export async function getCurrentCityKey(): Promise<string> {
  const jar = await cookies();
  const v = jar.get(CITY_COOKIE)?.value;
  return isValidCityKey(v) ? v : DEFAULT_CITY_KEY;
}

/** 供 API Route 使用：cookie 无效或缺失时回落默认城市（不抛错，避免 500） */
export function resolveCityKeyFromCookie(raw: string | null | undefined): string {
  return isValidCityKey(raw) ? raw : DEFAULT_CITY_KEY;
}
