import { resolveSessionSecret } from "@/lib/auth-token";

/**
 * 匿名访问者标识（BYOK 归属键）的签名封装。
 *
 * 该 Cookie 以前只是明文 UUID，知道他人 UUID 即可伪造 `cm_visitor` 读取/使用其模型配置。
 * 现在 Cookie 值格式为 `<uuid>.<hmac>`，由会话签名密钥做 HMAC-SHA256；
 * middleware 验证失败会重新签发，因此客户端不能通过改 Cookie 冒充其他访问者。
 */
export const VISITOR_COOKIE = "cm_visitor";
export const VISITOR_TTL_S = 60 * 60 * 24 * 30;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = new TextEncoder();

function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64Url(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function isVisitorUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

async function importKey(): Promise<CryptoKey> {
  const secret = await resolveSessionSecret();
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function signedMessage(id: string): Uint8Array<ArrayBuffer> {
  return enc.encode(`chargemind:visitor:v1:${id}`) as Uint8Array<ArrayBuffer>;
}

export async function signVisitorId(id: string): Promise<string> {
  const key = await importKey();
  const sig = await crypto.subtle.sign("HMAC", key, signedMessage(id));
  return `${id}.${toB64Url(new Uint8Array(sig))}`;
}

export async function verifyVisitorToken(value: string | null | undefined): Promise<string | null> {
  if (!value) return null;
  const idx = value.lastIndexOf(".");
  if (idx <= 0) return null;
  const id = value.slice(0, idx);
  const sig = value.slice(idx + 1);
  if (!isVisitorUuid(id) || !sig) return null;
  try {
    const key = await importKey();
    const valid = await crypto.subtle.verify("HMAC", key, fromB64Url(sig), signedMessage(id));
    return valid ? id : null;
  } catch {
    return null;
  }
}

export async function issueVisitorToken(): Promise<{ id: string; token: string }> {
  const id = crypto.randomUUID();
  return { id, token: await signVisitorId(id) };
}
