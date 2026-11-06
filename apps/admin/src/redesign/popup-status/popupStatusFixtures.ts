/**
 * Drawn-state fixtures for Pop-up status (#4244): 1A–1D.
 * Dates are fixed so status words stay stable (now = 2026-10-27).
 */

import type { AppOpenPopup } from "@gogocash/contracts";

import type { BannerData } from "@/types/banner";

import { FIXTURE_HOME_BANNER_1A } from "../home-banner/homeBannerFixtures";

export const POPUP_STATUS_FIXTURE_NOW = new Date("2026-10-27T12:00:00.000Z");
export const POPUP_STATUS_FIXTURE_TZ = "Asia/Bangkok";

/** 1A — Active pop-up on the phone; Not showing mixes pop-ups and banners. */
export const FIXTURE_POPUPS_1A: AppOpenPopup[] = [
  {
    id: "popup-1",
    order: 1,
    imageDesktop: "https://cdn.example/popup-1-desk.png",
    imageMobile: "https://cdn.example/popup-1-mob.png",
    link: "https://www.bananastore.com/th",
    duration: "5",
    startDate: "2026-10-01",
    endForever: false,
    endDate: "2026-12-31",
    enabled: true,
    platforms: ["web", "ios", "android"],
  },
  {
    id: "popup-2",
    order: 2,
    imageDesktop: "https://cdn.example/popup-2-desk.png",
    imageMobile: "https://cdn.example/popup-2-mob.png",
    link: "https://gogocash.co/quest",
    duration: "3",
    startDate: "2026-11-01",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
  },
  {
    id: "popup-3",
    order: 3,
    imageDesktop: "",
    imageMobile: "",
    link: "https://example.com/needs-art",
    duration: "until_close",
    startDate: "2026-10-01",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
  },
];

/** Home banner: Showing, Starts later, Empty, Needs a picture, Switched off. */
export const FIXTURE_HOME_1A: BannerData = FIXTURE_HOME_BANNER_1A;

/** Page banners: all Showing so the home + popup reasons dominate 1A. */
export const FIXTURE_PAGE_ALL_SHOWING = {
  image_1: "page-banner-1",
  image_2: "page-banner-2",
  image_3: "page-banner-3",
  image_4: null,
  image_5: null,
  link_1: "https://example.com/a",
  link_2: "https://example.com/b",
  link_3: "https://example.com/c",
  link_4: "",
  link_5: "",
  link_kind_1: "external",
  link_kind_2: "external",
  link_kind_3: "external",
  enabled_1: true,
  enabled_2: true,
  enabled_3: true,
  start_date_1: "2026-10-01",
  start_date_2: "2026-10-01",
  start_date_3: "2026-10-01",
  end_date_1: "",
  end_date_2: "",
  end_date_3: "",
} as BannerData;

/** 1B — everything with content is live; Not showing is empty. */
export const FIXTURE_POPUPS_1B: AppOpenPopup[] = [
  {
    id: "popup-live",
    order: 1,
    imageDesktop: "https://cdn.example/popup-live-desk.png",
    imageMobile: "https://cdn.example/popup-live-mob.png",
    link: "https://www.bananastore.com/th",
    duration: "5",
    startDate: "2026-10-01",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
  },
];

export const FIXTURE_HOME_ALL_SHOWING: BannerData = {
  image_1: "banner-home-1",
  image_2: "banner-home-2",
  image_3: "banner-home-3",
  image_4: "banner-home-4",
  image_5: "banner-home-5",
  link_1: "https://example.com/1",
  link_2: "https://example.com/2",
  link_3: "https://example.com/3",
  link_4: "https://example.com/4",
  link_5: "https://example.com/5",
  link_kind_1: "external",
  link_kind_2: "external",
  link_kind_3: "external",
  link_kind_4: "external",
  link_kind_5: "external",
  enabled_1: true,
  enabled_2: true,
  enabled_3: true,
  enabled_4: true,
  enabled_5: true,
  start_date_1: "2026-10-01",
  start_date_2: "2026-10-01",
  start_date_3: "2026-10-01",
  start_date_4: "2026-10-01",
  start_date_5: "2026-10-01",
  end_date_1: "",
  end_date_2: "",
  end_date_3: "",
  end_date_4: "",
  end_date_5: "",
};

/** 1C — no Active pop-up; members open straight to home. */
export const FIXTURE_POPUPS_1C: AppOpenPopup[] = [
  {
    id: "popup-later",
    order: 1,
    imageDesktop: "https://cdn.example/popup-later-desk.png",
    imageMobile: "https://cdn.example/popup-later-mob.png",
    link: "https://gogocash.co/quest",
    duration: "5",
    startDate: "2026-11-15",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
  },
];
