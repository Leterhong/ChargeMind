import { cookies } from "next/headers";
import { DEFAULT_CITY_ADCODE, normalizeCityKey, resolveCity } from "@/lib/city";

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

/**
 * 解析当前城市（含回落原因，供需要提示的页面使用）。
 *
 * 存在性校验走行政区划表：格式合法但库里不存在 / 已停用的 adcode（例如区划调整后失效、
 * 或用户手工改过 Cookie）**不会让页面 500**，而是回落到默认城市并带明确原因，
 * 由界面提示重新选择 —— 对应验收「不存在或已失效的城市时回退到明确的可用状态」。
 */
export async function getCurrentCityResolution(): Promise<CityResolution> {
  const jar = await cookies();
  const raw = jar.get(CITY_COOKIE)?.value;
  const normalized = normalizeCityKey(raw);
  if (!normalized) {
    return {
      adcode: DEFAULT_CITY_ADCODE,
      fromCookie: false,
      fallbackReason: raw ? `当前城市标识无效（${raw}），已回退到默认城市，请重新选择` : null,
    };
  }

  const city = await resolveCity(normalized);
  if (!city) {
    return {
      adcode: DEFAULT_CITY_ADCODE,
      fromCookie: false,
      fallbackReason: `当前城市（${raw}）不存在或已失效，已回退到默认城市，请重新选择`,
    };
  }
  // 港澳台等数据受限地区不作为分析城市（可浏览区划，但当前城市必须是完整数据城市）
  if (city.dataConfidence !== "full") {
    return {
      adcode: DEFAULT_CITY_ADCODE,
      fromCookie: false,
      fallbackReason: `当前城市（${city.name}）数据受限，不能作为分析城市，已回退到默认城市`,
    };
  }

  // 区县码 / 旧业务键统一归一到市级 adcode，保证页面、接口、地图看到同一个城市
  return { adcode: city.adcode, fromCookie: true, fallbackReason: null };
}

export async function getCurrentCityKey(): Promise<string> {
  return (await getCurrentCityResolution()).adcode;
}
