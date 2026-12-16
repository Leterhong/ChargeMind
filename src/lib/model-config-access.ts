import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { visitorIdFromRequest } from "@/lib/visitor";

/**
 * 公共部署 BYOK 边界：
 * 模型配置只属于创建它的浏览器访问者；跨访问者传入配置 ID 一律拒绝。
 */
export async function assertOwnedModelConfig(req: Request, id: string | null | undefined) {
  if (!id) return null;
  const visitorId = await visitorIdFromRequest(req);
  if (!visitorId) throw Errors.forbidden("缺少访问者标识，请刷新页面后重试");
  const cfg = await prisma.modelConfig.findFirst({ where: { id, visitorId, scope: "visitor" } });
  if (!cfg) throw Errors.forbidden("模型配置不属于当前浏览器，请重新选择或配置自己的模型");
  return cfg;
}
