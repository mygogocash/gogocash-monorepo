import { describe, expect, it } from "vitest";

import type { AppOpenPopup } from "@gogocash/contracts";

import {
  appOpenPopupAutoDismissMs,
  resolveAppOpenPopupImageUri,
} from "@mobile/features/appOpenPopup/appOpenPopupMedia";
import {
  APP_OPEN_POPUP_IMAGE_WIDTH,
  HERO_BANNER_IMAGE_WIDTH,
} from "@mobile/api/optimizedImageUrl";
import { mobileShellLayout } from "@mobile/design/webDesignParity";

const DESKTOP_ART = "https://media.gogocash.co/popups/wide.png";
const MOBILE_ART = "https://media.gogocash.co/popups/tall.png";
const DESKTOP_ART_FETCHABLE =
  "https://pub-c616887c1eed4e24b02759b6e995a101.r2.dev/popups/wide.png";
const MOBILE_ART_FETCHABLE =
  "https://pub-c616887c1eed4e24b02759b6e995a101.r2.dev/popups/tall.png";

function popup(overrides: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "p1",
    order: 1,
    imageDesktop: DESKTOP_ART,
    imageMobile: MOBILE_ART,
    link: "",
    duration: "until_close",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    ...overrides,
  };
}

const PHONE_WIDTH = 390;
const DESKTOP_WIDTH = mobileShellLayout.desktopBreakpoint;

describe("APP_OPEN_POPUP_IMAGE_WIDTH", () => {
  it("given a full-bleed launch modal > then it shares the hero banner's 1600px CDN variant", () => {
    expect(APP_OPEN_POPUP_IMAGE_WIDTH).toBe(HERO_BANNER_IMAGE_WIDTH);
    expect(APP_OPEN_POPUP_IMAGE_WIDTH).toBe(1600);
  });
});

describe("resolveAppOpenPopupImageUri", () => {
  it("given a phone viewport > then picks the mobile artwork URL (via r2.dev fallback)", () => {
    const uri = resolveAppOpenPopupImageUri(popup(), PHONE_WIDTH);

    expect(uri).toBe(MOBILE_ART_FETCHABLE);
  });

  it("given a desktop viewport > then picks the desktop artwork URL (via r2.dev fallback)", () => {
    const uri = resolveAppOpenPopupImageUri(popup(), DESKTOP_WIDTH);

    expect(uri).toBe(DESKTOP_ART_FETCHABLE);
  });

  it("given a phone viewport and no mobile artwork > then falls back to the desktop artwork", () => {
    const uri = resolveAppOpenPopupImageUri(popup({ imageMobile: "" }), PHONE_WIDTH);

    expect(uri).toContain("/popups/wide.png");
  });

  it("given a desktop viewport and no desktop artwork > then falls back to the mobile artwork", () => {
    const uri = resolveAppOpenPopupImageUri(popup({ imageDesktop: "" }), DESKTOP_WIDTH);

    expect(uri).toContain("/popups/tall.png");
  });

  it("given no artwork at all > then returns an empty string", () => {
    expect(
      resolveAppOpenPopupImageUri(popup({ imageDesktop: "", imageMobile: "" }), PHONE_WIDTH),
    ).toBe("");
  });

  it("given artwork on a host outside the media zone > then leaves the URL untouched", () => {
    const uri = resolveAppOpenPopupImageUri(
      popup({ imageMobile: "https://img.involve.asia/promo.png" }),
      PHONE_WIDTH,
    );

    expect(uri).toBe("https://img.involve.asia/promo.png");
  });
});

describe("appOpenPopupAutoDismissMs", () => {
  it("given duration 3 > then auto-dismisses after 3000ms", () => {
    expect(appOpenPopupAutoDismissMs("3")).toBe(3000);
  });

  it("given duration 5 > then auto-dismisses after 5000ms", () => {
    expect(appOpenPopupAutoDismissMs("5")).toBe(5000);
  });

  it("given duration until_close > then there is no auto-dismiss timer", () => {
    expect(appOpenPopupAutoDismissMs("until_close")).toBeNull();
  });
});
