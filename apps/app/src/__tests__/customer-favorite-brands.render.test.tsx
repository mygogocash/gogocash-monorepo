import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement, type PropsWithChildren } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerFavoriteBrandsScreen } from "@mobile/screens/CustomerFavoriteBrandsScreen";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

// Render coverage for the Favorite Brands screen (Wave B4 + live-catalog seam). The brand
// sections now flow through useCustomerAccountResource (resourceId "catalog"): the default
// "fixtures" data source returns webFavoriteBrandsPage.recentBrands synchronously, so every
// assertion below sees the same parity rows as before — but useQuery mounts unconditionally,
// so the screen needs a QueryClientProvider (same pattern as the wallet/referral suites).
// useCopy is stubbed to a passthrough by the render config.
function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        FavoriteBrandsProvider,
        {},
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(CustomerFavoriteBrandsScreen),
        ),
      ),
    ),
  );
}

// Beyond MOUNTING, we read the screen source to assert a behavior/source signal for the
// Wave-B treatments that actually apply to THIS screen:
//   * hitSlop on the icon-only back chevron (the ChevronLeft top-bar control) so its tap
//     target is comfortable on touch — matches the B-cluster "icon-only buttons" rule.
//   * numberOfLines on the hero title, which can overflow under Thai (longer strings) —
//     the Thai-truncation pass. (Brand-card names already carry numberOfLines={2}.)
// Treatments intentionally NOT applied here are documented in the assertions below:
//   * NO Skeleton / RefreshControl: the screen renders from a static fixture const, not an
//     async resource with a refetch, so there is nothing to refresh or skeleton.
//   * NO KeyboardAwareScreen: the screen has no text inputs.
// The favorite ♥ toggle IS now interactive (the upgraded brand-color card): tapping a card's
// heart saves/unsaves the brand into the Favorites section via local state — covered by the
// fireEvent tests below (the empty state appears once every saved brand is removed).
const screenSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerFavoriteBrandsScreen.tsx"),
  "utf8",
);
const heroSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../components/FavoriteBrandsHero.tsx"),
  "utf8",
);

// Owns the back bar for every Profile sub-page; this page joined them 2026-08-14.
const frameSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../components/ProfileSubPageFrame.tsx"),
  "utf8",
);

