/**
 * Pure content builders for generated web metadata. Split out of
 * generate-web-metadata.mjs so they can be tested for a given site URL.
 *
 * Files written at export time are BUILD OUTPUTS whose content depends on
 * EXPO_PUBLIC_FRONTEND_URL. They are gitignored. Assert these functions, not
 * whatever the last export left on disk.
 *
 * Kept as `.mjs` with no TypeScript: generate-web-metadata.mjs runs under plain
 * `node` before `expo export`.
 */

import fs from "node:fs";
import path from "node:path";

import {
  AGENT_RESOURCE_LINKS,
  BUSINESS_INQUIRIES_HREF,
  DOCS_HREF,
  GOLINK_ROLE,
  HELP_CENTER_HREF,
  MEMBER_MARKDOWN_LINKS,
  MISSING_ORDERS_ROLE,
  PRIMARY_JOURNEY,
  PUBLIC_MARKDOWN_LINKS,
  RSS_FEED_ENTRIES,
  SYSTEM_STATUS_HREF,
  TERMS_DISCLOSURE,
  ROBOTS_DISALLOW_PATHS,
  XML_SITEMAP_PATHS,
} from "./webPublicContent.mjs";

const INDEXABLE_ROBOTS_HOSTS = new Set([
  "gogocash.co",
  "www.gogocash.co",
  "app.gogocash.co",
]);

