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

function dataLines(source: string): string[] {
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

describe("app-ads.txt", () => {
  it("authorizes the AdMob publisher that owns the Android app", () => {
    expect(dataLines(APP_ADS)).toContain(
      `google.com, ${PUBLISHER_ID}, DIRECT, ${GOOGLE_CERTIFICATION_AUTHORITY_ID}`,
    );
  });

  /**
   * A stray authorization here lets another network sell this app's inventory,
   * so every data line is accounted for rather than merely containing ours.
   */
  it("authorizes nothing beyond that one line", () => {
    expect(dataLines(APP_ADS)).toHaveLength(1);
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
