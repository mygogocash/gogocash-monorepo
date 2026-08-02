const REDACTED = '[redacted]';

/**
 * Strip query-string VALUES from a request URL before it is logged or echoed
 * to a client, keeping parameter names for debuggability.
 *
 * Why redact every value rather than a denylist of sensitive names: the
 * Involve postback authenticates with `?token=<shared secret>` (a vendor-fixed
 * GET format we cannot change), and a name-based denylist silently fails the
 * next time a secret arrives under an unlisted name.
 */
export function sanitiseLogUrl(url: string): string {
  const separator = url.indexOf('?');
  if (separator === -1) {
    return url;
  }
  const path = url.slice(0, separator);
  const query = url.slice(separator + 1);
  if (!query) {
    return path;
  }
  const redacted = query
    .split('&')
    .map((pair) => {
      const name = pair.split('=', 1)[0];
      return `${name}=${REDACTED}`;
    })
    .join('&');
  return `${path}?${redacted}`;
}
