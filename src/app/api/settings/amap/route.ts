import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin, audit, clientMeta } from "@/lib/auth";
import { getAmapJsapiSetting, saveAmapJsapiSetting } from "@/services/app-settings";

export const dynamic = "force-dynamic";

const putSchema = z.object({
  /** 高德 JSAPI Key（Web端 JS API 类型），32 位十六进制；空字符串表示清除 */
  key: z.union([z.string().regex(/^[0-9a-fA-F]{16,64}$/, "JSAPI Key 应为 16~64 位十六进制"), z.literal("")]),
  /** 配套安全密钥（securityJsCode），同上格式；空字符串表示清除 */
  securityCode: z.union([z.string().regex(/^[0-9a-fA-F]{16,64}$/, "安全密钥应为 16~64 位十六进制"), z.literal("")]),
});

/** 读取当前生效的 JSAPI 配置（需登录；值为前端公开类型，不含服务端密钥）。 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const s = await getAmapJsapiSetting();
    return ok(s);
  } catch (e) {
    return handleApiError(e, "settings.amap.get");
  }
}

/** 保存 JSAPI 配置：写入数据库后立即生效，无需重启（服务端渲染时读取）。 */
export async function PUT(req: Request) {
  const meta = clientMeta(req);
  try {
    await requireAdmin(req);
    const body = putSchema.parse(await req.json());
    await saveAmapJsapiSetting({ key: body.key, securityCode: body.securityCode });
    await audit("amap_jsapi.update", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { cleared: !body.key && !body.securityCode, keyLength: body.key.length },
    });
    const s = await getAmapJsapiSetting();
    return ok(s);
  } catch (e) {
    return handleApiError(e, "settings.amap.put");
  }
}
