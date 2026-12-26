import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, audit, clientMeta } from "@/lib/auth";
import { requireOwnerKey } from "@/lib/access-control";
import { clearUserAmapConfig, getUserAmapPublic, saveUserAmapConfig } from "@/services/user-amap-settings";

export const dynamic = "force-dynamic";

const token = z.string().trim().min(8, "长度不足").max(200, "长度过长");

const putSchema = z.object({
  /** 个人 Web端 JS API Key + 安全密钥：用于自己页面上的地图底图 */
  key: token.optional(),
  securityCode: token.optional(),
  /** 个人 Web 服务 Key：用于自己发起的采集任务（不是 JSAPI Key） */
  webServiceKey: token.optional(),
  clear: z.boolean().optional(),
});

/**
 * 读取当前登录账号 / 访客自己的高德配置（脱敏视图）。
 * 普通邮箱账号也可以配置自己的高德 Key；不会看到平台 Key 的明文或 hint。
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const ownerKey = await requireOwnerKey(req);
    return ok(await getUserAmapPublic(ownerKey));
  } catch (e) {
    return handleApiError(e, "settings.amap.get");
  }
}

/**
 * 保存 / 清除当前账号自己的高德配置。保存后立即生效：
 * - 地图请刷新页面后使用个人 JSAPI Key；
 * - 新采集任务会使用个人 Web 服务 Key，并将结果写入全城共享的城市数据集。
 */
export async function PUT(req: Request) {
  const meta = clientMeta(req);
  try {
    await requireAdmin(req);
    const ownerKey = await requireOwnerKey(req);
    if (!ownerKey) throw Errors.invalid("缺少访问者标识，请刷新页面后重试");
    const body = putSchema.parse(await req.json());

    if (body.clear) {
      await clearUserAmapConfig(ownerKey);
      await audit("amap_jsapi.update", {
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { cleared: true, scope: "user" },
      });
      return ok(await getUserAmapPublic(ownerKey));
    }

    if (body.key && !body.securityCode) throw Errors.invalid("JSAPI Key 与安全密钥必须成对提交");
    if (!body.key && body.securityCode) throw Errors.invalid("JSAPI Key 与安全密钥必须成对提交");
    if (!body.key && !body.webServiceKey && !body.securityCode) {
      throw Errors.invalid("未提供新的 Key：留空表示保持不变；如需清除请点击「清除我的配置」");
    }

    await saveUserAmapConfig(ownerKey, {
      jsapiKey: body.key,
      securityCode: body.securityCode,
      webServiceKey: body.webServiceKey,
    });
    await audit("amap_jsapi.update", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { updated: true, scope: "user", jsapi: Boolean(body.key), webService: Boolean(body.webServiceKey) },
    });
    return ok(await getUserAmapPublic(ownerKey));
  } catch (e) {
    return handleApiError(e, "settings.amap.put");
  }
}
