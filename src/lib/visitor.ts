import { cookies, headers } from "next/headers";
import { VISITOR_COOKIE, isVisitorUuid, verifyVisitorToken } from "@/lib/visitor-token";

export { VISITOR_COOKIE };

/** middleware 注入的资源归属键：邮箱账号为 userId，旧邀请码访客为 cm_visitor UUID */
export const OWNER_HEADER = "x-cm-owner";
const OWNER_KEY_RE = /^[A-Za-z0-9_-]{8,80}$/;

function isValidOwnerKey(value: string | null | undefined): value is string {
  return typeof value === "string" && OWNER_KEY_RE.test(value);
}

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

/** 业务资源归属键：优先使用 middleware 注入的账号/访客归属键。 */
export async function ownerKeyFromRequest(req: Request): Promise<string | null> {
  const fromHeader = req.headers.get(OWNER_HEADER)?.trim();
  if (isValidOwnerKey(fromHeader)) return fromHeader;
  return visitorIdFromRequest(req);
}

/** Server Component 使用：同一浏览器会话的访问者 ID。 */
export async function currentVisitorId(): Promise<string | null> {
  const h = await headers();
  const fromHeader = h.get("x-cm-visitor")?.trim();
  if (isVisitorUuid(fromHeader)) return fromHeader;
  const store = await cookies();
  return verifyVisitorToken(store.get(VISITOR_COOKIE)?.value ?? null);
}

/** Server Component 使用：当前账号/访客的归属键。 */
export async function currentOwnerKey(): Promise<string | null> {
  const h = await headers();
  const fromHeader = h.get(OWNER_HEADER)?.trim();
  if (isValidOwnerKey(fromHeader)) return fromHeader;
  return currentVisitorId();
}
