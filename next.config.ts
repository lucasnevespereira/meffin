import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The login pages are client components; this tells them whether to offer Google,
  // which the server only enables when both credentials are set (lib/auth.ts).
  env: {
    NEXT_PUBLIC_GOOGLE_SIGN_IN: process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? '1' : '',
  },
  images: {
    unoptimized: true,
    domains: ["lh3.googleusercontent.com", "localhost", "api.dicebear.com"],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**.vercel.app",
      },
      {
        protocol: "https",
        hostname: "api.dicebear.com",
      },
    ],
  },
};

export default nextConfig;
