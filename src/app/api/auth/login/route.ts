import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiError, Errors } from "@/lib/errors";
import { verifyAdminPassword, issueSession, audit, clientMeta } from "@/lib/auth";
import { sessionCookieOptions, SESSION_COOKIE, SESSION_TTL_S } from "@/lib/auth-token";
import { rateLimit, rateLimitReset } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({ password: z.string().min(1).max(200) });

/**
 * 管理员登录。
 * - 同 IP 10 分钟内最多 5 次尝试（进程内限流）。
 * - 密码来自服务端环境变量，不存在默认密码；未配置时返回 409 明确提示。
 * - 成功签发 HttpOnly 会话 Cookie，并写审计日志。
 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const rl = rateLimit(`login:${meta.ip}`, 5, 10 * 60 * 1000);
    if (!rl.ok) {
      await audit("login.rate_limited", { ip: meta.ip, userAgent: meta.userAgent });
      throw Errors.rateLimited(rl.retryAfterS);
    }

    const body = schema.parse(await req.json());
    const passed = await verifyAdminPassword(body.password);
    if (!passed) {
      await audit("login.fail", { ip: meta.ip, userAgent: meta.userAgent, detail: { reason: "bad_password" } });
      throw Errors.unauthorized("密码错误");
    }

    rateLimitReset(`login:${meta.ip}`);
    const { token, expiresAt } = await issueSession(meta);
    await audit("login.success", { ip: meta.ip, userAgent: meta.userAgent });

    const res = NextResponse.json({
      ok: true,
      data: { expiresAt: expiresAt.toISOString(), ttlSeconds: SESSION_TTL_S },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (e) {
    return handleApiError(e, "auth.login");
  }
}
