import type { NextConfig } from "next";

// Two ways to build:
//  - `npm run build`        → full Next.js app (node server). /api/ai runs on the server.
//  - `npm run build:pages`  → static export for GitHub Pages. No server, so the AI call
//                              goes straight from the browser to the configured endpoint.
const isExport = process.env.NEXT_OUTPUT === "export";
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

const config: NextConfig = {
  ...(isExport ? { output: "export" as const, trailingSlash: true } : {}),
  basePath,
  images: { unoptimized: true },
  // The /api/ai route lives in route.server.ts. It is only picked up for server builds,
  // because a POST route handler cannot be statically exported.
  pageExtensions: isExport ? ["tsx", "ts"] : ["tsx", "ts", "server.ts"],
  env: { NEXT_PUBLIC_STATIC_EXPORT: isExport ? "1" : "0" },
  turbopack: {},
};

export default config;
