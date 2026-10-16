import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/**
 * PostHog heatmaps (web):
 * - `capture_heatmaps: true` — geometric click / move / rage / dead-click maps
 * - `capture_pageleave: true` — scrollmaps
 * - click-scoped autocapture — named clickmaps (element overlays)
 *
 * Native stays off. Consent still gates init (product_analytics).
 */
describe("posthog heatmaps > web capture wiring", () => {
  it("createPostHogClient.web.ts > enables heatmaps + pageleave + click autocapture", () => {
    const webClient = readMobileFile("src/analytics/createPostHogClient.web.ts");

    expect(webClient).toMatch(/capture_heatmaps:\s*true/);
    expect(webClient).toMatch(/capture_pageleave:\s*true/);
    expect(webClient).toMatch(/dom_event_allowlist:\s*\[\s*["']click["']\s*\]/);
    expect(webClient).toMatch(/capture_copied_text:\s*false/);
    // Typed page_view stays on the bus — do not flip vendor pageviews on.
    expect(webClient).toMatch(/capture_pageview:\s*false/);
    // Web Analytics reads $pageview: the web adapter renames the typed
    // page_view instead, so web keeps exactly one pageview event.
    expect(webClient).toMatch(
      /createPostHogAdapter\(asSurface\(\),\s*\{\s*eventNames:\s*WEB_POSTHOG_EVENT_NAMES/,
    );
  });

  it("createPostHogClient.native.ts > keeps typed page_view (no $pageview rename)", () => {
    const nativeClient = readMobileFile(
      "src/analytics/createPostHogClient.native.ts",
    );

    expect(nativeClient).not.toMatch(/WEB_POSTHOG_EVENT_NAMES/);
  });

  it("createPostHogClient.native.ts > never enables heatmaps or pageleave", () => {
    const nativeClient = readMobileFile(
      "src/analytics/createPostHogClient.native.ts",
    );

    expect(nativeClient).not.toMatch(/capture_heatmaps/);
    expect(nativeClient).not.toMatch(/enable_heatmaps/);
    expect(nativeClient).not.toMatch(/capture_pageleave/);
  });

  it("PostHogRoot.native.tsx > keeps autocapture off", () => {
    const root = readMobileFile("src/analytics/PostHogRoot.native.tsx");
    expect(root).toContain("autocapture={false}");
  });

  it("nginx.conf.template > allows us.posthog.com as frame-ancestor for in-app heatmaps", () => {
    const nginx = readMobileFile("nginx.conf.template");
    const enforcedCspLines = nginx
      .split("\n")
      .filter((line) => line.includes('Content-Security-Policy "'));
    expect(
      enforcedCspLines.some(
        (line) =>
          /frame-ancestors/.test(line) &&
          /https:\/\/us\.posthog\.com/.test(line),
      ),
    ).toBe(true);
  });
});
