import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import type { SessionPayload } from "@/lib/auth-token";
import { ownerKeyFromRequest } from "@/lib/visitor";

/**
 * 资源级授权（BOLA/IDOR 防护）。
 *
 * 规则：
 * - 管理员（role=admin）可访问全部资源；
 * - 非管理员只能访问 `ownerKey === 当前账号 ID（或旧访客 cm_visitor）` 的个人工作区资源；
 * - `ownerKey=null` 为历史/管理员数据，不向访客开放（除非管理员显式共享的数据模型）。
 */

export function isAdminSession(session: Pick<SessionPayload, "role">): boolean {
  return (session.role ?? "admin") === "admin";
}

/** Prisma where 片段：管理员不加限制，访客只能看自己创建的数据。 */
export function ownerScope(session: Pick<SessionPayload, "role">, ownerKey: string | null): { ownerKey?: string } {
  if (isAdminSession(session)) return {};
  return { ownerKey: ownerKey ?? "__no_owner__" };
}

export async function requireOwnerKey(req: Request): Promise<string | null> {
  return ownerKeyFromRequest(req);
}

export async function assertTaskAccess(
  req: Request,
  taskId: string,
  cityAdcode?: string,
): Promise<{ session: SessionPayload; ownerKey: string | null; task: { id: string; ownerKey: string | null; cityAdcode: string } }> {
  const session = await requireAdmin(req);
  const ownerKey = await ownerKeyFromRequest(req);
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: { id: true, ownerKey: true, cityAdcode: true, investigation: { select: { ownerKey: true } } },
  });
  if (!task) throw Errors.notFound("智能体任务");
  const effectiveOwner = task.ownerKey ?? task.investigation?.ownerKey ?? null;
  if (!isAdminSession(session)) {
    if (!ownerKey || effectiveOwner !== ownerKey) throw Errors.forbidden("无权访问该任务");
  }
  if (cityAdcode && task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  return {
    session,
    ownerKey,
    task: { id: task.id, ownerKey: effectiveOwner, cityAdcode: task.cityAdcode },
  };
}

export async function assertInvestigationAccess(
  req: Request,
  investigationId: string,
  cityAdcode?: string,
): Promise<{ session: SessionPayload; ownerKey: string | null; investigation: { id: string; ownerKey: string | null; cityAdcode: string } }> {
  const session = await requireAdmin(req);
  const ownerKey = await ownerKeyFromRequest(req);
  const inv = await prisma.investigation.findUnique({
    where: { id: investigationId },
    select: { id: true, ownerKey: true, cityAdcode: true },
  });
  if (!inv) throw Errors.notFound("投资调查");
  if (!isAdminSession(session) && (!ownerKey || inv.ownerKey !== ownerKey)) {
    throw Errors.forbidden("无权访问该调查");
  }
  if (cityAdcode && inv.cityAdcode !== cityAdcode) throw Errors.forbidden("调查不属于当前城市");
  return { session, ownerKey, investigation: inv };
}

/** 校验某个个人资源的 ownerKey 是否归当前会话所有。 */
export function assertOwned(
  session: Pick<SessionPayload, "role">,
  ownerKey: string | null,
  resourceOwner: string | null,
  message = "无权访问该资源",
): void {
  if (isAdminSession(session)) return;
  if (!ownerKey || resourceOwner !== ownerKey) throw Errors.forbidden(message);
}
