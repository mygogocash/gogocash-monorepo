import { describe, expect, it } from "vitest";

import {
  isDesktopSelfChromePathname,
  shouldHideDesktopHeaderSearch,
} from "@mobile/components/CustomerDesktopRouteChrome";

/**
 * Founder request (2026-07-22, reaffirmed 2026-07-25): the global ⌘K header search
 * stays visible on every desktop route — including directory pages that also have a
 * page-scoped filter field (/brand, /shops, /discover, /category/*).
 */
const ALWAYS_SHOWS_HEADER_SEARCH = [
  "/",
  "/wallet",
  "/quest",
  "/profile",
  "/profile/info",
  "/shop/68e360b9d1a55e0e7f455bad",
  "/brand",
  "/brand/nike",
  "/shops",
  "/discover",
  "/category",
  "/category/electronics",
  "/category/Fashion",
  "/category/Digital%20Services",
  "/category/Health%20%26%20Beauty",
  "/brand/",
  "/shops/",
  "/discover/",
  "/category/",
];

describe("desktop header search scope", () => {
  for (const pathname of ALWAYS_SHOWS_HEADER_SEARCH) {
    it(`${pathname} > given any desktop route > keeps the header search`, () => {
      expect(shouldHideDesktopHeaderSearch(pathname)).toBe(false);
    });
  }
});

describe("desktop self-owned route chrome", () => {
  for (const pathname of [
    "/privacy-policy",
    "/term-of-use",
    "/terms-of-service",
    "/term-of-use/",
    "/terms-of-service/",
  ]) {
    it(`${pathname} > given a legal screen that owns its header > avoids a second route header`, () => {
      expect(isDesktopSelfChromePathname(pathname)).toBe(true);
    });
  }
});
