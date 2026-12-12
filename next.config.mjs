/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // 高德 JSAPI 为外部脚本，不参与打包
  experimental: {},
};

export default nextConfig;