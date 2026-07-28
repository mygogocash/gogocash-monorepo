import { createElement, useMemo, type ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => true,
}));

import { createHomeScreenStyles } from "@mobile/screens/home/customerHomeStyles";
import { HomeScreenThemeProvider } from "@mobile/screens/home/homeScreenHooks";
import { MobileTabletGoLinkBannerCollapse } from "@mobile/screens/home/MobileTabletGoLinkBannerCollapse";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

function HomeThemeHarness({ children }: { children: ReactNode }) {
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const styles = useThemedStyles((palette) => createHomeScreenStyles(palette, surfaces));
  const homeTheme = useMemo(() => ({ styles, colors, surfaces }), [styles, colors, surfaces]);
  return createElement(HomeScreenThemeProvider, { value: homeTheme, children });
}

describe("MobileTabletGoLinkBannerCollapse (#1122)", () => {
  it("given cover requested > then unmounts immediately so layout height is released", () => {
    const view = render(
      createElement(HomeThemeHarness, {
        children: createElement(MobileTabletGoLinkBannerCollapse, {
          isCovered: false,
          onOpenGuideline: () => undefined,
          onResultHref: () => undefined,
        }),
      }),
    );

    expect(screen.getByTestId("mobile-tablet-golink-collapse")).toBeTruthy();
    expect(screen.getByTestId("mobile-tablet-golink-banner")).toBeTruthy();

    view.rerender(
      createElement(HomeThemeHarness, {
        children: createElement(MobileTabletGoLinkBannerCollapse, {
          isCovered: true,
          onOpenGuideline: () => undefined,
          onResultHref: () => undefined,
        }),
      }),
    );

    expect(screen.queryByTestId("mobile-tablet-golink-collapse")).toBeNull();
    expect(screen.queryByTestId("mobile-tablet-golink-banner")).toBeNull();
  });
});
