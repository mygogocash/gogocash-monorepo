/**
 * URL redaction for anything a Worker writes to a log, a trace or an error
 * report (approved migration program P1, item 7 "Redaction"). Workers that
 * see secret URLs keep traces off; when a URL must be recorded, it goes
 * through redactUrl first.
 *
 * Two parts:
 * - sanitiseLogUrl is apps/api/src/common/sanitise-log-url.ts, byte for byte:
 *   every query value becomes [redacted], names stay (the Involve postback
 *   authenticates with ?token=, and a denylist of names fails silently the
 *   next time a secret arrives under a new name);
 * - redactUrl also replaces a Telegram bot token in a path, the
 *   /bot<id>:<secret> shape of api.telegram.org calls, with the colon
 *   literal or percent-encoded.
 *
 * test/redact.spec.ts plants a canary token in every place a secret can sit
 * and runs the program's W0 canary scan (scripts/migration/lib/canary-scan.mjs)
 * over the output. A known limit, shared with the API: a secret sent as a
 * bare query NAME (`?<secret>`) is kept, since names are kept.
 */

const REDACTED = "[redacted]";
const BOT_TOKEN_SEGMENT = /\/bot\d+(?::|%3a)[^/?#]*/gi;

/** apps/api/src/common/sanitise-log-url.ts, unchanged. */
export function sanitiseLogUrl(url: string): string {
  const separator = url.indexOf("?");
  if (separator === -1) {
    return url;
  }
  const path = url.slice(0, separator);
  const query = url.slice(separator + 1);
  if (!query) {
    return path;
  }
  const redacted = query
    .split("&")
    .map((pair) => {
      const name = pair.split("=", 1)[0];
      return `${name}=${REDACTED}`;
    })
    .join("&");
  return `${path}?${redacted}`;
}

/** sanitiseLogUrl, then any /bot<id>:<secret> path segment as /bot[redacted]. */
export function redactUrl(url: string): string {
  const sanitised = sanitiseLogUrl(url);
  const separator = sanitised.indexOf("?");
  const path = separator === -1 ? sanitised : sanitised.slice(0, separator);
  const rest = separator === -1 ? "" : sanitised.slice(separator);
  return `${path.replace(BOT_TOKEN_SEGMENT, `/bot${REDACTED}`)}${rest}`;
}
