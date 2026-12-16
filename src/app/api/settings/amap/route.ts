import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdminOnly, audit, clientMeta } from "@/lib/auth";
import { getAmapJsapiSetting, saveAmapJsapiSetting, toPublicSetting } from "@/services/app-settings";

export const dynamic = "force-dynamic";

const secret = z.string().regex(/^[0-9a-fA-F]{16,64}$/, "应为 16~64 位十六进制");

const putSchema = z.object({
  /** 新的 JSAPI Key（Web端 JS API 类型）；与 securityCode 必须成对提交 */
  key: secret.optional(),
  /** 配套安全密钥（securityJsCode） */
  securityCode: secret.optional(),
  /** 清除运行时配置（回落环境变量） */
  clear: z.boolean().optional(),
});

/**
 * 读取当前生效的 JSAPI 配置（需登录）。
 * **只返回脱敏信息**（configured + source + 首尾各 4 位的 hint），
 * 不回传 Key / 安全密钥明文 —— 设置页只显示"已配置"，不显示值。
 */
export async function GET(req: Request) {
  try {
    await requireAdminOnly(req);
    const s = await getAmapJsapiSetting();
    return ok(toPublicSetting(s));
  } catch (e) {
    return handleApiError(e, "settings.amap.get");
  }
}

/**
 * 保存 JSAPI 配置：写入数据库后立即生效，无需重启（服务端渲染时读取）。
 * - 只传一个值 → 422（必须成对，否则地图空白）；
 * - 两个都不传 → 422（留空表示保持不变，删除请用 clear）；
 * - `{ clear: true }` → 清除运行时配置，回落环境变量。
 */
export async function PUT(req: Request) {
  const meta = clientMeta(req);
  try {
    await requireAdminOnly(req);
    const body = putSchema.parse(await req.json());

    if (body.clear) {
      await saveAmapJsapiSetting({ key: "", securityCode: "" });
      await audit("amap_jsapi.update", {
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { cleared: true },
      });
      return ok(toPublicSetting(await getAmapJsapiSetting()));
    }

    if (!body.key && !body.securityCode) {
      throw Errors.invalid("未提供新的 Key/安全密钥：留空表示保持不变；如需清除请点击「清除配置」");
    }
    if (!body.key || !body.securityCode) {
      throw Errors.invalid("JSAPI Key 与安全密钥必须成对提交（只换其中一个会导致地图空白）");
    }

    await saveAmapJsapiSetting({ key: body.key, securityCode: body.securityCode });
    await audit("amap_jsapi.update", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      // 只记录"更新了"，不记录任何密钥内容（长度也不落库）
      detail: { updated: true },
    });
    return ok(toPublicSetting(await getAmapJsapiSetting()));
  } catch (e) {
    return handleApiError(e, "settings.amap.put");
  }
}
