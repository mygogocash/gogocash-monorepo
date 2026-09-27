import { createElement, useMemo, type ReactNode } from "react";
import type { ScrollView } from "react-native";
import { useAnimatedRef } from "react-native-reanimated";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  push: vi.fn(),
  authed: true,
  ready: true,
  session: null as Record<string, string> | null,
}));
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ push: state.push, navigate: state.push }),
  };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: state.ready, isAuthed: state.authed }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => state.session,
}));
// The region notice has its own suite; here it is a slot that proves where
// it mounts and that its "Change" still reaches the language & region sheet.
vi.mock("@mobile/screens/home/DetectedRegionBanner", () => ({
  DetectedRegionBanner: ({ onChangePress }: { onChangePress: () => void }) => (
    <button onClick={onChangePress} type="button">
      Change region
    </button>
  ),
}));

import type { HomeHeroBanner } from "@mobile/account/homeBannerResource";
import type { TopBrandCard } from "@mobile/account/topBrandResource";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { createHomeScreenStyles } from "@mobile/screens/home/customerHomeStyles";
import { HomeScreenThemeProvider } from "@mobile/screens/home/homeScreenHooks";
import { HomeServiceLauncher } from "@mobile/screens/home/HomeServiceLauncher";
import {
  HOME_V2_CARD_OVERLAP,
  HomeV2HeroBand,
  homeV2CashbackCardOffset,
  resolveHomeGreetingName,
} from "@mobile/screens/home/HomeV2HeroBand";
import {
  HomeV2AdsBanner,
  HomeV2HeroCarousel,
} from "@mobile/screens/home/HomeV2HeroCarousel";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  HomeV2Header,
  homeV2HeaderHeight,
  homeV2HeaderPaddingTop,
} from "@mobile/screens/home/HomeV2Header";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { HomeV2BrandRail } from "@mobile/screens/home/HomeV2TopBrandsRail";

beforeEach(() => {
  state.push.mockReset();
  state.authed = true;
  state.ready = true;
  state.session = null;
  resetSessionEntrances();
});

// The band reads Home's shared stylesheet, as it does in Home.
function HomeTheme({ children }: { children: ReactNode }) {
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const styles = useThemedStyles((palette) => createHomeScreenStyles(palette, surfaces));
  const value = useMemo(() => ({ styles, colors, surfaces }), [styles, colors, surfaces]);
  return createElement(HomeScreenThemeProvider, { value, children });
}

describe("Home v2 helpers", () => {
  it("greets by first name only, never by an email or phone handle", () => {
    expect(resolveHomeGreetingName("Ana Lim")).toBe("Ana");
    expect(resolveHomeGreetingName("  สมชาย  ใจดี ")).toBe("สมชาย");
    expect(resolveHomeGreetingName("ana@example.com")).toBeUndefined();
    expect(resolveHomeGreetingName("+66812345678")).toBeUndefined();
    expect(resolveHomeGreetingName("   ")).toBeUndefined();
    expect(resolveHomeGreetingName(undefined)).toBeUndefined();
  });

  it("shows a rate only when the catalog sent a real one (the kit's resolveListRate)", () => {
    expect(resolveListRate("8%")).toBe("8%");
    expect(resolveListRate(" 12.5% ")).toBe("12.5%");
    expect(resolveListRate("")).toBeNull();
    expect(resolveListRate("—")).toBeNull();
    expect(resolveListRate("Great deals")).toBeNull();
    expect(resolveListRate("0%")).toBeNull();
    expect(resolveListRate(undefined)).toBeNull();
  });

  it("clears the status bar and keeps a 44pt search row", () => {
    expect(homeV2HeaderPaddingTop(0)).toBe(12);
    expect(homeV2HeaderPaddingTop(59)).toBe(63);
    // LINE-style top (owner 2026-09-27): a 64dp greeting row above the 44dp
    // search row, plus 12dp below — the expanded pinned header.
    expect(homeV2HeaderHeight(59) - homeV2HeaderPaddingTop(59)).toBe(120);
  });
});

describe("Home v2 pinned header", () => {
  it("greets on the first row with the profile at its right, then search with the trophy", () => {
    const onSearch = vi.fn();
    render(<HomeV2Header onSearch={onSearch} />);
    expect(screen.getByText("Find your next shop")).toBeTruthy();
    expect(screen.queryByText("GoGoCash")).toBeNull();
    const search = screen.getByRole("button", {
      name: "Search brands, stores, products, and cashback offers",
    });
    fireEvent.click(search);
    expect(onSearch).toHaveBeenCalledTimes(1);
    // Row 1: greeting + profile (LINE-style); row 2: search pill + GoGoQuest.
    const greetingRow = screen.getByTestId("home-v2-greeting-row");
    expect(greetingRow.contains(screen.getByRole("heading", { name: "Hi!" }))).toBe(true);
    expect(greetingRow.contains(screen.getByRole("button", { name: "Profile" }))).toBe(true);
    expect(greetingRow.contains(search)).toBe(false);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toBe(screen.getByRole("button", { name: "Profile" }));
    expect(buttons[1]).toBe(search);
    expect(screen.getByTestId("home-v2-quest-badge")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Language and region" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Profile" }));
    expect(state.push).toHaveBeenCalledWith("/profile");
  });
});

