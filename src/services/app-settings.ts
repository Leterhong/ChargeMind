import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

/**
 * 应用级运行时配置（存 AppSetting 表，非敏感项）。
 *
 * 高德「Web端 JS API」Key 与安全密钥在官方设计上属于前端公开值（会出现在浏览器），
 * 因此可安全地在设置页配置并下发给前端；但接口仍要求管理员登录，避免无关人员取用配额。
 * 数据库为空时回落构建期环境变量（向后兼容旧部署）。
 */
export const AMAP_JSAPI_SETTING = "amap_jsapi";

export interface AmapJsapiSetting {
  key: string;
  securityCode: string;
  source: "db" | "env" | "none";
  updatedAt: string | null;
}

function fromEnv(): { key: string; securityCode: string } {
  return {
    key: process.env.NEXT_PUBLIC_AMAP_JSAPI_KEY ?? "",
    securityCode: process.env.NEXT_PUBLIC_AMAP_SECURITY_CODE ?? "",
  };
}

export async function getAmapJsapiSetting(): Promise<AmapJsapiSetting> {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: AMAP_JSAPI_SETTING } });
    if (row) {
      const v = row.value as { key?: string; securityCode?: string } | null;
      const key = typeof v?.key === "string" ? v.key : "";
      const securityCode = typeof v?.securityCode === "string" ? v.securityCode : "";
      if (key && securityCode) {
        return { key, securityCode, source: "db", updatedAt: row.updatedAt.toISOString() };
      }
    }
  } catch (e) {
    logger.warn("amap_setting_read_failed", { err: e });
  }
  const env = fromEnv();
  if (env.key && env.securityCode) {
    return { key: env.key, securityCode: env.securityCode, source: "env", updatedAt: null };
  }
  return { key: "", securityCode: "", source: "none", updatedAt: null };
}

/** 保存或清除（两者皆空表示清除，回落环境变量）。 */
export async function saveAmapJsapiSetting(input: { key: string; securityCode: string }): Promise<void> {
  const value = { key: input.key, securityCode: input.securityCode };
  await prisma.appSetting.upsert({
    where: { key: AMAP_JSAPI_SETTING },
    update: { value },
    create: { key: AMAP_JSAPI_SETTING, value },
  });
}
