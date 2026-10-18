/**
 * Whether a public route that serves both a page and data should answer with
 * data. Only an explicit `application/json` without `text/html` counts:
 * browsers and link-preview crawlers send `text/html` or a wildcard and get
 * the page.
 */
export function wantsJson(req: {
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const accept = String(req.headers.accept ?? '').toLowerCase();
  if (!accept) return false;
  if (accept.includes('text/html')) return false;
  return accept.includes('application/json');
}
