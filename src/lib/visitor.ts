import { cookies, headers } from "next/headers";

export const VISITOR_COOKIE = "cm_visitor";

function readFromCookieHeader(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === VISITOR_COOKIE) return decodeURIComponent(part.slice(i + 1).trim()) || null;
  }
  return null;
}

/** API Route 使用：优先取 middleware 注入的当前访问者 ID。 */
export function visitorIdFromRequest(req: Request): string | null {
  return req.headers.get("x-cm-visitor")?.trim() || readFromCookieHeader(req.headers.get("cookie"));
}

/** Server Component 使用：同一浏览器会话的访问者 ID。 */
export async function currentVisitorId(): Promise<string | null> {
  const h = await headers();
  const fromHeader = h.get("x-cm-visitor")?.trim();
  if (fromHeader) return fromHeader;
  const store = await cookies();
  return store.get(VISITOR_COOKIE)?.value ?? null;
}
