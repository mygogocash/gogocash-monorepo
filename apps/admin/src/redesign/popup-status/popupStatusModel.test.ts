import { describe, expect, it } from "vitest";

import {
  FIXTURE_HOME_1A,
  FIXTURE_HOME_ALL_SHOWING,
  FIXTURE_PAGE_ALL_SHOWING,
  FIXTURE_POPUPS_1A,
  FIXTURE_POPUPS_1B,
  FIXTURE_POPUPS_1C,
  POPUP_STATUS_FIXTURE_NOW,
  POPUP_STATUS_FIXTURE_TZ,
} from "./popupStatusFixtures";
import {
  bannerNotShowingReason,
  buildPopupStatusSnapshot,
  popupNotShowingReason,
  popupStatusBannerSurfaces,
} from "./popupStatusModel";

describe("popupStatusModel: status words", () => {
  it("maps popup statuses onto board reasons", () => {
    expect(popupNotShowingReason("Scheduled")).toBe("Starts later");
    expect(popupNotShowingReason("Needs image")).toBe("Needs a picture");
    expect(popupNotShowingReason("Disabled")).toBe("Switched off");
    expect(popupNotShowingReason("Ended")).toBe("Ended");
  });

  it("maps banner statuses onto board reasons (Switched off, not Off)", () => {
    expect(bannerNotShowingReason("Scheduled")).toBe("Starts later");
    expect(bannerNotShowingReason("Needs image")).toBe("Needs a picture");
    expect(bannerNotShowingReason("Disabled")).toBe("Switched off");
    expect(bannerNotShowingReason("Ended")).toBe("Ended");
    expect(bannerNotShowingReason("Empty")).toBe("Empty slot");
  });
});

describe("buildPopupStatusSnapshot", () => {
  const surfaces = popupStatusBannerSurfaces("TH");

  it("1A: Not showing includes Starts later for pop-ups and banners", () => {
    const snap = buildPopupStatusSnapshot({
      popups: FIXTURE_POPUPS_1A,
      banners: [
        { surface: surfaces[0]!, data: FIXTURE_HOME_1A },
        { surface: surfaces[1]!, data: FIXTURE_PAGE_ALL_SHOWING },
        { surface: surfaces[2]!, data: FIXTURE_PAGE_ALL_SHOWING },
        { surface: surfaces[3]!, data: FIXTURE_PAGE_ALL_SHOWING },
      ],
      now: POPUP_STATUS_FIXTURE_NOW,
      timezone: POPUP_STATUS_FIXTURE_TZ,
      market: "TH",
    });

    expect(snap.todayPopup?.label).toBe("Pop-up 1");
    expect(snap.todayPopup?.imageMobile).toContain("popup-1-mob");

    const reasons = snap.notShowing.map((row) => row.reason);
    expect(reasons).toContain("Starts later");
    expect(reasons).toContain("Needs a picture");
    expect(reasons).toContain("Empty slot");
    expect(reasons).toContain("Switched off");

    const popupLater = snap.notShowing.find(
      (row) => row.placeLabel === "Pop-up 2",
    );
    expect(popupLater?.reason).toBe("Starts later");
    expect(popupLater?.fixLabel).toBe("Edit");
    expect(popupLater?.fixHref).toBe("/banner/modal-popups");

    const needsPic = snap.notShowing.find(
      (row) => row.placeLabel === "Pop-up 3",
    );
    expect(needsPic?.fixLabel).toBe("Add a picture");

    const empty = snap.notShowing.find(
      (row) =>
        row.reason === "Empty slot" && row.pageLabel === "Home page banner",
    );
    expect(empty?.fixLabel).toBe("Add a banner");
    expect(empty?.fixHref).toBe("/banner");

    // Scheduled home slide must appear (Starts later counts).
    const scheduledBanner = snap.notShowing.find(
      (row) =>
        row.placeLabel === "Top carousel slide No. 2" &&
        row.reason === "Starts later",
    );
    expect(scheduledBanner).toBeTruthy();
  });

  it("1B: Nothing broken — empty Not showing, phone still has today", () => {
    const snap = buildPopupStatusSnapshot({
      popups: FIXTURE_POPUPS_1B,
      banners: surfaces.map((surface) => ({
        surface,
        data:
          surface.kind === "home"
            ? FIXTURE_HOME_ALL_SHOWING
            : FIXTURE_PAGE_ALL_SHOWING,
      })),
      now: POPUP_STATUS_FIXTURE_NOW,
      timezone: POPUP_STATUS_FIXTURE_TZ,
      market: "TH",
    });
    expect(snap.notShowing).toHaveLength(0);
    expect(snap.todayPopup?.label).toBe("Pop-up 1");
  });

  it("1C: No pop-up today — phone empty, Starts later still listed", () => {
    const snap = buildPopupStatusSnapshot({
      popups: FIXTURE_POPUPS_1C,
      banners: surfaces.map((surface) => ({
        surface,
        data:
          surface.kind === "home"
            ? FIXTURE_HOME_ALL_SHOWING
            : FIXTURE_PAGE_ALL_SHOWING,
      })),
      now: POPUP_STATUS_FIXTURE_NOW,
      timezone: POPUP_STATUS_FIXTURE_TZ,
      market: "TH",
    });
    expect(snap.todayPopup).toBeNull();
    expect(snap.notShowing).toHaveLength(1);
    expect(snap.notShowing[0]?.reason).toBe("Starts later");
  });

  it("puts market on modal-popups fix links", () => {
    const snap = buildPopupStatusSnapshot({
      popups: FIXTURE_POPUPS_1C,
      banners: [],
      now: POPUP_STATUS_FIXTURE_NOW,
      timezone: POPUP_STATUS_FIXTURE_TZ,
      market: "VN",
    });
    expect(snap.notShowing[0]?.fixHref).toBe("/banner/modal-popups?market=VN");
  });

  // #5117: the phone is the app-open preview, so a web-only pop-up never
  // shows there, even when it is the first one switched on.
  it("skips web-only pop-ups in the app open preview", () => {
    const base = FIXTURE_POPUPS_1B[0]!;
    const snap = buildPopupStatusSnapshot({
      popups: [
        { ...base, id: "web-only", order: 1, platforms: ["web"] },
        { ...base, id: "android", order: 2, platforms: ["android"] },
      ],
      banners: [],
      now: POPUP_STATUS_FIXTURE_NOW,
      timezone: POPUP_STATUS_FIXTURE_TZ,
      market: "TH",
    });
    expect(snap.todayPopup?.label).toBe("Pop-up 2");
  });

  it("leaves the app open preview empty when every active pop-up is web-only", () => {
    const base = FIXTURE_POPUPS_1B[0]!;
    const snap = buildPopupStatusSnapshot({
      popups: [{ ...base, platforms: ["web"] }],
      banners: [],
      now: POPUP_STATUS_FIXTURE_NOW,
      timezone: POPUP_STATUS_FIXTURE_TZ,
      market: "TH",
    });
    expect(snap.todayPopup).toBeNull();
    // It is still showing (on web), so it is not in the Not showing list.
    expect(snap.notShowing).toHaveLength(0);
  });
});
