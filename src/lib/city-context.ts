import { cookies } from "next/headers";
import { DEFAULT_CITY_ADCODE, normalizeCityKey } from "@/lib/city";

/**
 * 当前城市上下文（唯一事实来源：Cookie `cm_city`，值为 6 位市级 adcode）。
 *
 * 为什么用 Cookie 而不是 query 参数：
 * - 页面（SSR）、API、客户端三者必须看到**同一个**城市，否则会出现
 *   "页面展示深圳、接口按成都计算"的错配；
 * - 切换城市通过 `POST /api/city/switch` 写 Cookie 后 `router.refresh()`，
 *   服务端重新取数，天然保证"切换后不展示上一个城市的数据"。
 *
 * V2.3：
 * - Cookie 值统一为 adcode（旧值 `shenzhen|chengdu|hangzhou` 自动归一，不会失效）；
 * - 非法值不再"静默当成深圳"，而是**回落到默认城市并标记原因**，
 *   由页面提示用户重新选择（见 `getCurrentCityResolution`）。
 */
export const CITY_COOKIE = "cm_city";

export interface CityResolution {
  adcode: string;
  /** 是否来自有效 Cookie（false 表示首屏默认或 Cookie 非法，应提示用户选择） */
  fromCookie: boolean;
  /** 回落原因：非法 Cookie 值等（用于界面提示，不隐藏） */
  fallbackReason: string | null;
}

/** 解析当前城市（含回落原因，供需要提示的页面使用）。 */
export async function getCurrentCityResolution(): Promise<CityResolution> {
  const jar = await cookies();
  const raw = jar.get(CITY_COOKIE)?.value;
  const normalized = normalizeCityKey(raw);
  if (normalized) return { adcode: normalized, fromCookie: true, fallbackReason: null };
  return {
    adcode: DEFAULT_CITY_ADCODE,
    fromCookie: false,
    fallbackReason: raw ? `当前城市标识无效（${raw}），已回退到默认城市` : null,
  };
}

export async function getCurrentCityKey(): Promise<string> {
  return (await getCurrentCityResolution()).adcode;
}

/** 供 API Route 使用：cookie 无效或缺失时回落默认城市（返回归一后的 adcode） */
export function resolveCityKeyFromCookie(raw: string | null | undefined): string {
  return normalizeCityKey(raw) ?? DEFAULT_CITY_ADCODE;
}
