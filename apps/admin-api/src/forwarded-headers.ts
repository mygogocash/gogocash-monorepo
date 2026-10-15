// The headers an admin call forwards to the app: the gateway's forwardForAdmin
// (infra/cloudflare/gateway/gateway.mjs) minus the edge secret. The Worker holds
// no CF_EDGE_SECRET, so it never injects an edge header, and it drops the
// gateway's default edge-header name (design D5). test/forwarded-headers.spec.ts
// pins these lists and rules to the gateway's source text.

/** Client-supplied headers that claim an identity or a path through a proxy (gateway.mjs SPOOFABLE_HEADERS). */
export const SPOOFABLE_HEADERS: readonly string[] = Object.freeze([
  "x-real-ip",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
  "true-client-ip",
  "x-client-ip",
  "x-cluster-client-ip",
]);

/** Hop-by-hop headers, which describe one connection and never pass through (gateway.mjs HOP_BY_HOP). */
export const HOP_BY_HOP: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The gateway's default edge-header name (gateway.mjs DEFAULT_EDGE_HEADER). */
export const EDGE_HEADER = "x-edge-auth";

/** The headers no admin call forwards: no browser cookie, no Cloudflare or Next.js internal header (gateway.mjs isAdminPrivateHeader). */
function isAdminPrivateHeader(lower: string): boolean {
  return lower === "cookie" || lower.startsWith("cf-") || lower.startsWith("x-middleware-");
}

/**
 * The inbound headers as forwardForAdmin rebuilds them, with no edge secret:
 * the private headers go first, then hop-by-hop, spoofable and EDGE_HEADER are
 * dropped, every other header keeps its value, and x-real-ip and
 * x-forwarded-for are pinned to the staff member's IP. The input is not changed.
 */
export function rebuildForwardedHeaders(incoming: Headers, clientIp: string): Headers {
  const headers = new Headers();
  for (const [name, value] of incoming) {
    const lower = name.toLowerCase();
    if (isAdminPrivateHeader(lower)) continue;
    if (HOP_BY_HOP.has(lower) || SPOOFABLE_HEADERS.includes(lower) || lower === EDGE_HEADER) continue;
    headers.append(name, value);
  }
  headers.set("x-real-ip", clientIp);
  headers.set("x-forwarded-for", clientIp);
  return headers;
}
