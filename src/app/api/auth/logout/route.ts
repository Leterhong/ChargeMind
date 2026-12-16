import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/errors";
import { audit, clientMeta, revokeSession, readCookie, actorOf } from "@/lib/auth";
import { sessionCookieOptions, SESSION_COOKIE, verifySession } from "@/lib/auth-token";

export const dynamic = "force-dynamic";

/** 退出登录：服务端撤销令牌 + 清除会话 Cookie + 留痕。 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const token = readCookie(req, SESSION_COOKIE);
    const session = token ? await verifySession(token) : null;
    const revoked = await revokeSession(req);
    await audit("logout", { ip: meta.ip, userAgent: meta.userAgent, actor: session ? actorOf(session) : "anonymous", detail: { revoked } });
    const res = NextResponse.json({ ok: true, data: { loggedOut: true, revoked } });
    res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(), maxAge: 0 });
    return res;
  } catch (e) {
    return handleApiError(e, "auth.logout");
  }
}
