import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * ads.txt must stay reachable and correct or AdSense holds the site in
 * "You need to fix some things" (#adsense-sites).
 *
 * `apps/app/public/` is the live document root of https://gogocash.co.
 * A missing path falls through to the SPA shell as `text/html` — which is
 * exactly how the first AdSense verification failed. `nginx.conf.template`
 * pins `location = /ads.txt` to `try_files $uri =404` so a deletion fails
 * loud instead of serving index.html as 200.
 */
const ADS = readFileSync(
  join(__dirname, "..", "..", "public", "ads.txt"),
  "utf8",
);

/** Publisher ID mirrors the AdMob account (same Google payments profile). */
const PUBLISHER_ID = "pub-5764948750549562";
/** Google's certification authority id, fixed for google.com as an ad system. */
const GOOGLE_CERTIFICATION_AUTHORITY_ID = "f08c47fec0942fa0";

function dataLines(source: string): string[] {
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

describe("ads.txt", () => {
  it("authorizes the AdSense publisher account", () => {
    expect(dataLines(ADS)).toContain(
      `google.com, ${PUBLISHER_ID}, DIRECT, ${GOOGLE_CERTIFICATION_AUTHORITY_ID}`,
    );
  });

  /**
   * A stray authorization here lets another network sell this site's inventory,
   * so every data line is accounted for rather than merely containing ours.
   */
  it("authorizes nothing beyond that one line", () => {
    expect(dataLines(ADS)).toHaveLength(1);
  });

  /** The IAB parser is comma-delimited and rejects a leading BOM. */
  it("is parseable: no BOM, LF endings, four fields", () => {
    expect(ADS.startsWith("﻿")).toBe(false);
    expect(ADS).not.toContain("\r");
    for (const line of dataLines(ADS)) {
      expect(line.split(",").map((field) => field.trim())).toHaveLength(4);
    }
  });

  /** Relationship must be DIRECT: GoGoCash owns the AdSense account itself. */
  it("declares a DIRECT relationship", () => {
    for (const line of dataLines(ADS)) {
      expect(line.split(",")[2]?.trim()).toBe("DIRECT");
    }
  });
});

describe("ads.txt delivery (source-pinned)", () => {
  it("nginx serves /ads.txt as text/plain and never falls through to the SPA shell", () => {
    const conf = readFileSync(
      join(__dirname, "..", "..", "nginx.conf.template"),
      "utf8",
    );
    const start = conf.indexOf("location = /ads.txt");
    expect(start).toBeGreaterThan(-1);
    const block = conf.slice(start, conf.indexOf("location = /app-ads.txt"));
    expect(block).toContain("default_type text/plain");
    expect(block).toContain("try_files $uri =404");
  });

  it("nginx keeps the /app-ads.txt hard-404 guard alongside /ads.txt", () => {
    const conf = readFileSync(
      join(__dirname, "..", "..", "nginx.conf.template"),
      "utf8",
    );
    const start = conf.indexOf("location = /app-ads.txt");
    expect(start).toBeGreaterThan(-1);
    const block = conf.slice(start, conf.indexOf("location = /favicon.ico"));
    expect(block).toContain("default_type text/plain");
    expect(block).toContain("try_files $uri =404");
  });

  it("index.html carries the AdSense verification tag for the same publisher", () => {
    const html = readFileSync(
      join(__dirname, "..", "..", "public", "index.html"),
      "utf8",
    );
    // The Auto ads script itself loads after launch (src/ads/adsenseLoader.ts).
    expect(html).toContain(
      '<meta name="google-adsense-account" content="ca-pub-5764948750549562" />',
    );
  });

  it("nginx CSP allowlists the AdSense script origin", () => {
    const conf = readFileSync(
      join(__dirname, "..", "..", "nginx.conf.template"),
      "utf8",
    );
    expect(conf).toContain("https://pagead2.googlesyndication.com");
    expect(conf).toContain("https://partner.googleadservices.com");
  });
});
