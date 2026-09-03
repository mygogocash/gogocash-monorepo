import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { webDesktopFooter } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const badgePath = path.join(mobileRoot, "public/producthunt-featured.svg");
const nginxTemplate = path.join(mobileRoot, "nginx.conf.template");
const footerSource = path.join(
  mobileRoot,
  "src/components/CustomerDesktopFooter.tsx",
);

describe("Product Hunt badge", () => {
  it("is self-hosted in public/, so it is served same-origin", () => {
    // The CSP img-src below is an allowlist that does not include
    // api.producthunt.com. Serving the badge from our own origin is what makes
    // it render at all; it also means Product Hunt gets no visitor IP or
    // referrer, which the PDPA consent copy commits us to.
    expect(fs.existsSync(badgePath)).toBe(true);
    expect(fs.statSync(badgePath).size).toBeGreaterThan(0);
  });

  it("carries no script, event handler, or external reference", () => {
    // It is a third-party asset committed into our origin, so it inherits our
    // trust. An inline script or a remote xlink:href would run/fetch with
    // same-origin privileges.
    const svg = fs.readFileSync(badgePath, "utf8");

    expect(svg).not.toMatch(/<script/i);
    expect(svg).not.toMatch(/\son[a-z]+\s*=/i);
    expect(svg).not.toMatch(/javascript:/i);
    expect(svg).not.toMatch(/<foreignObject/i);

    const externalUrls = (svg.match(/https?:\/\/[^"' )]+/g) ?? []).filter(
      (url) => !url.startsWith("http://www.w3.org/"),
    );
    expect(externalUrls).toEqual([]);
  });

  it("is referenced by absolute same-origin path, never by the embed URL", () => {
    const source = fs.readFileSync(footerSource, "utf8");

    expect(source).toContain('"/producthunt-featured.svg"');
    // Dropping the vendor's <img src="https://api.producthunt.com/..."> back in
    // would be silently blocked by CSP and would reintroduce the third-party
    // request. The URL may appear in comments explaining why not, so this
    // asserts on the code shape rather than mere absence of the string.
    expect(source).not.toMatch(/source=\{\{\s*uri:\s*["']https:\/\/api\.producthunt/);
  });

  it("opens in a new tab without handing Product Hunt a window.opener handle", () => {
    /*
     * Asserted here rather than in the render test: expo-router's Link does not
     * forward target/rel to the DOM under the test harness — the pre-existing
     * footer social links probe the same way — so source is the only place this
     * is provable. Without `noopener` the opened tab can reach back through
     * `window.opener`.
     */
    const source = fs.readFileSync(footerSource, "utf8");
    const badgeBlock = /function FooterProductHuntBadge\(\)[\s\S]*?\n\}/.exec(source)?.[0] ?? "";

    expect(badgeBlock).toContain('target="_blank"');
    expect(badgeBlock).toContain('rel="noopener noreferrer"');
  });

  it("CSP img-src still does not allow api.producthunt.com", () => {
    // If someone allowlists it later, that is a deliberate privacy decision and
    // this test should be updated in the same change — not discovered after.
    const nginx = fs.readFileSync(nginxTemplate, "utf8");
    const imgSrc = /img-src[^;]*/.exec(nginx)?.[0] ?? "";

    expect(imgSrc).toContain("'self'");
    expect(imgSrc).not.toContain("producthunt");
  });

  it("links to the Product Hunt listing that actually resolves", () => {
    /*
     * `talent-wizard` looks wrong and is correct. The listing was repurposed
     * from an earlier product; Product Hunt's own nav, gallery alt text and
     * forum links still carry that slug, while the page content, branding and
     * website are GoGoCash. Verified 2026-09-03: this URL returns 200 and
     * /products/gogocash returns 404.
     *
     * If Product Hunt ever corrects the slug, the badge 404s silently — a dead
     * outbound marketing link nobody would notice. This is the tripwire.
     */
    expect(webDesktopFooter.productHunt.href).toContain(
      "producthunt.com/products/talent-wizard",
    );
    expect(webDesktopFooter.productHunt.href).toContain(
      "utm_campaign=badge-gogocash",
    );
    expect(webDesktopFooter.productHunt.href.startsWith("https://")).toBe(true);
  });

  it("renders only on web", () => {
    // Off-platform marketing inside a store binary earns nothing and App Review
    // has an open thread on this app.
    const source = fs.readFileSync(footerSource, "utf8");
    expect(source).toMatch(/Platform\.OS !== "web"[\s\S]{0,60}return null/);
  });

  it("has an accessible label translated into Thai and Vietnamese", () => {
    const label = webDesktopFooter.productHunt.label;

    for (const locale of ["th", "vi"] as const) {
      const translated = translateCopy(label, locale);
      expect(translated).not.toBe(label);
      expect(translated).toContain("Product Hunt");
    }
  });
});
