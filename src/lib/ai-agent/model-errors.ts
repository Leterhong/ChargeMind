import { AppError } from "@/lib/errors";

/**
 * 模型调用失败分类（V2.9 Phase 2.1）。
 *
 * 目标：前端与服务端能区分认证、权限、限流、超时、网络、模型/接口不存在、
 * 请求被拒、供应商故障与响应格式错误；不把上游响应体或任何密钥带出。
 */
export type ModelFailureKind =
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "timeout"
  | "network"
  | "not_found"
  | "bad_request"
  | "unsupported"
  | "server_error"
  | "bad_response"
  | "http_error"
  | "unknown";

export interface ModelFailureDetail {
  kind: ModelFailureKind;
  httpStatus?: number;
  reason?: string;
}

function failure(code: string, message: string, detail: ModelFailureDetail): AppError {
  return new AppError(code, message, 502, detail);
}

/** HTTP 状态码 → 可判定的模型错误。 */
export function modelHttpError(status: number): AppError {
  if (status === 401) {
    return failure("MODEL_UNAUTHORIZED", "模型服务认证失败（401）：API Key 无效、已过期或未正确配置", { kind: "unauthorized", httpStatus: status });
  }
  if (status === 403) {
    return failure("MODEL_FORBIDDEN", "模型服务拒绝访问（403）：Key 权限不足、地区受限或模型未开通", { kind: "forbidden", httpStatus: status });
  }
  if (status === 404) {
    return failure("MODEL_NOT_FOUND", "模型或接口不存在（404）：请检查模型标识与 Base URL", { kind: "not_found", httpStatus: status });
  }
  if (status === 408 || status === 504) {
    return failure("MODEL_TIMEOUT", `模型服务超时（${status}）`, { kind: "timeout", httpStatus: status });
  }
  if (status === 429) {
    return failure("MODEL_RATE_LIMITED", "模型服务限流或配额不足（429）：请稍后重试或检查账户配额", { kind: "rate_limited", httpStatus: status });
  }
  if (status === 400 || status === 422) {
    return failure("MODEL_BAD_REQUEST", `模型请求被拒绝（${status}）：请检查模型标识、参数或内容策略`, { kind: "bad_request", httpStatus: status });
  }
  if (status >= 500) {
    return failure("MODEL_SERVER_ERROR", `模型服务暂不可用（${status}）：供应商侧故障，可稍后重试`, { kind: "server_error", httpStatus: status });
  }
  return failure("MODEL_HTTP_ERROR", `模型服务返回异常状态（${status}）`, { kind: "http_error", httpStatus: status });
}

export function modelBadResponse(reason: string): AppError {
  return failure("MODEL_BAD_RESPONSE", `模型响应格式异常：${reason}`, { kind: "bad_response", reason });
}

function detailReason(e: AppError): string {
  const d = e.detail;
  if (!d || typeof d !== "object") return "";
  const obj = d as Record<string, unknown>;
  return typeof obj.reason === "string" ? obj.reason : "";
}

/**
 * 把 safeHttpsPost / 调用层抛出的错误归一为模型错误。
 * 安全阻断、未配置、协议不支持等业务错误保持原样，避免被误报为网络故障。
 */
export function normalizeModelError(e: unknown): AppError {
  if (e instanceof AppError) {
    if (e.code !== "UPSTREAM_ERROR") return e;
    const reason = detailReason(e);
    const text = `${e.message} ${reason}`.toLowerCase();
    if (/请求超时|timeout|timedout|etimedout|aborted|abort/.test(text)) {
      return failure("MODEL_TIMEOUT", "模型调用超时：供应商未在配置时限内返回", { kind: "timeout", reason: reason || undefined });
    }
    if (/域名解析|enotfound|eai_again|econnrefused|econnreset|econnaborted|socket|network|fetch failed|getaddrinfo/.test(text)) {
      return failure("MODEL_NETWORK", "模型网络连接失败：无法解析或连接供应商地址", { kind: "network", reason: reason || undefined });
    }
    if (/响应体超过|非合法 json|缺少内容|响应格式/.test(text)) {
      return modelBadResponse(reason || "响应体超限或无法解析");
    }
    const httpStatus = typeof (e.detail as { httpStatus?: unknown } | undefined)?.httpStatus === "number"
      ? (e.detail as { httpStatus: number }).httpStatus
      : undefined;
    if (httpStatus) return modelHttpError(httpStatus);
    return failure("MODEL_CALL_FAILED", "模型调用失败：未识别的上游错误", { kind: "unknown", reason: reason || undefined });
  }

  if (e instanceof Error) {
    const text = `${e.name} ${e.message}`.toLowerCase();
    if (/abort|timeout|timedout|etimedout/.test(text)) {
      return failure("MODEL_TIMEOUT", "模型调用超时：供应商未在配置时限内返回", { kind: "timeout" });
    }
    if (/enotfound|eai_again|econnrefused|econnreset|econnaborted|socket|network|fetch failed|getaddrinfo/.test(text)) {
      return failure("MODEL_NETWORK", "模型网络连接失败：无法解析或连接供应商地址", { kind: "network" });
    }
    return failure("MODEL_CALL_FAILED", "模型调用失败：客户端或运行环境异常", { kind: "unknown", reason: e.message.slice(0, 200) });
  }

  return failure("MODEL_CALL_FAILED", "模型调用失败：未知异常", { kind: "unknown" });
}
