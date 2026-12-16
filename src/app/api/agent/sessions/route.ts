import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { isAdminSession, ownerScope, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 会话列表 */
export async function GET(req: Request) {
  try {
    const session = await requireAdmin(req);
    const ownerKey = await requireOwnerKey(req);
    const sessions = await prisma.chatSession.findMany({
      where: ownerScope(session, ownerKey),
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
    const session = await requireAdmin(req);
    const id = new URL(req.url).searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    const ownerKey = await requireOwnerKey(req);
    // deleteMany + 归属条件：不会误删他人会话，也不因重复删除抛 P2025
    const result = await prisma.chatSession.deleteMany({ where: { id, ...ownerScope(session, ownerKey) } });
    if (result.count === 0) {
      const exists = await prisma.chatSession.findUnique({ where: { id }, select: { id: true } });
      if (exists) throw Errors.forbidden("无权删除该会话");
      throw Errors.notFound("会话");
    }
    return ok({ deleted: id });
  } catch (e) {
    return handleApiError(e, "agent.sessions.delete");
  }
}
