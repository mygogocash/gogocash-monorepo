import {
  createElement,
  useMemo,
  useEffect,
  type ReactNode,
  type EffectCallback,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const focus = vi.hoisted(() => ({ current: true }));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFocusEffect: (effect: EffectCallback) =>
    useEffect(
      () => (focus.current ? effect() : undefined),
      [effect, focus.current],
    ),
}));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => false,
}));
beforeEach(() => {
  focus.current = true;
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const resolveHomeHeroBanners = vi.hoisted(() => vi.fn());
vi.mock("@mobile/account/homeBannerResource", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/account/homeBannerResource")
  >("@mobile/account/homeBannerResource");
  return {
    ...actual,
    resolveHomeHeroBanners: (...args: unknown[]) =>
      resolveHomeHeroBanners(...args),
  };
});

const resource = vi.hoisted(() => ({
  status: "empty" as string,
  calls: [] as Array<{ enabled?: boolean; resourceId: string }>,
}));
vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: (options: { enabled?: boolean; resourceId: string }) => {
    resource.calls.push(options);
    return {
      data: null,
      endpoint: "/offer/banner-home",
      error: null,
      retry: () => undefined,
      source: "backend",
      status: resource.status,
    };
  },
}));
beforeEach(() => {
  resource.status = "empty";
  resource.calls = [];
  resolveHomeHeroBanners.mockReset();
});

import { getResponsiveHomeLayoutMetrics } from "@mobile/design/webDesignParity";
import { createHomeScreenStyles } from "@mobile/screens/home/customerHomeStyles";
import { HomeHeroBanners } from "@mobile/screens/home/HomeHeroBanners";
import { useHomeV2PromoBanners } from "@mobile/screens/home/HomeV2HeroCarousel";
import { HomeScreenThemeProvider } from "@mobile/screens/home/homeScreenHooks";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

const homeLayout = getResponsiveHomeLayoutMetrics(390);

function HomeThemeHarness({ children }: { children: ReactNode }) {
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const styles = useThemedStyles((palette) =>
    createHomeScreenStyles(palette, surfaces),
  );
  const homeTheme = useMemo(
    () => ({ styles, colors, surfaces }),
    [styles, colors, surfaces],
  );
  return createElement(HomeScreenThemeProvider, { value: homeTheme, children });
}

function renderHero() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = () =>
    createElement(HomeThemeHarness, {
      children: createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(HomeHeroBanners, { homeLayout }),
      ),
    });
  const view = render(tree());
  return { ...view, refresh: () => view.rerender(tree()) };
}

describe("HomeHeroBanners > empty backend feed (#1122)", () => {
  it("stops background auto-scroll when Home loses focus and resumes on return", () => {
    resolveHomeHeroBanners.mockReturnValue(
      [1, 2].map((id) => ({
        id: `home-banner-${id}`,
        href: "/shops",
        placement: "main",
        imageUri: `https://cdn/${id}.png`,
      })),
    );
    const start = vi.spyOn(globalThis, "setInterval");
    const stop = vi.spyOn(globalThis, "clearInterval");
    const { refresh, unmount } = renderHero();
    const timerIndex = start.mock.calls.findIndex((args) => args[1] === 5000);
    expect(timerIndex).toBeGreaterThanOrEqual(0);
    const timer = start.mock.results[timerIndex].value;
    focus.current = false;
    refresh();
    expect(stop).toHaveBeenCalledWith(timer);
    focus.current = true;
    refresh();
    expect(start.mock.calls.filter((args) => args[1] === 5000)).toHaveLength(2);
    unmount();
    start.mockRestore();
    stop.mockRestore();
  });
  it("given no main or side banners > then renders null (no 16:9 dark frame)", () => {
    resolveHomeHeroBanners.mockReturnValue([]);

    renderHero();

    expect(screen.queryByTestId("home-hero-main-frame")).toBeNull();
    expect(screen.queryByTestId("home-hero-side-row")).toBeNull();
  });

  it("given only side banners > then skips the empty main frame", () => {
    resolveHomeHeroBanners.mockReturnValue([
      {
        id: "home-banner-4",
        href: "/shop/4",
        placement: "side",
        imageUri: "https://cdn/side.png",
      },
    ]);

    renderHero();

    expect(screen.queryByTestId("home-hero-main-frame")).toBeNull();
    expect(screen.getByTestId("home-hero-side-row")).toBeTruthy();
  });
});

describe("useHomeV2PromoBanners > v2 ads carousel feed", () => {
  function Probe({ enabled }: { enabled: boolean }) {
    const { banners, loading } = useHomeV2PromoBanners(enabled);
    return createElement(
      "output",
      { "data-testid": "promo" },
      JSON.stringify({ ids: banners.map((banner) => banner.id), loading }),
    );
  }
  const read = () => JSON.parse(screen.getByTestId("promo").textContent ?? "{}");

  it("feeds the carousel only the CMS main banners, from the same resource as legacy", () => {
    resource.status = "ready";
    resolveHomeHeroBanners.mockReturnValue([
      { id: "main-1", href: "/shops", placement: "main", imageUri: "https://cdn/1.png" },
      { id: "side-1", href: "/shop/2", placement: "side", imageUri: "https://cdn/2.png" },
      { id: "main-2", href: "https://partner.test/x", linkKind: "external", placement: "main", imageUri: "https://cdn/3.png" },
    ]);
    render(createElement(Probe, { enabled: true }));
    expect(read()).toEqual({ ids: ["main-1", "main-2"], loading: false });
    expect(resource.calls.at(-1)).toMatchObject({ enabled: true, resourceId: "homeBanner" });
  });

  it("reports loading only while the first backend answer is outstanding", () => {
    resolveHomeHeroBanners.mockReturnValue([]);
    resource.status = "loading";
    const view = render(createElement(Probe, { enabled: true }));
    expect(read()).toEqual({ ids: [], loading: true });
    for (const status of ["empty", "error", "ready"]) {
      resource.status = status;
      view.rerender(createElement(Probe, { enabled: true }));
      expect(read()).toEqual({ ids: [], loading: false });
    }
  });

  it("asks for nothing and resolves nothing when disabled (legacy, desktop, module off)", () => {
    resource.status = "loading";
    resolveHomeHeroBanners.mockReturnValue([
      { id: "main-1", href: "/shops", placement: "main", imageUri: "https://cdn/1.png" },
    ]);
    render(createElement(Probe, { enabled: false }));
    expect(read()).toEqual({ ids: [], loading: false });
    expect(resolveHomeHeroBanners).not.toHaveBeenCalled();
    expect(resource.calls.every((call) => call.enabled === false)).toBe(true);
  });
});
