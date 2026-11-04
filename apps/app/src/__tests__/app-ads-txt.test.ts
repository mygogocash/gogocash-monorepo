import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * app-ads.txt must stay reachable and correct or AdMob holds the app in
 * "Limited ad serving" (#2319).
 *
 * `apps/app/public/` is the live document root of https://gogocash.co, which
 * is the developer website on the Play listing AdMob crawls. Verified against
 * production: `public/app-ads.txt` must serve as `text/plain`. A missing
 * path that falls through to the SPA shell as `text/html` is exactly how
 * AdMob's first verification attempt failed. Agent resources use the same
 * exact-match 404 pattern so `/llms.txt` cannot become HTML either.
 */
const APP_ADS = readFileSync(
  join(__dirname, "..", "..", "public", "app-ads.txt"),
  "utf8",
);

/** The AdMob publisher that owns app `ca-app-pub-5764948750549562~7310824395`. */
const PUBLISHER_ID = "pub-5764948750549562";
/** Google's certification authority id, fixed for google.com as an ad system. */
const GOOGLE_CERTIFICATION_AUTHORITY_ID = "f08c47fec0942fa0";
/**
 * The Meta business that owns the Audience Network property for GoGoCash.
 * Monetization Manager asks for this exact line before it reviews the app.
 */
const META_BUSINESS_ID = "2396281177134952";
/** Meta's certification authority id for facebook.com as an ad system. */
const META_CERTIFICATION_AUTHORITY_ID = "c3e20eee3f780d68";

const GOOGLE_LINE = `google.com, ${PUBLISHER_ID}, DIRECT, ${GOOGLE_CERTIFICATION_AUTHORITY_ID}`;
const META_LINE = `facebook.com, ${META_BUSINESS_ID}, DIRECT, ${META_CERTIFICATION_AUTHORITY_ID}`;

function dataLines(source: string): string[] {
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

describe("app-ads.txt", () => {
  it("authorizes the AdMob publisher that owns the Android app", () => {
    expect(dataLines(APP_ADS)).toContain(GOOGLE_LINE);
  });

  it("authorizes the Meta business that owns the Audience Network property", () => {
    expect(dataLines(APP_ADS)).toContain(META_LINE);
  });

  /**
   * A stray authorization here lets another network sell this app's inventory,
   * so every data line is accounted for rather than merely containing ours.
   */
  it("authorizes nothing beyond those lines", () => {
    expect(dataLines(APP_ADS)).toEqual([GOOGLE_LINE, META_LINE]);
  });

  /** The IAB parser is comma-delimited and rejects a leading BOM. */
  it("is parseable: no BOM, LF endings, four fields", () => {
    expect(APP_ADS.startsWith("﻿")).toBe(false);
    expect(APP_ADS).not.toContain("\r");
    for (const line of dataLines(APP_ADS)) {
      expect(line.split(",").map((field) => field.trim())).toHaveLength(4);
    }
  });

  /** Relationship must be DIRECT: GoGoCash owns the AdMob account itself. */
  it("declares a DIRECT relationship", () => {
    for (const line of dataLines(APP_ADS)) {
      expect(line.split(",")[2]?.trim()).toBe("DIRECT");
    }
  });
});
