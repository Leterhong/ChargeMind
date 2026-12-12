import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { getServerEnv } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";

export const dynamic = "force-dynamic";

/** 健康检查：数据库连通性 + 各配置项状态（不回传任何密钥值）。 */
export async function GET() {
  try {
    let db = false;
    let dbError: string | null = null;
    try {
      await prisma.$queryRaw`SELECT 1`;
      db = true;
    } catch (e) {
      dbError = e instanceof Error ? e.message.slice(0, 200) : "unknown";
    }
    const env = getServerEnv();
    const jsapi = await getAmapJsapiSetting();
    return ok({
      database: { connected: db, error: dbError },
      config: {
        webserviceKey: Boolean(env.AMAP_WEBSERVICE_KEY),
        jsapi: jsapi.source !== "none",
        jsapiSource: jsapi.source,
        encryptionKey: true, // 启动校验已保证格式合法
        adminPasswordConfigured: Boolean(process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD_HASH),
        logLevel: env.LOG_LEVEL,
      },
      time: new Date().toISOString(),
    });
  } catch (e) {
    return handleApiError(e, "health");
  }
}