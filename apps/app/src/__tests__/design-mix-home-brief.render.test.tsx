import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "homeServiceGrid,homeSoonTags,homeFlashSale,homeDailyRewards,homeFloatingWidget";
  process.env.EXPO_PUBLIC_ENABLE_FLOATING_WIDGET = "1";
  process.env.EXPO_PUBLIC_ENABLE_DAILY_CHECKIN = "1";
  process.env.EXPO_PUBLIC_ENABLE_GOLINK = "1";
  process.env.EXPO_PUBLIC_ENABLE_FLASH_SALE = "1";
});

// Same seams as design-mix-home.render.test.tsx.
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
import { HomeV2FloatingWidget } from "@mobile/screens/home/floatingWidget/HomeV2FloatingWidget";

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

describe("legacy Home in the local design mix: owner brief, 2026-10-07", () => {
  it("legacy Home grid > given Soon tags are mixed in > then the GoLink tile is marked coming soon", () => {
    // Owner: "add soon tags" (GoLink and GoGoTrack; GoGoTrack is gated per market).
    setViewportWidth(390);
    renderLegacyHome();
    expect(screen.getByLabelText("GoLink, Coming soon")).toBeTruthy();
  });

  it("legacy Home sheet > given Flash Sale is mixed in > then a sample sale bar sits right under the icon grid", async () => {
    // Owner: "move Flash sale bar under 8 menus section". Sample content until
    // the admin step; this preview runs on sample accounts.
    setViewportWidth(390);
    renderLegacyHome();
    const bar = await screen.findByTestId("home-v2-flash-sale-bar");
    expect(screen.getByTestId("customer-service-launcher").nextElementSibling).toBe(bar);
  });

  it("legacy Home sheet > given Daily Rewards is mixed in > then its sample card comes right after the Flash Sale bar", async () => {
    // Owner: "move daily reward section under Flash sale bar".
    setViewportWidth(390);
    renderLegacyHome();
    const bar = await screen.findByTestId("home-v2-flash-sale-bar");
    const track = await screen.findByTestId("daily-rewards-track");
    expect(bar.nextElementSibling?.contains(track)).toBe(true);
  });

  it("floating widget > given it is mixed in on sample accounts > then it is the LINE Official Account bubble", async () => {
    // Owner: "Floating widget = Line OA". Home mounts this widget whenever the
    // piece is on (homeV2WidgetOn); its content is what changed.
    render(
      createElement(HomeV2FloatingWidget, {
        bounds: { width: 390, height: 844, top: 128, bottom: 110 },
      }),
    );
    const bubble = await screen.findByTestId("home-v2-floating-widget-open");
    expect(bubble.getAttribute("aria-label")).toMatch(/LINE Official Account/);
  });
});
