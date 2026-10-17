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

import { createHash } from "node:crypto";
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
  PUBLIC_PAGE_METADATA,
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

/**
 * contentsignals.org preferences for production. Search and AI answers may use
 * the site (llms.txt and skills.md exist for exactly that), but not model
 * training: a trained model would freeze cashback rates, which
 * TERMS_DISCLOSURE says never to do.
 */
export const CONTENT_SIGNAL = "search=yes, ai-input=yes, ai-train=no";

const CONTENT_SIGNAL_PREAMBLE = `# Content signals (https://contentsignals.org/) say how this content may be used.
# search: building a search index and showing links and short excerpts.
# ai-input: using the content as input to an AI answer, such as retrieval or grounding.
# ai-train: training or fine-tuning AI models.
# yes = allowed, no = not allowed.
`;

function robotsGroup(userAgent, allowPath, disallows, contentSignal) {
  return [
    `User-agent: ${userAgent}`,
    `Allow: ${allowPath}`,
    ...(contentSignal ? [`Content-Signal: ${contentSignal}`] : []),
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
  const googlebot = robotsGroup(
    "Googlebot",
    "/",
    ROBOTS_DISALLOW_PATHS,
    CONTENT_SIGNAL,
  );
  const wildcard = robotsGroup("*", "/", ROBOTS_DISALLOW_PATHS, CONTENT_SIGNAL);
  return `${CONTENT_SIGNAL_PREAMBLE}\n${googlebot}\n\n${wildcard}\n\nSitemap: ${origin}/sitemap.xml\nSitemap: ${docsSitemap}\n`;
}

/**
 * RFC 9727 API catalog, served at /.well-known/api-catalog as
 * application/linkset+json. Production keeps the OpenAPI document off on
 * purpose (apps/api shouldExposeApiDocs: it maps the whole API), so there is
 * no service-desc: the catalog lists the human docs and the health check.
 */
export function buildApiCatalog(_siteUrl, { apiUrl } = {}) {
  if (!apiUrl) {
    throw new Error("buildApiCatalog needs the build's API URL");
  }
  const api = normalizeSiteUrl(apiUrl);
  const catalog = {
    linkset: [
      {
        anchor: `${api}/`,
        "service-doc": [{ href: DOCS_HREF, type: "text/html" }],
        status: [{ href: `${api}/health`, type: "application/json" }],
      },
    ],
  };
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

/** Agent Skills Discovery RFC v0.2.0 skill published from skills.md. */
export const AGENT_SKILL_NAME = "gogocash-shopping";

const AGENT_SKILL_DESCRIPTION =
  "Shop with GoGoCash cashback in Thailand and Southeast Asia. Choose a shop, sign in, generate a tracking link, then open the tracked shop before checkout.";

export function buildAgentSkillMarkdown(siteUrl) {
  return `---\nname: ${AGENT_SKILL_NAME}\ndescription: ${AGENT_SKILL_DESCRIPTION}\n---\n\n${buildSkillsMarkdown(siteUrl)}`;
}

export function buildAgentSkillsIndex(siteUrl) {
  const skill = buildAgentSkillMarkdown(siteUrl);
  const index = {
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: [
      {
        name: AGENT_SKILL_NAME,
        type: "skill-md",
        description: AGENT_SKILL_DESCRIPTION,
        url: absoluteRoute(
          siteUrl,
          `/.well-known/agent-skills/${AGENT_SKILL_NAME}/SKILL.md`,
        ),
        // Over the exact bytes served, so it must be computed, never typed in.
        digest: `sha256:${createHash("sha256").update(skill, "utf8").digest("hex")}`,
      },
    ],
  };
  return `${JSON.stringify(index, null, 2)}\n`;
}

/**
 * Auth.md, self-contained. GoGoCash publishes no authorization-server
 * metadata and issues no agent credentials, so this states the real model and
 * links no registration endpoint for an agent to call.
 */
export function buildAuthMarkdown(siteUrl) {
  const link = (pathOrHref, label) => markdownLink(siteUrl, pathOrHref, label);
  return `# GoGoCash auth.md

## Audience

AI agents, assistants and developer tools that browse GoGoCash or help a GoGoCash member shop with cashback.

## Registration

There is no agent registration. GoGoCash has no registration or provisioning endpoint for agents, and it does not issue agent keys, client credentials or agent accounts.

## Supported methods

- **Public access, no credentials.** The public pages and agent resources need no sign-in: ${link("/shops", "Shops")}, ${link("/brand", "Brands")}, ${link("/llms.txt", "llms.txt")}, ${link("/sitemap.md", "Markdown sitemap")}, ${link("/skills.md", "skills.md")} and the ${link("/.well-known/api-catalog", "API catalog")}.
- **Member sign-in, by the member.** Tracking links, the wallet, withdrawals and Missing Orders belong to a member account. The member signs in themselves on ${link("/login", "gogocash.co")} or in the GoGoCash app. ${PRIMARY_JOURNEY}

## Credential use

- Never ask a member for their password, one-time codes or session tokens, and never sign in for them.
- GoGoCash session tokens belong to the member's own browser or app session. They are not agent credentials, so do not copy them into an agent or reuse them elsewhere.
- Where page tools appear on the website, the member confirms tracking themselves. See ${link("/skills.md", "skills.md")}.

${TERMS_DISCLOSURE}

## Contact

Questions about agent or partner access: ${link(BUSINESS_INQUIRIES_HREF, "info@gogocash.co")}.
`;
}

/**
 * Markdown twin of a crawlable page, for `Accept: text/markdown` requests
 * (nginx maps `/` and one-segment paths to these files). Nested paths are not
 * mapped, so they are rejected here rather than generated and never served.
 */
export function pageMarkdownFileName(webPath) {
  if (webPath === "/") {
    return "_md/index.md";
  }
  if (!/^\/[a-z0-9-]+$/.test(webPath)) {
    throw new Error(
      `Markdown twins cover "/" and one-segment paths only, got ${JSON.stringify(webPath)}`,
    );
  }
  return `_md${webPath}.md`;
}

export function buildPageMarkdown(siteUrl, webPath) {
  const meta = PUBLIC_PAGE_METADATA[webPath];
  if (!meta) {
    throw new Error(`No page metadata for ${JSON.stringify(webPath)}`);
  }
  const publicItems = PUBLIC_MARKDOWN_LINKS.map(
    (item) => `- ${markdownLink(siteUrl, item.path, item.label)}`,
  ).join("\n");
  const agentItems = AGENT_RESOURCE_LINKS.map(
    (item) => `- ${markdownLink(siteUrl, item.path, item.label)}`,
  ).join("\n");
  return `# ${meta.title}

${meta.description}

Page: ${absoluteRoute(siteUrl, webPath)}

This is the Markdown version of the page for agents. The page renders its full content in the browser, so open it for current details.

${PRIMARY_JOURNEY} ${GOLINK_ROLE} ${MISSING_ORDERS_ROLE}

${TERMS_DISCLOSURE}

## Public pages

${publicItems}

## Agent resources

${agentItems}
`;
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

// Each build is called as build(siteUrl, { apiUrl }). Builders whose second
// parameter means something else (buildRssXml's entries) are wrapped.
export const GENERATED_WEB_METADATA_FILES = Object.freeze([
  { name: "sitemap.xml", build: (siteUrl) => buildSitemapXml(siteUrl) },
  { name: "robots.txt", build: (siteUrl) => buildRobotsTxt(siteUrl) },
  { name: "sitemap.md", build: (siteUrl) => buildSitemapMarkdown(siteUrl) },
  { name: "llms.txt", build: (siteUrl) => buildLlmsTxt(siteUrl) },
  { name: "skills.md", build: (siteUrl) => buildSkillsMarkdown(siteUrl) },
  { name: "rss.xml", build: (siteUrl) => buildRssXml(siteUrl) },
  { name: "auth.md", build: (siteUrl) => buildAuthMarkdown(siteUrl) },
  { name: ".well-known/api-catalog", build: buildApiCatalog },
  {
    name: `.well-known/agent-skills/${AGENT_SKILL_NAME}/SKILL.md`,
    build: (siteUrl) => buildAgentSkillMarkdown(siteUrl),
  },
  {
    name: ".well-known/agent-skills/index.json",
    build: (siteUrl) => buildAgentSkillsIndex(siteUrl),
  },
  ...XML_SITEMAP_PATHS.map((webPath) => ({
    name: pageMarkdownFileName(webPath),
    build: (siteUrl) => buildPageMarkdown(siteUrl, webPath),
  })),
]);
