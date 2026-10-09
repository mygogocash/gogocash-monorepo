import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX =
    "homeServiceGrid,homeSoonTags,homeIconsB,homeBankHeader,homeQuestBadge,homeFavoriteShops,homePromotionsBelow,homeBannerCover,homeBankType,appTextRules";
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

describe("legacy Home in the local design mix: bank-style night drawing (owner, 2026-10-07)", () => {
  it("menu grid > given icons B are mixed in > then each tile is a simple icon on a round plate, not the coloured art", () => {
    setViewportWidth(390);
    renderLegacyHome();
    const grid = screen.getByTestId("customer-service-launcher");
    expect(grid.querySelector('[data-testid="service-bank-icon-shop"]')).not.toBeNull();
    expect(grid.querySelector('[data-testid="service-art-shop"]')).toBeNull();
  });

  it("menu grid > given GoLink and GoGoTrack are coming soon > then their tiles carry no Soon tag (still dimmed and spoken)", () => {
    // Owner, 2026-10-07: "remove the tag for both menu".
    setViewportWidth(390);
    renderLegacyHome();
    const grid = screen.getByTestId("customer-service-launcher");
    expect(grid.textContent).not.toContain("Soon");
    expect(screen.getByLabelText("GoLink, Coming soon")).toBeTruthy();
  });

  it("header > given the bank header is mixed in > then the trophy gives way to a day/night button, a bell and the profile picture", () => {
    setViewportWidth(390);
    renderLegacyHome();
    expect(screen.getByLabelText("Switch to night mode")).toBeTruthy();
    expect(screen.getByLabelText("Notifications")).toBeTruthy();
    expect(screen.getByTestId("home-v2-profile-button")).toBeTruthy();
    expect(screen.queryByTestId("home-v2-quest-badge")).toBeNull();
  });

  it("menu > given the bank menu > then the favourites tile reads the short name (owner, 2026-10-08: ร้านโปรด)", () => {
    setViewportWidth(390);
    renderLegacyHome();
    const grid = screen.getByTestId("customer-service-launcher");
    expect(grid.textContent).toContain("Favorite shops");
    expect(grid.textContent).not.toContain("Favorites");
  });

  it("header > given the bank header > then it has only day/night and the bell, with the bell last (owner, 2026-10-08)", () => {
    // The region bar is the one-time way to confirm a region; Profile keeps the setting.
    setViewportWidth(390);
    renderLegacyHome();
    const header = screen.getByTestId("home-bank-header-top");
    expect(screen.queryByLabelText("Language and region")).toBeNull();
    const buttons = [...header.querySelectorAll('[role="button"]')].map((el) => el.getAttribute("aria-label"));
    expect(buttons.slice(-2)).toEqual(["Switch to night mode", "Notifications"]);
  });

  it("header day/night button > given it is tapped in day mode > then the app turns to night mode", () => {
    setViewportWidth(390);
    renderLegacyHome();
    act(() => screen.getByLabelText("Switch to night mode").click());
    expect(screen.getByLabelText("Switch to day mode")).toBeTruthy();
  });

  it("favourite shops > given the member has none saved yet > then the row shows the empty card with an add button", () => {
    setViewportWidth(390);
    renderLegacyHome();
    const row = screen.getByTestId("home-favorite-shops");
    expect(row.textContent).toContain("My favorite shops");
    expect(row.textContent).toContain("No favorite brands yet");
  });

  it("promotions > given they move below > then the two small banners sit under a Promos heading, after the favourite shops", () => {
    setViewportWidth(390);
    renderLegacyHome();
    // The test shell paints the sample banners on first render only, so look right away.
    const promos = screen.getByTestId("home-promotions");
    expect(promos.textContent).toContain("Promos");
    expect(promos.querySelector('[data-testid="home-hero-side-row"]')).not.toBeNull();
    const favorites = screen.getByTestId("home-favorite-shops");
    expect(favorites.compareDocumentPosition(promos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sizes > given the bank sizes are mixed in > then text follows the bank apps in even numbers", () => {
    // Owner, 2026-10-07: "follow the bank with even numbers as text size".
    setViewportWidth(390);
    renderLegacyHome();
    const size = (el: Element | null | undefined) => (el ? getComputedStyle(el).fontSize : "missing");
    const leaf = (root: Element, text: string) =>
      [...root.querySelectorAll("div")].find((el) => el.children.length === 0 && el.textContent?.trim() === text);
    const promos = screen.getByTestId("home-promotions");
    expect(size(leaf(promos, "Promos"))).toBe("16px");
    expect(size([...promos.querySelectorAll("div")].find((el) => el.children.length === 0 && el.textContent?.includes("View all")))).toBe("14px");
    const header = screen.getByTestId("home-bank-header-top");
    // Owner, 2026-10-07: the greeting keeps its size (22); only the line under it follows the bank.
    expect(size(leaf(header, "Hi!"))).toBe("22px");
    expect(size(leaf(header, "Earn cashback with GoGoLink"))).toBe("12px");
    expect(size(leaf(screen.getByTestId("customer-service-launcher"), "Shop"))).toBe("12px");
    expect(size(leaf(screen.getByTestId("home-favorite-shops"), "No favorite brands yet"))).toBe("14px");
  });

  it("shapes > given the bank sizes are mixed in > then menu circles are 48 and header circles 36", () => {
    setViewportWidth(390);
    renderLegacyHome();
    expect(getComputedStyle(screen.getByTestId("service-bank-icon-shop")).width).toBe("48px");
    const widths = (el: Element) => [el, ...el.querySelectorAll("*")].map((node) => getComputedStyle(node).width);
    expect(widths(screen.getByLabelText("Notifications"))).toContain("36px");
    expect(widths(screen.getByTestId("home-v2-profile-button"))).toContain("36px");
  });
});
