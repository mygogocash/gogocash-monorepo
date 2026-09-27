import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// CustomerHomeScreen reaches expo-localization (via the desktop header ->
// CustomerLocaleRegionControl -> i18n/LocaleProvider) and statically pulls in
// @mobile/observability/client (-> @sentry/react-native -> the real Flow-typed
// react-native that the render harness aliases away everywhere EXCEPT that
// un-aliased Sentry path). Neither device locale nor observability is the
// behavior under test, so mock both at the seam — the same pattern the
// customer-auth / customer-profile render tests use.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { readHomeSources } from "../test-support/homeSource";

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

// Wave B (B4) per-screen UX adoption for the discovery/home landing screen. This is
// the RENDER suite: it MOUNTS the screen (react-native -> react-native-web, happy-dom)
// at BOTH the mobile and desktop layout widths to prove the highest-parity-risk screen
// still renders after the additive changes, AND reads the screen source to assert the
// applied Wave-A-aligned treatment.
//
// ONLY the Thai-truncation pass is adopted here (additive `numberOfLines` +
// `ellipsizeMode` props on overflow-prone titles/pills). Pull-to-refresh, Skeleton,
// KeyboardAwareScreen, and copy haptics/toast are intentionally NOT adopted — see the
// agent report for the per-treatment rationale (no resource/refetch, no
// CustomerAccountResourceState loading delegation, no text-input form, no copy action).
const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");
const homeSource = readHomeSources(mobileRoot);
const brandCardSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../components/BrandCard.tsx"),
  "utf8"
);

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
  act(() => window.dispatchEvent(new Event("resize")));
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

// HomeHeroBanners now reads banners via useCustomerAccountResource (useQuery),
// so the screen must mount inside a QueryClientProvider. In fixtures mode (default)
// the query stays disabled and banners come from webHomeHeroBanners.
function renderHome(variant: "legacy" | "v2" = "legacy") {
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
          createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerShellContext.Provider, { value: variant }, createElement(CustomerHomeScreen))),
        ),
      ),
    ),
  );
}

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("CustomerHomeScreen (render)", () => {
  it("mounts the mobile layout without throwing", () => {
    // < 1024 => getResponsiveHomeLayoutMetrics().isDesktop === false: sticky search,
    // BrowseShortcuts pills, Top Brands / promo sections, and the bottom nav render.
    setViewportWidth(390);
    expect(() => renderHome()).not.toThrow();
  });

  it("mounts the desktop layout without throwing", () => {
    // >= 1024 => isDesktop branch: desktop header chrome + capped content sections.
    setViewportWidth(1280);
    expect(() => renderHome()).not.toThrow();
  });

  it("favorites a Top Brands card on heart press (and the press does not navigate)", () => {
    // size="L" Top Brands always expose a heart; promo rails also get
    // showFavoriteHeart (#253 partial), so several Save brand buttons exist.
    // Pressing one flips that brand to favorited in place — must NOT navigate.
    setViewportWidth(1280);
    renderHome();
    const saveButtons = screen.queryAllByRole("button", { name: /^Save brand:/ });
    expect(saveButtons.length).toBeGreaterThan(0);
    const brand = (saveButtons[0].getAttribute("aria-label") ?? "").replace(/^Save brand:\s*/, "");
    fireEvent.click(saveButtons[0]);
    expect(
      screen.getAllByRole("button", { name: `Remove from saved brands: ${brand}` }).length,
    ).toBeGreaterThan(0);
  });
});

describe("CustomerHomeScreen — pull-to-refresh (source signals)", () => {
  it("wires RefreshControl to the public catalog refetch hook on home scroll views", () => {
    expect(homeSource).toContain("RefreshControl");
    expect(homeSource).toContain("usePublicCatalogPullToRefresh");
    expect(homeSource).toContain("refreshControl={homeRefreshControl}");
  });
});

