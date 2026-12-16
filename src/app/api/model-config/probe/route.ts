import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { probeModelCapabilities } from "@/lib/ai-agent/capabilities";
import { prisma } from "@/lib/prisma";
import { visitorIdFromRequest } from "@/lib/visitor";
import { Errors } from "@/lib/errors";

export const dynamic = "force-dynamic";

const schema = z.object({ id: z.string().min(1) });

/**
 * 完整能力探测（用户主动触发，会产生模型调用费用）。
 * 逐项真实请求：对话/流式/工具/工具结果回传/多轮/JSON；结果落库。
 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const body = schema.parse(await req.json());
    const visitorId = await visitorIdFromRequest(req);
    const owned = await prisma.modelConfig.findUnique({ where: { id: body.id } });
    if (!owned || !visitorId || owned.visitorId !== visitorId || owned.scope !== "visitor") {
      throw Errors.forbidden("只能探测当前浏览器自己的模型配置");
    }
    const caps = await probeModelCapabilities(body.id);
    await audit("model_config.probe", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      actor: actorOf(session),
      detail: { id: body.id, toolsUsable: caps.toolsUsable, chat: caps.chat.status, tools: caps.tools.status, stream: caps.stream.status, json: caps.json.status },
    });
    return ok(caps);
  } catch (e) {
    return handleApiError(e, "model-config.probe");
  }
}
