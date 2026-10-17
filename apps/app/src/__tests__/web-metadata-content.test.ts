import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LEARN_CENTER_PUBLIC_HREF } from "@gogocash/brand-shell";
import { describe, expect, it } from "vitest";

import {
  XML_SITEMAP_PATHS,
  ROBOTS_DISALLOW_PATHS,
  RSS_FEED_ENTRIES,
  DOCS_HREF,
  HELP_CENTER_HREF,
  SYSTEM_STATUS_HREF,
} from "../../scripts/webPublicContent.mjs";
import {
  AGENT_SKILL_NAME,
  assertPublicXmlSitemapAllowlist,
  buildAgentSkillMarkdown,
  buildAgentSkillsIndex,
  buildApiCatalog,
  buildAuthMarkdown,
  buildLlmsTxt,
  buildPageMarkdown,
  buildRobotsTxt,
  buildRssXml,
  buildSitemapMarkdown,
  buildSitemapXml,
  buildSkillsMarkdown,
  CONTENT_SIGNAL,
  GENERATED_WEB_METADATA_FILES,
  pageMarkdownFileName,
} from "../../scripts/webMetadataContent.mjs";

/**
 * `sitemap.xml`, `robots.txt`, `sitemap.md`, `llms.txt`, `skills.md`, and
 * `rss.xml` are BUILD OUTPUTS whose content depends on
 * EXPO_PUBLIC_FRONTEND_URL, so they are generated (and gitignored), not
 * committed. These cases assert the GENERATOR for an explicit site URL.
 *
 * Locale path prefixes (`/en`, `/th`) are NOT used — Expo keeps locale in-app.
 */
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const routesSource = fs.readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../navigation/routes.ts",
  ),
  "utf8",
);
const gitignore = fs.readFileSync(path.join(repoRoot, ".gitignore"), "utf8");
const generateSource = fs.readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../scripts/generate-web-metadata.mjs",
  ),
  "utf8",
);

const PUBLIC_XML_PATHS = [
  "/",
  "/brand",
  "/category",
  "/shops",
  "/discover",
  "/quest",
  "/golink",
  "/legal",
  "/privacy-notice",
  "/terms-of-service",
] as const;

const RETIRED_OR_UNSUPPORTED = [
  "learn.gogocash.co",
  "/link-mycashback",
  "MyCashback signup",
  "continued_without_cashback",
  "guaranteed earnings",
  "Up to ",
];

function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
}

function rfc822(iso: string): string {
  return new Date(iso).toUTCString();
}

function parseRssItems(xml: string): Array<{
  title: string;
  link: string;
  description: string;
  guid: string;
  pubDate: string;
  category: string;
}> {
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(
    (match) => match[1],
  );
  return items.map((item) => {
    const field = (tag: string) => {
      const hit = item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
      if (!hit) {
        throw new Error(`RSS item missing <${tag}>`);
      }
      return hit[1];
    };
    const guid = item.match(/<guid[^>]*>([\s\S]*?)<\/guid>/);
    if (!guid) {
      throw new Error("RSS item missing <guid>");
    }
    return {
      title: field("title"),
      link: field("link"),
      description: field("description"),
      guid: guid[1],
      pubDate: field("pubDate"),
      category: field("category"),
    };
  });
}

