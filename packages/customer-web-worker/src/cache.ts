// Tiered edge caching via Cloudflare `caches.default` (#6451, W.4).
//
// Only public, explicitly cacheable static assets (`/_expo/`, `/assets/`,
// `/favicon.ico`) are eligible for edge caching. HTML pages (`no-cache`),
// service workers (`no-cache`), `.well-known` metadata (`no-cache`), auth
// helpers (`no-store`), and proxy/redirect/error responses never enter
// `caches.default`.

import { escapePath } from "./proxy.ts";
import type { LocationRule } from "./routes.ts";

export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export type CacheTier = "immutable-hashed" | "public-short" | "bypass";

export function defaultEdgeCache(): CacheLike | null {
  const g = globalThis as { caches?: { default?: CacheLike } };
  return g.caches?.default ?? null;
}

/**
 * Classifies a matched LocationRule into its W.4 cache tier:
 * - `immutable-hashed`: 1y immutable static bundles (`/_expo/`, `/assets/`)
 * - `public-short`: 7d public static assets (`/favicon.ico`)
 * - `bypass`: HTML (`no-cache`), `/sw.js`, `/.well-known/`, `/__/auth/`, proxies, redirects, errors
 */
export function cacheTierForRule(rule: LocationRule): CacheTier {
  if (
    rule.kind !== "prefix" &&
    rule.kind !== "exact-file" &&
    rule.kind !== "regex"
  )
    return "bypass";
  const directives = new Set<string>();
  for (const [name, value] of rule.headers) {
    if (name.toLowerCase() !== "cache-control") continue;
    for (const part of value.split(",")) {
      const token = part.trim().toLowerCase();
      if (token !== "") directives.add(token);
    }
  }
  if (directives.has("no-store") || directives.has("no-cache")) {
    return "bypass";
  }
  if (directives.has("immutable") && directives.has("public")) {
    return "immutable-hashed";
  }
  if (directives.has("public") && rule.expires !== undefined) {
    return "public-short";
  }
  return "bypass";
}

function hasCacheableHeader(cacheControl: string | null): boolean {
  if (!cacheControl) return false;
  const parts = cacheControl
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (
    parts.some(
      (p) =>
        p === "no-store" ||
        p === "no-cache" ||
        p === "private" ||
        p === "max-age=0",
    )
  ) {
    return false;
  }
  return (
    parts.includes("public") || parts.some((p) => /^max-age=[1-9]\d*$/.test(p))
  );
}

export function isEligibleCacheRequest(
  request: Request,
  rule: LocationRule,
): boolean {
  if (request.method !== "GET") return false;
  if (cacheTierForRule(rule) === "bypass") return false;
  if (request.headers.has("authorization") || request.headers.has("range")) {
    return false;
  }
  return true;
}

export function isCacheableEdgeResponse(
  request: Request,
  rule: LocationRule,
  response: Response,
): boolean {
  if (!isEligibleCacheRequest(request, rule)) return false;
  if (response.status !== 200) return false;
  if (response.headers.has("set-cookie")) return false;
  return hasCacheableHeader(response.headers.get("cache-control"));
}

/**
 * Canonical cache key for `caches.default`: normalized path + query, `GET`,
 * and `Accept-Encoding` (if sent) so Brotli `.js.br` and plain `.js` never
 * share a cache slot.
 */
export function cacheKeyForRequest(
  request: Request,
  normalizedPath: string,
  rawTarget: string,
  origin?: string,
): Request {
  const q = rawTarget.indexOf("?");
  const query = q < 0 || q === rawTarget.length - 1 ? "" : rawTarget.slice(q);
  const resolvedOrigin = origin ?? new URL(request.url).origin;
  const headers = new Headers();
  const acceptEncoding = request.headers.get("accept-encoding");
  if (acceptEncoding !== null) {
    headers.set("accept-encoding", acceptEncoding);
  }
  return new Request(`${resolvedOrigin}${escapePath(normalizedPath)}${query}`, {
    method: "GET",
    headers,
  });
}
