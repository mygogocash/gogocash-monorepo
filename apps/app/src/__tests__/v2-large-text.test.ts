import { resolveAppChrome } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  BRAND_CARD_MAX_FONT_SCALE,
  getBrandCardLargeHeight,
  getScaledLargeBrandCardMetrics,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { translateCopy } from "@mobile/i18n/messages";
import {
  gatedCustomerServices,
  resolveCustomerServices,
} from "@mobile/navigation/customerServiceRegistry";
import { resolveCustomerV2PrimaryItems } from "@mobile/navigation/customerShellVariant";
import {
  v2ChromeLabelLines,
  v2ChromeLabelMaxFontScale,
} from "@mobile/theme/v2Tokens";

/*
 * 200% system text (owner-approved Android device pass 2026-09-27). The render
 * suite (v2-large-text.render.test.tsx) proves the components wire these up;
 * this pins the rules themselves.
 */

const LOCALES = ["en", "th", "vi"] as const;
const THAI_SCRIPT = /[\u0E00-\u0E7F]/u;

/** Every label the registry can hand a ServiceTile, with every gate open, plus More. */
function everyServiceTileLabel(): readonly string[] {
  const chrome = resolveAppChrome([], "TH");
  const services = resolveCustomerServices({
    chrome: {
      ...chrome,
      features: { ...chrome.features, quest: "live", referral: "live" },
    },
    goLinkMode: "enabled",
    allowedProfileHrefs: gatedCustomerServices.map((service) => service.href),
  });
  return [...services.map((service) => service.label), "More"];
}

describe("v2 chrome labels at large text", () => {
  it("gives a single Latin word one line, so it is never split mid-word", () => {
    for (const label of ["Home", "GoGoLink", "Activity", "GoGoTrack", " Quest "]) {
      expect(v2ChromeLabelLines(label), label).toBe(1);
    }
  });

  it("lets a phrase wrap between its words instead of truncating", () => {
    for (const label of ["Khuyến mãi", "Trang chủ", "Invite Friends", "My Rating Score"]) {
      expect(v2ChromeLabelLines(label), label).toBe(2);
    }
  });

  it("keeps the legacy two lines for Thai, which sets no spaces between words", () => {
    // A space-free Thai label is still several words: Android and iOS break it
    // on dictionary word boundaries ("คะแนนเรตติ้ง | ของฉัน"), so a second line
    // wraps between words. One line would shrink or cut it at the default size.
    for (const label of [
      "หน้าแรก",
      "หน้าหลัก",
      "กิจกรรม",
      "ร้านค้าที่ชื่นชอบ",
      "คะแนนเรตติ้งของฉัน",
      " ชวนเพื่อน ",
      // Any Thai script counts, even beside a Latin brand name.
      "GoGoTrackของฉัน",
    ]) {
      expect(v2ChromeLabelLines(label), label).toBe(2);
    }
  });

  it("gives every real Thai service tile label two lines, and each Latin word one", () => {
    const th = (english: string) => translateCopy(english, "th");
    // The 360dp device measurements behind the fix: both overflow one tile line at 1x.
    expect(v2ChromeLabelLines(th("Favorites")), th("Favorites")).toBe(2);
    expect(v2ChromeLabelLines(th("My Rating Score")), th("My Rating Score")).toBe(2);

    for (const english of everyServiceTileLabel()) {
      for (const locale of LOCALES) {
        const label = translateCopy(english, locale);
        const expected = THAI_SCRIPT.test(label) || /\s/.test(label.trim()) ? 2 : 1;
        expect(v2ChromeLabelLines(label), `${locale}: ${label}`).toBe(expected);
      }
    }
  });

  it("keeps English tab labels on one line and lets Thai ones take the legacy two", () => {
    for (const item of resolveCustomerV2PrimaryItems()) {
      expect(v2ChromeLabelLines(translateCopy(item.label, "en")), item.label).toBe(1);
      const th = translateCopy(item.label, "th");
      // "GoGoLink" is the same brand word in Thai; every translated tab is Thai script.
      expect(v2ChromeLabelLines(th), `th: ${th}`).toBe(THAI_SCRIPT.test(th) ? 2 : 1);
    }
    expect(v2ChromeLabelLines(translateCopy("Home", "th"))).toBe(2);
  });

  it("caps chrome labels without freezing them", () => {
    expect(v2ChromeLabelMaxFontScale).toBeGreaterThan(1);
    expect(v2ChromeLabelMaxFontScale).toBeLessThanOrEqual(1.5);
  });
});

describe("L brand card height at large text", () => {
  const base = (width: number) => getBrandCardLargeHeight(width, PHONE_CARD_SCALE);
  const withText = (width: number, fontScale: number) =>
    getBrandCardLargeHeight(width, { ...PHONE_CARD_SCALE, fontScale });

  it("keeps today's exact card at or below the default text size", () => {
    for (const width of [158, 176, 224]) {
      expect(withText(width, 1)).toBe(base(width));
      expect(withText(width, 0.85)).toBe(base(width));
      expect(withText(width, Number.NaN)).toBe(base(width));
      expect(getBrandCardLargeHeight(width, { fontScale: 1 })).toBe(
        getBrandCardLargeHeight(width),
      );
    }
  });

  it("reserves the name and rate line boxes at the scale the text renders", () => {
    for (const width of [158, 176, 224]) {
      const m = getScaledLargeBrandCardMetrics(width, PHONE_CARD_SCALE);
      const lines = m.titleLineHeight + m.cashbackRowHeight;
      expect(withText(width, 1.2) - base(width), `1.2x @${width}`).toBe(
        Math.ceil(Number((lines * 0.2).toFixed(2))),
      );
      expect(withText(width, 2) - base(width), `2x @${width}`).toBeGreaterThanOrEqual(
        lines * (BRAND_CARD_MAX_FONT_SCALE - 1),
      );
    }
  });

  it("stops growing at the text cap, where the card's text stops too", () => {
    expect(BRAND_CARD_MAX_FONT_SCALE).toBeGreaterThan(1);
    expect(withText(176, 3.1)).toBe(withText(176, BRAND_CARD_MAX_FONT_SCALE));
    expect(withText(176, 2)).toBe(withText(176, BRAND_CARD_MAX_FONT_SCALE));
  });

  it("grows only the reserved height; the style metrics stay unscaled", () => {
    const plain = getScaledLargeBrandCardMetrics(176, PHONE_CARD_SCALE);
    const large = getScaledLargeBrandCardMetrics(176, { ...PHONE_CARD_SCALE, fontScale: 2 });
    // The platform multiplies fontSize and lineHeight itself; scaling them here
    // as well would apply the OS setting twice.
    expect({ ...large, cardHeight: 0 }).toEqual({ ...plain, cardHeight: 0 });
    expect(large.cardHeight).toBeGreaterThan(plain.cardHeight);
  });
});
