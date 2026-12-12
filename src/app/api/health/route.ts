import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { getServerEnv, collectSecurityIssues, forceHttpsEnabled, cookieSecureEnabled, isProduction, trustProxyEnabled } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";

export const dynamic = "force-dynamic";

/**
 * 健康检查：数据库连通性 + 配置状态。
 *
 * 信息边界（V2.2 S6）：此接口**公开**，因此绝不回传原始错误消息
 * （数据库错误里可能带主机名、用户名、连接串片段），只回传错误类别码。
 */
export async function GET() {
  let dbConnected = false;
  let dbErrorCode: string | null = null;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbConnected = true;
  } catch (e) {
    const code = e && typeof e === "object" ? (e as { code?: unknown }).code : null;
    dbErrorCode = typeof code === "string" ? code : "DB_UNAVAILABLE";
  }

  try {
    const env = getServerEnv();
    const jsapi = await getAmapJsapiSetting();
    const securityIssues = collectSecurityIssues();
    return ok({
      database: { connected: dbConnected, errorCode: dbErrorCode },
      config: {
        webserviceKey: Boolean(env.AMAP_WEBSERVICE_KEY),
        jsapi: jsapi.source !== "none",
        jsapiSource: jsapi.source,
        encryptionKey: true,
        adminPasswordConfigured: Boolean(process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD_HASH),
        logLevel: env.LOG_LEVEL,
      },
      security: {
        production: isProduction(),
        httpsEnforced: forceHttpsEnabled(),
        cookieSecure: cookieSecureEnabled(),
        trustProxy: trustProxyEnabled(),
        insecureDefaultsAllowed: process.env.ALLOW_INSECURE_DEFAULTS === "true",
        issues: securityIssues.map((i) => i.key),
      },
      time: new Date().toISOString(),
    });
  } catch (e) {
    return handleApiError(e, "health");
  }
}
