/**
 * Server-side BFF helpers for `/api/backend/[...path]`.
 * Browser clients call the same-origin proxy; this layer attaches the Nest JWT
 * from the NextAuth JWT cookie and never trusts a client Authorization header.
 */

import { REQUEST_ID_HEADER } from "@gogocash/contracts";

import { normalizeAdminApiUrl } from "@/lib/adminApiMode";
import {
  resolveAdminUpstream,
  type AdminUpstreamResolution,
} from "@/lib/adminUpstreamSafety";
import { MAX_ADMIN_UPLOAD_BYTES } from "@/lib/uploadLimits";
import {
  ADMIN_CLIENT_IP_HEADER,
  ADMIN_FORWARDER_HEADER,
  adminForwarderHeaders,
} from "@/lib/adminForwarder";

/** Cap for buffered proxy bodies (banner/brand multipart). Reject before reading. */
export const MAX_PROXY_BODY_BYTES = MAX_ADMIN_UPLOAD_BYTES;
/** Upstream deadline so hung backend sockets never hold BFF workers indefinitely. */
export const DEFAULT_PROXY_UPSTREAM_TIMEOUT_MS = 120_000;

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

/** The BFF is a session-bound transport, including media and recovery results. */
function privateBackendResponseHeaders(upstream?: Headers): Headers {
  const headers = new Headers(upstream);
  // NextAuth owns browser cookies. The API's refresh cookies belong to its
  // separate direct transport, and the BFF never forwards browser cookies back.
  headers.delete("set-cookie");
  headers.delete("set-cookie2");
  headers.delete("expires");
  headers.delete("transfer-encoding");
  headers.delete("connection");
  headers.delete("content-encoding");
  // Override CDN-specific controls too: they can take precedence over the
  // browser Cache-Control, including on upstream 401/403/5xx responses.
  headers.set("Cache-Control", "private, no-store");
  headers.set("CDN-Cache-Control", "no-store");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("Surrogate-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  // next.config sets no CSP on /api/backend/*, so every response built here
  // forbids framing itself (#3632). A proxied file is given its sandbox CSP
  // after this, in hardenProxiedResponseHeaders.
  headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  return headers;
}

/**
 * Edge-owned headers (Cloudflare stamps these on the inbound leg when the
 * admin domain is proxied). A Cloudflare-proxied upstream rejects external
 * requests that already carry CF-Connecting-IP as header spoofing — error
 * 1000, a message-less 403 (verified 2026-07-19 against api-beta).
 */
const EDGE_OWNED_HEADERS = new Set(["cdn-loop", "true-client-ip"]);

function isEdgeOwnedHeader(lowerName: string): boolean {
  return lowerName.startsWith("cf-") || EDGE_OWNED_HEADERS.has(lowerName);
}

/**
 * Resolve Nest upstream for `/api/backend/*`.
 * On Railway, requires a private-safe `API_URL` (no public-edge fallback).
 */
export function resolveUpstreamBaseUrl(): string | null {
  const resolved = resolveAdminUpstream();
  return resolved.ok ? resolved.url : null;
}

/** Full resolution (ok / missing / unsafe) for BFF route error responses. */
export function resolveUpstreamBaseUrlDetailed(): AdminUpstreamResolution {
  return resolveAdminUpstream();
}

/** Structured 503 when the BFF upstream is missing or unsafe (#407). */
export function upstreamMisconfiguredResponse(
  resolution: Extract<AdminUpstreamResolution, { ok: false }>,
): Response {
  // Keep the real cause in server logs for ops — the client only ever gets a
  // generic message that never names env vars or internal hostnames.
  console.error(`[api/backend] ${resolution.code}: ${resolution.reason}`);
  return Response.json(
    {
      message:
        "This service is temporarily unavailable. Please try again later, or contact an administrator if it continues.",
      code: resolution.code,
    },
    { status: 503, headers: privateBackendResponseHeaders() },
  );
}

/**
 * Resolve the real API without letting a build-inlined public URL override the
 * server's environment-local Railway/private upstream. Browser traffic still
 * uses the public value only as the real-API/BFF mode signal.
 */
export function resolveAdminRuntimeApiUrl(options: {
  isBrowser: boolean;
  publicApiUrl: string | undefined;
  serverApiUrl: string | undefined;
}): string | undefined {
  const publicApiUrl = normalizeAdminApiUrl(options.publicApiUrl);
  const serverApiUrl = normalizeAdminApiUrl(options.serverApiUrl);
  return !options.isBrowser && serverApiUrl ? serverApiUrl : publicApiUrl;
}

export function buildUpstreamUrl(
  upstreamBase: string,
  pathSegments: string[],
  search: string,
): string {
  const path = pathSegments.map(encodeURIComponent).join("/");
  const query = search.startsWith("?") ? search : search ? `?${search}` : "";
  return `${upstreamBase}/${path}${query}`;
}

/**
 * Strip hop-by-hop, edge-owned (cf-*), cookie, client Authorization, and
 * admin-forwarder headers. Only this server may set the forwarder pair.
 *
 * The browser's correlation id (#5710 E2) is dropped too: `proxyToBackend`
 * always makes its own (#5862 A-1), so no caller can choose, collide with or
 * plant the Ref an admin reports. The API's `x-request-id` comes back on the
 * response with the other upstream headers (`privateBackendResponseHeaders`).
 */
export function filterOutgoingRequestHeaders(incoming: Headers): Headers {
  const outgoing = new Headers();
  incoming.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) return;
    if (isEdgeOwnedHeader(lower)) return;
    if (lower === "authorization") return;
    if (lower === "cookie") return;
    if (lower === ADMIN_FORWARDER_HEADER) return;
    if (lower === ADMIN_CLIENT_IP_HEADER) return;
    if (lower === REQUEST_ID_HEADER) return;
    outgoing.set(key, value);
  });
  return outgoing;
}

