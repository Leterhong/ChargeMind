import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth-token";

/**
 * 全局准入控制（Edge Runtime）。
 *
 * 只放行登录页、登录接口与健康探针；其余页面与 API 一律要求有效会话。
 * 会话为 HMAC 签名令牌，校验在 Edge 内完成，不依赖数据库。
 * 这是"纵深防御"的第一层——每个敏感 API 内部仍会再做一次 requireAdmin 校验。
 */
const PUBLIC_EXACT = new Set(["/login", "/api/auth/login", "/api/auth/me", "/api/health"]);

function isPublic(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  // /api/auth/* 中仅 login/me 公开，其余仍需登录
  return false;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (isPublic(pathname)) return NextResponse.next();

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await verifySession(token) : null;
  if (session) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { ok: false, error: { code: "UNAUTHORIZED", message: "未授权访问，请先登录管理员账户" } },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // 排除 Next 静态产物与常见静态文件，其余全部经过准入校验
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|webp|gif|ico|txt|xml|map)$).*)"],
};
