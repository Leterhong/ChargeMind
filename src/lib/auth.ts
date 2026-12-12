import { scrypt as scryptCb, timingSafeEqual, createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { AppError, Errors } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { SESSION_COOKIE, SESSION_TTL_S, signSession, verifySession, type SessionPayload } from "@/lib/auth-token";

const KEY_LEN = 64;

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/**
 * 管理员密码校验。
 * - 未配置 ADMIN_PASSWORD / ADMIN_PASSWORD_HASH 时抛 NOT_CONFIGURED：不存在任何默认密码。
 * - 使用 scrypt（内存硬）+ timingSafeEqual，避免明文比对与长度泄露。
 */
export async function verifyAdminPassword(input: string): Promise<boolean> {
  const hashSpec = process.env.ADMIN_PASSWORD_HASH;
  const plain = process.env.ADMIN_PASSWORD;

  if (!hashSpec && !plain) {
    throw Errors.notConfigured("管理员密码（ADMIN_PASSWORD）");
  }

  if (hashSpec) {
    const parts = hashSpec.split(":");
    const algo = parts[0];
    const saltHex = parts[1];
    const hashHex = parts[2];
    if (algo !== "scrypt" || !saltHex || !hashHex) {
      throw new AppError("INVALID_CONFIG", "ADMIN_PASSWORD_HASH 格式应为 scrypt:<saltHex>:<hashHex>", 500);
    }
    const derived = await scryptAsync(input, Buffer.from(saltHex, "hex"), KEY_LEN);
    const expected = Buffer.from(hashHex, "hex");
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  }

  // 明文模式：两侧同时 scrypt 到固定长度后恒定时间比较
  const salt = createHash("sha256").update(`chargemind:pwd:${process.env.CONFIG_ENCRYPTION_KEY ?? ""}`).digest();
  const a = await scryptAsync(input, salt, KEY_LEN);
  const b = await scryptAsync(plain as string, salt, KEY_LEN);
  return timingSafeEqual(a, b);
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 签发会话：返回 Cookie 值并写 AdminSession 审计记录。 */
export async function issueSession(meta: { ip?: string; userAgent?: string }): Promise<{ token: string; expiresAt: Date }> {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + SESSION_TTL_S;
  const token = await signSession({ sub: "admin", iat, exp });
  const expiresAt = new Date(exp * 1000);
  try {
    await prisma.adminSession.create({
      data: { tokenHash: hashToken(token), ip: meta.ip ?? null, userAgent: meta.userAgent ?? null, expiresAt },
    });
  } catch (e) {
    // 审计表写入失败不应阻断登录（令牌本身无状态可校验）
    logger.warn("admin_session_persist_failed", { err: e });
  }
  return { token, expiresAt };
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

/** 校验当前请求的管理员身份；失败抛 401。 */
export async function requireAdmin(req: Request): Promise<SessionPayload> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) throw Errors.unauthorized("请先登录管理员账户");
  const payload = await verifySession(token);
  if (!payload) throw Errors.unauthorized("登录已过期，请重新登录");

  // 服务端撤销校验：登出或强制下线后，已签发的令牌立即失效。
  // 令牌本身无状态（middleware 可在 Edge 快速校验签名），此处再做一次权威状态确认。
  try {
    const rec = await prisma.adminSession.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { revokedAt: true },
    });
    if (rec?.revokedAt) throw Errors.unauthorized("会话已退出，请重新登录");
    if (!rec) logger.warn("admin_session_record_missing", { sub: payload.sub });
  } catch (e) {
    if (e instanceof AppError && e.code === "UNAUTHORIZED") throw e;
    // 审计表不可用时不阻断业务，但留痕
    logger.warn("admin_session_check_failed", { err: e });
  }

  return payload;
}

/** 撤销当前请求对应的令牌（登出）。 */
export async function revokeSession(req: Request): Promise<boolean> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return false;
  try {
    const res = await prisma.adminSession.updateMany({
      where: { tokenHash: hashToken(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return res.count > 0;
  } catch (e) {
    logger.warn("admin_session_revoke_failed", { err: e });
    return false;
  }
}

/** 包装式守卫：把 requireAdmin 结果透传给 handler 上下文。 */
export function guarded<T>(handler: (req: Request, session: SessionPayload) => Promise<T>) {
  return async (req: Request): Promise<T> => {
    const session = await requireAdmin(req);
    return handler(req, session);
  };
}

export function clientMeta(req: Request): { ip: string; userAgent: string } {
  const fwd = req.headers.get("x-forwarded-for");
  const ip = (fwd ? fwd.split(",")[0] : req.headers.get("x-real-ip")) ?? "unknown";
  const userAgent = (req.headers.get("user-agent") ?? "unknown").slice(0, 300);
  return { ip: ip?.trim() ?? "unknown", userAgent };
}

/** 安全审计留痕：任何敏感写操作都应记录（detail 不含密钥明文）。 */
export async function audit(
  action: string,
  meta: { ip?: string; userAgent?: string; detail?: Record<string, unknown> },
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: { action, actor: "admin", ip: meta.ip ?? null, userAgent: meta.userAgent ?? null, detail: (meta.detail ?? {}) as object },
    });
  } catch (e) {
    logger.warn("audit_write_failed", { action, err: e });
  }
}

export { SESSION_COOKIE, SESSION_TTL_S };
