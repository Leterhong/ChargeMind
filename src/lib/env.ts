import { z } from "zod";
import { AppError } from "@/lib/errors";

/**
 * 服务端环境变量校验。
 * 必填项缺失时启动即报错；可选项缺失时相关功能返回明确的“未配置”错误，
 * 不使用占位值静默兜底。
 */
const serverSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL 必填，见 .env.example"),
  CONFIG_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, "CONFIG_ENCRYPTION_KEY 必须为 64 位十六进制（32 字节），生成方式见 .env.example"),
  AMAP_WEBSERVICE_KEY: z.string().optional().default(""),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  APP_BASE_URL: z.string().url().default("http://127.0.0.1:3000"),
  /** 管理员登录密码（明文仅存于服务端环境变量 .env，600 权限）。无固定默认值。 */
  ADMIN_PASSWORD: z.string().min(8).optional(),
  /** 可选：预置 scrypt 哈希，格式 scrypt:<saltHex>:<hashHex>；设置后优先于 ADMIN_PASSWORD */
  ADMIN_PASSWORD_HASH: z.string().optional(),
  /** 可选：会话签名密钥（hex，≥32 字节）。缺省时由 CONFIG_ENCRYPTION_KEY 派生。 */
  SESSION_SECRET: z.string().optional(),
  /** 生产 HTTPS 环境置 true；纯 HTTP 部署必须为 false，否则浏览器不发送 Cookie。 */
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .optional()
    .default("false"),
  // ===== V2.2 安全闸门 =====
  NODE_ENV: z.enum(["development", "production", "test"]).optional().default("development"),
  /** 强制 https：缺省在生产环境（且未显式放行不安全默认值）自动开启 */
  FORCE_HTTPS: z.enum(["true", "false"]).optional(),
  /** 是否信任反向代理传来的 IP 头；false 时所有请求共用一个限流桶（宁可粗，不可绕过） */
  TRUST_PROXY: z.enum(["true", "false"]).optional().default("false"),
  /** 可信代理跳数：客户端 IP = X-Forwarded-For[len - hops] */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(1).max(10).optional().default(1),
  /**
   * 显式放行不安全默认值（仅用于内网/演示部署）：
   * 置 true 后允许生产环境使用 HTTP、非 Secure Cookie、示例数据库口令，但会在启动与健康检查中告警。
   */
  ALLOW_INSECURE_DEFAULTS: z.enum(["true", "false"]).optional().default("false"),
});

export type ServerEnv = z.infer<typeof serverSchema>;

let cached: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = serverSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`环境变量校验失败：${issues}`);
  }
  cached = parsed.data;
  return cached;
}

/** 客户端可公开的高德 JSAPI 配置（仅限 NEXT_PUBLIC_ 前缀，非敏感） */
export function getAmapClientConfig() {
  return {
    key: process.env.NEXT_PUBLIC_AMAP_JSAPI_KEY ?? "",
    securityCode: process.env.NEXT_PUBLIC_AMAP_SECURITY_CODE ?? "",
    configured: Boolean(process.env.NEXT_PUBLIC_AMAP_JSAPI_KEY && process.env.NEXT_PUBLIC_AMAP_SECURITY_CODE),
  };
}

// ===== V2.2：生产安全闸门 =====

export function isProduction(): boolean {
  return (process.env.NODE_ENV ?? "development") === "production";
}

/** 是否显式放行不安全默认值（内网/演示部署） */
export function insecureDefaultsAllowed(): boolean {
  return process.env.ALLOW_INSECURE_DEFAULTS === "true";
}

/**
 * 是否强制 HTTPS。
 * - 显式 FORCE_HTTPS 优先；
 * - 生产环境默认开启，除非显式 ALLOW_INSECURE_DEFAULTS=true。
 */
export function forceHttpsEnabled(): boolean {
  const explicit = process.env.FORCE_HTTPS;
  if (explicit === "true") return true;
  if (explicit === "false") return false;
  return isProduction() && !insecureDefaultsAllowed();
}

export function trustProxyEnabled(): boolean {
  return process.env.TRUST_PROXY === "true";
}

export function trustedProxyHops(): number {
  const n = Number(process.env.TRUST_PROXY_HOPS ?? "1");
  return Number.isFinite(n) && n >= 1 && n <= 10 ? Math.floor(n) : 1;
}

/** Cookie 是否必须 Secure（生产 + 强制 https 时强制开启） */
export function cookieSecureEnabled(): boolean {
  return process.env.COOKIE_SECURE === "true" || forceHttpsEnabled();
}

/** 已知的示例/弱口令（出现在仓库示例配置里的值） */
const WEAK_DB_PASSWORDS = new Set([
  "chargemind_change_me",
  "chargemind_dev",
  "postgres",
  "password",
  "123456",
  "changeme",
]);

export interface SecurityIssue {
  key: string;
  message: string;
}

/**
 * 生产配置自检（供页面守卫、登录接口与健康检查调用）。
 * 只在**运行时**执行，不参与构建期静态分析。
 */
export function collectSecurityIssues(): SecurityIssue[] {
  const issues: SecurityIssue[] = [];
  if (!isProduction()) return issues;

  const url = process.env.DATABASE_URL ?? "";
  const pwd = (() => {
    try {
      return decodeURIComponent(new URL(url).password);
    } catch {
      return "";
    }
  })();
  if (!pwd || pwd.length < 12 || WEAK_DB_PASSWORDS.has(pwd)) {
    issues.push({ key: "weak_db_password", message: "数据库口令过弱或为示例默认值（生产要求 ≥12 位随机口令）" });
  }
  if (!process.env.ADMIN_PASSWORD && !process.env.ADMIN_PASSWORD_HASH) {
    issues.push({ key: "admin_password_missing", message: "未配置管理员密码，任何人都无法登录" });
  }
  if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length < 12 && !insecureDefaultsAllowed()) {
    issues.push({ key: "weak_admin_password", message: "管理员密码长度不足 12 位" });
  }
  if (!cookieSecureEnabled()) {
    issues.push({ key: "cookie_not_secure", message: "生产环境会话 Cookie 未启用 Secure" });
  }
  if (!forceHttpsEnabled()) {
    issues.push({ key: "https_not_enforced", message: "生产环境未强制 HTTPS" });
  }
  return issues;
}

/**
 * 生产安全硬闸门：存在阻断级问题时抛出 503，**实际阻断业务**（不是只写日志）。
 * 放行条件：非生产环境，或显式 ALLOW_INSECURE_DEFAULTS=true。
 */
export function assertProductionSafety(): void {
  if (!isProduction() || insecureDefaultsAllowed()) return;
  const blocking = collectSecurityIssues().filter((i) =>
    ["weak_db_password", "admin_password_missing", "weak_admin_password", "cookie_not_secure", "https_not_enforced"].includes(i.key),
  );
  if (blocking.length === 0) return;
  throw new AppError(
    "INSECURE_CONFIG",
    `生产环境配置不安全，已拒绝提供服务：${blocking.map((i) => i.message).join("；")}。` +
      "如为内网/演示部署，请显式设置 ALLOW_INSECURE_DEFAULTS=true。",
    503,
  );
}
