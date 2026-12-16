import { cookies, headers } from "next/headers";
import { VISITOR_COOKIE, isVisitorUuid, verifyVisitorToken } from "@/lib/visitor-token";

export { VISITOR_COOKIE };

function readFromCookieHeader(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === VISITOR_COOKIE) return decodeURIComponent(part.slice(i + 1).trim()) || null;
  }
  return null;
}

/** API Route 使用：优先取 middleware 注入的当前访问者 ID（已验签的明文 UUID）。 */
export async function visitorIdFromRequest(req: Request): Promise<string | null> {
  const fromHeader = req.headers.get("x-cm-visitor")?.trim();
  if (isVisitorUuid(fromHeader)) return fromHeader;
  // 兜底：请求若未经 middleware（理论上不应发生），仍需验证签名后的 Cookie
  const raw = readFromCookieHeader(req.headers.get("cookie"));
  return verifyVisitorToken(raw);
}

/** Server Component 使用：同一浏览器会话的访问者 ID。 */
export async function currentVisitorId(): Promise<string | null> {
  const h = await headers();
  const fromHeader = h.get("x-cm-visitor")?.trim();
  if (isVisitorUuid(fromHeader)) return fromHeader;
  const store = await cookies();
  return verifyVisitorToken(store.get(VISITOR_COOKIE)?.value ?? null);
}
