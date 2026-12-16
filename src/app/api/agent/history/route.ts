import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { assertOwned, isAdminSession, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 会话历史：消息 + 真实工具调用记录（含失败与模拟标识） */
export async function GET(req: Request) {
  try {
    const sessionPayload = await requireAdmin(req);
    const id = new URL(req.url).searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    const session = await prisma.chatSession.findUnique({
      where: { id },
      include: {
        messages: { orderBy: { createdAt: "asc" } },
        toolCalls: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!session) throw Errors.notFound("会话");
    assertOwned(sessionPayload, await requireOwnerKey(req), session.ownerKey, "无权查看该会话");
    return ok({
      id: session.id,
      title: session.title,
      messages: session.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, payload: m.payload, createdAt: m.createdAt.toISOString() })),
      toolCalls: session.toolCalls.map((t) => ({
        id: t.id, tool: t.tool, args: t.args, status: t.status, resultSummary: t.resultSummary,
        evidence: t.evidence, sources: t.sources, isSimulated: t.isSimulated, durationMs: t.durationMs, createdAt: t.createdAt.toISOString(),
      })),
    });
  } catch (e) {
    return handleApiError(e, "agent.history");
  }
}
