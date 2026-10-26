import type { NextConfig } from "next";
import { imageRemotePatterns } from "./src/config/imageHosts";
import { ADMIN_SECURITY_HEADERS } from "./src/config/securityHeaders";
import bundleAnalyzer from "@next/bundle-analyzer";

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

// Note: "Preloaded using link preload but not used" console warnings for layout.css are a known
// Next.js + browser behavior (NEXT-1307). They are harmless and can be ignored; no config fix exists.

// When the app is served from a subpath (e.g. https://example.com/admin/), set NEXT_PUBLIC_BASE_PATH=/admin
// so chunk URLs become /admin/_next/... and resolve correctly.
const basePath =
  (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "") || undefined;
const assetPrefix =
  (process.env.NEXT_PUBLIC_ASSET_PREFIX ?? basePath ?? "").replace(/\/$/, "") ||
  undefined;

// Standalone for Node/Docker; static export for Firebase Hosting.
const nextConfig: NextConfig = {
  // `next dev` otherwise writes a "This is NOT the Next.js you know" block into
  // apps/admin/AGENTS.md on every start, leaving an uncommitted diff in the tree
  // for anyone who runs the dev server. The block has never been part of this
  // repo's history, and AGENTS.md is a hand-written guide we do not want a tool
  // editing. Opting out is the documented, declarative fix — Next itself prints
  // "Set `agentRules: false` in next.config to disable" when it generates one.
  agentRules: false,
  poweredByHeader: false,
  // Static export (BUILD_FOR_FIREBASE) does not support headers(); Railway's
  // Node server does, and it is the only live host.
  ...(process.env.BUILD_FOR_FIREBASE === "1"
    ? {}
    : {
        async headers() {
          // Next keeps a next.config header over the same header from a route
          // handler, so the backend proxy sets its own CSP per response and no
          // rule below may match /api/backend/*.
          const csp = ADMIN_SECURITY_HEADERS.filter(
            (h) => h.key === "Content-Security-Policy",
          );
          const otherHeaders = ADMIN_SECURITY_HEADERS.filter(
            (h) => h.key !== "Content-Security-Policy",
          );
          return [
            // Every route, the backend proxy included, gets all but the CSP.
            { source: "/:path*", headers: otherHeaders },
            // `.+` needs a segment, so the root needs its own CSP rule.
            { source: "/", headers: csp },
            { source: "/:path((?!api/backend/).+)", headers: csp },
          ];
        },
      }),
  async redirects() {
    return [
      { source: "/offers", destination: "/brands", permanent: true },
      {
        source: "/offers/:path*",
        destination: "/brands/:path*",
        permanent: true,
      },
    ];
  },
  experimental: {
    optimizePackageImports: ["@mui/material", "@mui/x-data-grid"],
    // Run the project-local `tsc` binary instead of loading the TypeScript JS
    // Compiler API. REQUIRED by our typescript@7 pin: TS 7 is the native Go
    // port and ships no `lib/typescript.js`, so without this flag `next build`
    // probes for that file, fails to find it, and falsely reports "TypeScript
    // not installed". Coupled to the version — see
    // src/lib/next-typescript-compat.test.ts, which fails if either drifts.
    useTypeScriptCli: true,
    // #487 — default Next proxy buffer is 10MB; truncated multipart bodies
    // surface as Nest "Multipart: Unexpected end of form". Keep in sync with
    // MAX_PROXY_BODY_BYTES in apps/admin/src/lib/backendProxy.ts (32 MiB).
    proxyClientMaxBodySize: 32 * 1024 * 1024,
  },
  // @gogocash/contracts is a source-consumed (JIT) workspace package — Next
  // must transpile its TS directly (#19 P4-1). @gogocash/admin-mcp/browser is
  // the same: the WebMCP read tools import its catalog source.
  transpilePackages: ["@gogocash/contracts", "@gogocash/admin-mcp"],
  ...(basePath ? { basePath } : {}),
  ...(assetPrefix ? { assetPrefix } : {}),
  ...(process.env.BUILD_FOR_FIREBASE === "1"
    ? {
        output: "export" as const,
        // Without trailingSlash, export emits route.html plus route/ for nested SSG; Firebase
        // resolves /route to the directory and 404s when route/index.html is missing.
        trailingSlash: true,
        env: {
          NEXT_PUBLIC_FIREBASE_STATIC: "1",
        },
      }
    : process.env.STANDALONE === "1"
      ? { output: "standalone" as const }
      : {}),
  // Next.js 16 defaults to Turbopack for `next build`; mirror SVGR here (webpack() alone errors).
  turbopack: {
    rules: {
      "*.svg": {
        loaders: ["@svgr/webpack"],
        as: "*.js",
      },
    },
  },
  webpack(config) {
    config.module.rules.push({
      test: /\.svg$/,
      use: ["@svgr/webpack"],
    });
    return config;
  },
  images: {
    remotePatterns: imageRemotePatterns(),
  },
};

export default withBundleAnalyzer(nextConfig);
