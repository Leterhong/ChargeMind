import { scrypt as scryptCb, timingSafeEqual, createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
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

/**
 * 签发会话：返回 Cookie 值并写 AdminSession 记录。
 *
 * **失败关闭**：写库失败即抛 503，不签发令牌。
 * 原因：会话撤销依赖 AdminSession 记录，若记录缺失则令牌无法被撤销，
 * 等于发放了一个永久有效的凭证（V2.2 S1 修复）。
 */
export async function issueSession(
  meta: { ip?: string; userAgent?: string },
  role: "admin" | "visitor" = "admin",
  opts: { userId?: string } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + SESSION_TTL_S;
  const userId = opts.userId;
  const sub = userId ?? (role === "admin" ? "admin" : "visitor");
  // jti 保证同秒并发登录不会生成完全相同的令牌（否则 AdminSession.tokenHash 唯一约束冲突 → 503）
  const token = await signSession({ sub, role, iat, exp, jti: randomUUID(), ...(userId ? { userId } : {}) });
  const expiresAt = new Date(exp * 1000);
  try {
    await prisma.adminSession.create({
      data: { tokenHash: hashToken(token), ip: meta.ip ?? null, userAgent: meta.userAgent ?? null, userId: userId ?? null, expiresAt },
    });
  } catch (e) {
    logger.error("admin_session_persist_failed", { err: e });
    throw new AppError("AUTH_UNAVAILABLE", "会话签发失败（会话存储不可用），请稍后重试", 503);
  }
  return { token, expiresAt };
}

export function sessionRoleForUser(user: { role: string }): "admin" | "visitor" {
  return user.role === "admin" ? "admin" : "visitor";
}

/** 邮箱账号签发会话；未来邮箱验证码登录也复用此入口。 */
export async function issueUserSession(
  meta: { ip?: string; userAgent?: string },
  user: { id: string; role: string },
): Promise<{ token: string; expiresAt: Date }> {
  return issueSession(meta, sessionRoleForUser(user), { userId: user.id });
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

/**
 * 权威会话校验：签名 + 服务端记录 + 撤销状态 + 过期时间。
 *
 * 三条失败关闭规则（V2.2 S1~S3）：
 * 1. 数据库中**查不到**对应 AdminSession 记录 → 401（不再放行）；
 * 2. 记录已撤销或已过期 → 401；
 * 3. 数据库不可用 → 503 AUTH_UNAVAILABLE（不允许把"查不到"当成"没问题"）。
 */
export async function validateSessionToken(token: string): Promise<SessionPayload> {
  const payload = await verifySession(token);
  if (!payload) throw Errors.unauthorized("登录已过期，请重新登录");

  let rec: {
    revokedAt: Date | null;
    expiresAt: Date;
    userId: string | null;
    user: { status: string; role: string } | null;
  } | null;
  try {
    rec = await prisma.adminSession.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { revokedAt: true, expiresAt: true, userId: true, user: { select: { status: true, role: true } } },
    });
  } catch (e) {
    logger.error("admin_session_check_failed", { err: e });
    throw new AppError("AUTH_UNAVAILABLE", "会话状态校验失败（认证存储不可用），请稍后重试", 503);
  }

  if (!rec) throw Errors.unauthorized("会话不存在或已被清理，请重新登录");
  if (rec.revokedAt) throw Errors.unauthorized("会话已退出，请重新登录");
  if (rec.expiresAt.getTime() <= Date.now()) throw Errors.unauthorized("会话已过期，请重新登录");
  if (payload.userId) {
    if (rec.userId !== payload.userId || !rec.user) throw Errors.unauthorized("会话账号不存在，请重新登录");
    if (rec.user.status !== "active") throw Errors.forbidden("账号已停用，请联系管理员");
    return { ...payload, role: sessionRoleForUser(rec.user) };
  }
  if (rec.userId) throw Errors.unauthorized("会话无效，请重新登录");
  return payload;
}

/** 校验当前请求的管理员身份；失败抛 401/503（失败关闭）。 */
export async function requireAdmin(req: Request): Promise<SessionPayload> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) throw Errors.unauthorized("请先登录");
  return validateSessionToken(token);
}

/** 管理员专属操作：模型费用/后台采集/系统设置等。普通访客不可调用。 */
export async function requireAdminOnly(req: Request): Promise<SessionPayload> {
  const session = await requireAdmin(req);
  if ((session.role ?? "admin") !== "admin") throw Errors.forbidden("该操作仅管理员可用");
  return session;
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

/**
 * 客户端来源信息。
 *
 * **IP 不被无条件信任**（V2.2 S5）：IP 头可由客户端任意伪造，直接取 X-Forwarded-For
 * 的首个值等于把限流开关交给攻击者。
 *
 * - `TRUST_PROXY=false`（默认）：忽略所有 IP 头，返回固定标识 `direct`。
 *   所有请求共用一个限流桶——粒度粗，但无法通过伪造头绕过。
 * - `TRUST_PROXY=true`：仅在确实有反向代理时开启。客户端 IP 取
 *   `X-Forwarded-For[len - TRUST_PROXY_HOPS]`（右侧 N 跳为我方可信代理），
 *   且必须通过 `isIP()` 校验，否则回落 `untrusted`。
 */
export function clientMeta(req: Request): { ip: string; userAgent: string } {
  const userAgent = (req.headers.get("user-agent") ?? "unknown").slice(0, 300);
  return { ip: resolveClientIp(req), userAgent };
}

export function resolveClientIp(req: Request): string {
  const trust = process.env.TRUST_PROXY === "true";
  if (!trust) return "direct";

  const rawHops = Number(process.env.TRUST_PROXY_HOPS ?? "1");
  const hops = Number.isFinite(rawHops) && rawHops >= 1 && rawHops <= 10 ? Math.floor(rawHops) : 1;

  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      const idx = parts.length - hops;
      const candidate = idx >= 0 ? parts[idx] : parts[0];
      if (candidate && isIP(stripPort(candidate))) return stripPort(candidate);
    }
  }
  const real = req.headers.get("x-real-ip")?.trim();
  if (real && isIP(stripPort(real))) return stripPort(real);
  return "untrusted";
}

/** 兼容 `1.2.3.4:5678` 与 IPv6 字面量 */
function stripPort(value: string): string {
  const v = value.trim();
  if (v.startsWith("[")) {
    const end = v.indexOf("]");
    return end > 0 ? v.slice(1, end) : v;
  }
  if (isIP(v)) return v;
  const idx = v.lastIndexOf(":");
  if (idx > 0 && /^\d+$/.test(v.slice(idx + 1)) && isIP(v.slice(0, idx))) return v.slice(0, idx);
  return v;
}

/** 安全审计留痕：任何敏感写操作都应记录（detail 不含密钥明文）。 */
export async function audit(
  action: string,
  meta: { ip?: string; userAgent?: string; detail?: Record<string, unknown>; actor?: string },
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: { action, actor: meta.actor ?? "admin", ip: meta.ip ?? null, userAgent: meta.userAgent ?? null, detail: (meta.detail ?? {}) as object },
    });
  } catch (e) {
    logger.warn("audit_write_failed", { action, err: e });
  }
}

/** 审计主体：管理员 → admin，访客 → visitor（不再把所有操作记为 admin）。 */
export function actorOf(session: Pick<SessionPayload, "role" | "userId">): string {
  if ((session.role ?? "admin") === "admin") return "admin";
  return session.userId ? "user" : "visitor";
}

export { SESSION_COOKIE, SESSION_TTL_S };