describe("CustomerHomeScreen — Wave B Thai-truncation pass (source signals)", () => {
  it("caps the previously-unbounded section titles and category pills with numberOfLines", () => {
    // Before this pass, sectionTitle / sectionTitleSmall / shortcutText /
    // desktopCategoryNavText rendered with no line cap, so a longer Thai translation
    // could overflow its single-line row. Each gets a numberOfLines cap. The screen
    // has 7 baseline numberOfLines props (shared BrandCard title + cashback caption,
    // coupon label, compact logo-fallback, plus bottom-nav labels); the truncation
    // pass adds at least 4 more (the four styles named above). Baseline dropped from
    // 9 to 7 when the large/compact cards were unified into one BrandCard, which
    // de-duplicated the title + caption markup without changing runtime capping.
    const numberOfLinesCount =
      (homeSource.match(/numberOfLines=\{/g) ?? []).length +
      (brandCardSource.match(/numberOfLines=\{/g) ?? []).length;
    expect(numberOfLinesCount).toBeGreaterThanOrEqual(10);
  });

  it("sets ellipsizeMode so clamped Thai labels show a trailing ellipsis", () => {
    expect(homeSource).toContain('ellipsizeMode="tail"');
  });

  it("caps the Top Brands / promo section titles specifically", () => {
    // styles.sectionTitle is the "Top Brands" heading; styles.sectionTitleSmall is each
    // promo section heading. The numberOfLines prop must sit on the SAME <Text> as the
    // style (no intervening "<Text" between them) so the assertion can't be satisfied by
    // an unrelated capped Text earlier in the file.
    expect(homeSource).toMatch(/numberOfLines=\{1\}(?:(?!<Text)[\s\S])*?style=\{styles\.sectionTitle\}/);
    expect(homeSource).toMatch(
      /numberOfLines=\{1\}(?:(?!<Text)[\s\S])*?style=\{styles\.sectionTitleSmall\}/
    );
  });

  it("caps the browse/category shortcut pill label", () => {
    expect(homeSource).toMatch(/numberOfLines=\{1\}(?:(?!<Text)[\s\S])*?style=\{styles\.shortcutText\}/);
  });
});

describe("CustomerHomeScreen — Wave 2 mobile-friendly P0 (source signals)", () => {
  it("home search chrome > given dark mode > then the pill copy stays muted and the hint uses the placeholder token", () => {
    expect(homeSource).toMatch(/searchText:[\s\S]*?color: colors\.muted/);
    expect(homeSource).toContain("placeholderTextColor={colors.placeholder}");
    expect(homeSource).not.toMatch(
      /placeholderTextColor=\{pickThemed\(colors, "rgba\(92, 114, 107, 0\.55\)", colors\.textSoft\)\}/,
    );
  });

  it("gives the sub-44px GoLink info icon button a hitSlop so the tap target reaches 44px", () => {
    expect(homeSource).toMatch(/hitSlop=\{10\}[\s\S]*?styles\.desktopGoLinkInfoButton/);
  });
});

describe("BrandCard — favorite heart (source signals)", () => {
  it("uses GoGoCash primary brand colors for the large-card heart, not danger red", () => {
    expect(brandCardSource).toContain("colors.primary");
    expect(brandCardSource).toContain("colors.primaryDark");
    expect(brandCardSource).not.toContain("colors.danger");
    expect(brandCardSource).toContain("useFavoriteBrands");
    expect(brandCardSource).toContain("resolveFavoriteOfferId");
  });
});


describe("CustomerHomeScreen v2 composition", () => {
  it.each([320, 390, 430, 768])("mounts one dock, services and real search at %spx", (width) => {
    setViewportWidth(width);
    renderHome("v2");
    expect(screen.getByTestId("customer-service-launcher")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Activity" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Search brands, stores, products, and cashback offers" })).toBeTruthy();
    expect(screen.queryByTestId("home-hero-side-row")).toBeNull();
    expect(screen.queryByTestId("mobile-tablet-golink-sheet-toggle")).toBeNull();
  });
  it("retains desktop composition even when the launch variant is v2", () => {
    setViewportWidth(1280);
    renderHome("v2");
    expect(screen.queryByTestId("customer-service-launcher")).toBeNull();
    expect(screen.queryByTestId("home-cashback-summary")).toBeNull();
  });
});
