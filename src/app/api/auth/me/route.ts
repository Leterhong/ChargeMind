import { ok, handleApiError } from "@/lib/errors";
import { readCookie } from "@/lib/auth";
import { SESSION_COOKIE, verifySession } from "@/lib/auth-token";

export const dynamic = "force-dynamic";

/** 当前会话状态（公开）：登录页据此决定提示文案，前端据此判断是否已登录。 */
export async function GET(req: Request) {
  try {
    const token = readCookie(req, SESSION_COOKIE);
    const session = token ? await verifySession(token) : null;
    return ok({
      authenticated: Boolean(session),
      expiresAt: session ? new Date(session.exp * 1000).toISOString() : null,
      passwordConfigured: Boolean(process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD_HASH),
    });
  } catch (e) {
    return handleApiError(e, "auth.me");
  }
}
