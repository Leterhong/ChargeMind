/**
 * 会话令牌（Edge 安全，纯 Web Crypto 实现）。
 *
 * 设计：无状态 HMAC-SHA256 签名令牌，格式 `<base64url(payload)>.<base64url(sig)>`。
 * 校验不查数据库，因此可直接在 middleware（Edge Runtime）内完成，避免 Prisma 在 Edge 不可用的问题。
 * 服务端同时写 AdminSession 记录用于审计与"最近登录"追溯。
 */
export const SESSION_COOKIE = "cm_sess";
export const SESSION_TTL_S = 60 * 60 * 8; // 8 小时

export interface SessionPayload {
  sub: string;
  role?: "admin" | "visitor";
  /** 邮箱用户账号 ID；旧管理员/旧邀请码访客会话没有该字段 */
  userId?: string;
  iat: number;
  exp: number;
  /** 随机令牌标识：避免同一秒为同一角色签发的令牌完全相同 */
  jti?: string;
}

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

let secretPromise: Promise<string> | null = null;

/**
 * 会话签名密钥：优先 `SESSION_SECRET`；未设置时从 `CONFIG_ENCRYPTION_KEY` 派生。
 * 派生意味着轮换加密密钥会使既有会话失效——这是可接受的安全属性。
 */
export function resolveSessionSecret(): Promise<string> {
  if (secretPromise) return secretPromise;
  secretPromise = (async () => {
    const direct = process.env.SESSION_SECRET;
    if (direct && direct.length >= 32) return direct;
    const encKey = process.env.CONFIG_ENCRYPTION_KEY;
    if (!encKey) throw new Error("缺少 CONFIG_ENCRYPTION_KEY，无法派生会话签名密钥");
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(encKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = await crypto.subtle.sign("HMAC", key, enc.encode("chargemind:session:v1"));
    return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  })();
  return secretPromise;
}

async function importHmac(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signSession(payload: SessionPayload): Promise<string> {
  const secret = await resolveSessionSecret();
  const body = toB64Url(enc.encode(JSON.stringify(payload)));
  const key = await importHmac(secret);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return `${body}.${toB64Url(new Uint8Array(sig))}`;
}

export async function verifySession(token: string): Promise<SessionPayload | null> {
  const parts = token.split(".");
  const body = parts[0];
  const sig = parts[1];
  if (!body || !sig) return null;
  try {
    const secret = await resolveSessionSecret();
    const key = await importHmac(secret);
    const valid = await crypto.subtle.verify("HMAC", key, fromB64Url(sig), enc.encode(body));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromB64Url(body))) as SessionPayload;
    if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) return null;
    const legacySubject = payload.sub === "admin" || payload.sub.startsWith("visitor");
    const userSubject =
      typeof payload.userId === "string" &&
      payload.userId.length > 0 &&
      payload.userId.length <= 80 &&
      payload.sub === payload.userId;
    if (!legacySubject && !userSubject) return null;
    if (payload.userId !== undefined && !userSubject) return null;
    const role = payload.role ?? (payload.sub === "admin" ? "admin" : "visitor");
    if (role !== "admin" && role !== "visitor") return null;
    return { ...payload, role };
  } catch {
    return null;
  }
}

/**
 * Cookie 属性（HttpOnly + SameSite=Lax）。
 * `secure` 由 COOKIE_SECURE 或"生产强制 HTTPS"共同决定（V2.2 S6）：
 * 一旦强制 HTTPS，Cookie 必须带 Secure，否则浏览器可能在明文通道回传会话。
 */
export function sessionCookieOptions(): {
  httpOnly: boolean;
  sameSite: "lax" | "strict";
  secure: boolean;
  path: string;
  maxAge: number;
} {
  const forceHttps =
    process.env.FORCE_HTTPS === "true" ||
    (process.env.FORCE_HTTPS !== "false" &&
      process.env.NODE_ENV === "production" &&
      process.env.ALLOW_INSECURE_DEFAULTS !== "true");
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true" || forceHttps,
    path: "/",
    maxAge: SESSION_TTL_S,
  };
}
