import { ok, handleApiError, AppError } from "@/lib/errors";
import { readCookie, validateSessionToken } from "@/lib/auth";
import { SESSION_COOKIE, type SessionPayload } from "@/lib/auth-token";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/** 当前会话状态（公开）：登录页据此决定提示文案，前端据此判断是否已登录。 */
export async function GET(req: Request) {
  try {
    const token = readCookie(req, SESSION_COOKIE);
    let session: SessionPayload | null = null;
    if (token) {
      try {
        // 与业务 API 共用权威校验：查库确认未撤销、未过期；失败关闭
        session = await validateSessionToken(token);
      } catch (e) {
        if (e instanceof AppError && e.code === "AUTH_UNAVAILABLE") throw e;
        session = null;
      }
    }
    const user = session?.userId
      ? await prisma.user.findUnique({
          where: { id: session.userId },
          select: { id: true, email: true, name: true },
        })
      : null;
    return ok({
      authenticated: Boolean(session),
      role: session ? (session.role ?? "admin") : null,
      userId: session?.userId ?? null,
      email: user?.email ?? null,
      name: user?.name ?? null,
      expiresAt: session ? new Date(session.exp * 1000).toISOString() : null,
      passwordConfigured: Boolean(process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD_HASH),
    });
  } catch (e) {
    return handleApiError(e, "auth.me");
  }
}
