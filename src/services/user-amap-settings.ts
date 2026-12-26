import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { getAmapJsapiSetting, maskSecret, type AmapJsapiSetting } from "@/services/app-settings";

/**
 * 每个账号 / 浏览器访客自己的高德配置（按 ownerKey 隔离，存 AppSetting）。
 * - JSAPI Key + 安全密钥：只用于该访客在地图上看到底图；
 * - Web 服务 Key：只用于该访客创建的采集任务，任务数据进入全城共享数据集；
 * - 密钥只保存 AES-256-GCM 密文，接口/页面只返回脱敏 hint。
 * 旧的全站 amap_jsapi AppSetting / 环境变量继续作为未配置个人 Key 时的回退，
 * 普通账号不会因为没配置自己的 Key 而看到空白地图。
 */
const PREFIX = "amap_user:";

interface StoredUserAmap {
  version?: number;
  jsapiKeyEnc?: string;
  securityCodeEnc?: string;
  webServiceKeyEnc?: string;
}

export interface UserAmapConfig {
  jsapiKey: string;
  securityCode: string;
  webServiceKey: string;
  updatedAt: string | null;
}

function rowKey(ownerKey: string) {
  return PREFIX + ownerKey;
}

function decryptSafe(value: string | undefined): string {
  if (!value) return "";
  try {
    return decryptSecret(value);
  } catch {
    return "";
  }
}

export async function getUserAmapConfig(ownerKey: string | null | undefined): Promise<UserAmapConfig> {
  if (!ownerKey) return { jsapiKey: "", securityCode: "", webServiceKey: "", updatedAt: null };
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: rowKey(ownerKey) } });
    if (!row) return { jsapiKey: "", securityCode: "", webServiceKey: "", updatedAt: null };
    const v = (row.value ?? {}) as StoredUserAmap;
    return {
      jsapiKey: decryptSafe(v.jsapiKeyEnc),
      securityCode: decryptSafe(v.securityCodeEnc),
      webServiceKey: decryptSafe(v.webServiceKeyEnc),
      updatedAt: row.updatedAt.toISOString(),
    };
  } catch {
    return { jsapiKey: "", securityCode: "", webServiceKey: "", updatedAt: null };
  }
}

export async function saveUserAmapConfig(
  ownerKey: string,
  input: { jsapiKey?: string; securityCode?: string; webServiceKey?: string },
): Promise<UserAmapConfig> {
  const current = await getUserAmapConfig(ownerKey);
  const jsapiKey = input.jsapiKey?.trim() || current.jsapiKey;
  const securityCode = input.securityCode?.trim() || current.securityCode;
  const webServiceKey = input.webServiceKey?.trim() || current.webServiceKey;
  const value: Record<string, string | number> = { version: 2 };
  if (jsapiKey) value.jsapiKeyEnc = encryptSecret(jsapiKey);
  if (securityCode) value.securityCodeEnc = encryptSecret(securityCode);
  if (webServiceKey) value.webServiceKeyEnc = encryptSecret(webServiceKey);
  await prisma.appSetting.upsert({
    where: { key: rowKey(ownerKey) },
    update: { value },
    create: { key: rowKey(ownerKey), value },
  });
  return { jsapiKey, securityCode, webServiceKey, updatedAt: new Date().toISOString() };
}

export async function clearUserAmapConfig(ownerKey: string): Promise<void> {
  await prisma.appSetting.deleteMany({ where: { key: rowKey(ownerKey) } });
}

/** 当前访客的 JSAPI：优先个人配置，否则回退平台默认（旧全站配置 → env）。 */
export async function getAmapJsapiSettingForOwner(ownerKey: string | null | undefined): Promise<AmapJsapiSetting> {
  const own = await getUserAmapConfig(ownerKey);
  if (own.jsapiKey && own.securityCode) {
    return { key: own.jsapiKey, securityCode: own.securityCode, source: "db", updatedAt: own.updatedAt };
  }
  return getAmapJsapiSetting();
}

/** 采集用 Web 服务 Key：优先个人 Key；只给管理员/旧任务回退平台 env。 */
export async function getAmapWebServiceKeyForOwner(
  ownerKey: string | null | undefined,
): Promise<{ key: string; source: "user" | "env" | "none" }> {
  const own = await getUserAmapConfig(ownerKey);
  if (own.webServiceKey) return { key: own.webServiceKey, source: "user" };
  const env = process.env.AMAP_WEBSERVICE_KEY ?? "";
  if (env) return { key: env, source: "env" };
  return { key: "", source: "none" };
}

/** 设置页使用的脱敏视图。 */
export async function getUserAmapPublic(ownerKey: string | null | undefined) {
  const own = await getUserAmapConfig(ownerKey);
  const global = await getAmapJsapiSetting();
  const ownJsapi = Boolean(own.jsapiKey && own.securityCode);
  const ownWebService = Boolean(own.webServiceKey);
  return {
    configured: ownJsapi || ownWebService,
    ownJsapi,
    ownWebService,
    jsapiKeyHint: own.jsapiKey ? maskSecret(own.jsapiKey) : null,
    securityHint: own.securityCode ? maskSecret(own.securityCode) : null,
    webServiceHint: own.webServiceKey ? maskSecret(own.webServiceKey) : null,
    updatedAt: own.updatedAt,
    platformJsapiConfigured: Boolean(global.key && global.securityCode),
    platformWebServiceConfigured: Boolean(process.env.AMAP_WEBSERVICE_KEY),
  };
}
