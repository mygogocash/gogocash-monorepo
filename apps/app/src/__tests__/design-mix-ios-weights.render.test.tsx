import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX =
    "homeServiceGrid,homeSoonTags,homeIconsB,homeBankHeader,homeFavoriteShops,homePromotionsBelow,homeBannerCover,homeBankType,homeFlashSale,homeDailyRewards,iosTextWeights";
  process.env.EXPO_PUBLIC_ENABLE_GOLINK = "1";
  process.env.EXPO_PUBLIC_ENABLE_FLASH_SALE = "1";
  process.env.EXPO_PUBLIC_ENABLE_DAILY_CHECKIN = "1";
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

describe("legacy Home in the local design mix: iPhone text weights (owner, 2026-10-07)", () => {
  const weight = (el: Element | null | undefined) => (el ? getComputedStyle(el).fontWeight : "missing");
  const leaf = (root: Element, text: string) =>
    [...root.querySelectorAll("div")].find((el) => el.children.length === 0 && el.textContent?.trim() === text);

  it("header > given iPhone weights are mixed in > then the greeting is Bold and the line under it Regular", () => {
    setViewportWidth(390);
    renderLegacyHome();
    const header = screen.getByTestId("home-bank-header-top");
    expect(weight(leaf(header, "Hi!"))).toBe("700");
    expect(weight(leaf(header, "Earn cashback with GoGoLink"))).toBe("400");
  });

  it("sheet > given iPhone weights are mixed in > then menu words are Medium, section titles Bold, card titles SemiBold", async () => {
    setViewportWidth(390);
    renderLegacyHome();
    expect(weight(leaf(screen.getByTestId("customer-service-launcher"), "Shop"))).toBe("500");
    expect(weight(leaf(screen.getByTestId("home-promotions"), "Promos"))).toBe("700");
    expect(weight(leaf(screen.getByTestId("home-favorite-shops"), "No favorite brands yet"))).toBe("600");
    const bar = await screen.findByTestId("home-v2-flash-sale-bar");
    expect(weight(leaf(bar, "Flash Sale"))).toBe("600");
    await screen.findByTestId("daily-rewards-track");
    const dailyTitle = [...document.querySelectorAll('[role="heading"]')].find(
      (el) => el.textContent?.trim() === "Daily Rewards",
    );
    expect(weight(dailyTitle)).toBe("600");
  });
});