describe("XML sitemap allowlist", () => {
  it("pins the public crawl set and rejects locale prefixes", () => {
    expect([...XML_SITEMAP_PATHS]).toEqual([...PUBLIC_XML_PATHS]);
    const sitemap = buildSitemapXml("https://app-staging.gogocash.co");
    const locs = sitemapLocs(sitemap);
    expect(sitemap).toContain(
      'urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"',
    );
    expect(locs).toEqual([
      "https://app-staging.gogocash.co/",
      "https://app-staging.gogocash.co/brand",
      "https://app-staging.gogocash.co/category",
      "https://app-staging.gogocash.co/shops",
      "https://app-staging.gogocash.co/discover",
      "https://app-staging.gogocash.co/quest",
      "https://app-staging.gogocash.co/golink",
      "https://app-staging.gogocash.co/legal",
      "https://app-staging.gogocash.co/privacy-notice",
      "https://app-staging.gogocash.co/terms-of-service",
    ]);
    expect(locs.some((loc) => loc.includes("/en/") || /\/en$/.test(loc))).toBe(
      false,
    );
    expect(locs.some((loc) => loc.includes("/th/") || /\/th$/.test(loc))).toBe(
      false,
    );
  });

  it("never emits a dynamic route segment — a crawler cannot resolve `[id]`", () => {
    const sitemap = buildSitemapXml("https://gogocash.co");
    expect(sitemap).not.toContain("[");
    expect(sitemap).not.toContain("]");
  });

  it("omits auth, member, preference, and retired linking routes", () => {
    const sitemap = buildSitemapXml("https://gogocash.co");
    expect(sitemap).not.toContain("/login");
    expect(sitemap).not.toContain("/register");
    expect(sitemap).not.toContain("/account-setup");
    expect(sitemap).not.toContain("/wallet");
    expect(sitemap).not.toContain("/profile");
    expect(sitemap).not.toContain("/privacy-center");
    expect(sitemap).not.toContain("/missing-orders");
    expect(sitemap).not.toContain("/gototrack");
    expect(sitemap).not.toContain("/link-mycashback");
  });

  it("XML-escapes the site URL so a stray & cannot corrupt the document", () => {
    const sitemap = buildSitemapXml("https://host.test/?a=1&b=2");
    expect(sitemap).toContain("&amp;");
    expect(sitemap).not.toMatch(/&(?!amp;|quot;|lt;|gt;)/);
  });

  it("tracks whichever site URL it is given, with no trailing slash doubling", () => {
    const sitemap = buildSitemapXml("https://gogocash.co/");
    expect(sitemap).toContain("https://gogocash.co/");
    expect(sitemap).not.toContain("gogocash.co//");
  });

  it("accepts the live routes.ts metadata for every allowlist path", () => {
    expect(() => assertPublicXmlSitemapAllowlist(routesSource)).not.toThrow();
  });

  it("fails when an approved public sitemap entry becomes protected", () => {
    const drifted = routesSource.replace(
      /id:\s*"shops"[\s\S]*?requiresAuth:\s*false/,
      (block) => block.replace("requiresAuth: false", "requiresAuth: true"),
    );
    expect(drifted).not.toBe(routesSource);
    expect(() => assertPublicXmlSitemapAllowlist(drifted)).toThrow(
      /\/shops.*protected/i,
    );
  });

  it("fails when an allowlist path is missing from route metadata", () => {
    expect(() =>
      assertPublicXmlSitemapAllowlist(routesSource, ["/", "/not-a-public-page"]),
    ).toThrow(/\/not-a-public-page/);
  });
});

