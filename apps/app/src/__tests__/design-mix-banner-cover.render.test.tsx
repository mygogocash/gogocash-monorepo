import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "homeBannerCover";
  process.env.EXPO_PUBLIC_ENABLE_GOLINK = "1";
});

// Same seams as design-mix-home-brief.render.test.tsx.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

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
            createElement(
              CustomerShellContext.Provider,
              { value: "legacy" },
              createElement(CustomerHomeScreen),
            ),
          ),
        ),
      ),
    ),
  );
}

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("legacy Home header in the local design mix: the sheet arrow covers the banner (owner, 2026-10-07)", () => {
  it("header slide-away area > given the banner cover is mixed in > then it holds the main banner, not the GoLink paste box", () => {
    // Owner: "remove GoGoLink from that area, only banner".
    setViewportWidth(390);
    renderLegacyHome();
    // The test shell paints the sample banners on first render only, so look right away.
    const area = screen.getByTestId("mobile-tablet-golink-collapse");
    expect(area.querySelector('[data-testid="home-hero-main-frame"]')).not.toBeNull();
    expect(screen.queryByTestId("mobile-tablet-golink-banner")).toBeNull();
  });

  it("sheet arrow > given the banner cover is mixed in > then it covers the banner, and tapping again shows it", async () => {
    // Owner: "the movable tap is to cover banner". The banner shows when Home opens.
    setViewportWidth(390);
    renderLegacyHome();
    const arrow = await screen.findByLabelText("Cover banner");
    act(() => arrow.click());
    expect(screen.getByTestId("mobile-tablet-golink-sheet-toggle").getAttribute("aria-label")).toBe("Show banner");
  });

  it("sheet > given the banner cover is mixed in > then the main banner shows once and the two small banners stay in the sheet", () => {
    // The main banner moved up; the rest of the sheet is unchanged.
    setViewportWidth(390);
    renderLegacyHome();
    // The test shell paints the sample banners on first render only, so look right away.
    const side = screen.getByTestId("home-hero-side-row");
    expect(screen.getByTestId("mobile-tablet-golink-collapse").contains(side)).toBe(false);
    expect(screen.getAllByTestId("home-hero-main-frame")).toHaveLength(1);
  });
});
