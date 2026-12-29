import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { getServerEnv, collectSecurityIssues, forceHttpsEnabled, cookieSecureEnabled, isProduction, trustProxyEnabled } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";
import { readCookie, validateSessionToken } from "@/lib/auth";
import { SESSION_COOKIE } from "@/lib/auth-token";

export const dynamic = "force-dynamic";

/**
 * 健康检查：数据库连通性 +（仅管理员）配置与安全状态诊断。
 *
 * 信息边界：此接口**公开**，因此匿名/访客响应只包含最小存活状态，
 * 不回传数据库错误消息、密钥配置状态、安全闸门问题等运维诊断信息。
 */
export async function GET(req: Request) {
  let dbConnected = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbConnected = true;
  } catch (e) {
    const code = e && typeof e === "object" ? (e as { code?: unknown }).code : null;
    // 仅写服务端日志；公开响应不暴露数据库错误类别
    console.error("[health] database probe failed", typeof code === "string" ? code : "unknown");
  }

  let admin = false;
  try {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) {
      const session = await validateSessionToken(token);
      admin = (session.role ?? "admin") === "admin";
    }
  } catch {
    admin = false;
  }

  try {
    const env = getServerEnv();
    const base = {
      database: { connected: dbConnected },
      time: new Date().toISOString(),
    };
    // 非管理员只返回最小存活状态：不透露平台 JSAPI / Web 服务 Key / 管理员配置状态。
    if (!admin) return ok(base);

    const jsapi = await getAmapJsapiSetting();
    const securityIssues = collectSecurityIssues();
    return ok({
      ...base,
      config: {
        jsapi: jsapi.source !== "none",
        jsapiSource: jsapi.source,
        webserviceKey: Boolean(env.AMAP_WEBSERVICE_KEY),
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
    });
  } catch (e) {
    return handleApiError(e, "health");
  }
}
