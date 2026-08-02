import { createElement, useMemo, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const resolveHomeHeroBanners = vi.hoisted(() => vi.fn());
vi.mock("@mobile/account/homeBannerResource", async () => {
  const actual = await vi.importActual<typeof import("@mobile/account/homeBannerResource")>(
    "@mobile/account/homeBannerResource",
  );
  return {
    ...actual,
    resolveHomeHeroBanners: (...args: unknown[]) => resolveHomeHeroBanners(...args),
  };
});

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({
    data: null,
    endpoint: "/offer/banner-home",
    error: null,
    retry: () => undefined,
    source: "backend",
    status: "empty",
  }),
}));

import { getResponsiveHomeLayoutMetrics } from "@mobile/design/webDesignParity";
import { createHomeScreenStyles } from "@mobile/screens/home/customerHomeStyles";
import { HomeHeroBanners } from "@mobile/screens/home/HomeHeroBanners";
import { HomeScreenThemeProvider } from "@mobile/screens/home/homeScreenHooks";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

const homeLayout = getResponsiveHomeLayoutMetrics(390);

function HomeThemeHarness({ children }: { children: ReactNode }) {
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const styles = useThemedStyles((palette) => createHomeScreenStyles(palette, surfaces));
  const homeTheme = useMemo(() => ({ styles, colors, surfaces }), [styles, colors, surfaces]);
  return createElement(HomeScreenThemeProvider, { value: homeTheme, children });
}

function renderHero() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(HomeThemeHarness, {
      children: createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(HomeHeroBanners, { homeLayout }),
      ),
    }),
  );
}

describe("HomeHeroBanners > empty backend feed (#1122)", () => {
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
