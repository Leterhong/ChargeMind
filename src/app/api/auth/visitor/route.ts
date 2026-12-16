import { NextResponse } from "next/server";
import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { handleApiError, Errors } from "@/lib/errors";
import { issueSession, audit, clientMeta } from "@/lib/auth";
import { sessionCookieOptions, SESSION_COOKIE, SESSION_TTL_S } from "@/lib/auth-token";
import { rateLimit, rateLimitReset } from "@/lib/rate-limit";
import { assertProductionSafety } from "@/lib/env";

export const dynamic = "force-dynamic";

const schema = z.object({ code: z.string().min(1).max(200) });

function codeMatches(input: string, expected: string): boolean {
  const a = Buffer.from(input.trim());
  const b = Buffer.from(expected.trim());
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** 访客邀请码登录：只签发 visitor 角色，不给管理员权限或模型 Key。 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    assertProductionSafety();
    const expected = process.env.VISITOR_ACCESS_CODE;
    if (!expected) throw Errors.notConfigured("访客邀请码（VISITOR_ACCESS_CODE）");

    const gate = rateLimit("visitor-login:global", 30, 10 * 60 * 1000);
    if (!gate.ok) throw Errors.rateLimited(gate.retryAfterS);
    const perIp = rateLimit(`visitor-login:ip:${meta.ip}`, 10, 10 * 60 * 1000);
    if (!perIp.ok) throw Errors.rateLimited(perIp.retryAfterS);

    const body = schema.parse(await req.json());
    if (!codeMatches(body.code, expected)) {
      await audit("visitor.login.fail", { ip: meta.ip, userAgent: meta.userAgent, actor: "anonymous", detail: { reason: "bad_code" } });
      throw Errors.unauthorized("邀请码错误");
    }

    rateLimitReset(`visitor-login:ip:${meta.ip}`);
    const { token, expiresAt } = await issueSession(meta, "visitor");
    await audit("visitor.login.success", { ip: meta.ip, userAgent: meta.userAgent, actor: "visitor" });

    const res = NextResponse.json({
      ok: true,
      data: { role: "visitor", expiresAt: expiresAt.toISOString(), ttlSeconds: SESSION_TTL_S },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (e) {
    return handleApiError(e, "auth.visitor.login");
  }
}
