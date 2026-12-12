/**
 * 非敏感 Cookie 的统一属性（城市选择等）。
 * 与安全模块解耦，避免把服务器安全配置引入边缘/客户端路径。
 */
export function getCookieOptions(): {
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
    maxAge: 60 * 60 * 24 * 30,
  };
}
