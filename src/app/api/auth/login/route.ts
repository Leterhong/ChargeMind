import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiError, Errors } from "@/lib/errors";
import { verifyAdminPassword, issueSession, audit, clientMeta } from "@/lib/auth";
import { sessionCookieOptions, SESSION_COOKIE, SESSION_TTL_S } from "@/lib/auth-token";
import { rateLimit, rateLimitReset } from "@/lib/rate-limit";
import { assertProductionSafety } from "@/lib/env";

export const dynamic = "force-dynamic";

const schema = z.object({ password: z.string().min(1).max(200) });

/** 单 IP：10 分钟内 5 次 */
const IP_LIMIT = 5;
const IP_WINDOW_MS = 10 * 60 * 1000;
/** 全局闸门：10 分钟内 20 次（防止换 IP / 伪造 IP 后无限尝试） */
const GLOBAL_LIMIT = 20;
const GLOBAL_WINDOW_MS = 10 * 60 * 1000;

/**
 * 管理员登录。
 *
 * 限流为**双层**（V2.2 S5）：
 * - 全局闸门：无论来源 IP 是什么，10 分钟内超过 20 次尝试即拒绝；
 * - 单 IP：10 分钟内 5 次。
 * 客户端 IP 由 `clientMeta` 解析，且**不信任可伪造的请求头**（见 auth.ts::resolveClientIp），
 * 因此伪造 X-Forwarded-For 无法重置计数。
 *
 * 会话签发失败会返回 503（不签发令牌），见 auth.ts::issueSession。
 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    assertProductionSafety();

    const globalGate = rateLimit("login:global", GLOBAL_LIMIT, GLOBAL_WINDOW_MS);
    if (!globalGate.ok) {
      await audit("login.rate_limited", { ip: meta.ip, userAgent: meta.userAgent, actor: "anonymous", detail: { scope: "global" } });
      throw Errors.rateLimited(globalGate.retryAfterS);
    }

    const perIp = rateLimit(`login:ip:${meta.ip}`, IP_LIMIT, IP_WINDOW_MS);
    if (!perIp.ok) {
      await audit("login.rate_limited", { ip: meta.ip, userAgent: meta.userAgent, actor: "anonymous", detail: { scope: "ip" } });
      throw Errors.rateLimited(perIp.retryAfterS);
    }

    const body = schema.parse(await req.json());
    const passed = await verifyAdminPassword(body.password);
    if (!passed) {
      await audit("login.fail", { ip: meta.ip, userAgent: meta.userAgent, actor: "anonymous", detail: { reason: "bad_password" } });
      throw Errors.unauthorized("密码错误");
    }

    // 成功仅清当前 IP 桶：避免正常管理员被自己之前的失败次数牵连；
    // 全局桶不因一次成功登录清空，否则会重置攻击者的全局失败计数。
    rateLimitReset(`login:ip:${meta.ip}`);

    const { token, expiresAt } = await issueSession(meta);
    await audit("login.success", { ip: meta.ip, userAgent: meta.userAgent, actor: "admin" });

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