/**
 * Reject oversized bodies before / after buffering so the BFF cannot be used
 * as an unbounded memory sink for multipart uploads.
 */
export function assertProxyBodyWithinLimit(
  requestHeaders: Headers,
  body: ArrayBuffer | null,
): Response | null {
  const contentLength = requestHeaders.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > MAX_PROXY_BODY_BYTES) {
      return Response.json(
        {
          message:
            "The file you're uploading is too large. Please use a smaller file (under 32 MB).",
        },
        { status: 413, headers: privateBackendResponseHeaders() },
      );
    }
    // #487 — if Next truncated the buffered body below Content-Length, refuse
    // to forward a partial multipart (avoids Nest "Unexpected end of form").
    if (
      body &&
      Number.isFinite(declared) &&
      declared > 0 &&
      body.byteLength < declared
    ) {
      return Response.json(
        {
          message:
            "Upload was cut off before it finished. Use a file under 32 MB, or compress the image, then try again.",
        },
        { status: 413, headers: privateBackendResponseHeaders() },
      );
    }
  }
  if (body && body.byteLength > MAX_PROXY_BODY_BYTES) {
    return Response.json(
      { message: "Request body too large" },
      { status: 413, headers: privateBackendResponseHeaders() },
    );
  }
  return null;
}

/**
 * Admin API routes that are `@Public()` upstream and MUST reach the backend
 * without a NextAuth session. Every one of these is a flow you can only be in
 * *because* you cannot sign in, so gating them on a session is a deadlock.
 *
 * Upstream definitions: `apps/api/src/admin/admin.controller.ts` — each is
 * `@Public()` and rate-limited to 5 requests/minute by `RateLimitGuard`.
 */
export const PUBLIC_BACKEND_PATHS: readonly string[] = [
  "admin/forgot-password",
  "admin/reset-password",
  "admin/accept-invite",
];

/**
 * Whether this proxied request may skip the session check.
 *
 * `pathSegments` is the catch-all split from `/api/backend/<...>` — e.g.
 * `["admin", "forgot-password"]`. Matching is EXACT and case-sensitive against
 * PUBLIC_BACKEND_PATHS: a prefix test would also open `admin/reset-password-x`
 * if such a route ever landed, and case-folding would let `Admin/Forgot-Password`
 * through a gate the upstream router may treat differently.
 *
 * Fails closed. Anything unrecognized, malformed, or containing a separator
 * returns false and is answered with a 401 by the caller.
 */
export function isPublicBackendPath(pathSegments: string[]): boolean {
  if (!Array.isArray(pathSegments) || pathSegments.length === 0) return false;
  for (const segment of pathSegments) {
    // Next decodes catch-all segments, so a `%2F` or `..` arrives here intact.
    // Reject before joining — otherwise the join could re-target the upstream
    // URL at a path that is not public.
    if (typeof segment !== "string") return false;
    if (segment === "" || segment === "." || segment === "..") return false;
    if (segment.includes("/") || segment.includes("\\")) return false;
  }
  return PUBLIC_BACKEND_PATHS.includes(pathSegments.join("/"));
}

/**
 * 401 for a missing/expired NextAuth session (or one without a Nest JWT).
 * Answered by the BFF itself — the request must never be forwarded upstream
 * unauthenticated. The axios client keys its sign-in redirect off this 401.
 */
export function sessionExpiredResponse(): Response {
  return Response.json(
    { message: "Session expired. Please sign in again." },
    { status: 401, headers: privateBackendResponseHeaders() },
  );
}

