import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleApiError, Errors } from "@/lib/errors";
import { audit, clientMeta, issueUserSession } from "@/lib/auth";
import { DUMMY_USER_PASSWORD_HASH, verifyUserPassword } from "@/lib/user-password";
import { sessionCookieOptions, SESSION_COOKIE, SESSION_TTL_S } from "@/lib/auth-token";
import { rateLimit, rateLimitReset } from "@/lib/rate-limit";
import { assertProductionSafety } from "@/lib/env";
import { visitorIdFromRequest } from "@/lib/visitor";
import { migrateLegacyWorkspace } from "@/lib/workspace-migration";

export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().email("邮箱格式不正确").max(254),
  password: z.string().min(1, "请输入密码").max(200, "密码过长"),
});

/**
 * 邮箱密码登录。
 *
 * 未来如果要切换为“邮箱验证码登录”，保留 User 表与 issueUserSession 不变：
 * 校验验证码通过后找到/创建同邮箱的 User，再走同样会话签发即可；已有账号无需重新注册。
 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    assertProductionSafety();

    const body = schema.parse(await req.json());
    const email = body.email.trim().toLowerCase();
    const emailKey = createHash("sha256").update(email).digest("hex");

    const globalGate = rateLimit("user-login:global", 200, 10 * 60 * 1000);
    if (!globalGate.ok) throw Errors.rateLimited(globalGate.retryAfterS);
    const perIp = rateLimit(`user-login:ip:${meta.ip}`, 20, 10 * 60 * 1000);
    if (!perIp.ok) throw Errors.rateLimited(perIp.retryAfterS);
    const perEmail = rateLimit(`user-login:email:${emailKey}`, 10, 10 * 60 * 1000);
    if (!perEmail.ok) throw Errors.rateLimited(perEmail.retryAfterS);

    const user = await prisma.user.findUnique({ where: { email } });
    // 对不存在的邮箱也做一次 scrypt，避免通过响应耗时枚举账号。
    const passwordOk = await verifyUserPassword(body.password, user?.passwordHash ?? DUMMY_USER_PASSWORD_HASH);
    if (!user || !user.passwordHash || !passwordOk) {
      await audit("user.login.fail", { ip: meta.ip, userAgent: meta.userAgent, actor: "anonymous", detail: { reason: "bad_credentials" } });
      throw Errors.unauthorized("邮箱或密码错误");
    }
    if (user.status !== "active") {
      throw Errors.forbidden("账号已停用，请联系管理员");
    }

    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const legacyVisitorId = await visitorIdFromRequest(req);
    const migrated = await migrateLegacyWorkspace(legacyVisitorId, user.id);

    rateLimitReset(`user-login:ip:${meta.ip}`);
    rateLimitReset(`user-login:email:${emailKey}`);
    const { token, expiresAt } = await issueUserSession(meta, user);
    await audit("user.login.success", {
      ip: meta.ip,
      userAgent: meta.userAgent,
      actor: "user",
      detail: { userId: user.id, migrated: migrated.total },
    });

    const res = NextResponse.json({
      ok: true,
      data: {
        user: { id: user.id, email: user.email, name: user.name },
        expiresAt: expiresAt.toISOString(),
        ttlSeconds: SESSION_TTL_S,
      },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (e) {
    return handleApiError(e, "auth.email.login");
  }
}
