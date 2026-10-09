// Customer web edge contract (migration frontend track F).
//
// The single description of how the customer web origin answers, shared by:
// - apps/app/edge/worker.mjs, the Cloudflare Worker for the static export, and
// - apps/app/nginx.conf.template, the Railway image that still serves traffic.
// src/__tests__/edge-contract-parity.test.ts fails when the two drift, so a
// change to either must land in both until Railway is retired.
//
// Every value mirrors what nginx actually sends, including the effective
// Content-Type of each exact file (default_type, `types { }` and `charset`).

export const NOSNIFF = "nosniff";
export const HSTS = "max-age=31536000; includeSubDomains";
export const REFERRER_POLICY = "strict-origin-when-cross-origin";

/** Enforced policy on the SPA document (`location /`). */
export const APP_CSP = "default-src 'self'; base-uri 'none'; object-src 'none'; script-src 'self' 'sha256-wvTQj+cW9BfC9UeIH/h1pERZW6Ea37h07BIyJ8irgo0=' 'sha256-33jwxP9FMs6SlRxrGDx5RO5DJ/4MJTWy4Fz7DdJH+Jc=' 'sha256-bzYlPWS8Wbg6OhFg1MF3/iYkHlGYB3BCBanckwg+Dhg=' 'sha256-4t9REsPgpm4eHHz71HnPz7Q1hUGmQ4o4loNpdsYAKKk=' https://www.googletagmanager.com https://www.google.com https://apis.google.com https://www.gstatic.com https://www.recaptcha.net https://static.line-scdn.net https://telegram.org https://static.cloudflareinsights.com https://pagead2.googlesyndication.com https://partner.googleadservices.com; connect-src 'self' https://api.gogocash.co https://api-preview.gogocash.co https://api-staging.gogocash.co https://api-beta.gogocash.co https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://apis.google.com https://www.googleapis.com https://www.google.com https://www.recaptcha.net https://gogocash-7518f.firebaseapp.com https://liff-api.line.me https://api.line.me https://access.line.me https://oauth.telegram.org https://www.googletagmanager.com https://www.google-analytics.com https://analytics.google.com https://region1.analytics.google.com https://region1.google-analytics.com https://cloudflareinsights.com https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google; img-src 'self' data: blob: https://api.gogocash.co https://api-preview.gogocash.co https://api-staging.gogocash.co https://media.gogocash.co https://media-staging.gogocash.co https://pub-c616887c1eed4e24b02759b6e995a101.r2.dev https://drive.google.com https://img.involve.asia https://cdn.simpleicons.org https://profile.line-scdn.net https://lh3.googleusercontent.com https://t.me https://www.googletagmanager.com https://www.google-analytics.com https://pagead2.googlesyndication.com https://tpc.googlesyndication.com https://googleads.g.doubleclick.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; frame-src 'self' https://www.google.com https://recaptcha.google.com https://www.recaptcha.net https://gogocash-7518f.firebaseapp.com https://access.line.me https://liff.line.me https://oauth.telegram.org https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://tpc.googlesyndication.com; worker-src 'self' blob:; manifest-src 'self'; form-action 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me https://us.posthog.com";

/** The Firebase redirect-auth helper keeps only the frame allowlist. */
export const AUTH_HELPER_CSP = "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me";

/**
 * `location = /path` blocks that serve one file and must 404 (never the SPA
 * shell) when it is missing. `cacheControl` is sent on success only; nginx's
 * `expires` is folded into it (favicon: `expires 7d` + "public").
 */
