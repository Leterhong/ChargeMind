import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { encryptSecret, decryptSecret } from "@/lib/crypto";

/**
 * 应用级运行时配置（存 AppSetting 表）。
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

/** 对外（接口/页面）展示的脱敏视图：绝不回传 Key / 安全密钥明文 */
export interface AmapJsapiPublicSetting {
  configured: boolean;
  source: "db" | "env" | "none";
  updatedAt: string | null;
  /** 形如 2d43…2974（仅用于确认"是哪一把"，不足以还原） */
  keyHint: string | null;
  securityHint: string | null;
}

export function maskSecret(value: string): string | null {
  if (!value) return null;
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function toPublicSetting(s: AmapJsapiSetting): AmapJsapiPublicSetting {
  const configured = Boolean(s.key && s.securityCode);
  return {
    configured,
    source: s.source,
    updatedAt: s.updatedAt,
    keyHint: maskSecret(s.key),
    securityHint: maskSecret(s.securityCode),
  };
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
      const v = row.value as { key?: string; securityCode?: string; keyEnc?: string; securityCodeEnc?: string; version?: number } | null;
      // v2 使用 AES-256-GCM 加密存储；旧明文记录保持可读（下次保存时自动升级为密文）
      let key = "";
      let securityCode = "";
      if (v?.version === 2 && v.keyEnc && v.securityCodeEnc) {
        try {
          key = decryptSecret(v.keyEnc);
          securityCode = decryptSecret(v.securityCodeEnc);
        } catch (e) {
          logger.warn("amap_setting_decrypt_failed", { err: e });
        }
      } else {
        key = typeof v?.key === "string" ? v.key : "";
        securityCode = typeof v?.securityCode === "string" ? v.securityCode : "";
      }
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
  const value =
    input.key && input.securityCode
      ? { version: 2, keyEnc: encryptSecret(input.key), securityCodeEnc: encryptSecret(input.securityCode) }
      : { key: "", securityCode: "" };
  await prisma.appSetting.upsert({
    where: { key: AMAP_JSAPI_SETTING },
    update: { value },
    create: { key: AMAP_JSAPI_SETTING, value },
  });
}
