import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * /favorite on the v2 shell (GoFood "My favorites"): the member's saved list
 * from the server favorites endpoint (#1414), a live count, in-memory search,
 * heart-off removes the row, the zero state's Browse shops CTA, and "Brands to
 * explore" in place of the old visit-history heading (D4).
 */

type FavoriteRowFixture = {
  id: string;
  name: string;
  category: string;
  cashback: string;
  href: string;
  showGrabCoupon: boolean;
  expireInDays: number | null;
  logo?: string;
  tint: string;
};

const favorites = vi.hoisted(() => ({
  brands: null as FavoriteRowFixture[] | null,
  ids: [] as string[],
  toggle: vi.fn(),
}));

const nav = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => false),
  dismissTo: vi.fn(),
  navigate: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

const layoutCalls = vi.hoisted(() => [] as string[]);

const auth = vi.hoisted(() => ({ isAuthed: true, ready: true }));

vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  usePathname: () => "/favorite",
  useRouter: () => nav,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => auth,
}));

// The render stub for reanimated has no layout-animation builders; record the
// chain so the tokened exit / layout transitions stay pinned.
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const builder = (name: string) => {
    const chain = {
      duration: (ms: number) => {
        layoutCalls.push(`${name}.duration(${ms})`);
        return chain;
      },
      easing: () => chain,
      reduceMotion: (mode: string) => {
        layoutCalls.push(`${name}.reduceMotion(${mode})`);
        return chain;
      },
    };
    return chain;
  };
  return { ...actual, FadeOut: builder("FadeOut"), LinearTransition: builder("LinearTransition") };
});

// A controllable FavoriteBrandsProvider: the server list and saved ids are set
// per test, and toggles flip the ids like the real optimistic path does.
vi.mock("@mobile/account/FavoriteBrandsProvider", async () => {
  const React = await import("react");
  type Value = {
    favoriteBrands: FavoriteRowFixture[] | null;
    favoriteIds: string[];
    isFavorite: (id: string) => boolean;
    toggleFavorite: (id: string, options?: { sourceSection?: string }) => void;
  };
  const Context = React.createContext<Value | null>(null);
  function FavoriteBrandsProvider({ children }: { children?: ReactNode }) {
    const [ids, setIds] = React.useState<string[]>(() => [...favorites.ids]);
    const value = React.useMemo<Value>(
      () => ({
        favoriteBrands: favorites.brands,
        favoriteIds: ids,
        isFavorite: (id) => ids.includes(id),
        toggleFavorite: (id, options) => {
          favorites.toggle(id, options);
          setIds((previous) =>
            previous.includes(id) ? previous.filter((entry) => entry !== id) : [...previous, id],
          );
        },
      }),
      [ids],
    );
    return React.createElement(Context.Provider, { value }, children);
  }
  function useFavoriteBrands(): Value {
    const value = React.useContext(Context);
    if (!value) throw new Error("useFavoriteBrands must be used within <FavoriteBrandsProvider>");
    return value;
  }
  return { FavoriteBrandsProvider, INITIAL_FAVORITE_OFFER_IDS: [], useFavoriteBrands };
});

