// The request URL as Express 5 reads it. A Worker gets an absolute URL that
// the runtime has already parsed and serialised (WHATWG); Express reads the
// raw request target. The two agree for every target a conforming client
// sends; see README.md, "Remaining gaps", for the rest.

/**
 * Express's req.url and req.originalUrl (no router is mounted under a
 * prefix): the path and query exactly as the URL spells them. A bare
 * trailing "?" is kept, as Node keeps it. A fragment, which no request line
 * carries, is dropped.
 */
export function requestTarget(href: string): string {
  const pathStart = href.indexOf("/", href.indexOf("//") + 2);
  if (pathStart === -1) return "/";
  const hash = href.indexOf("#", pathStart);
  return href.slice(pathStart, hash === -1 ? undefined : hash);
}

/** The raw, still percent-encoded path the router matches: the target up to its first "?". */
export function targetPathname(target: string): string {
  const separator = target.indexOf("?");
  return separator === -1 ? target : target.slice(0, separator);
}

/** The text Express 5 hands its query parser: everything after the first "?", or "". */
export function targetQuery(target: string): string {
  const separator = target.indexOf("?");
  return separator === -1 ? "" : target.slice(separator + 1);
}

/**
 * sanitiseLogUrl (apps/api/src/common/sanitise-log-url.ts), verbatim: every
 * query value becomes [redacted] and the names stay. The filter puts it in
 * the envelope's path and in its log line.
 */
export function sanitiseLogUrl(url: string): string {
  const separator = url.indexOf("?");
  if (separator === -1) return url;
  const path = url.slice(0, separator);
  const query = url.slice(separator + 1);
  if (!query) return path;
  const redacted = query
    .split("&")
    .map((pair) => `${pair.split("=", 1)[0]}=[redacted]`)
    .join("&");
  return `${path}?${redacted}`;
}
