import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth-token";
import { VISITOR_COOKIE, VISITOR_TTL_S, issueVisitorToken, verifyVisitorToken } from "@/lib/visitor-token";
import { rateLimit } from "@/lib/rate-limit";

/**
 * 全局准入控制（Edge Runtime）。
 *
 * 三层职责：
 * 1. 生产 HTTPS 强制（V2.2 S6）——未走 https 的请求直接 308，避免口令与会话走明文；
 * 2. 安全响应头（防点击劫持 / MIME 嗅探 / Referrer 泄漏 / 脚本注入纵深）；
 * 3. 会话准入：只放行登录页、登录接口与健康探针；其余页面与 API 要求**签名有效**的会话。
 *
 * 反向代理头只在 TRUST_PROXY=true 时信任；重定向目标使用服务端配置的 APP_BASE_URL，
 * 绝不使用客户端可控的 X-Forwarded-Host。
 */
const PUBLIC_EXACT = new Set([
  "/login",
  "/admin/login",
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/email/login",
  "/api/auth/me",
  "/api/health",
]);
/** 无需登录的公开静态资源（页面中直接引用的图片等） */
const PUBLIC_ASSETS = new Set(["/mascot.svg", "/icon.svg"]);
const OWNER_HEADER = "x-cm-owner";

const MAX_JSON_BODY_BYTES = 256 * 1024;

function isPublic(pathname: string): boolean {
  return PUBLIC_EXACT.has(pathname) || PUBLIC_ASSETS.has(pathname);
}

function shouldForceHttps(): boolean {
  const explicit = process.env.FORCE_HTTPS;
  if (explicit === "true") return true;
  if (explicit === "false") return false;
  return process.env.NODE_ENV === "production" && process.env.ALLOW_INSECURE_DEFAULTS !== "true";
}

function harden(res: NextResponse): NextResponse {
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("X-DNS-Prefetch-Control", "off");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self), payment=(), usb=()");
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  return res;
}