export const EXACT_FILES = Object.freeze({
  "/site.webmanifest": { contentType: "application/manifest+json", cacheControl: "no-cache" },
  "/ads.txt": { contentType: "text/plain", cacheControl: "no-cache" },
  "/app-ads.txt": { contentType: "text/plain", cacheControl: "no-cache" },
  "/sitemap.md": { contentType: "text/markdown; charset=utf-8", cacheControl: "no-cache" },
  "/skills.md": { contentType: "text/markdown; charset=utf-8", cacheControl: "no-cache" },
  "/llms.txt": { contentType: "text/plain; charset=utf-8", cacheControl: "no-cache" },
  "/robots.txt": { contentType: "text/plain; charset=utf-8", cacheControl: "no-cache" },
  "/rss.xml": { contentType: "application/rss+xml; charset=utf-8", cacheControl: "no-cache" },
  "/sitemap.xml": { contentType: "application/xml; charset=utf-8", cacheControl: "no-cache" },
  "/sw.js": { contentType: "application/javascript", cacheControl: "no-cache" },
  "/favicon.ico": { contentType: "image/x-icon", cacheControl: "max-age=604800, public", expiresSeconds: 604800 },
  "/.well-known/assetlinks.json": { contentType: "application/json", cacheControl: "no-cache" },
  "/.well-known/apple-app-site-association": { contentType: "application/json", cacheControl: "no-cache" },
});

/** `location = /path { return 301 /target; }` (relative Location). */
export const REDIRECTS = Object.freeze({
  "/privacy-policy": "/privacy-notice",
  "/term-of-use": "/terms-of-service",
  "/terms": "/terms-of-service",
});

/** `location ^~ /.well-known/`: any other well-known file, 404 when missing. */
export const WELL_KNOWN = Object.freeze({
  prefix: "/.well-known/",
  extensionlessContentType: "application/json",
  cacheControl: "no-cache",
});

/** `location /_expo/` and `/assets/`: hashed build output, cached for a year. */
export const IMMUTABLE = Object.freeze({
  prefixes: ["/_expo/", "/assets/"],
  cacheControl: "max-age=31536000, public, immutable",
  expiresSeconds: 31536000,
});

/** `location ^~ /__/auth/`: same-origin Firebase redirect-auth helper. */
export const AUTH_PROXY_PREFIX = "/__/auth/";

/** Same validation as the web Dockerfiles apply to EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN. */
export const FIREBASE_HELPER_HOST_PATTERN = /^[A-Za-z0-9.-]+$/;

/**
 * `location ^~ /ingest/...`: first-party PostHog proxy. Longest prefix first;
 * the matched prefix is replaced by the upstream path (proxy_pass with a URI).
 */
export const INGEST_PROXIES = Object.freeze([
  { prefix: "/ingest/static/", upstream: "https://us-assets.i.posthog.com/static/" },
  { prefix: "/ingest/", upstream: "https://us.i.posthog.com/" },
]);

/** nginx `client_max_body_size 1m` on both ingest locations. */
export const INGEST_MAX_BODY_BYTES = 1024 * 1024;

/**
 * nginx `limit_req zone=posthog_ingest (10r/s) burst=40 nodelay`, per client
 * IP. The Workers rate-limit binding counts per 10 s window, so the
 * equivalent ceiling is 10 * 10 + 40 = 140 per 10 s. Over the limit nginx
 * answers 503 (its default limit_req_status); so does the Worker.
 */
export const INGEST_RATE = Object.freeze({ perSecond: 10, burst: 40, windowSeconds: 10, limitPerWindow: 140 });

/** `location ~* \.map$`: source maps are never public. */
export const SOURCE_MAP_PATTERN = /\.map$/i;

/** The SPA shell for `try_files $uri $uri/ $uri.html /index.html`. */
export const SPA_SHELL = "/index.html";

/** The legacy alias server block: `return 308 https://app.gogocash.co$request_uri`. */
export const LEGACY_HOST_REDIRECTS = Object.freeze({
  "beta.gogocash.co": "https://app.gogocash.co",
});

/** Headers `location /` sends on the document and every file it serves. */
export function documentHeaders() {
  return {
    "Content-Security-Policy": APP_CSP,
    "Strict-Transport-Security": HSTS,
    "X-Content-Type-Options": NOSNIFF,
    "Referrer-Policy": REFERRER_POLICY,
  };
}
