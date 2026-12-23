import type { NextConfig } from "next";

// Served under a prefix behind the fnOS app gateway, e.g. PI_WEB_BASE_PATH=/app/piweb (build time).
const basePath = (process.env.PI_WEB_BASE_PATH ?? "").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  ...(basePath ? { basePath } : {}),
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  output: "standalone",
  images: { unoptimized: true },
  experimental: {
    proxyClientMaxBodySize: "64mb",
    agentUpgrade: "security",
  },
  allowedDevOrigins: ["127.0.0.1", "192.168.*.*", "10.*.*.*"],
};

export default nextConfig;
