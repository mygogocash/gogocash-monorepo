import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HomeHeroBanner } from "@mobile/account/homeBannerResource";

// Same seams as customer-home.render.test.tsx: device locale and observability
// are not the behaviour under test.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));
// The CMS answer is the input under test: banners, still loading, or none.
// (The hook's own resource handling is covered in home-hero-banners-empty.)
const promo = vi.hoisted(() => ({
  current: { banners: [] as readonly unknown[], loading: false },
  enabled: [] as boolean[],
}));
vi.mock("@mobile/screens/home/HomeV2HeroCarousel", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHomeV2PromoBanners: (enabled: boolean) => {
    promo.enabled.push(enabled);
    return enabled ? promo.current : { banners: [], loading: false };
  },
}));
const banner = (id: string): HomeHeroBanner => ({
  id,
  href: "/coupons",
  linkKind: "app",
  placement: "main",
  imageUri: `https://cdn.test/${id}.png`,
});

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

function renderHome(variant: "legacy" | "v2") {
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
              { value: variant },
              createElement(CustomerHomeScreen),
            ),
          ),
        ),
      ),
    ),
  );
}

const follows = (first: Element, second: Element) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  promo.current = { banners: [], loading: false };
  promo.enabled = [];
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

const LOCKED_CTA = "Pick a shop, then tap Shop Now";

describe("Home v2 composition", () => {
  it.each([320, 390, 430])(
    "with CMS banners: header, greeting band, ads carousel, cashback card, then the grid at %spx",
    (width) => {
      promo.current = { banners: [banner("a"), banner("b")], loading: false };
      setViewportWidth(width);
      renderHome("v2");
      const header = screen.getByTestId("home-v2-header");
      const ads = screen.getByTestId("home-v2-ads");
      const summary = screen.getByTestId("home-cashback-summary");
      const grid = screen.getByTestId("customer-service-launcher");
      expect(follows(header, ads)).toBe(true);
      expect(follows(ads, summary)).toBe(true);
      expect(follows(summary, grid)).toBe(true);
      // Banners render once, at the top — the old lower slot is gone.
      expect(screen.getAllByTestId("home-v2-hero-carousel")).toHaveLength(1);
      expect(ads.contains(screen.getByTestId("home-v2-hero-carousel"))).toBe(true);
      // The fallback band stays out while ads are live; the green greeting
      // band (owner 2026-09-27) sits between the header and the carousel.
      expect(screen.queryByTestId("home-v2-hero")).toBeNull();
      const greeting = screen.getByTestId("home-v2-greeting");
      expect(follows(header, greeting)).toBe(true);
      expect(follows(greeting, ads)).toBe(true);
      expect(screen.getByRole("heading", { name: "Hi!" })).toBeTruthy();
    },
  );

  it.each([320, 390, 430])(
    "with no CMS banners: the hero band returns (greeting and art only) at %spx",
    (width) => {
      setViewportWidth(width);
      renderHome("v2");
      const hero = screen.getByTestId("home-v2-hero");
      const summary = screen.getByTestId("home-cashback-summary");
      const grid = screen.getByTestId("customer-service-launcher");
      expect(follows(hero, summary)).toBe(true);
      expect(follows(summary, grid)).toBe(true);
      expect(follows(screen.getByTestId("home-v2-header"), hero)).toBe(true);
      expect(screen.getByText("Every shop starts here.")).toBeTruthy();
      expect(screen.queryByTestId("home-v2-ads")).toBeNull();
      expect(screen.queryByTestId("home-v2-hero-carousel")).toBeNull();
    },
  );

  it("holds the ads slot while the first CMS answer loads instead of flashing the band", () => {
    promo.current = { banners: [], loading: true };
    setViewportWidth(390);
    renderHome("v2");
    const ads = screen.getByTestId("home-v2-ads");
    expect(ads.contains(screen.getByRole("progressbar", { name: "Loading…" }))).toBe(true);
    expect(screen.queryByTestId("home-v2-hero")).toBeNull();
    expect(screen.getByTestId("customer-service-launcher")).toBeTruthy();
  });

  it.each([
    ["ads", { banners: [banner("a")], loading: false }],
    ["loading", { banners: [], loading: true }],
    ["no banners", { banners: [], loading: false }],
  ] as const)(
    "has no shop-pick CTA on v2 Home (founder removal 2026-09-27) and no Paste and Go primary (%s)",
    (_state, current) => {
      promo.current = current;
      setViewportWidth(390);
      renderHome("v2");
      expect(screen.queryByTestId("home-primary-shop-cta")).toBeNull();
      expect(screen.queryByRole("link", { name: LOCKED_CTA })).toBeNull();
      expect(screen.queryByText("Start shopping")).toBeNull();
      expect(screen.queryByRole("button", { name: "Paste and Go" })).toBeNull();
    },
  );

  it("swaps the header's language circle for the profile button", () => {
    setViewportWidth(390);
    renderHome("v2");
    const header = screen.getByTestId("home-v2-header");
    expect(header.contains(screen.getByRole("button", { name: "Profile" }))).toBe(true);
    expect(screen.queryByRole("button", { name: "Language and region" })).toBeNull();
  });

  it("asks for CMS banners only on the v2 phone shell", () => {
    setViewportWidth(390);
    renderHome("v2");
    expect(promo.enabled.length).toBeGreaterThan(0);
    expect(promo.enabled.every(Boolean)).toBe(true);
  });

  it("gives a guest the sign-in card, never an amount", () => {
    setViewportWidth(390);
    renderHome("v2");
    expect(
      screen.getByRole("button", { name: "Sign in to see your cashback" }),
    ).toBeTruthy();
    expect(screen.queryByText(/\d+\.\d{2}\s?(THB|USD)/)).toBeNull();
  });

  it("keeps the legacy phone header and never mounts v2 chrome on legacy", () => {
    promo.current = { banners: [banner("a")], loading: false };
    setViewportWidth(390);
    renderHome("legacy");
    expect(screen.queryByTestId("home-v2-header")).toBeNull();
    expect(screen.queryByTestId("home-v2-hero")).toBeNull();
    expect(screen.queryByTestId("home-v2-ads")).toBeNull();
    expect(screen.queryByTestId("home-v2-profile-button")).toBeNull();
    expect(screen.queryByTestId("customer-service-launcher")).toBeNull();
    expect(promo.enabled.some(Boolean)).toBe(false);
  });

  it("keeps desktop on the legacy composition even when the variant is v2", () => {
    promo.current = { banners: [banner("a")], loading: false };
    setViewportWidth(1280);
    renderHome("v2");
    expect(screen.queryByTestId("home-v2-header")).toBeNull();
    expect(screen.queryByTestId("home-v2-hero")).toBeNull();
    expect(screen.queryByTestId("home-v2-ads")).toBeNull();
    expect(screen.queryByTestId("home-v2-profile-button")).toBeNull();
    expect(promo.enabled.some(Boolean)).toBe(false);
  });
});
