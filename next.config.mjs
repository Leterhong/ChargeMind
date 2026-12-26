/** @type {import('next').NextConfig} */

// 说明：
// - script-src 需要 'unsafe-inline'（Next.js 的 RSC/内联启动脚本）。
// - script-src 还需要 'unsafe-eval'：高德 JSAPI 2.0 的插件与 WebGL 渲染模块在初始化时会使用 eval；
//   生产环境缺失会被 CSP 拦截，表现为地图容器空白、控制台 WebGLRender is not a constructor。
// - 高德 JSAPI 依赖 webapi.amap.com 与若干 https 资源；仅允许这些外部来源。
// - 应用直连不依赖外网 API，模型调用全部发生在服务端。
const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://webapi.amap.com https://*.amap.com",
  "style-src 'self' 'unsafe-inline' https://*.amap.com",
  "img-src 'self' data: blob: https://*.amap.com https://*.is.autonavi.com",
  "font-src 'self' data:",
  "connect-src 'self' https://*.amap.com https://*.is.autonavi.com",
  "worker-src 'self' blob:",
  "frame-src 'self' https://*.amap.com",
  "media-src 'self' blob:",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self), payment=(), usb=()" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // 高德 JSAPI 为外部脚本，不参与打包
  experimental: {
    // Every logged-in page is dynamic (auth + city cookie). Keep visited RSC
    // payloads in the client router cache briefly so tab switching is instant
    // instead of re-rendering the whole server component chain on every click.
    staleTimes: { dynamic: 60, static: 300 },
  },
  async headers() {
    return [
      {
        // 覆盖所有路径（含未经过 middleware 的静态产物）
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