function httpsRedirectTarget(pathname: string, search: string, req: NextRequest): URL | null {
  // 目标主机来自服务端配置；缺省时回落到请求 URL（已不使用 X-Forwarded-Host）
  const configured = process.env.APP_BASE_URL;
  try {
    if (configured) {
      const base = new URL(configured);
      base.protocol = "https:";
      base.pathname = "";
      base.search = "";
      base.hash = "";
      return new URL(`${pathname}${search}`, base);
    }
  } catch {
    // 配置非法时下面回落到请求 URL
  }
  const fallback = new URL(req.url);
  fallback.protocol = "https:";
  fallback.pathname = pathname;
  fallback.search = search;
  fallback.hash = "";
  return fallback;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // 每个浏览器一个匿名访问者 ID；Cookie 值带 HMAC 签名，防止伪造他人 ID 读取 BYOK 配置。
  const existingVisitor = req.cookies.get(VISITOR_COOKIE)?.value;
  const verifiedVisitor = await verifyVisitorToken(existingVisitor);
  let visitorId = verifiedVisitor ?? "";
  let visitorToken = verifiedVisitor ? (existingVisitor as string) : "";
  if (!verifiedVisitor) {
    const issued = await issueVisitorToken();
    visitorId = issued.id;
    visitorToken = issued.token;
  }
  const visitorIsNew = !verifiedVisitor;
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-cm-visitor", visitorId);
  // 默认归属键为旧访客 UUID；邮箱账号会话验证后会覆盖为账号 userId。
  requestHeaders.set(OWNER_HEADER, visitorId);
  const nextWithVisitor = () => NextResponse.next({ request: { headers: requestHeaders } });
  const finish = (res: NextResponse) => {
    if (visitorIsNew) {
      res.cookies.set(VISITOR_COOKIE, visitorToken!, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.COOKIE_SECURE === "true" || shouldForceHttps(),
        path: "/",
        maxAge: VISITOR_TTL_S,
      });
    }
    return harden(res);
  };

  // 健康检查允许经 HTTP 到达（容器探针/内网负载均衡），但只返回最小状态；
  // 其余路径在生产强制 HTTPS 时一律升级。只信任 TRUST_PROXY=true 时的 X-Forwarded-Proto。
  if (shouldForceHttps() && pathname !== "/api/health") {
    const trustProxy = process.env.TRUST_PROXY === "true";
    // 注意：NextRequest.nextUrl.protocol 也会受 X-Forwarded-Proto 影响，不能当作直连协议。
    // 未配置可信代理时应用自身只监听 HTTP（TLS 应在前置代理终结），一律升级；
    // 配置可信代理时只信任代理传入的 X-Forwarded-Proto。
    const proto = trustProxy ? (req.headers.get("x-forwarded-proto") ?? "").toLowerCase() : "";
    if (proto !== "https") {
      const target = httpsRedirectTarget(pathname, req.nextUrl.search, req);
      if (target) return finish(NextResponse.redirect(target, 308));
    }
  }

  // 写接口只接受 JSON 请求体，并限制体积；防止超大请求/表单类型绕过简单校验。
  if (pathname.startsWith("/api/") && ["POST", "PUT", "PATCH"].includes(req.method)) {
    const length = Number(req.headers.get("content-length") ?? "0");
    if (Number.isFinite(length) && length > MAX_JSON_BODY_BYTES) {
      return finish(
        NextResponse.json(
          { ok: false, error: { code: "PAYLOAD_TOO_LARGE", message: "请求体过大" } },
          { status: 413, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }
    if (Number.isFinite(length) && length > 0) {
      const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
      if (!contentType.startsWith("application/json")) {
        return finish(
          NextResponse.json(
            { ok: false, error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "请求体必须为 application/json" } },
            { status: 415, headers: { "Cache-Control": "no-store" } },
          ),
        );
      }
    }
  }

  if (isPublic(pathname)) return finish(nextWithVisitor());

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await verifySession(token) : null;
  if (session) {
    // 邮箱账号的数据归属是 userId（跨设备一致）；旧管理员/旧邀请码访客仍使用浏览器 visitorId。
    requestHeaders.set(OWNER_HEADER, session.userId ?? visitorId);
    // 跨站请求的明确拒绝（SameSite=Lax 之外的纵深防御）；保留对无该头客户端的兼容。
    const site = req.headers.get("sec-fetch-site");
    if (site === "cross-site" && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      return finish(
        NextResponse.json(
          { ok: false, error: { code: "FORBIDDEN", message: "跨站请求被拒绝" } },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }
    const role = session.role ?? "admin";
    // 计算/模型类接口的粗粒度限流（按会话令牌分桶；真正防爆破/防刷仍在业务侧）
    const heavy = [
      "/api/agent/chat",
      "/api/agent/investigate",
      "/api/agent/run",
      "/api/agent/requirements/understand",
      "/api/model-config/test",
      "/api/model-config/probe",
      "/api/spatial/analysis",
      "/api/spatial/export",
      "/api/spatial/tasks",
      "/api/decision/score",
      "/api/decision/scenario",
      "/api/investment/analyze",
    ].some((p) => pathname === p || pathname.startsWith(`${p}/`));
    if (heavy && req.method !== "GET") {
      const bucket = rateLimit(`heavy:${token ? token.slice(-16) : visitorId}`, 20, 60 * 1000);
      if (!bucket.ok) {
        return finish(
          NextResponse.json(
            { ok: false, error: { code: "RATE_LIMITED", message: `请求过于频繁，请 ${bucket.retryAfterS} 秒后重试` } },
            { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(bucket.retryAfterS) } },
          ),
        );
      }
    }
    // 平台级配置仍限管理员；采集任务与个人高德/模型 BYOK 配置允许登录用户按归属键访问，
    // 具体写操作由各 route handler 再做会话与 ownerKey 校验（普通用户只能用自己的 Key/任务）。
    const adminPrefixes = ["/api/call-logs", "/api/amap", "/admin"];
    const adminOnly = adminPrefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
    if (role !== "admin" && adminOnly) {
      return finish(
        NextResponse.json(
          { ok: false, error: { code: "FORBIDDEN", message: "该操作仅管理员可用，访客请使用公开演示功能" } },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }
    return finish(nextWithVisitor());
  }

  if (pathname.startsWith("/api/")) {
    return finish(
      NextResponse.json(
        { ok: false, error: { code: "UNAUTHORIZED", message: "未授权访问，请先登录" } },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname)}`;
  return finish(NextResponse.redirect(url));
}

export const config = {
  // 仅排除 Next 静态产物与 favicon；API 路径不能再通过 .txt/.xml 等后缀绕过中间件。
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico).*)"],
};
