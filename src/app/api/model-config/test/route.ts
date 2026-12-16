import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { testModelConnection, probeToolCalling } from "@/services/model-client";
import { prisma } from "@/lib/prisma";
import { visitorIdFromRequest } from "@/lib/visitor";
import { Errors } from "@/lib/errors";

export const dynamic = "force-dynamic";

const schema = z.object({
  id: z.string().min(1),
  mode: z.enum(["chat", "tools"]).default("chat"),
});

/** 用户主动触发的模型连接/能力测试；只发最小请求，不记录任何密钥。 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const body = schema.parse(await req.json());
    const visitorId = await visitorIdFromRequest(req);
    const owned = await prisma.modelConfig.findUnique({ where: { id: body.id } });
    if (!owned || !visitorId || owned.visitorId !== visitorId || owned.scope !== "visitor") {
      throw Errors.forbidden("只能测试当前浏览器自己的模型配置");
    }
    if (body.mode === "tools") {
      const r = await probeToolCalling(body.id);
      await audit("model_config.test_tools", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { id: body.id, supported: r.supported, latencyMs: r.latencyMs } });
      return ok(r);
    }
    const r = await testModelConnection(body.id);
    await audit("model_config.test_chat", { ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session), detail: { id: body.id, latencyMs: r.latencyMs } });
    return ok(r);
  } catch (e) {
    return handleApiError(e, "model-config.test");
  }
}
