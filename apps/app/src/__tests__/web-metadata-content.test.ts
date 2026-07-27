import { describe, expect, it } from "vitest";

import { expoConversionRouteOwnership } from "@mobile/navigation/expoConversionMatrix";
// Plain .mjs build script (runs under bare `node` before `expo export`, so it
// cannot be TypeScript). Imported directly so these cases assert the SAME code
// the build runs — a re-implementation here would prove nothing about the
// shipped sitemap.
import {
  buildRobotsTxt,
  buildSitemapXml,
} from "../../scripts/webMetadataContent.mjs";

/**
 * `sitemap.xml` and `robots.txt` are BUILD OUTPUTS whose content depends on
 * EXPO_PUBLIC_FRONTEND_URL, so they are generated (and gitignored), not
 * committed. These cases therefore assert the GENERATOR for an explicit site
 * URL instead of reading whatever happens to be on disk.
 *
 * Locale path prefixes (`/en`, `/th`) are NOT used — Expo keeps locale in-app.
 */
const concreteCustomerRoutes = expoConversionRouteOwnership
  .filter((route) => route.owner === "expo_customer")
  .filter((route) => !route.webPath.includes("["));

describe("web metadata content generation", () => {
  it("given a site URL > emits one <loc> per concrete customer route (no locale prefix)", () => {
    const sitemap = buildSitemapXml("https://app-staging.gogocash.co");
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    const expected = concreteCustomerRoutes.map((route) =>
      route.webPath === "/"
        ? "https://app-staging.gogocash.co/"
        : `https://app-staging.gogocash.co${route.webPath}`,
    );

    expect(sitemap).toContain(
      'urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"',
    );
    expect(locs).toEqual(expected);
    expect(locs).toContain("https://app-staging.gogocash.co/");
    expect(locs).toContain("https://app-staging.gogocash.co/privacy-notice");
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

  it("XML-escapes the site URL so a stray & cannot corrupt the document", () => {
    // Absent escaping this yields a bare `&`, which makes the sitemap invalid
    // XML and silently unparseable by crawlers rather than visibly broken.
    const sitemap = buildSitemapXml("https://host.test/?a=1&b=2");
    expect(sitemap).toContain("&amp;");
    expect(sitemap).not.toMatch(/&(?!amp;|quot;|lt;|gt;)/);
  });

  it("tracks whichever site URL it is given, with no trailing slash doubling", () => {
    const sitemap = buildSitemapXml("https://gogocash.co/");
    expect(sitemap).toContain("https://gogocash.co/");
    expect(sitemap).not.toContain("gogocash.co//");
  });

  it("robots.txt allows all crawlers and points at the matching sitemap host", () => {
    expect(buildRobotsTxt("https://gogocash.co")).toBe(
      "User-agent: *\nAllow: /\n\nSitemap: https://gogocash.co/sitemap.xml\n",
    );
  });
});
