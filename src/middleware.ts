import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth-token";

/**
 * 全局准入控制（Edge Runtime）。
 *
 * 三层职责：
 * 1. 生产 HTTPS 强制（V2.2 S6）——未走 https 的请求直接 308，避免口令与会话走明文；
 * 2. 安全响应头（防点击劫持 / MIME 嗅探 / Referrer 泄漏）；
 * 3. 会话准入：只放行登录页、登录接口与健康探针；其余页面与 API 要求**签名有效**的会话。
 *
 * 注意：此处只验签名（Edge 无 Prisma），**权威校验在服务端**——
 * API 走 `requireAdmin`，页面走 `requireAdminPage`，两者共用 `validateSessionToken`，
 * 因此"登出后签名仍有效"的旧令牌不会渲染页面（V2.2 S4 修复）。
 */
const PUBLIC_EXACT = new Set(["/login", "/admin/login", "/api/auth/login", "/api/auth/visitor", "/api/auth/me", "/api/health"]);

function isPublic(pathname: string): boolean {
  return PUBLIC_EXACT.has(pathname);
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
  return res;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // 每个浏览器一个匿名访问者 ID；模型配置只绑定该 ID，避免公共部署共用同一把 Key。
  const existingVisitor = req.cookies.get("cm_visitor")?.value;
  const visitorId = existingVisitor ?? crypto.randomUUID();
  const visitorIsNew = !existingVisitor;
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-cm-visitor", visitorId);
  const nextWithVisitor = () => NextResponse.next({ request: { headers: requestHeaders } });
  const finish = (res: NextResponse) => {
    if (visitorIsNew) {
      res.cookies.set("cm_visitor", visitorId, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.COOKIE_SECURE === "true" || shouldForceHttps(),
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
      });
    }
    return harden(res);
  };

  if (shouldForceHttps()) {
    const proto = (req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "")).toLowerCase();
    if (proto !== "https") {
      const host = req.headers.get("x-forwarded-host") ?? req.nextUrl.host;
      const target = new URL(`https://${host}${pathname}${req.nextUrl.search}`);
      return finish(NextResponse.redirect(target, 308));
    }
  }

  if (isPublic(pathname)) return finish(nextWithVisitor());

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await verifySession(token) : null;
  if (session) {
    const role = session.role ?? "admin";
    const adminApi = ["/api/collect", "/api/settings", "/api/call-logs", "/api/amap"].some((p) => pathname.startsWith(p));
    if (role !== "admin" && adminApi) {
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
        { ok: false, error: { code: "UNAUTHORIZED", message: "未授权访问，请先登录管理员账户" } },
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
  // 排除 Next 静态产物与常见静态文件，其余全部经过准入校验
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|webp|gif|ico|txt|xml|map)$).*)"],
};