describe("Home v2 header greeting", () => {
  it("greets a named member by first name with the tagline beneath", () => {
    render(<HomeV2Header greetingName="Ana Lim" onSearch={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Hi Ana!" })).toBeTruthy();
    expect(screen.getByText("Every shop starts here.")).toBeTruthy();
  });

  it("never greets with contact data", () => {
    render(<HomeV2Header greetingName="ana@example.com" onSearch={vi.fn()} />);
    expect(screen.queryByText(/ana@example\.com/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Hi!" })).toBeTruthy();
    render(<HomeV2Header greetingName="+66812345678" onSearch={vi.fn()} />);
    expect(screen.queryByText(/66812345678/)).toBeNull();
  });
});

describe("Home v2 hero band (fallback when the CMS has no banners)", () => {
  function Band({ name, onRegionChange = () => undefined }: { name?: string; onRegionChange?: () => void }) {
    const scrollRef = useAnimatedRef<ScrollView>();
    return (
      <HomeTheme>
        <HomeV2HeroBand
          greetingName={name}
          onRegionChange={onRegionChange}
          scrollRef={scrollRef}
        />
      </HomeTheme>
    );
  }

  it("leads with the promise and no shop-pick CTA (founder removal 2026-09-27)", () => {
    render(<Band />);
    expect(screen.getByRole("heading", { name: "Earn cashback every time you shop" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Pick a shop, then tap Shop Now" })).toBeNull();
    expect(screen.queryByTestId("home-primary-shop-cta")).toBeNull();
    // The region notice is the band's only control: no primary, no old pill.
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getAllByRole("button").map((node) => node.textContent)).toEqual(["Change region"]);
    expect(screen.queryByText("Start shopping")).toBeNull();
    expect(screen.queryByTestId("home-v2-start-shopping")).toBeNull();
  });

  it("keeps the region notice at the top of the band, wired to the language & region sheet", () => {
    const onRegionChange = vi.fn();
    render(<Band onRegionChange={onRegionChange} />);
    const notice = screen.getByRole("button", { name: "Change region" });
    expect(
      notice.compareDocumentPosition(screen.getByRole("heading")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(notice);
    expect(onRegionChange).toHaveBeenCalledTimes(1);
  });

  it("is the only surface the cashback card overlaps; over ads it sits clear below", () => {
    expect(homeV2CashbackCardOffset(true)).toBe(-HOME_V2_CARD_OVERLAP);
    expect(homeV2CashbackCardOffset(false)).toBeGreaterThan(0);
  });

  it("leaves the greeting to the pinned header (the band carries the promise)", () => {
    render(<Band name="Ana Lim" />);
    expect(screen.queryByText(/Ana/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Earn cashback every time you shop" })).toBeTruthy();
  });

  it("keeps decorative art out of the accessibility tree and free of numbers", () => {
    const view = render(<Band />);
    const hidden = view.container.querySelectorAll('[aria-hidden="true"]');
    expect(hidden.length).toBeGreaterThan(0);
    for (const node of hidden) expect(node.textContent ?? "").not.toMatch(/\d/);
  });
});

describe("Home v2 service grid", () => {
  it("shows coming-soon GoLink as a disabled tile with a Soon badge", () => {
    render(
      <HomeServiceLauncher
        services={[
          { id: "shop", label: "Shop", href: "/shops", requiresAuth: false, state: "available" },
          { id: "golink", label: "GoLink", href: "/golink", requiresAuth: false, state: "comingSoon" },
          { id: "more", label: "More", href: "/services", requiresAuth: false, state: "available" },
        ]}
      />,
    );
    expect(screen.getByText("Soon")).toBeTruthy();
    // The disabled state is spoken, not only painted (same as the More page).
    fireEvent.click(screen.getByRole("button", { name: "GoLink, Coming soon" }));
    expect(state.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Shop" }));
    expect(state.push).toHaveBeenLastCalledWith("/shops");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(state.push).toHaveBeenLastCalledWith("/services");
  });

  it("sends a guest's protected tile through login with its callback", () => {
    state.authed = false;
    render(
      <HomeServiceLauncher
        services={[
          { id: "favorite", label: "Favorites", href: "/favorite", requiresAuth: true, state: "available" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    expect(state.push).toHaveBeenLastCalledWith("/login?callbackUrl=%2Ffavorite");
  });
});

const brand = (overrides: Partial<TopBrandCard>): TopBrandCard => ({
  brand: "Shopee",
  cashback: "8%",
  href: "/shop/abc",
  id: "abc",
  label: "Grab Coupon",
  logoUri: "",
  showGrabCoupon: false,
  tint: "#6366F1",
  ...overrides,
});

describe("Home v2 top brands rail", () => {
  it("shows the catalog rate, and the name alone when the rate is missing", () => {
    render(
      <HomeV2BrandRail
        brands={[
          brand({}),
          brand({ brand: "Lazada", cashback: "", href: "/shop/laz", id: "laz" }),
        ]}
      />,
    );
    // The previous brand card (owner 2026-09-27): caption plus the catalog's
    // own rate; a brand without a real rate is left out, never shown as 0%.
    expect(screen.getByText("8%")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Shopee" })).toBeTruthy();
    expect(screen.queryByText("Lazada")).toBeNull();
    expect(screen.getAllByText("Cashback up to")).toHaveLength(1);
  });

  it("lays the previous brand cards out two per row, at most six, never with a 0% rate", () => {
    const brands = Array.from({ length: 8 }, (_, index) =>
      brand({ brand: `Brand ${index + 1}`, href: `/shop/b${index + 1}`, id: `b${index + 1}` }),
    );
    brands[1] = brand({ brand: "Zero Mart", cashback: "0%", href: "/shop/zero", id: "zero" });
    render(<HomeV2BrandRail brands={brands} />);

    const cards = screen.getAllByRole("button", { name: /^Brand \d$/ });
    expect(cards).toHaveLength(6);
    // Zero Mart has no real rate, so Brand 7 fills the sixth slot and Brand 8 waits.
    expect(screen.queryByText("Zero Mart")).toBeNull();
    expect(screen.getByRole("button", { name: "Brand 7" })).toBeTruthy();
    expect(screen.queryByText("Brand 8")).toBeNull();
    expect(screen.queryByText("0%")).toBeNull();
  });

  it("links each logo to its shop detail and See all to the brand directory", () => {
    render(<HomeV2BrandRail brands={[brand({})]} />);
    expect(screen.getByRole("button", { name: "Shopee" }).getAttribute("href")).toBe(
      "/shop/abc",
    );
    fireEvent.click(screen.getByRole("button", { name: "View all" }));
    expect(state.push).toHaveBeenCalledWith("/brand");
  });

  it("renders nothing for an empty catalog and a labelled skeleton while loading", () => {
    const view = render(<HomeV2BrandRail brands={[]} />);
    expect(screen.queryByTestId("home-v2-top-brands")).toBeNull();
    view.rerender(<HomeV2BrandRail brands={[]} loading />);
    expect(screen.getByRole("progressbar", { name: "Loading…" })).toBeTruthy();
  });
});

const banner = (id: string): HomeHeroBanner => ({
  id,
  href: "/coupons",
  linkKind: "app",
  placement: "main",
  imageUri: `https://cdn.test/${id}.png`,
});

describe("Home v2 promo carousel", () => {
  it("renders nothing when the CMS returns no banners", () => {
    render(<HomeV2HeroCarousel aspectRatio={2} banners={[]} />);
    expect(screen.queryByTestId("home-v2-hero-carousel")).toBeNull();
  });

  it("puts the region notice above the ads carousel, never over it, and keeps Change working", () => {
    const onRegionChange = vi.fn();
    render(
      <HomeV2AdsBanner
        aspectRatio={2}
        banners={[banner("a"), banner("b")]}
        loading={false}
        onRegionChange={onRegionChange}
      />,
    );
    const ads = screen.getByTestId("home-v2-ads");
    const notice = screen.getByRole("button", { name: "Change region" });
    const carousel = screen.getByTestId("home-v2-hero-carousel");
    expect(ads.contains(carousel)).toBe(true);
    expect(notice.compareDocumentPosition(carousel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.contains(carousel)).toBe(false);
    expect(carousel.contains(notice)).toBe(false);
    fireEvent.click(notice);
    expect(onRegionChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("holds the slot with a labelled, static placeholder while the first CMS answer loads", () => {
    const view = render(
      <HomeV2AdsBanner aspectRatio={2} banners={[]} loading onRegionChange={() => undefined} />,
    );
    expect(screen.getByRole("progressbar", { name: "Loading…" })).toBeTruthy();
    expect(screen.getByTestId("home-v2-hero-carousel-loading")).toBeTruthy();
    expect(screen.queryByTestId("home-v2-hero-carousel")).toBeNull();
    // Banners arrive: the placeholder gives way to the carousel, never both.
    view.rerender(
      <HomeV2AdsBanner aspectRatio={2} banners={[banner("a")]} loading={false} onRegionChange={() => undefined} />,
    );
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getAllByTestId("home-v2-hero-carousel")).toHaveLength(1);
  });

  it("shows a lone banner without a pager, and a pager for two or more", () => {
    const view = render(<HomeV2HeroCarousel aspectRatio={2} banners={[banner("a")]} />);
    // Before layout: the reserved slide only.
    expect(screen.getByTestId("home-v2-hero-carousel").children).toHaveLength(1);
    view.rerender(
      <HomeV2HeroCarousel aspectRatio={2} banners={[banner("a"), banner("b"), banner("c")]} />,
    );
    const root = screen.getByTestId("home-v2-hero-carousel");
    expect(root.children).toHaveLength(2);
    expect(root.children[1]?.children).toHaveLength(3);
  });
});