describe("CustomerFavoriteBrandsScreen (render)", () => {
  it("mounts without throwing", () => {
    expect(() => renderScreen()).not.toThrow();
  });

  it("renders the page + hero copy from the fixture", () => {
    renderScreen();
    // Hero redesign 2026-07-11: the title renders exactly ONCE — top bar on
    // mobile, 32pt page title on desktop — never both (the old duplicate). -> appears multiple times.
    expect(screen.getAllByText("Favorite Brands").length).toBe(1);
    expect(screen.getByText("Find Your Brands")).toBeTruthy();
    expect(screen.getByText("Recently Visited Brands")).toBeTruthy();
  });

  it("renders seeded brand names from the fixture", () => {
    renderScreen();
    // Grocery Galaxy is in the recent grid AND the favorites section (pre-saved).
    expect(screen.getAllByText("Grocery Galaxy").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Orbit Airways")).toBeTruthy();
  });

  /*
   * #1415 — the member's own saved list leads.
   *
   * This page is reached by tapping "Favorite Brands"; opening it on a
   * suggestions grid buried the thing that was asked for below the fold. The
   * saved section is also where the empty state lives, so a member with nothing
   * saved had to scroll to find out why.
   *
   * Asserted by DOCUMENT POSITION — both sections rendered before this change
   * too, so only order can regress.
   */
  it("shows Your Favorite Brands above the suggestions grid", () => {
    renderScreen();
    const saved = screen.getByText("Your Favorite Brands");
    const suggestions = screen.getByText("Recently Visited Brands");

    expect(
      saved.compareDocumentPosition(suggestions) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("heart toggle saves a Recently Visited brand into the Favorites section", () => {
    renderScreen();
    // Pocket Pantry is in Recently Visited but NOT pre-saved → appears once.
    expect(screen.getAllByText("Pocket Pantry").length).toBe(1);
    // The brand appears with a favorite heart in more than one home section
    // (Top Brands + promo rails since #263) — any heart saves the brand.
    fireEvent.click(screen.getAllByLabelText("Save brand: Pocket Pantry")[0]);
    // After saving, it also renders in the Favorites section → twice.
    expect(screen.getAllByText("Pocket Pantry").length).toBe(2);
  });

  it("shows the empty state once every saved brand is removed", () => {
    renderScreen();
    // Two brands are pre-saved (Grocery Galaxy, Glow Theory); remove both via their hearts.
    fireEvent.click(screen.getAllByLabelText("Remove from saved brands: Grocery Galaxy")[0]);
    fireEvent.click(screen.getAllByLabelText("Remove from saved brands: Glow Theory")[0]);
    expect(screen.getByText("No saved brands yet")).toBeTruthy();
  });

  it("reflects a brand saved from home when the favorites screen mounts under the same provider", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const SharedProviders = ({ children }: PropsWithChildren) =>
      createElement(
        LocaleProvider,
        {},
        createElement(
          ToastProvider,
          {},
          createElement(
            FavoriteBrandsProvider,
            {},
            createElement(QueryClientProvider, { client: queryClient }, children),
          ),
        ),
      );

    const { rerender } = render(createElement(CustomerHomeScreen), { wrapper: SharedProviders });
    // The brand appears with a favorite heart in more than one home section
    // (Top Brands + promo rails since #263) — any heart saves the brand.
    fireEvent.click(screen.getAllByLabelText("Save brand: Pocket Pantry")[0]);
    rerender(createElement(CustomerFavoriteBrandsScreen));
    expect(screen.getAllByText("Pocket Pantry").length).toBeGreaterThanOrEqual(2);
  });
});

describe("CustomerFavoriteBrandsScreen — Wave B treatments (source signals)", () => {
  it("gives the icon-only back chevron a hitSlop for a comfortable tap target", () => {
    // The back chevron moved into ProfileSubPageFrame on 2026-08-14 along with the rest
    // of the page frame, so the 26px icon's tap target is guaranteed where it is drawn.
    // The guarantee is unchanged: an icon-only control still reaches 44pt.
    expect(frameSource).toContain("hitSlop");
  });

  it("truncates the hero title with numberOfLines so Thai copy does not overflow", () => {
    // Anchor the assertion to the hero title style so it tracks the real element, not just
    // the brand-card names that already truncate. (Hero extracted 2026-07-11.)
    expect(heroSource).toMatch(/numberOfLines=\{1\}[\s\S]*?styles\.heroTitle/);
  });

  it("cards ARE the shared BrandCard (design alignment, final form)", () => {
    // Design feedback 2026-07-10/11: after two rounds of mirroring the shared
    // card by hand, the favorites grid now renders the real BrandCard — the
    // anatomy can no longer drift because there is nothing to mirror.
    expect(screenSource).toContain("<BrandCard");
    expect(screenSource).toContain("getScaledCompactBrandCardMetrics");
    expect(screenSource).not.toContain("FavoriteBrandCard");
  });
});

// #1864 — the saved-brands empty block adopts the shared CustomerRouteState.
// Zero-state (nothing saved) keeps the invite copy and the heart badge (via the
// icon prop — founder-approved artwork, not the variant's default inbox glyph);
// a search that matches nothing gets the distinct no-results answer plus a
// clear-search reset wired from the consumer (the bar owns no filter state).
describe("favorite brands — zero-state vs no-results (#1864)", () => {
  function clearPreSaved() {
    fireEvent.click(screen.getAllByLabelText("Remove from saved brands: Grocery Galaxy")[0]);
    fireEvent.click(screen.getAllByLabelText("Remove from saved brands: Glow Theory")[0]);
  }

  it("zero-state > shows the invite copy and heart badge, without a reset it cannot use", () => {
    renderScreen();
    clearPreSaved();
    expect(screen.getByText("No saved brands yet")).toBeTruthy();
    expect(
      screen.getByText("Tap the heart on a brand to save it here for quick access."),
    ).toBeTruthy();
    expect(screen.getByTestId("favorites-empty-heart")).toBeTruthy();
    expect(screen.queryByText("No brands match")).toBeNull();
    expect(screen.queryByText("Clear search")).toBeNull();
  });

  it("no-results > a search that matches nothing shows distinct copy, not the zero-state lie", () => {
    renderScreen();
    fireEvent.change(screen.getByPlaceholderText("Search brands"), {
      target: { value: "zzz-no-match" },
    });
    expect(screen.getByText("No brands match")).toBeTruthy();
    expect(screen.getByText("Try a different brand name.")).toBeTruthy();
    // Two brands ARE saved — "No saved brands yet" would be a lie.
    expect(screen.queryByText("No saved brands yet")).toBeNull();
  });

  it("no-results > clear search brings the saved brands back", () => {
    renderScreen();
    fireEvent.change(screen.getByPlaceholderText("Search brands"), {
      target: { value: "zzz-no-match" },
    });
    expect(screen.getByText("No brands match")).toBeTruthy();

    fireEvent.click(screen.getByText("Clear search"));

    expect(screen.queryByText("No brands match")).toBeNull();
    expect(screen.getAllByText("Grocery Galaxy").length).toBeGreaterThanOrEqual(1);
    expect(
      (screen.getByPlaceholderText("Search brands") as HTMLInputElement).value,
    ).toBe("");
  });
});