const READ_METHODS = new Set(["GET", "HEAD"]);

/**
 * CSRF guard for proxy calls. The NextAuth cookie is SameSite=Lax, which
 * blocks other sites but not sibling `*.gogocash.co` hosts — any of them
 * serving attacker script could call the API with the operator's cookie
 * attached. Browsers always send `Sec-Fetch-Site` (modern) or `Origin` (on
 * cross-origin mutations), so a request with neither is a non-browser caller
 * that cannot ride the cookie.
 *
 * Reads are checked too, by `Sec-Fetch-Site` only: some legacy superadmin API
 * routes still change state on GET. `none` (typed or bookmarked) and
 * `same-origin` pass; another site's page does not. OPTIONS preflights pass.
 *
 * Returns a 403 to send, or null when the request may proceed.
 */
export function rejectCrossSiteMutation(
  method: string,
  headers: Headers,
): Response | null {
  const upper = method.toUpperCase();
  if (upper === "OPTIONS") return null;
  if (READ_METHODS.has(upper)) {
    const site = headers.get("sec-fetch-site");
    return site === "cross-site" || site === "same-site"
      ? crossSiteRefused()
      : null;
  }
  const site = headers.get("sec-fetch-site");
  let sameOrigin: boolean | null = null;
  if (site) {
    sameOrigin = site === "same-origin";
  } else {
    const origin = headers.get("origin");
    // Proxies may append (`a, a`), add the default port, or change case;
    // compare URL-normalised hosts (lowercase, default port dropped), first
    // value only — the same reading proxy.ts applies to forwarded hosts.
    const rawHost = (headers.get("x-forwarded-host") ?? headers.get("host"))
      ?.split(",")[0]
      ?.trim();
    if (origin) {
      try {
        const originUrl = new URL(origin);
        sameOrigin =
          rawHost != null &&
          new URL(`${originUrl.protocol}//${rawHost}`).host === originUrl.host;
      } catch {
        sameOrigin = false;
      }
    }
  }
  return sameOrigin === false ? crossSiteRefused() : null;
}

function crossSiteRefused(): Response {
  return Response.json(
    { message: "Cross-site request refused." },
    { status: 403, headers: privateBackendResponseHeaders() },
  );
}

export type ProxyToBackendArgs = {
  method: string;
  pathSegments: string[];
  search: string;
  requestHeaders: Headers;
  body: ArrayBuffer | null;
  accessToken: string | null | undefined;
  upstreamBase: string;
  fetchImpl?: typeof fetch;
  /** The incoming request's lifetime also bounds the upstream fetch/stream. */
  signal?: AbortSignal;
  /**
   * Set only for `isPublicBackendPath()` routes. Permits a token-less forward
   * of an endpoint that is `@Public()` upstream; every other path still 401s
   * here rather than reaching the backend unauthenticated.
   */
  allowUnauthenticated?: boolean;
};

/**
 * Uploaded files (withdraw slips, banners) stream through this proxy with the
 * type their uploader declared. Served inline from the admin origin, an HTML,
 * SVG or script file would run with the viewing admin's session, so one admin
 * could plant a page that acts as another (and same-origin calls pass the
 * CSRF check). Nothing is MIME-sniffed into an inline type.
 *
 * INLINE_SAFE_CONTENT_TYPE lists the types a browser may render inline from the
 * admin origin. Everything else downloads under a sandbox CSP, so a file
 * declared as any other type (HTML, SVG, XML, XSL, RSS, unknown or missing) can
 * never run script here (#3632). A comma starts a second type, and browsers that
 * follow the Fetch spec use the last type in a comma list, so a value with any
 * comma is never inline-safe.
 */
const INLINE_SAFE_CONTENT_TYPE =
  /^(?:application\/json|application\/problem\+json|application\/pdf|text\/plain|text\/csv|image\/(?:png|jpe?g|gif|webp|avif))\s*(?:;[^,]*)?$/i;

/** The disposition type is `attachment`, with or without parameters. */
const ATTACHMENT_DISPOSITION = /^attachment\s*(?:;|$)/i;

