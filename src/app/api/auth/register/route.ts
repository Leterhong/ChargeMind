import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleApiError, Errors, AppError } from "@/lib/errors";
import { audit, clientMeta, issueUserSession } from "@/lib/auth";
import { hashUserPassword } from "@/lib/user-password";
import { sessionCookieOptions, SESSION_COOKIE, SESSION_TTL_S } from "@/lib/auth-token";
import { rateLimit } from "@/lib/rate-limit";
import { assertProductionSafety } from "@/lib/env";
import { visitorIdFromRequest } from "@/lib/visitor";
import { migrateLegacyWorkspace } from "@/lib/workspace-migration";

export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().email("邮箱格式不正确").max(254),
  password: z.string().min(8, "密码至少 8 位").max(200, "密码过长"),
  name: z.string().trim().max(60).optional(),
});

/**
 * 邮箱注册。当前直接创建用户并登录；未来切换到邮箱验证码时，
 * 只需把“验证码校验”放在创建/找到 User 之后，并继续调用 issueUserSession。
 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    assertProductionSafety();

    const globalGate = rateLimit("register:global", 200, 60 * 60 * 1000);
    if (!globalGate.ok) throw Errors.rateLimited(globalGate.retryAfterS);
    const perIp = rateLimit(`register:ip:${meta.ip}`, 20, 60 * 60 * 1000);
    if (!perIp.ok) throw Errors.rateLimited(perIp.retryAfterS);

    const body = schema.parse(await req.json());
    const email = body.email.trim().toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) throw new AppError("EMAIL_TAKEN", "该邮箱已注册，请直接登录", 409);

    const passwordHash = await hashUserPassword(body.password);
    let user;
    try {
      user = await prisma.user.create({
        data: {
          email,
          name: body.name?.trim() || null,
          passwordHash,
          role: "user",
          status: "active",
        },
      });
    } catch (e) {
      if (typeof e === "object" && e !== null && (e as { code?: unknown }).code === "P2002") {
        throw new AppError("EMAIL_TAKEN", "该邮箱已注册，请直接登录", 409);
      }
      throw e;
    }

    // 同一浏览器里如果还保留旧邀请码访客工作区，自动迁移到新账号，避免旧用户重新配置/丢数据。
    const legacyVisitorId = await visitorIdFromRequest(req);
    const migrated = await migrateLegacyWorkspace(legacyVisitorId, user.id);

    const { token, expiresAt } = await issueUserSession(meta, user);
    await audit("user.register", {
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
    return handleApiError(e, "auth.register");
  }
}
