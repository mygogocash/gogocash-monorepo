/**
 * Response headers for every admin route (next.config `headers()`).
 *
 * Deliberately limited to headers that cannot break a page. A script/style
 * Content-Security-Policy needs an inventory of inline scripts and third
 * parties first; until then CSP carries only `frame-ancestors`.
 */
export const ADMIN_SECURITY_HEADERS: ReadonlyArray<{
  key: string;
  value: string;
}> = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Keeps the admin console out of search indexes. Sent on every response,
  // static files included, so it lives with the non-CSP headers.
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
];
