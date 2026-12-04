import { createElement } from "react";
import { render } from "@testing-library/react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * รายการโปรด's Brands tab: a saved brand with no tint of its own takes the guide's
 * surface colour as its tint. SavedGuideScreen builds that list in a useMemo, so the
 * palette must be one of the memo's dependencies; a theme switch then rebuilds the list
 * with the night surface (#7426). The lists below keep one identity across renders, as
 * the app's hooks do, so only the theme can make the memo run again.
 */
// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use; night mode waits behind `guideDark`.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideDark";
});

const lists = vi.hoisted(() => {
  const plain = { cashback: "5%", category: "Fashion", href: "/shop/plain", id: "plain", name: "Plain" };
  const saved = () => ({
    isSaved: () => true,
    refresh: async () => undefined,
    refs: [] as string[],
    retry: () => undefined,
    status: "ready" as const,
    stores: [] as unknown[],
    toggle: () => undefined,
  });
  return {
    catalog: { data: [plain], retry: async () => undefined, status: "ready" as const },
    favorites: { favoriteBrands: [plain], favoriteIds: ["plain"] },
    live: { error: null, refresh: async () => undefined, retry: () => undefined, status: "ready" as const, stores: [] as unknown[] },
    product: saved(),
    shop: saved(),
    // Every brands list the screen hands to the view, in render order.
    shown: [] as Array<ReadonlyArray<{ id: string; tint?: string }>>,
  };
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }) };
});
vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: () => undefined };
});
vi.mock("@mobile/account/FavoriteBrandsProvider", () => ({ useFavoriteBrands: () => lists.favorites }));
vi.mock("@mobile/account/customerAccountResource", () => ({ useCustomerAccountResource: () => lists.catalog }));
vi.mock("@mobile/account/useSavedItems", () => ({ useSavedItems: (kind: "product" | "shop") => lists[kind] }));
vi.mock("@mobile/account/useDirectoryOfferBrowse", () => ({ useDirectoryOfferBrowse: () => lists.live }));
// The view itself is covered by design-guide-saved.render.test.tsx; here it records what the screen hands it.
vi.mock("@mobile/screens/guide/saved/SavedGuide", () => ({
  SavedGuide: (props: { brands: ReadonlyArray<{ id: string; tint?: string }> }) => {
    lists.shown.push(props.brands);
    return null;
  },
}));

import { GUIDE, GUIDE_DARK } from "@mobile/design/guide/guideTokens";
import { SavedGuideScreen } from "@mobile/screens/guide/saved/SavedGuideScreen";
import { ThemePreferenceOverride, ThemeProvider } from "@mobile/theme/ThemeProvider";

function inTheme(preference: "dark" | "light") {
  return createElement(ThemeProvider, {}, createElement(ThemePreferenceOverride, { preference }, createElement(SavedGuideScreen)));
}

const plainTint = () => lists.shown[lists.shown.length - 1]?.find((brand) => brand.id === "plain")?.tint;

beforeEach(() => {
  lists.shown.length = 0;
});

afterAll(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("รายการโปรด · brand tint follows the theme", () => {
  it("theme switch > given a saved brand with no tint > the day surface, then the night surface without a remount", () => {
    const { rerender } = render(inTheme("light"));
    expect(plainTint()).toBe(GUIDE.surface);

    rerender(inTheme("dark"));
    expect(plainTint()).toBe(GUIDE_DARK.surface);

    rerender(inTheme("light"));
    expect(plainTint()).toBe(GUIDE.surface);
  });
});
