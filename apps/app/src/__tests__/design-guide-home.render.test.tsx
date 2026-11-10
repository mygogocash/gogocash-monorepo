import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX =
    "homeServiceGrid,homeSoonTags,homeIconsB,homeBankHeader,homeFavoriteShops,homePromotionsBelow,homeBannerCover,homeBankType,appTextRules,guideHome";
  process.env.EXPO_PUBLIC_ENABLE_GOLINK = "1";
});

// Same seams as design-mix-bank-home.render.test.tsx.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";
import { GUIDE } from "@mobile/design/guide/guideTokens";

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: width,
  });
  act(() => window.dispatchEvent(new Event("resize")));
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

function renderLegacyHome() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        ToastProvider,
        {},
        createElement(
          FavoriteBrandsProvider,
          {},
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(CustomerHomeScreen),
          ),
        ),
      ),
    ),
  );
}

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("Home from the design guide (owner approved, 2026-10-08)", () => {
  it("sheet > given the guide Home > then the drawn 8-tile grid replaces the old one, GoLink still spoken as coming soon", () => {
    setViewportWidth(390);
    renderLegacyHome();
    expect(screen.getByTestId("guide-home-services")).toBeTruthy();
    expect(screen.queryByTestId("customer-service-launcher")).toBeNull();
    expect(screen.getByLabelText("GoLink, Coming soon")).toBeTruthy();
  });

  it("favourites tile > given the guide Home > then it is named as the page it opens, My favorites (รายการโปรด, owner 2026-10-11)", () => {
    setViewportWidth(390);
    renderLegacyHome();
    const grid = screen.getByTestId("guide-home-services");
    expect(grid.textContent).toContain("My favorites");
    expect(grid.textContent).not.toContain("Favorite shops");
  });

  it("quick cards > given Daily Rewards in this build > then withdrawable, check in and invite sit in one row, and check in opens the 7-day track", async () => {
    process.env.EXPO_PUBLIC_ENABLE_DAILY_CHECKIN = "1";
    const mix = process.env.EXPO_PUBLIC_DESIGN_MIX;
    // The sample streak, since this run has no server to ask.
    process.env.EXPO_PUBLIC_DESIGN_MIX = `${mix},homeDailyRewards`;
    try {
      setViewportWidth(390);
      renderLegacyHome();
      for (const label of ["Withdrawable", "Check in today", "Invite friends"]) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      fireEvent.click(screen.getByTestId("guide-home-checkin"));
      // The sheet carries the title, so the card inside drops its own (owner, 2026-10-18).
      expect(await screen.findByTestId("home-v2-daily-rewards")).toBeTruthy();
      expect(screen.queryByText("Daily Rewards")).toBeNull();
    } finally {
      delete process.env.EXPO_PUBLIC_ENABLE_DAILY_CHECKIN;
      process.env.EXPO_PUBLIC_DESIGN_MIX = mix;
    }
  });

  it("quick cards > given no Daily Rewards in this build > then there is no check-in card to open an empty sheet", () => {
    setViewportWidth(390);
    renderLegacyHome();
    expect(screen.queryByTestId("guide-home-checkin")).toBeNull();
    expect(screen.getAllByText("Invite friends").length).toBeGreaterThan(0);
  });

  it("sections > given the sheet > then favourites, deals and popular brands follow, and the old Promos block is gone", () => {
    setViewportWidth(390);
    renderLegacyHome();
    expect(screen.getByText("My favorite brands")).toBeTruthy();
    expect(screen.getByText("Deals and coupons")).toBeTruthy();
    // Owner, 2026-10-22: the section lists brands, so it is named for them.
    expect(screen.getByText("Popular brands")).toBeTruthy();
    expect(screen.queryByText("Popular shops")).toBeNull();
    expect(screen.queryByTestId("home-favorite-shops")).toBeNull();
  });

  it("popular brands > given the curated Top Brands list > then every top brand shows, not only the first four (owner, 2026-10-22)", () => {
    setViewportWidth(390);
    renderLegacyHome();
    const grid = screen.getByTestId("guide-home-popular-brands");
    expect(within(grid).getAllByRole("link").length).toBeGreaterThan(4);
  });

  it("popular shops > given the owner's card picks (2026-10-10) > then 'Cashback up to' is Ink 3", () => {
    setViewportWidth(390);
    renderLegacyHome();
    const words = screen.getAllByText("Cashback up to");
    expect(words.length).toBeGreaterThan(0);
    const hex = GUIDE.ink3.slice(1);
    const ink3 = [0, 2, 4].map((at) => String(parseInt(hex.slice(at, at + 2), 16))).join(",");
    for (const word of words) {
      expect((getComputedStyle(word).color.match(/[\d.]+/g) ?? []).slice(0, 3).join(",")).toBe(ink3);
    }
  });
});
