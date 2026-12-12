import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** 会话列表 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const sessions = await prisma.chatSession.findMany({
      orderBy: { updatedAt: "desc" },
      take: 30,
      include: { _count: { select: { messages: true, toolCalls: true } } },
    });
    return ok(sessions.map((s) => ({
      id: s.id, title: s.title, createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString(),
      messageCount: s._count.messages, toolCallCount: s._count.toolCalls,
    })));
  } catch (e) {
    return handleApiError(e, "agent.sessions");
  }
}

export async function DELETE(req: Request) {
  try {
    await requireAdmin(req);
    const id = new URL(req.url).searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    await prisma.chatSession.delete({ where: { id } });
    return ok({ deleted: id });
  } catch (e) {
    return handleApiError(e, "agent.sessions.delete");
  }
}