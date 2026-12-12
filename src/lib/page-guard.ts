import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, type SessionPayload } from "@/lib/auth-token";
import { validateSessionToken } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { assertProductionSafety } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * SSR 页面守卫（V2.2 S4）。
 *
 * 背景：middleware 只验签名、不查库，因此"已登出（服务端撤销）"的令牌依然能渲染页面，
 * 但对应 API 已被拒绝 —— SSR 与 API 规则不一致，属于认证绕过面。
 *
 * 本守卫与 API 的 `requireAdmin` 共用**同一个** `validateSessionToken`，
 * 保证页面与接口的判定完全一致。
 */
export async function requireAdminPage(): Promise<SessionPayload> {
  assertProductionSafety();

  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) redirect("/login");

  try {
    return await validateSessionToken(token);
  } catch (e) {
    if (e instanceof AppError && e.code === "AUTH_UNAVAILABLE") {
      // 认证存储不可用：不静默放行，也不假装"未登录"，直接抛出由错误边界展示
      logger.error("page_auth_unavailable");
      throw e;
    }
    redirect("/login");
  }
}
