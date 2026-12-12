import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { getServerEnv, getAmapClientConfig } from "@/lib/env";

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
    return ok({
      database: { connected: db, error: dbError },
      config: {
        webserviceKey: Boolean(env.AMAP_WEBSERVICE_KEY),
        jsapi: getAmapClientConfig().configured,
        encryptionKey: true, // 启动校验已保证格式合法
        logLevel: env.LOG_LEVEL,
      },
      time: new Date().toISOString(),
    });
  } catch (e) {
    return handleApiError(e, "health");
  }
}