import FavoriteRoute from "../../app/favorite";
import {
  registerAnalyticsAdapter,
  resetAnalyticsSessionId,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import {
  _resetConsentCacheForTesting,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";
import { FavoritesV2Screen } from "@mobile/screens/v2/favorite/FavoritesV2Screen";
import { resetFavoritesV2Entrance } from "@mobile/screens/v2/favorite/favoritesV2Motion";

function brand(overrides: Partial<FavoriteRowFixture> & { id: string; name: string }): FavoriteRowFixture {
  return {
    category: "Marketplace",
    cashback: "5%",
    href: `/shop/${overrides.id}`,
    showGrabCoupon: false,
    expireInDays: null,
    tint: "#1D4ED8",
    ...overrides,
  };
}

const SHOPEE = brand({ id: "offer-shopee", name: "Shopee", cashback: "3.5%" });
const LAZADA = brand({ id: "offer-lazada", name: "Lazada", category: "Fashion" });

const capture = vi.fn();

function withShell(children: ReactNode, variant: "v2" | "legacy" = "v2") {
  return (
    <ToastProvider>
      {/* The render harness mounts the real provider before this file's mock
          registers, so the mocked one is mounted here, closest to the screen. */}
      <FavoriteBrandsProvider>
        <CustomerShellContext.Provider value={variant}>{children}</CustomerShellContext.Provider>
      </FavoriteBrandsProvider>
    </ToastProvider>
  );
}

function renderScreen() {
  return render(withShell(<FavoritesV2Screen />));
}

beforeEach(async () => {
  favorites.brands = null;
  favorites.ids = [];
  favorites.toggle.mockReset();
  for (const fn of Object.values(nav)) fn.mockReset();
  nav.canGoBack.mockReturnValue(false);
  auth.isAuthed = true;
  auth.ready = true;
  resetFavoritesV2Entrance();
  capture.mockReset();
  _resetConsentCacheForTesting();
  resetAnalyticsSessionId();
  unregisterAnalyticsAdapter("PH");
  await writeGranularConsent({ product_analytics: true });
  registerAnalyticsAdapter({ name: "PH", track: (event, props) => capture(event, props) });
});

afterEach(() => {
  unregisterAnalyticsAdapter("PH");
});

describe("FavoritesV2Screen — saved list", () => {
  it("lists the server favorites (#1414) under the title card with their real count", () => {
    favorites.brands = [SHOPEE, LAZADA];
    favorites.ids = ["offer-shopee", "offer-lazada"];
    renderScreen();

    const card = screen.getByTestId("favorites-v2-title-card");
    expect(within(card).getByRole("heading", { name: "Favorite Brands" })).toBeTruthy();
    expect(screen.getByTestId("favorites-v2-count").textContent).toBe("2 saved");

    const list = screen.getByTestId("favorites-v2-list");
    expect(
      within(list).getByRole("link", { name: "Shopee – Up to 3.5% cashback" }),
    ).toBeTruthy();
    expect(within(list).getByRole("link", { name: "Lazada – Up to 5% cashback" })).toBeTruthy();
    // Every saved row carries its filled heart (the remove control).
    expect(screen.getByRole("button", { name: "Remove from saved brands: Shopee" })).toBeTruthy();
    // One rule per row (its own dashed hairline): no extra divider between rows.
    for (const slot of Array.from(list.children)) {
      expect(slot.children).toHaveLength(1);
      expect(slot.firstElementChild?.getAttribute("data-testid")).toMatch(/^shop-row-v2-/);
    }
  });

  it("falls back to the catalog intersection when there is no server list (fixtures)", () => {
    favorites.ids = ["brand-grocery-galaxy-1001", "brand-glow-theory-1005"];
    renderScreen();

    const list = screen.getByTestId("favorites-v2-list");
    expect(within(list).getAllByRole("link").map((link) => link.getAttribute("aria-label"))).toEqual([
      // Grab Coupon is the fixture row's own flag, never an invented tag.
      "Grocery Galaxy – Grab Coupon, Up to 12.5% cashback",
      "Glow Theory – Grab Coupon, Up to 14.0% cashback",
    ]);
    expect(screen.getByTestId("favorites-v2-count").textContent).toBe("2 saved");
  });

  it("filters by name or category in memory, then answers a dead-end search with Clear search", () => {
    favorites.brands = [SHOPEE, LAZADA];
    favorites.ids = ["offer-shopee", "offer-lazada"];
    renderScreen();

    const search = screen.getByLabelText("Search brands");
    fireEvent.change(search, { target: { value: "FASH" } });
    const list = screen.getByTestId("favorites-v2-list");
    expect(within(list).getAllByRole("link")).toHaveLength(1);
    expect(within(list).getByRole("link", { name: /^Lazada/ })).toBeTruthy();
    // The count is the saved list, not the filtered view.
    expect(screen.getByTestId("favorites-v2-count").textContent).toBe("2 saved");

    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.queryByTestId("favorites-v2-list")).toBeNull();
    expect(screen.getByText("No brands match")).toBeTruthy();
    expect(screen.getByText("Try a different brand name.")).toBeTruthy();
    expect(screen.queryByText("No saved brands yet")).toBeNull();

    fireEvent.click(screen.getByTestId("favorites-v2-clear-search"));
    expect(within(screen.getByTestId("favorites-v2-list")).getAllByRole("link")).toHaveLength(2);
  });

  it("un-hearting removes the row, drops the count and toggles with sourceSection favorites", async () => {
    favorites.brands = [SHOPEE, LAZADA];
    favorites.ids = ["offer-shopee", "offer-lazada"];
    renderScreen();

    fireEvent.click(screen.getByRole("button", { name: "Remove from saved brands: Shopee" }));

    expect(favorites.toggle).toHaveBeenCalledWith("offer-shopee", { sourceSection: "favorites" });
    await waitFor(() => expect(screen.queryByRole("link", { name: /^Shopee/ })).toBeNull());
    expect(screen.getByRole("link", { name: /^Lazada/ })).toBeTruthy();
    expect(screen.getByTestId("favorites-v2-count").textContent).toBe("1 saved");
  });

  it("removes rows with the tokened fade-out and closes the gap on the tokened transition", () => {
    favorites.brands = [SHOPEE];
    favorites.ids = ["offer-shopee"];
    layoutCalls.length = 0;
    renderScreen();

    expect(layoutCalls).toEqual(
      expect.arrayContaining([
        "FadeOut.duration(140)",
        "FadeOut.reduceMotion(system)",
        "LinearTransition.duration(220)",
        "LinearTransition.reduceMotion(system)",
      ]),
    );
  });

  it("opens a saved brand with brand_detail_opened from 'favorites' and no destination URL", () => {
    favorites.brands = [SHOPEE];
    favorites.ids = ["offer-shopee"];
    renderScreen();

    fireEvent.click(screen.getByRole("link", { name: /^Shopee/ }));

    const opened = capture.mock.calls.filter(([event]) => event === "brand_detail_opened");
    expect(opened).toHaveLength(1);
    expect(opened[0]?.[1]).toMatchObject({ source_section: "favorites" });
    expect(JSON.stringify(opened[0]?.[1])).not.toMatch(/https?:|\/shop\//);
  });

  it("never draws a rate line for a rate that is not real", () => {
    favorites.brands = [brand({ id: "offer-zero", name: "Zero Mart", cashback: "0%" })];
    favorites.ids = ["offer-zero"];
    renderScreen();

    const link = screen.getByRole("link", { name: "Zero Mart" });
    expect(within(link).queryByTestId("shop-row-v2-rate")).toBeNull();
    expect(link.textContent).not.toContain("0%");
  });
});

describe("FavoritesV2Screen — empty and explore", () => {
  it("nothing saved: the favorite art, the existing copy and Browse shops back to the tab navigator", () => {
    favorites.brands = [];
    favorites.ids = [];
    renderScreen();

    const empty = screen.getByTestId("favorites-v2-empty");
    expect(within(empty).getByTestId("service-art-favorite")).toBeTruthy();
    expect(within(empty).getByRole("heading", { name: "No saved brands yet" })).toBeTruthy();
    expect(
      within(empty).getByText("Tap the heart on a brand to save it here for quick access."),
    ).toBeTruthy();
    // Nothing to search and nothing to count.
    expect(screen.queryByLabelText("Search brands")).toBeNull();
    expect(screen.queryByTestId("favorites-v2-count")).toBeNull();

    fireEvent.click(within(empty).getByRole("button", { name: "Browse shops" }));
    expect(nav.dismissTo).toHaveBeenCalledWith("/shops");
    expect(nav.push).not.toHaveBeenCalledWith("/shops");
  });

  it("shows 'Brands to explore' from the catalog page and never 'Recently Visited'", () => {
    favorites.brands = [SHOPEE];
    favorites.ids = ["offer-shopee"];
    renderScreen();

    const explore = screen.getByTestId("favorites-v2-explore");
    expect(within(explore).getByRole("heading", { name: "Brands to explore" })).toBeTruthy();
    const rail = within(explore).getByTestId("favorites-v2-explore-rail");
    expect(within(rail).getAllByRole("link").map((link) => link.getAttribute("aria-label"))).toEqual([
      "Grocery Galaxy, Grab Coupon, Up to 12.5%",
      "Pocket Pantry, Grab Coupon, Up to 10.0%",
      "Orbit Airways, Up to 8.5%",
      "Glow Theory, Grab Coupon, Up to 14.0%",
    ]);
    expect(screen.queryByText(/Recently Visited/)).toBeNull();
    // The invite shortcut stays at the bottom.
    expect(screen.getByLabelText("Share and Invite Friends")).toBeTruthy();
  });

  it("See all opens the shop list through the tab navigator", () => {
    favorites.brands = [SHOPEE];
    favorites.ids = ["offer-shopee"];
    renderScreen();

    fireEvent.click(
      within(screen.getByTestId("favorites-v2-explore")).getByRole("button", { name: "See all" }),
    );
    expect(nav.dismissTo).toHaveBeenCalledWith("/shops");
  });
});

describe("FavoritesV2Screen — chrome", () => {
  it("draws the decorative band hidden from assistive tech, with a labelled back circle", () => {
    favorites.brands = [];
    renderScreen();

    const art = screen.getByTestId("favorites-v2-band-art");
    expect(art.getAttribute("aria-hidden")).toBe("true");
    const back = screen.getByRole("button", { name: "Back: Favorite Brands" });
    fireEvent.click(back);
    expect(nav.replace).toHaveBeenCalledWith("/profile");

    nav.canGoBack.mockReturnValue(true);
    fireEvent.click(back);
    expect(nav.back).toHaveBeenCalledTimes(1);
  });

  it("keeps the one v2 dock with no tab selected on /favorite", () => {
    favorites.brands = [];
    renderScreen();

    expect(screen.getAllByTestId("customer-bottom-nav-bar")).toHaveLength(1);
    for (const name of ["Home", "GoGoLink", "Quest", "Activity"]) {
      expect(screen.getByRole("button", { name }).getAttribute("aria-selected")).not.toBe("true");
    }
  });
});

describe("app/favorite.tsx", () => {
  it("renders the v2 screen for a signed-in member on the v2 shell", async () => {
    favorites.brands = [];
    render(withShell(<FavoriteRoute />, "v2"));
    await act(async () => undefined);
    expect(screen.getByTestId("favorites-v2-screen")).toBeTruthy();
  });

  it("keeps the legacy screen on the legacy shell", async () => {
    favorites.ids = ["brand-grocery-galaxy-1001"];
    render(withShell(<FavoriteRoute />, "legacy"));
    await act(async () => undefined);
    expect(screen.queryByTestId("favorites-v2-screen")).toBeNull();
    expect(screen.getByText("Find Your Brands")).toBeTruthy();
  });

  it("guards before branching: a guest renders neither screen", () => {
    auth.isAuthed = false;
    render(withShell(<FavoriteRoute />, "v2"));
    expect(screen.queryByTestId("favorites-v2-screen")).toBeNull();
    expect(screen.queryByText("Find Your Brands")).toBeNull();
  });
});
