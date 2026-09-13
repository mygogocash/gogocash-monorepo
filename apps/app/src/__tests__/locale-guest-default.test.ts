import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_LOCALE,
  resolveGuestLocale,
  resolveLocale,
} from "@mobile/i18n/locales";

const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");

const HOME_PRIMARY_CTA_TH = "เลือกร้าน แล้วกดช้อปเลย";

describe("GGC-370 logged-out locale default (Week A Thai chrome)", () => {
  it("does not force native/unknown tags into Thai — html lang is the web guest path", () => {
    expect(DEFAULT_LOCALE).toBe("en");
    expect(resolveLocale(null)).toBe("en");
    expect(resolveLocale("ja")).toBe("en");
    expect(resolveLocale("th-TH")).toBe("th");
  });

  it("given html lang=th and an EN device > then the guest locale is Thai without login", () => {
    // Live Pim check: EN browser on gogocash.co still saw English chrome.
    // The committed shell is `<html lang="th">`; that must beat navigator.
    expect(resolveGuestLocale("th", "en")).toBe("th");
    expect(resolveGuestLocale("th-TH", "en")).toBe("th");
  });

  it("given no html lang > then the device locale still wins (render-suite stability)", () => {
    expect(resolveGuestLocale("", "en")).toBe("en");
    expect(resolveGuestLocale(null, "en")).toBe("en");
    expect(resolveGuestLocale("  ", "vi")).toBe("vi");
  });

  it("given html lang=vi > then VN guests are not forced into Thai", () => {
    expect(resolveGuestLocale("vi", "en")).toBe("vi");
    expect(resolveGuestLocale("vi-VN", "th")).toBe("vi");
  });

  it("keeps the Pim lock string as the Thai catalog target for the guest CTA", async () => {
    const { translateCopy } = await import("@mobile/i18n/messages");
    const { HOME_PRIMARY_CTA_LABEL } = await import(
      "@mobile/features/homePrimaryCta"
    );
    expect(translateCopy(HOME_PRIMARY_CTA_LABEL, "th")).toBe(
      HOME_PRIMARY_CTA_TH,
    );
  });

  it("pins the committed Expo web shell to Thai so guests do not need a stored locale", () => {
    const html = readFileSync(resolve(mobileRoot, "public/index.html"), "utf8");
    expect(html).toContain('<html lang="th">');
    expect(html).toContain('<meta property="og:locale" content="th_TH"');
  });
});
