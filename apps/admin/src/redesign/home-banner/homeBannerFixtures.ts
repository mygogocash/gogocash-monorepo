/**
 * Drawn-state fixtures for Home page banner (#4241): 1A list, 1B edit,
 * 1C clear ask, 1D saved. Dates are fixed so status words stay stable in
 * tests (now = 2026-10-27).
 */

import type { BannerData } from "@/types/banner";

/** "Now" for board fixtures: after slide 1's start, before slide 2's start. */
export const HOME_BANNER_FIXTURE_NOW = new Date("2026-10-27T12:00:00.000Z");

/** 1A — five slots: Showing, Starts later, Empty slot, Needs a picture, Off. */
export const FIXTURE_HOME_BANNER_1A: BannerData = {
  image_1: "banner-home-1",
  image_2: "banner-home-2",
  image_3: null,
  image_4: null,
  image_5: "banner-home-5",
  link_1: "https://www.bananastore.com/th",
  link_2: "quest",
  link_3: "",
  link_4: "https://example.com/needs-art",
  link_5: "shop:offer-adidas",
  link_kind_1: "external",
  link_kind_2: "app",
  link_kind_3: "external",
  link_kind_4: "external",
  link_kind_5: "app",
  enabled_1: true,
  enabled_2: true,
  enabled_3: true,
  enabled_4: true,
  enabled_5: false,
  start_date_1: "2026-10-01T00:00:00.000Z",
  start_date_2: "2026-11-01T00:00:00.000Z",
  start_date_3: "",
  start_date_4: "2026-10-01T00:00:00.000Z",
  start_date_5: "2026-10-01T00:00:00.000Z",
  end_date_1: "2026-12-31T23:59:00.000Z",
  end_date_2: "",
  end_date_3: "",
  end_date_4: "",
  end_date_5: "",
};