function hardenProxiedResponseHeaders(headers: Headers): void {
  headers.set("X-Content-Type-Options", "nosniff");
  // Every proxied response is set here, not in next.config: Next would keep the
  // next.config CSP over this route's own, and the sandbox would never be sent.
  const contentType = (headers.get("content-type") ?? "").trim();
  if (INLINE_SAFE_CONTENT_TYPE.test(contentType)) {
    headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  } else {
    // An upstream attachment keeps its filename. Anything else downloads.
    const disposition = headers.get("Content-Disposition") ?? "";
    if (!ATTACHMENT_DISPOSITION.test(disposition)) {
      headers.set("Content-Disposition", "attachment");
    }
    headers.set(
      "Content-Security-Policy",
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
  }
}

/** The error's own code for the BFF's log ("ECONNREFUSED"), never its message or the URL. */
function fetchFailureCode(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  if (typeof cause?.code === "string") return cause.code;
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name : "unknown";
}

/**
 * The API could not be reached (#5710 E2, review round 1 L2): a 502 the BFF
 * writes itself, carrying the id it sent, so "It may have been saved" shows a
 * Ref that matches the BFF's log line and, when the request got there, the
 * API's. No `message` or `code`: the kit then reads it as no answer, never as
 * words the server wrote.
 */
function upstreamUnreachableResponse(requestId: string): Response {
  const headers = privateBackendResponseHeaders();
  headers.set(REQUEST_ID_HEADER, requestId);
  return Response.json({ statusCode: 502 }, { status: 502, headers });
}

/**
 * Forward one browser request to the API.
 *
 * Every request that goes up carries a correlation id (#5710 E2), always a
 * new one made here, never the browser's (#5862 A-1). The API reuses it
 * only because the forwarder credential rides with it, so the BFF's log line
 * and the API's share it. An answer the API never wrote (an edge 502 or 504)
 * gets that id too, and so does the BFF's own 502 when the fetch fails, so
 * each failure past this point has a Ref. The BFF's refusals before this
 * point (no session, cross-site, too large, no upstream) never reach the API
 * and carry none.
 */
export async function proxyToBackend(
  args: ProxyToBackendArgs,
): Promise<Response> {
  const accessToken =
    typeof args.accessToken === "string" ? args.accessToken.trim() : "";
  if (!accessToken && !args.allowUnauthenticated) {
    return sessionExpiredResponse();
  }
  args.signal?.throwIfAborted();

  const headers = filterOutgoingRequestHeaders(args.requestHeaders);
  const requestId = crypto.randomUUID();
  headers.set(REQUEST_ID_HEADER, requestId);
  // FE-1: per-client rate-limit buckets upstream instead of one shared bucket
  // for every admin (forgot/reset-password and accept-invite included).
  for (const [name, value] of Object.entries(
    adminForwarderHeaders(args.requestHeaders),
  )) {
    headers.set(name, value);
  }
  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  } else {
    // Public path: never let a browser-supplied Authorization header ride
    // along to the backend.
    headers.delete("Authorization");
  }

  const method = args.method.toUpperCase();
  const upstreamUrl = buildUpstreamUrl(
    args.upstreamBase,
    args.pathSegments,
    args.search,
  );

  const timeoutSignal = AbortSignal.timeout(DEFAULT_PROXY_UPSTREAM_TIMEOUT_MS);
  const upstreamSignal = args.signal
    ? AbortSignal.any([args.signal, timeoutSignal])
    : timeoutSignal;

  const fetchImpl = args.fetchImpl ?? fetch;
  const init: RequestInit = {
    method,
    headers,
    redirect: "manual",
    cache: "no-store",
    // Native fetch owns abort propagation and its listener/stream cleanup; do
    // not add a second controller or detach the signal after receiving headers.
    signal: upstreamSignal,
  };
  if (method !== "GET" && method !== "HEAD" && args.body) {
    init.body = args.body;
  }

  let upstream: Response;
  try {
    upstream = await fetchImpl(upstreamUrl, init);
  } catch (error) {
    // The browser went away: nobody reads an answer, and the abort stands.
    if (args.signal?.aborted) throw error;
    console.error(
      `[api/backend] the API did not answer request_id=${requestId} method=${method}: ${fetchFailureCode(error)}`,
    );
    return upstreamUnreachableResponse(requestId);
  }
  const responseHeaders = privateBackendResponseHeaders(upstream.headers);
  if (!responseHeaders.has(REQUEST_ID_HEADER)) {
    responseHeaders.set(REQUEST_ID_HEADER, requestId);
  }
  hardenProxiedResponseHeaders(responseHeaders);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

/** Browser real-API traffic goes through the BFF; Nest is only hit server-side. */
export function resolveAdminApiBaseURL(options: {
  realApiUrl: string | undefined;
  isBrowser: boolean;
  appOrigin?: string;
}): string {
  const realApi = normalizeAdminApiUrl(options.realApiUrl);
  if (realApi) {
    return options.isBrowser ? "/api/backend" : realApi;
  }
  if (options.isBrowser) {
    return "/api/mock";
  }
  const origin = (options.appOrigin || "http://localhost:3000").replace(
    /\/$/,
    "",
  );
  return `${origin}/api/mock`;
}
