import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Brand sections open the brand page (owner, 2026-10-11: "brand > brand page, shop > shop
 * page, product > product page"; queued "right after the shop page": Home's "ร้านยอดนิยม",
 * Profile's "Recommended for you" and the Shop tile). They show brands, so they open
 * Explore Brands (/brand), not the shops-only All shops page. Design mix only: today's
 * service registry keeps "/shops" for the live app.
 */
const nav = vi.hoisted(() => ({ push: vi.fn(), openService: vi.fn() }));

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX =
    "homeServiceGrid,homeSoonTags,homeIconsB,homeBankHeader,homeFavoriteShops,homePromotionsBelow,homeBannerCover,homeBankType,appTextRules,guideHome,guideProfile";
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: vi.fn() }),
  };
});
vi.mock("@mobile/screens/home/HomeServiceLauncher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/screens/home/HomeServiceLauncher")>();
  return { ...actual, useServiceNavigation: () => nav.openService };
});

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";
import type { GuideProfileItem } from "@mobile/screens/guide/profile/ProfileGuide";
const { ProfileGuidePage } = await import("@mobile/screens/guide/profile/ProfileGuide");

function withProviders(child: ReturnType<typeof createElement>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
            createElement(CustomerShellContext.Provider, { value: "legacy" }, child),
          ),
        ),
      ),
    ),
  );
}

/** The header row a section title sits in (title and its "See all" link). */
function sectionHeader(title: string): HTMLElement {
  return screen.getByText(title).parentElement as HTMLElement;
}

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

/** Phone width, as design-guide-home.render.test.tsx (the guide Home is a phone page). */
function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
  act(() => window.dispatchEvent(new Event("resize")));
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width, writable: true });
}

beforeEach(() => {
  nav.push.mockReset();
  nav.openService.mockReset();
  setViewportWidth(390);
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("Brand sections open the brand page", () => {
  it("Home > given 'Popular shops' (brands) > then See all opens Explore Brands", () => {
    // Read on first paint, as design-guide-home.render.test.tsx does (the sample shops
    // give way once the fixture resources settle).
    withProviders(createElement(CustomerHomeScreen));

    fireEvent.click(within(sectionHeader("Popular shops")).getByRole("link", { name: /See all/ }));

    expect(nav.push).toHaveBeenCalledWith("/brand");
  });

  it("Home > given the Shop service tile > then it opens Explore Brands", async () => {
    withProviders(createElement(CustomerHomeScreen));
    const grid = await screen.findByTestId("guide-home-services");

    fireEvent.click(within(grid).getByRole("button", { name: "Shop" }));

    expect(nav.openService).toHaveBeenCalledWith("/brand");
  });

  it("Profile > given 'Recommended for you' (brands) > then the heading opens Explore Brands", async () => {
    const identity = { amount: "0.00", currency: "THB", maskedId: "1234", name: "Member", userId: "user-1" };
    const items: GuideProfileItem[] = [{ beta: false, external: false, href: "/wallet", label: "My Wallet" }];
    withProviders(createElement(ProfileGuidePage, { identity, items, onLogout: () => {} }));
    await screen.findByText("Recommended for you");

    fireEvent.click(screen.getByRole("button", { name: /Recommended for you/ }));

    expect(nav.push).toHaveBeenCalledWith("/brand");
  });
});