describe("generated agent resources", () => {
  it("production robots.txt allows Googlebot, hides member shells, and lists both sitemaps", () => {
    const robots = buildRobotsTxt("https://gogocash.co");
    expect(robots).toContain("User-agent: Googlebot\nAllow: /");
    expect(robots).toContain("User-agent: *\nAllow: /");
    expect(robots).toContain("Sitemap: https://gogocash.co/sitemap.xml");
    expect(robots).toContain("Sitemap: https://docs.gogocash.co/sitemap.xml");
    expect(robots).toContain("Disallow: /wallet");
    expect(robots).toContain("Disallow: /login");
    expect(robots).toContain("Disallow: /go/");
    expect(robots).not.toMatch(/^Disallow: \/go$/m);
    expect(robots).not.toContain("Disallow: /golink");
    expect(robots).not.toContain("Disallow: /shops");
    expect(robots).not.toContain("Disallow: /quest\n");
    for (const webPath of ROBOTS_DISALLOW_PATHS) {
      expect(robots).toContain(`Disallow: ${webPath}`);
    }
    for (const webPath of XML_SITEMAP_PATHS) {
      const blocked = ROBOTS_DISALLOW_PATHS.some(
        (rule) =>
          webPath === rule || (rule !== "/" && webPath.startsWith(rule)),
      );
      expect({ webPath, blocked }).toEqual({ webPath, blocked: false });
    }
  });

  // contentsignals.org: search and AI answers may use the site (llms.txt and
  // skills.md exist for exactly that), but no model training. A trained model
  // would freeze cashback rates, which TERMS_DISCLOSURE says never to do.
  it("production robots.txt declares content signals in both groups", () => {
    expect(CONTENT_SIGNAL).toBe("search=yes, ai-input=yes, ai-train=no");
    const robots = buildRobotsTxt("https://gogocash.co");
    expect(robots).toContain(
      "User-agent: Googlebot\nAllow: /\nContent-Signal: search=yes, ai-input=yes, ai-train=no\n",
    );
    expect(robots).toContain(
      "User-agent: *\nAllow: /\nContent-Signal: search=yes, ai-input=yes, ai-train=no\n",
    );
    expect(robots.match(/^Content-Signal: /gm)).toHaveLength(2);
    expect(robots).toContain("https://contentsignals.org/");
  });

  it("non-production robots.txt blocks Googlebot and does not advertise a sitemap", () => {
    for (const siteUrl of [
      "https://preview.gogocash.co",
      "https://app-staging.gogocash.co",
      "http://localhost:8081",
    ]) {
      const robots = buildRobotsTxt(siteUrl);
      expect(robots).toContain("User-agent: Googlebot\nDisallow: /");
      expect(robots).toContain("Disallow: /*");
      expect(robots).not.toContain("Sitemap:");
      expect(robots).not.toContain("Allow: /");
    }
  });

  it("every authenticated customer route is covered by a robots Disallow prefix", () => {
    const authPaths = [
      ...routesSource.matchAll(
        /id:\s*"([^"]+)"\s*,\s*webPath:\s*"([^"]+)"[\s\S]*?requiresAuth:\s*(true|false)/g,
      ),
    ]
      .filter((match) => match[3] === "true")
      .map((match) => match[2].replace(/\[[^\]]+\]/g, "x"));
    expect(authPaths.length).toBeGreaterThan(0);
    for (const webPath of authPaths) {
      const blocked = ROBOTS_DISALLOW_PATHS.some(
        (rule) => webPath === rule || webPath.startsWith(rule),
      );
      expect({ webPath, blocked }).toEqual({ webPath, blocked: true });
    }
  });

  it("writes every generated metadata file from one export-time list", () => {
    expect(GENERATED_WEB_METADATA_FILES.map((file) => file.name)).toEqual([
      "sitemap.xml",
      "robots.txt",
      "sitemap.md",
      "llms.txt",
      "skills.md",
      "rss.xml",
      "auth.md",
      ".well-known/api-catalog",
      `.well-known/agent-skills/${AGENT_SKILL_NAME}/SKILL.md`,
      ".well-known/agent-skills/index.json",
      ...XML_SITEMAP_PATHS.map(pageMarkdownFileName),
    ]);
    expect(generateSource).toContain("GENERATED_WEB_METADATA_FILES");
    expect(generateSource).toContain("file.build(siteUrl, { apiUrl })");
    // Nested outputs (.well-known/…, _md/…) need their directory first.
    expect(generateSource).toContain("path.dirname(target)");
    const ignored = gitignore
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("apps/app/public/"));
    for (const file of GENERATED_WEB_METADATA_FILES) {
      const target = `apps/app/public/${file.name}`;
      const covered = ignored.some(
        (entry) =>
          entry === target || (entry.endsWith("/") && target.startsWith(entry)),
      );
      expect({ target, covered }).toEqual({ target, covered: true });
    }
    // The committed deep-link files live in the same directory and must stay
    // tracked, so .well-known/ itself is never ignored wholesale.
    expect(ignored).not.toContain("apps/app/public/.well-known/");
  });

  it("reuses the current footer docs and support destinations", () => {
    expect(DOCS_HREF).toBe(LEARN_CENTER_PUBLIC_HREF);
    const destinations = fs.readFileSync(
      path.join(repoRoot, "packages/brand-shell/src/destinations.ts"),
      "utf8",
    );
    expect(destinations).toContain(`"line-official": "${HELP_CENTER_HREF}"`);
    expect(destinations).toContain(`"system-status": "${SYSTEM_STATUS_HREF}"`);
  });

  it("preview and local origins stay on their own host; docs and support stay absolute", () => {
    const preview = buildLlmsTxt("https://preview.gogocash.co");
    const local = buildLlmsTxt("http://localhost:8081");
    expect(preview).toContain("https://preview.gogocash.co/shops");
    expect(preview).not.toContain("https://gogocash.co/");
    expect(local).toContain("http://localhost:8081/shops");
    expect(preview).toContain(LEARN_CENTER_PUBLIC_HREF);
    expect(preview).toContain("https://lin.ee/7om5sAr");
    expect(preview).toContain("https://status.gogocash.co/");
    expect(preview).toContain("https://preview.gogocash.co/sitemap.md");
    expect(preview).toContain("https://preview.gogocash.co/skills.md");
    expect(preview).toContain("https://preview.gogocash.co/rss.xml");
  });

  it("describes the sign-in then tracking-link journey and labels member recovery links", () => {
    const origin = "https://gogocash.co";
    const markdown = buildSitemapMarkdown(origin);
    const llms = buildLlmsTxt(origin);
    const skills = buildSkillsMarkdown(origin);
    for (const body of [markdown, llms, skills]) {
      expect(body).toMatch(/choose a shop/i);
      expect(body).toMatch(/sign in/i);
      expect(body).toMatch(/tracking link/i);
      expect(body).toContain(`${origin}/golink`);
      expect(body).toMatch(/additional/i);
      expect(body).toMatch(/recovery/i);
      expect(body).toContain(LEARN_CENTER_PUBLIC_HREF);
      for (const banned of RETIRED_OR_UNSUPPORTED) {
        expect(body).not.toContain(banned);
      }
    }
    expect(markdown).toMatch(/\/wallet[^\n]*sign in required/i);
    expect(markdown).toMatch(/\/missing-orders[^\n]*sign in required/i);
    expect(markdown).toMatch(/\/gototrack[^\n]*sign in required/i);
    expect(markdown).toContain(`${origin}/login`);
    expect(llms).toMatch(/^# GoGoCash/m);
    expect(llms).toContain("> ");
    expect(llms).toContain("current cashback terms");
  });

  it("documents page tools only, with catalog shop ids distinct from GoGoTrack merchants", () => {
    const skills = buildSkillsMarkdown("https://gogocash.co");
    expect(skills).toMatch(/current (customer web )?page/i);
    expect(skills).toContain("search_offers");
    expect(skills).toContain("filter_catalog");
    expect(skills).toContain("show_offer");
    expect(skills).toContain("match_shop");
    expect(skills).toContain("stage_activate");
    expect(skills).toContain("open_tracked_checkout");
    expect(skills).toMatch(/does not mint/i);
    expect(skills).toContain("shopId");
    expect(skills).toContain("merchantId");
    expect(skills).toMatch(/not GoGoTrack/i);
    expect(skills).toContain("EXPO_PUBLIC_ENABLE_WEBMCP");
    expect(skills).not.toMatch(/production agent tools are enabled/i);
    expect(skills).not.toContain("/agent/v1/gototrack");
  });
});

