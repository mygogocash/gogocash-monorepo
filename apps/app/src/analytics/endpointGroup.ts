/**
 * Low-cardinality API path grouping for friction analytics.
 * Scrubs ids / query strings so PostHog never sees raw resource ids.
 */

/** Latency floor for `api_slow_response` (ms). */
export const API_SLOW_THRESHOLD_MS = 3000;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;
const NUMERIC_ID_RE = /^\d+$/;
const LONG_HEX_RE = /^[0-9a-f]{16,}$/i;

function isIdSegment(segment: string): boolean {
  if (!segment) return false;
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // Keep raw segment when decode fails.
  }
  if (
    UUID_RE.test(decoded) ||
    OBJECT_ID_RE.test(decoded) ||
    NUMERIC_ID_RE.test(decoded) ||
    LONG_HEX_RE.test(decoded)
  ) {
    return true;
  }
  // Percent-encoded resource ids (never scrub camelCase action names).
  if (/%[0-9A-Fa-f]{2}/.test(segment)) {
    return true;
  }
  // Long opaque tokens that include a digit — keeps `saveMissingOrder` intact.
  return (
    decoded.length >= 16 &&
    /\d/.test(decoded) &&
    /^[A-Za-z0-9._~-]+$/.test(decoded)
  );
}

/**
 * Collapse a request path to a stable, low-cardinality group.
 *
 * @example
 * toEndpointGroup("/offer/favorite/abc123def4567890") // "offer/favorite/:id"
 * toEndpointGroup("/withdraw/check?x=1") // "withdraw/check"
 * toEndpointGroup("/gototrack/merchants/search?q=x") // "gototrack/merchants/search"
 */
export function toEndpointGroup(path: string): string {
  const withoutQuery = path.split(/[?#]/, 1)[0] ?? "";
  const trimmed = withoutQuery.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmed) {
    return "unknown";
  }

  const segments = trimmed.split("/").map((segment) =>
    isIdSegment(segment) ? ":id" : segment,
  );

  // Cap depth so nested paths cannot explode cardinality.
  return segments.slice(0, 3).join("/") || "unknown";
}
