import { createElement, useMemo, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The hero carousel advances every 5 s. Each advance re-renders, and the banner
// list used to be rebuilt each time, so every image was prefetched again on
// every rotation, also while Home sat unfocused behind another tab.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const prefetchRemoteImages = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/prefetchRemoteImages", () => ({
  prefetchRemoteImages: (uris: string[]) => prefetchRemoteImages(uris),
}));

const focusState = vi.hoisted(() => ({ focused: true }));
vi.mock("@mobile/navigation/useScreenFocused", () => ({
  useScreenFocused: () => focusState.focused,
}));

const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMotion.value,
}));

const BANNERS = [
  { href: "/shop/1", id: "b1", imageUri: "https://cdn/1.png", placement: "main" },
  { href: "/shop/2", id: "b2", imageUri: "https://cdn/2.png", placement: "main" },
  { href: "/shop/3", id: "b3", imageUri: "https://cdn/3.png", placement: "side" },
];
vi.mock("@mobile/account/homeBannerResource", async () => {
  const actual = await vi.importActual<typeof import("@mobile/account/homeBannerResource")>(
    "@mobile/account/homeBannerResource",
  );
  // Like the real resolver: a fresh array (and fresh objects) on every call.
  return { ...actual, resolveHomeHeroBanners: () => BANNERS.map((banner) => ({ ...banner })) };
});

const resource = {
  data: null,
  endpoint: "/offer/banner-home",
  error: null,
  retry: () => undefined,
  source: "backend",
  status: "ready",
};
vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => resource,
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
  const homeTheme = useMemo(() => ({ colors, styles, surfaces }), [styles, colors, surfaces]);
  return createElement(HomeScreenThemeProvider, { children, value: homeTheme });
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

describe("HomeHeroBanners > rotation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    prefetchRemoteImages.mockClear();
    focusState.focused = true;
    reducedMotion.value = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("given the carousel rotates > then the banner images are prefetched once, not on every rotation", () => {
    renderHero();
    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(prefetchRemoteImages).toHaveBeenCalledTimes(1);
    expect(prefetchRemoteImages).toHaveBeenCalledWith([
      "https://cdn/1.png",
      "https://cdn/2.png",
      "https://cdn/3.png",
    ]);
  });

  it("given Home is not the focused tab > then the 5 s rotation timer is not running", () => {
    focusState.focused = false;
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

    renderHero();

    expect(setIntervalSpy.mock.calls.some(([, delay]) => delay === 5000)).toBe(false);
    setIntervalSpy.mockRestore();
  });
});
