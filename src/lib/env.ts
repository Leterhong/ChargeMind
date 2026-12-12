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