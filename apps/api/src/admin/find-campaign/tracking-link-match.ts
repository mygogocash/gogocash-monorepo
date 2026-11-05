import { domainToUnicode } from 'node:url';

/**
 * #3890: match a pasted tracking link to a stored partner campaign link.
 *
 * Rule: same host (www. stripped) and pathname (trailing slash ignored), and
 * every query param on the stored link appears on the pasted link with the
 * same value. Extra params on the paste are allowed, so a stored link with
 * tracking parameters still matches when the admin pastes the live deeplink.
 */

function hostKey(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '');
}

function pathKey(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

export function trackingLinkMatches(stored: unknown, pasted: unknown): boolean {
  if (typeof stored !== 'string' || typeof pasted !== 'string') return false;
  const storedRaw = stored.trim();
  const pastedRaw = pasted.trim();
  if (!storedRaw || !pastedRaw) return false;

  let storedUrl: URL;
  let pastedUrl: URL;
  try {
    storedUrl = new URL(storedRaw);
    pastedUrl = new URL(pastedRaw);
  } catch {
    return false;
  }

  if (
    (storedUrl.protocol !== 'http:' && storedUrl.protocol !== 'https:') ||
    (pastedUrl.protocol !== 'http:' && pastedUrl.protocol !== 'https:')
  ) {
    return false;
  }

  if (hostKey(storedUrl.hostname) !== hostKey(pastedUrl.hostname)) {
    return false;
  }
  if (pathKey(storedUrl.pathname) !== pathKey(pastedUrl.pathname)) {
    return false;
  }

  for (const [key, value] of storedUrl.searchParams.entries()) {
    if (pastedUrl.searchParams.get(key) !== value) return false;
  }
  return true;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * #5486: a pattern that keeps only stored links on the pasted link's host,
 * so a read can narrow by it in the database before `trackingLinkMatches`
 * decides. Anchored at the start (optional spaces, http or https, a colon
 * and any number of slashes or backslashes, optional user info, an optional
 * `www.`, then the host, then a port, path, query, fragment, backslash or
 * the end), any case. The host is the pasted host as the URL parser gives
 * it (punycode) or its Unicode form.
 *
 * #5549: manual links are stored as typed, and the URL parser also reads
 * `https:host`, `https:/host` and `https:\\host`, and gives a Unicode host
 * as punycode, so the full rule matches those; the pattern keeps them too.
 * It never drops a stored link the full rule would match. Null when the
 * paste is not an http(s) link, which the full rule matches with nothing.
 */
export function trackingLinkHostPattern(pasted: unknown): RegExp | null {
  if (typeof pasted !== 'string' || !pasted.trim()) return null;
  let url: URL;
  try {
    url = new URL(pasted.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const ascii = hostKey(url.hostname);
  const unicode = hostKey(domainToUnicode(ascii));
  const host = [...new Set([ascii, unicode].filter(Boolean))]
    .map(escapeRegExp)
    .join('|');
  return new RegExp(
    `^\\s*https?:[/\\\\]*(?:[^/?#@\\s\\\\]*@)?(?:www\\.)?(?:${host})(?=[:/?#\\\\]|\\s*$)`,
    'i',
  );
}