function hostnameOf(siteUrl) {
  try {
    return new URL(normalizeSiteUrl(siteUrl)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function robotsGroup(userAgent, allowPath, disallows) {
  return [
    `User-agent: ${userAgent}`,
    `Allow: ${allowPath}`,
    ...disallows.map((webPath) => `Disallow: ${webPath}`),
  ].join("\n");
}

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function normalizeSiteUrl(siteUrl) {
  return String(siteUrl).replace(/\/+$/, "");
}

function absoluteRoute(siteUrl, webPath) {
  if (
    typeof webPath !== "string" ||
    !webPath.startsWith("/") ||
    webPath.startsWith("//") ||
    webPath.includes("://")
  ) {
    throw new Error(
      `Public resource path must be root-relative, got ${JSON.stringify(webPath)}`,
    );
  }
  const base = normalizeSiteUrl(siteUrl);
  return webPath === "/" ? `${base}/` : `${base}${webPath}`;
}

function markdownLink(siteUrl, pathOrHref, label) {
  const href = pathOrHref.startsWith("/")
    ? absoluteRoute(siteUrl, pathOrHref)
    : pathOrHref;
  return `[${label}](${href})`;
}

function parseMobileParityRoutes(source) {
  const routes = [];
  const pattern =
    /id:\s*"([^"]+)"\s*,\s*webPath:\s*"([^"]+)"[\s\S]*?requiresAuth:\s*(true|false)/g;
  for (const match of source.matchAll(pattern)) {
    routes.push({
      id: match[1],
      webPath: match[2],
      requiresAuth: match[3] === "true",
    });
  }
  return routes;
}

function readRoutesSource() {
  return fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/navigation/routes.ts"),
    "utf8",
  );
}

export function assertPublicXmlSitemapAllowlist(
  source = readRoutesSource(),
  allowlist = XML_SITEMAP_PATHS,
) {
  const byPath = new Map(
    parseMobileParityRoutes(source).map((route) => [route.webPath, route]),
  );
  for (const webPath of allowlist) {
    if (webPath.includes("[")) {
      throw new Error(`XML sitemap path ${webPath} is a dynamic template`);
    }
    const route = byPath.get(webPath);
    if (!route) {
      throw new Error(
        `XML sitemap path ${webPath} is missing from route metadata`,
      );
    }
    if (route.requiresAuth) {
      throw new Error(`XML sitemap path ${webPath} is protected`);
    }
  }
}

export function buildSitemapXml(
  siteUrl,
  webPaths = XML_SITEMAP_PATHS,
  routeSource = readRoutesSource(),
) {
  assertPublicXmlSitemapAllowlist(routeSource, webPaths);
  const entries = webPaths
    .map((webPath) => absoluteRoute(siteUrl, webPath))
    .map((loc) => `  <url><loc>${xmlEscape(loc)}</loc></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

export function buildRobotsTxt(siteUrl) {
  // Preview/staging/local must not enter Google's index. A Googlebot-specific
  // group is required because Cloudflare prepends `User-agent: * / Allow: /`,
  // and equal-length Allow+Disallow on `*` resolves to Allow.
  if (!INDEXABLE_ROBOTS_HOSTS.has(hostnameOf(siteUrl))) {
    return "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /\nDisallow: /*\n";
  }
  const origin = normalizeSiteUrl(siteUrl);
  const docsSitemap = `${new URL(DOCS_HREF).origin}/sitemap.xml`;
  const googlebot = robotsGroup("Googlebot", "/", ROBOTS_DISALLOW_PATHS);
  const wildcard = robotsGroup("*", "/", ROBOTS_DISALLOW_PATHS);
  return `${googlebot}\n\n${wildcard}\n\nSitemap: ${origin}/sitemap.xml\nSitemap: ${docsSitemap}\n`;
}

export function buildSitemapMarkdown(siteUrl) {
  const publicItems = PUBLIC_MARKDOWN_LINKS.map(
    (item) => `- ${markdownLink(siteUrl, item.path, item.label)}`,
  ).join("\n");
  const memberItems = MEMBER_MARKDOWN_LINKS.map(
    (item) =>
      `- ${markdownLink(siteUrl, item.path, item.label)} — sign in required`,
  ).join("\n");
  const agentItems = AGENT_RESOURCE_LINKS.map(
    (item) => `- ${markdownLink(siteUrl, item.path, item.label)}`,
  ).join("\n");
  return `# GoGoCash sitemap

${PRIMARY_JOURNEY} ${GOLINK_ROLE} ${MISSING_ORDERS_ROLE}

${TERMS_DISCLOSURE}

## Public pages

${publicItems}

## Member pages

These destinations require sign in. They are listed for agents that already have a session. They are not in the XML sitemap.

${memberItems}

## Agent resources

${agentItems}

## Docs and support

- ${markdownLink(siteUrl, DOCS_HREF, "Learn Center")}
- ${markdownLink(siteUrl, HELP_CENTER_HREF, "Help Center")}
- ${markdownLink(siteUrl, SYSTEM_STATUS_HREF, "System Status")}
`;
}

export function buildLlmsTxt(siteUrl) {
  const link = (webPath, label) => markdownLink(siteUrl, webPath, label);
  return `# GoGoCash

> Cashback on online shopping in Thailand and Southeast Asia. Members choose a shop, sign in, generate a tracking link, then open the tracked shop before checkout.

GoGoCash is a cashback platform. ${TERMS_DISCLOSURE}

${PRIMARY_JOURNEY} ${GOLINK_ROLE} ${MISSING_ORDERS_ROLE} Do not send shoppers to retired companion-account linking.

## Docs

- ${link(DOCS_HREF, "Learn Center")}: product documentation
- ${link("/sitemap.md", "Markdown sitemap")}: public pages and sign-in-labeled member links
- ${link("/skills.md", "Skills")}: page tools and shopping guidance for agents
- ${link("/rss.xml", "RSS")}: documentation and product announcements
- ${link("/sitemap.xml", "XML sitemap")}: crawlable public pages

## Product

- ${link("/", "Home")}
- ${link("/shops", "Shops")}
- ${link("/brand", "Brands")}
- ${link("/category", "Categories")}
- ${link("/discover", "Discover")}
- ${link("/quest", "Quest")}
- ${link("/golink", "GoGoLink")}: additional shopping entry
- ${link("/compare", "Compare")}
- ${link("/login", "Sign in")}

## Legal

- ${link("/privacy-notice", "Privacy Notice")}
- ${link("/terms-of-service", "Terms of Service")}
- ${link("/legal", "Legal")}

## Optional

- ${link(HELP_CENTER_HREF, "Help Center")}
- ${link(SYSTEM_STATUS_HREF, "System Status")}
- ${link(BUSINESS_INQUIRIES_HREF, "Business inquiries")}
`;
}

export function buildSkillsMarkdown(siteUrl) {
  const link = (webPath, label) => markdownLink(siteUrl, webPath, label);
  return `# GoGoCash skills

These notes describe catalog browser tools that may appear on the **current customer web page**. They are not always registered. Tools exist only when that page exposes them and \`EXPO_PUBLIC_ENABLE_WEBMCP\` is the literal \`1\`. Production agent tools are not enabled by this file.

This is not GoGoTrack MCP. Catalog \`shopId\` values identify admin catalog shops. GoGoTrack \`merchantId\` values identify trackable brands. Never pass a GoGoTrack merchant id as a catalog shopId.

## When page tools are present

Typical order:

1. \`search_offers\` / \`filter_catalog\` — browse the live catalog
2. \`show_offer\` — open one catalog shop so the shopper can read current terms
3. \`match_shop\` — bind this-session catalog shopId. Never guess.
4. \`stage_activate\` — open the confirm sheet. Does not mint.
5. Human taps Turn on tracking
6. \`open_tracked_checkout\` — only after that mint. Never compose a merchant URL.

Refuse guessed shopIds, composing Involve or merchant URLs, and minting without the human confirm.

## Shopping without page tools

${PRIMARY_JOURNEY} Start at ${link("/shops", "Shops")}. ${GOLINK_ROLE} ${link("/golink", "GoGoLink")}. ${MISSING_ORDERS_ROLE} ${link("/missing-orders", "Missing Orders")} — sign in required.

${TERMS_DISCLOSURE}

## Docs

- ${link(DOCS_HREF, "Learn Center")}
- ${link("/sitemap.md", "Markdown sitemap")}
- ${link("/llms.txt", "llms.txt")}
`;
}

function rfc822(iso) {
  return new Date(iso).toUTCString();
}

export function buildRssXml(siteUrl, entries = RSS_FEED_ENTRIES) {
  const sorted = [...entries].sort(
    (left, right) => Date.parse(right.publishedAt) - Date.parse(left.publishedAt),
  );
  const channelLink = `${normalizeSiteUrl(siteUrl)}/`;
  const lastBuildDate = sorted[0]
    ? rfc822(sorted[0].publishedAt)
    : rfc822("2026-09-05T00:00:00.000Z");
  const items = sorted
    .map((entry) => {
      const link = absoluteRoute(siteUrl, entry.destinationPath);
      return `    <item>
      <title>${xmlEscape(entry.title)}</title>
      <link>${xmlEscape(link)}</link>
      <guid isPermaLink="false">${xmlEscape(entry.id)}</guid>
      <pubDate>${rfc822(entry.publishedAt)}</pubDate>
      <category>${xmlEscape(entry.category)}</category>
      <description>${xmlEscape(entry.summary)}</description>
    </item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>GoGoCash</title>
    <link>${xmlEscape(channelLink)}</link>
    <description>Documentation and product announcements for GoGoCash.</description>
    <language>en</language>
    <lastBuildDate>${lastBuildDate}</lastBuildDate>
${items}
  </channel>
</rss>
`;
}

export const GENERATED_WEB_METADATA_FILES = Object.freeze([
  { name: "sitemap.xml", build: buildSitemapXml },
  { name: "robots.txt", build: buildRobotsTxt },
  { name: "sitemap.md", build: buildSitemapMarkdown },
  { name: "llms.txt", build: buildLlmsTxt },
  { name: "skills.md", build: buildSkillsMarkdown },
  { name: "rss.xml", build: buildRssXml },
]);
