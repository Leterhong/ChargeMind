import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleApiError } from "@/lib/errors";
import { runAgent, type AgentEvent } from "@/services/agent-orchestrator";
import { logger } from "@/lib/logger";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { assertOwnedModelConfig } from "@/lib/model-config-access";
import { assertOwned, isAdminSession, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const schema = z.object({
  input: z.string().min(1).max(500),
  sessionId: z.string().optional(),
  modelConfigId: z.string().optional(),
  withAiInterpretation: z.boolean().default(false),
});

/** Agent 会话入口：SSE 流式返回步骤/工具调用/结果卡片/结论。 */
export async function POST(req: Request) {
  let sessionPayload;
  try {
    sessionPayload = await requireAdmin(req);
  } catch (e) {
    return handleApiError(e, "agent.chat.auth");
  }

  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(await req.json());
  } catch (e) {
    return handleApiError(e, "agent.chat.parse");
  }

  const ownerKey = await requireOwnerKey(req);
  const session = body.sessionId
    ? await prisma.chatSession.findUnique({ where: { id: body.sessionId } })
    : null;
  if (session) assertOwned(sessionPayload, ownerKey, session.ownerKey, "无权访问该会话");
  const sess = session ?? await prisma.chatSession.create({ data: { title: body.input.slice(0, 40), ownerKey } });
  await prisma.chatMessage.create({ data: { sessionId: sess.id, role: "user", content: body.input } });

  // 显式开启解读但未配置模型 → 不调用模型（编排器内跳过并提示）
  let modelConfigId: string | null = null;
  if (body.withAiInterpretation && body.modelConfigId) {
    const cfg = await assertOwnedModelConfig(req, body.modelConfigId);
    if (cfg && cfg.enabled) modelConfigId = cfg.id;
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: AgentEvent) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          // 客户端断开：忽略写入错误
        }
      };
      try {
        await runAgent({ sessionId: sess.id, input: body.input, currentCityAdcode: await getCurrentCityKey(), modelConfigId, withAiInterpretation: body.withAiInterpretation, emit, ownerKey });
      } catch (e) {
        logger.error("agent_stream_error", { err: e });
        // 不向客户端回显内部异常细节（可能含表名/主机名）；详情只进服务端日志
        emit({ type: "error", text: "流式执行失败，请稍后重试" });
        emit({ type: "done" });
      } finally {
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Session-Id": sess.id,
    },
  });
}
