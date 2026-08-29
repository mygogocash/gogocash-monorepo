import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const STORE_NAME = "GoGoCash: Cashback Shopping";
const TAGLINE = "Cashback on Shop & Travel";
const FULL_DISPLAY = `${STORE_NAME} · ${TAGLINE}`;
const TH_STORE_NAME = "GoGoCash: แคชแบ็กช้อปปิ้ง";
const TH_TAGLINE = "แคชแบ็กทุกการช้อปและท่องเที่ยว";

/**
 * Store-facing name + tagline must stay identical on App Store and Play.
 * The store NAME carries the category ("GoGoCash: Cashback Shopping", 27
 * chars) so App Updates / library lists show it two-line; the home-screen
 * binary name stays GoGoCash. The full combined display (name · subtitle)
 * is over Play's 30-char title, so both consoles use Name +
 * Subtitle/Short description, never the combined string as the title field.
 */
describe("store listing name and tagline", () => {
  const iosListing = fs.readFileSync(
    path.join(mobileRoot, "store/ios/LISTING.md"),
    "utf8",
  );
  const playListing = fs.readFileSync(
    path.join(mobileRoot, "store/play/LISTING.md"),
    "utf8",
  );
  const appConfig = fs.readFileSync(
    path.join(mobileRoot, "app.config.js"),
    "utf8",
  );

  it("fits platform field limits and keeps Cashback in the tagline", () => {
    expect(STORE_NAME.length).toBeLessThanOrEqual(30);
    expect(TAGLINE.length).toBeLessThanOrEqual(30);
    expect(TAGLINE.length).toBeLessThanOrEqual(80);
    expect(FULL_DISPLAY.length).toBeGreaterThan(30);
    expect(FULL_DISPLAY).toBe(`${STORE_NAME} · ${TAGLINE}`);
    expect(TAGLINE).toMatch(/^Cashback\b/);
    expect([...TH_STORE_NAME].length).toBeLessThanOrEqual(30);
    expect([...TH_TAGLINE].length).toBeLessThanOrEqual(30);
  });

  it("iOS paste kit uses the two-line store name + Cashback tagline", () => {
    expect(iosListing).toMatch(
      new RegExp(`\\*\\*Name \\(≤30\\):\\*\\* ${STORE_NAME}\\n`),
    );
    expect(iosListing).toMatch(
      /\*\*Subtitle \(≤30\):\*\* Cashback on Shop & Travel\n/,
    );
    expect(iosListing).toContain(FULL_DISPLAY);
    expect(iosListing).toMatch(
      new RegExp(`\\*\\*ชื่อ \\(≤30\\):\\*\\* ${TH_STORE_NAME}\\n`),
    );
    expect(iosListing).toContain(`**คำบรรยายย่อย (≤30):** ${TH_TAGLINE}`);
    expect(iosListing).not.toContain("GoGoCash — Cashback & Deals");
    expect(iosListing).not.toContain("Shop, earn, withdraw cashback");
  });

  it("Play paste kit uses the same name and tagline as iOS", () => {
    expect(playListing).toMatch(
      new RegExp(`\\*\\*App name \\/ title \\(≤30\\):\\*\\* ${STORE_NAME}\\n`),
    );
    expect(playListing).toContain("Cashback on Shop & Travel");
    expect(playListing).toContain(FULL_DISPLAY);
    expect(playListing).toMatch(
      new RegExp(`\\*\\*ชื่อแอป \\(≤30\\):\\*\\* ${TH_STORE_NAME}\\n`),
    );
    expect(playListing).toContain(TH_TAGLINE);
    expect(playListing).not.toContain("GoGoCash — Cashback & Deals");
    expect(playListing).not.toContain(
      "Earn real cashback at Shopee, Lazada & 100s of brands. Shop, earn, withdraw.",
    );
  });

  it("home-screen display name stays GoGoCash, not the store name or subtitle", () => {
    expect(appConfig).toMatch(/displayName:\s*"GoGoCash"/);
    expect(appConfig).not.toMatch(
      /displayName:\s*"GoGoCash: Cashback on Shop & Travel"/,
    );
    expect(appConfig).not.toMatch(
      /displayName:\s*"GoGoCash: Cashback Shopping"/,
    );
  });
});
