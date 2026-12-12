import { z } from "zod";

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