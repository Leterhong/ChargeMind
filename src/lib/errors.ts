import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { logger } from "@/lib/logger";

/** 统一业务错误：code 面向前端可判定，status 为 HTTP 状态。 */
export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number = 400,
    public detail?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const Errors = {
  notConfigured: (what: string) =>
    new AppError("NOT_CONFIGURED", `${what}未配置，请先完成配置后再使用`, 409),
  notFound: (what: string) => new AppError("NOT_FOUND", `${what}不存在`, 404),
  upstream: (what: string, detail?: unknown) =>
    new AppError("UPSTREAM_ERROR", `${what}调用失败`, 502, detail),
  invalid: (msg: string) => new AppError("INVALID_INPUT", msg, 422),
  unauthorized: (msg = "未授权访问，请先登录") => new AppError("UNAUTHORIZED", msg, 401),
  forbidden: (msg = "无权执行该操作") => new AppError("FORBIDDEN", msg, 403),
  rateLimited: (retryAfterS: number) =>
    new AppError("RATE_LIMITED", `请求过于频繁，请 ${retryAfterS} 秒后重试`, 429, { retryAfterS }),
  blocked: (msg: string) => new AppError("BLOCKED_TARGET", msg, 400),
} as const;

export function ok<T>(data: T, init?: ResponseInit) {
  return NextResponse.json({ ok: true, data }, init);
}

/** API Route 统一错误出口：业务错误透出 code，未知错误脱敏。 */
export function handleApiError(err: unknown, scope: string) {
  if (err instanceof AppError) {
    // detail 可能包含上游地址/内部原因，只写服务端日志，不回传客户端
    logger.warn("api_error", { scope, code: err.code, message: err.message, detail: err.detail });
    return NextResponse.json(
      { ok: false, error: { code: err.code, message: err.message } },
      { status: err.status },
    );
  }
  if (err instanceof ZodError) {
    const msg = err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return NextResponse.json(
      { ok: false, error: { code: "INVALID_INPUT", message: msg } },
      { status: 422 },
    );
  }
  if (err instanceof SyntaxError) {
    logger.warn("api_bad_json", { scope, message: err.message });
    return NextResponse.json(
      { ok: false, error: { code: "INVALID_INPUT", message: "请求体不是合法的 JSON" } },
      { status: 400 },
    );
  }
  const prismaCode =
    typeof err === "object" && err !== null && "code" in err ? (err as { code?: unknown }).code : undefined;
  if (prismaCode === "P2025") {
    return NextResponse.json(
      { ok: false, error: { code: "NOT_FOUND", message: "目标记录不存在或已被删除" } },
      { status: 404 },
    );
  }
  if (prismaCode === "P2002") {
    return NextResponse.json(
      { ok: false, error: { code: "CONFLICT", message: "记录已存在，请勿重复提交" } },
      { status: 409 },
    );
  }
  logger.error("api_unexpected_error", { scope, err });
  return NextResponse.json(
    { ok: false, error: { code: "INTERNAL_ERROR", message: "服务内部错误，请查看服务端日志" } },
    { status: 500 },
  );
}
