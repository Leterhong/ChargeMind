import type { Metadata } from "next";
import "@fontsource-variable/noto-sans-sc";
import "@fontsource/zcool-qingke-huangyou";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "./globals.css";
import { AppShell } from "@/components/layout/app-shell";
import { DEFAULT_CITY_ADCODE, resolveCity } from "@/lib/city";
import { getCurrentCityResolution } from "@/lib/city-context";

export const metadata: Metadata = {
  title: "电策 · 城市充电投资决策平台",
  description: "AI 驱动的城市空间智能与新能源基础设施投资决策平台",
};

export interface ShellCity {
  adcode: string;
  name: string;
  provinceName: string | null;
  dataConfidence: string;
  fallbackReason: string | null;
}

/**
 * 顶栏城市信息（服务端解析，唯一事实来源是 Cookie `cm_city`）。
 * 数据库不可用时不得让整站 500：回落到默认城市并标记，界面照常渲染。
 */
async function currentCityForShell(): Promise<ShellCity> {
  try {
    const res = await getCurrentCityResolution();
    const city = await resolveCity(res.adcode);
    return {
      adcode: res.adcode,
      name: city?.name ?? "深圳市",
      provinceName: city?.provinceName ?? null,
      dataConfidence: city?.dataConfidence ?? "full",
      fallbackReason: res.fallbackReason,
    };
  } catch {
    return {
      adcode: DEFAULT_CITY_ADCODE,
      name: "深圳市",
      provinceName: "广东省",
      dataConfidence: "full",
      fallbackReason: null,
    };
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const city = await currentCityForShell();
  return (
    <html lang="zh-CN">
      <body>
        <AppShell city={city}>{children}</AppShell>
      </body>
    </html>
  );
}
