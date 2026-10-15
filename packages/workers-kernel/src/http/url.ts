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

// The one Workers implementation of the URL sanitiser. sanitiseLogUrl is
// apps/api's, byte for byte (edge-kit's seeded fuzz parity test). redactUrl also
// redacts a Telegram bot token in the path, so a Worker's log line uses it. The
// envelope's path keeps sanitiseLogUrl, for parity with Nest's body.
export { redactUrl, sanitiseLogUrl } from "@gogocash/edge-kit";
