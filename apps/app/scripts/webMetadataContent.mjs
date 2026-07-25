/**
 * Pure content builders for the generated web metadata (`sitemap.xml`,
 * `robots.txt`). Split out of generate-web-metadata.mjs so they can be tested
 * directly for a given site URL.
 *
 * WHY THAT SPLIT MATTERS: both files are BUILD OUTPUTS whose content depends on
 * EXPO_PUBLIC_FRONTEND_URL. They used to be committed AND regenerated on every
 * `npm run export:web`, so a build for any environment other than staging left
 * the working tree dirty and turned `web-metadata-parity.test.ts` — which read
 * the file and hard-coded the staging host — red for a reason unrelated to the
 * developer's change. CI escaped it only because its `app` job runs tests
 * before the export step. The files are now gitignored and the assertions live
 * against these functions instead of against whatever is on disk.
 *
 * Kept as `.mjs` with no TypeScript: generate-web-metadata.mjs runs under plain
 * `node` before `expo export`, with no build step available to it.
 */

import fs from "node:fs";
import path from "node:path";

/**
 * Expo Router does not serve `/en` or `/th` path prefixes (locale is in-app).
 * Sitemap locs must match real customer routes only.
 */
export const SITEMAP_LOCALES = [];

/**
 * Escape the five XML metacharacters. An unescaped `&` in a site URL (query
 * strings are legal in EXPO_PUBLIC_FRONTEND_URL) makes the sitemap invalid XML,
 * which crawlers reject silently rather than visibly.
 */
function xmlEscape(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** Strip trailing slashes so joins never produce `host//path`. */
function normalizeSiteUrl(siteUrl) {
  return String(siteUrl).replace(/\/+$/, "");
}

function absoluteRoute(siteUrl, webPath) {
  const base = normalizeSiteUrl(siteUrl);
  return webPath === "/" ? `${base}/` : `${base}${webPath}`;
}

/**
 * Build the sitemap for `siteUrl`.
 *
 * `webPaths` defaults to the concrete customer routes read off the route matrix
 * so the generator needs no argument; tests pass nothing and get the real route
 * set, which is what keeps this honest about the shipped sitemap.
 */
export function buildSitemapXml(siteUrl, webPaths = concreteCustomerWebPaths()) {
  const entries = webPaths
    .map((webPath) => absoluteRoute(siteUrl, webPath))
    .map((loc) => `  <url><loc>${xmlEscape(loc)}</loc></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

export function buildRobotsTxt(siteUrl) {
  return `User-agent: *\nAllow: /\n\nSitemap: ${normalizeSiteUrl(siteUrl)}/sitemap.xml\n`;
}

/**
 * Concrete (non-parameterised) customer-owned web paths, scraped out of
 * `expoConversionMatrix.ts`.
 *
 * Read via regex rather than imported because this module runs under plain
 * `node` during the build, where a `.ts` import is not loadable. Dynamic routes
 * (`[id]`) are excluded — a crawler cannot resolve a template.
 */
function concreteCustomerWebPaths(
  routeMatrixSource = readRouteMatrixSource(),
) {
  const matches = routeMatrixSource.matchAll(
    /webPath:\s*"([^"]+)"[\s\S]*?owner:\s*"expo_customer"/g,
  );
  const webPaths = [...matches]
    .map((match) => match[1])
    .filter((webPath) => !webPath.includes("["));
  return [...new Set(webPaths)];
}

function readRouteMatrixSource() {
  return fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      "../src/navigation/expoConversionMatrix.ts",
    ),
    "utf8",
  );
}