describe("agent discovery documents", () => {
  const site = "https://gogocash.co";
  const api = "https://api.gogocash.co";

  // RFC 9727. Production keeps the OpenAPI document off on purpose
  // (shouldExposeApiDocs: it maps the whole API), so the catalog lists the
  // human docs and the health check and has no service-desc.
  it("API catalog > lists the API with its docs and health check, never the OpenAPI map", () => {
    const catalog = JSON.parse(buildApiCatalog(site, { apiUrl: api }));
    expect(catalog).toEqual({
      linkset: [
        {
          anchor: "https://api.gogocash.co/",
          "service-doc": [{ href: DOCS_HREF, type: "text/html" }],
          status: [
            { href: "https://api.gogocash.co/health", type: "application/json" },
          ],
        },
      ],
    });
    expect(buildApiCatalog(site, { apiUrl: api })).not.toContain("service-desc");
  });

  it("API catalog > follows the build's API host and tolerates a trailing slash", () => {
    const catalog = JSON.parse(
      buildApiCatalog("https://preview.gogocash.co", {
        apiUrl: "https://api-preview.gogocash.co/",
      }),
    );
    expect(catalog.linkset[0].anchor).toBe("https://api-preview.gogocash.co/");
    expect(catalog.linkset[0].status[0].href).toBe(
      "https://api-preview.gogocash.co/health",
    );
  });

  // Agent Skills Discovery RFC v0.2.0: the digest is over the exact bytes the
  // index points at, so a stale digest is the failure that matters.
  it("agent skills index > points at the published SKILL.md with its sha256 digest", () => {
    const index = JSON.parse(buildAgentSkillsIndex(site));
    const skill = buildAgentSkillMarkdown(site);
    expect(index.$schema).toBe(
      "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    );
    expect(index.skills).toHaveLength(1);
    const [entry] = index.skills;
    expect(entry.name).toBe(AGENT_SKILL_NAME);
    expect(entry.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(entry.type).toBe("skill-md");
    expect(entry.description.length).toBeGreaterThan(20);
    expect(entry.url).toBe(
      `https://gogocash.co/.well-known/agent-skills/${AGENT_SKILL_NAME}/SKILL.md`,
    );
    expect(entry.digest).toBe(
      `sha256:${createHash("sha256").update(skill, "utf8").digest("hex")}`,
    );
  });

  it("agent skill > SKILL.md carries name and description frontmatter over the public skills guidance", () => {
    const skill = buildAgentSkillMarkdown(site);
    const index = JSON.parse(buildAgentSkillsIndex(site));
    expect(skill.startsWith(`---\nname: ${AGENT_SKILL_NAME}\ndescription: `)).toBe(
      true,
    );
    expect(skill).toContain(`description: ${index.skills[0].description}\n---\n`);
    expect(skill).toContain(buildSkillsMarkdown(site));
  });

  // Auth.md without OAuth metadata: the document must stand alone and be
  // truthful. GoGoCash has no agent registration and issues no agent
  // credentials, so it says exactly that and links no registration endpoint.
  it("auth.md > is a self-contained statement that agents get no credentials and members sign in themselves", () => {
    const auth = buildAuthMarkdown(site);
    expect(auth.startsWith("# GoGoCash auth.md\n")).toBe(true);
    expect(auth).toContain("## Audience");
    expect(auth).toContain("## Registration");
    expect(auth).toContain("no agent registration");
    expect(auth).toContain("## Supported methods");
    expect(auth).toContain("## Credential use");
    // Public discovery needs no credentials.
    expect(auth).toContain("[llms.txt](https://gogocash.co/llms.txt)");
    expect(auth).toContain(
      "[API catalog](https://gogocash.co/.well-known/api-catalog)",
    );
    expect(auth).toContain("[Shops](https://gogocash.co/shops)");
    // Members authenticate themselves; agents never handle their secrets.
    expect(auth).toContain("signs in themselves");
    expect(auth).toMatch(/never ask a member for their password, one-time codes/i);
    expect(auth).toContain("[skills.md](https://gogocash.co/skills.md)");
    expect(auth).toContain("mailto:info@gogocash.co");
    // Nothing that would invite an agent to POST a registration request.
    expect(auth).not.toMatch(/register_uri|\/agent\/auth|client_id|oauth/i);
    for (const retired of RETIRED_OR_UNSUPPORTED) {
      expect({ retired, found: auth.includes(retired) }).toEqual({
        retired,
        found: false,
      });
    }
  });

  it("page markdown > every crawlable page has a markdown twin named after its path", () => {
    expect(XML_SITEMAP_PATHS.map(pageMarkdownFileName)).toEqual([
      "_md/index.md",
      "_md/brand.md",
      "_md/category.md",
      "_md/shops.md",
      "_md/discover.md",
      "_md/quest.md",
      "_md/golink.md",
      "_md/legal.md",
      "_md/privacy-notice.md",
      "_md/terms-of-service.md",
    ]);
  });

  it("page markdown > states the page's own title, description and canonical URL", () => {
    const shops = buildPageMarkdown(site, "/shops");
    expect(shops.startsWith("# Cashback Shops — Shopee, Lazada, Agoda | GoGoCash\n")).toBe(
      true,
    );
    expect(shops).toContain("Browse every shop paying cashback through GoGoCash.");
    expect(shops).toContain("https://gogocash.co/shops");
    expect(shops).toContain("[llms.txt](https://gogocash.co/llms.txt)");
    const home = buildPageMarkdown(site, "/");
    expect(home.startsWith("# GoGoCash — Earn Cashback on Every Spend\n")).toBe(true);
    expect(home).toContain("https://gogocash.co/");
    for (const webPath of XML_SITEMAP_PATHS) {
      const markdown = buildPageMarkdown(site, webPath);
      for (const retired of RETIRED_OR_UNSUPPORTED) {
        expect({ webPath, retired, found: markdown.includes(retired) }).toEqual({
          webPath,
          retired,
          found: false,
        });
      }
    }
  });
});

describe("RSS feed", () => {
  it("emits well-formed RSS 2.0 with stable ids, dates, and newest-first order", () => {
    const xml = buildRssXml("https://preview.gogocash.co");
    expect(xml.startsWith("<?xml version=\"1.0\" encoding=\"UTF-8\"?>")).toBe(
      true,
    );
    expect(xml).toContain('<rss version="2.0">');
    expect(xml).not.toMatch(/&(?!amp;|quot;|lt;|gt;|apos;)/);
    expect(xml).not.toContain("Date.now");
    const items = parseRssItems(xml);
    expect(items.length).toBeGreaterThanOrEqual(1);
    const guids = items.map((item) => item.guid);
    expect(new Set(guids).size).toBe(guids.length);
    const dates = items.map((item) => Date.parse(item.pubDate));
    expect(dates.every((value) => Number.isFinite(value))).toBe(true);
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
    expect(xml).toContain(`<lastBuildDate>${items[0].pubDate}</lastBuildDate>`);
    expect(items.some((item) => item.category === "Documentation")).toBe(true);
    expect(
      RSS_FEED_ENTRIES.every(
        (entry) => entry.category === "Documentation" || entry.category === "Product",
      ),
    ).toBe(true);
    const docsEntry = RSS_FEED_ENTRIES.find(
      (entry) => entry.id === "urn:gogocash:docs:agent-resources-2026-09-05",
    );
    expect(docsEntry).toMatchObject({
      category: "Documentation",
      destinationPath: "/llms.txt",
      publishedAt: "2026-09-05T00:00:00.000Z",
    });
    const docsItem = items.find((item) => item.guid === docsEntry?.id);
    expect(docsItem?.link).toBe("https://preview.gogocash.co/llms.txt");
    expect(docsItem?.pubDate).toBe(rfc822("2026-09-05T00:00:00.000Z"));
    expect(docsItem?.title).toContain("agent resources");
  });

  it("rejects an absolute RSS destination so it cannot be concatenated onto the site origin", () => {
    expect(() =>
      buildRssXml("https://gogocash.co", [
        {
          id: "urn:gogocash:test:absolute",
          category: "Documentation",
          title: "Docs",
          summary: "External.",
          destinationPath: "https://docs.gogocash.co/",
          publishedAt: "2026-09-01T00:00:00.000Z",
        },
      ]),
    ).toThrow(/root-relative/);
  });

  it("escapes editorial title and summary so RSS stays well-formed", () => {
    const xml = buildRssXml("https://gogocash.co", [
      {
        id: "urn:gogocash:test:escape",
        category: "Documentation",
        title: "Rates & caps <live>",
        summary: "Quote the shop page, not 5% & \"up to\".",
        destinationPath: "/shops",
        publishedAt: "2026-09-01T00:00:00.000Z",
      },
    ]);
    expect(xml).toContain("Rates &amp; caps &lt;live&gt;");
    expect(xml).toContain("&quot;up to&quot;");
    expect(xml).not.toMatch(/&(?!amp;|quot;|lt;|gt;|apos;)/);
    expect(parseRssItems(xml)).toHaveLength(1);
  });
});
