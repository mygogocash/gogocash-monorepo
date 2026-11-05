import { describe, expect, it } from "vitest";
import type { AppOpenPopup } from "@gogocash/contracts";

import {
  APP_OPEN_POPUP_PLATFORM_LABELS,
  appOpenPopupPlatformsLabel,
  popupTimezoneForAdminMarket,
  popupTimezoneLabel,
  resolveAppOpenPopupUiStatus,
  summarizeAppOpenPopupStatuses,
} from "./appOpenPopupUiStatus";

function popup(patch: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "p1",
    order: 1,
    imageDesktop: "https://cdn.gogocash.co/a.webp",
    imageMobile: "https://cdn.gogocash.co/b.webp",
    link: "",
    duration: "5",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
    ...patch,
  };
}

const NOW = new Date("2026-07-26T16:00:00.000Z");

describe("resolveAppOpenPopupUiStatus", () => {
  it("given enabled without artwork > then Needs image", () => {
    const { status } = resolveAppOpenPopupUiStatus(
      popup({ imageDesktop: "", imageMobile: "" }),
      NOW,
    );
    expect(status).toBe("Needs image");
  });

  it("given artwork in window > then Active", () => {
    expect(resolveAppOpenPopupUiStatus(popup(), NOW).status).toBe("Active");
  });

  it("given endDate 2026-07-26 at 16:00Z in Manila > then Ended; Bangkok still Active", () => {
    const ending = popup({ endForever: false, endDate: "2026-07-26" });
    expect(resolveAppOpenPopupUiStatus(ending, NOW, "Asia/Manila").status).toBe(
      "Ended",
    );
    expect(
      resolveAppOpenPopupUiStatus(ending, NOW, "Asia/Bangkok").status,
    ).toBe("Active");
  });
});

describe("popupTimezoneForAdminMarket", () => {
  it("given PH > then Asia/Manila; unknown ISO-2 fails closed to Bangkok", () => {
    expect(popupTimezoneForAdminMarket("PH")).toBe("Asia/Manila");
    expect(popupTimezoneForAdminMarket("VN")).toBe("Asia/Ho_Chi_Minh");
    expect(popupTimezoneForAdminMarket("ZZ")).toBe("Asia/Bangkok");
    expect(popupTimezoneLabel("Asia/Manila")).toBe("Asia/Manila (UTC+8)");
  });
});

describe("summarizeAppOpenPopupStatuses", () => {
  it("given a mixed set > then counts active, needs image, and scheduled", () => {
    const summary = summarizeAppOpenPopupStatuses(
      [
        popup({ id: "a" }),
        popup({ id: "b", imageDesktop: "", imageMobile: "" }),
        popup({ id: "c", startDate: "2099-01-01" }),
      ],
      NOW,
    );
    expect(summary).toEqual({ active: 1, needsImage: 1, scheduled: 1 });
  });
});

describe("appOpenPopupPlatformsLabel (#5117)", () => {
  it("names each platform in the fixed order", () => {
    expect(APP_OPEN_POPUP_PLATFORM_LABELS).toEqual({
      web: "Web",
      ios: "iOS",
      android: "Android",
    });
    expect(appOpenPopupPlatformsLabel(["android", "web"])).toBe("Web, Android");
    expect(appOpenPopupPlatformsLabel(["web", "ios", "android"])).toBe(
      "Web, iOS, Android",
    );
  });

  it("given a popup saved before platforms existed > then every platform", () => {
    expect(appOpenPopupPlatformsLabel(undefined)).toBe("Web, iOS, Android");
  });

  it("given no known platform > then says none, so the line reads Shows on: none", () => {
    expect(appOpenPopupPlatformsLabel([])).toBe("none");
  });
});
