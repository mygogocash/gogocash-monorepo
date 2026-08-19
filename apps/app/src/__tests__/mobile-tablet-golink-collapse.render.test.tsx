import { createElement, useMemo, type ReactNode } from "react";
import { act, render, screen } from "@testing-library/react";
import { Animated } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const reducedMotionState = vi.hoisted(() => ({ current: true }));

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMotionState.current,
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

function renderCollapse(isCovered: boolean) {
  return render(
    createElement(HomeThemeHarness, {
      children: createElement(MobileTabletGoLinkBannerCollapse, {
        isCovered,
        onOpenGuideline: () => undefined,
        onResultHref: () => undefined,
      }),
    }),
  );
}

type CollapseStyle = {
  height?: unknown;
  overflow?: string;
  transform?: unknown;
};

type FiberNode = {
  memoizedProps?: { onLayout?: (event: unknown) => void; style?: CollapseStyle };
  pendingProps?: { onLayout?: (event: unknown) => void; style?: CollapseStyle };
  return?: FiberNode | null;
};

function invokeHostOnLayout(element: HTMLElement, height: number) {
  const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
  if (!fiberKey) {
    throw new Error("Missing React fiber on collapse node");
  }

  let fiber: FiberNode | null = (element as unknown as Record<string, FiberNode>)[fiberKey];
  while (fiber) {
    const handler = fiber.memoizedProps?.onLayout ?? fiber.pendingProps?.onLayout;
    if (typeof handler === "function") {
      act(() => {
        handler({
          nativeEvent: { layout: { height, width: 320, x: 0, y: 0 } },
        });
      });
      return;
    }
    fiber = fiber.return ?? null;
  }

  throw new Error("Missing onLayout on collapse node");
}

function readCollapseStyle(element: HTMLElement): CollapseStyle {
  const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
  if (!fiberKey) {
    throw new Error("Missing React fiber on collapse node");
  }

  let fiber: FiberNode | null = (element as unknown as Record<string, FiberNode>)[fiberKey];
  while (fiber) {
    const style = fiber.memoizedProps?.style ?? fiber.pendingProps?.style;
    if (style && style.overflow === "hidden") {
      return style;
    }
    fiber = fiber.return ?? null;
  }

  throw new Error("Missing overflow-hidden collapse style");
}

describe("MobileTabletGoLinkBannerCollapse (#1122)", () => {
  afterEach(() => {
    reducedMotionState.current = true;
    vi.restoreAllMocks();
  });

  it("given reduced-motion cover > then unmounts immediately so layout height is released", () => {
    const view = renderCollapse(false);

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

  it("given default-motion cover > then keeps the node with overflow hidden until height reaches 0", () => {
    reducedMotionState.current = false;
    vi.spyOn(Animated, "parallel").mockReturnValue({
      reset: () => undefined,
      start: () => undefined,
      stop: () => undefined,
    });

    const view = renderCollapse(false);
    invokeHostOnLayout(screen.getByTestId("mobile-tablet-golink-collapse"), 180);

    view.rerender(
      createElement(HomeThemeHarness, {
        children: createElement(MobileTabletGoLinkBannerCollapse, {
          isCovered: true,
          onOpenGuideline: () => undefined,
          onResultHref: () => undefined,
        }),
      }),
    );

    const collapse = screen.getByTestId("mobile-tablet-golink-collapse");
    expect(collapse).toBeTruthy();
    expect(screen.getByTestId("mobile-tablet-golink-banner")).toBeTruthy();

    const style = readCollapseStyle(collapse);
    expect(style.overflow).toBe("hidden");
    expect(style.height).toBeDefined();
    expect(JSON.stringify(style.transform)).not.toContain("scaleY");
  });

  it("given default-motion cover and height animation completes > then unmounts so Yoga height is released", () => {
    reducedMotionState.current = false;
    vi.spyOn(Animated, "parallel").mockReturnValue({
      reset: () => undefined,
      start: (callback?: (result: { finished: boolean }) => void) => {
        callback?.({ finished: true });
      },
      stop: () => undefined,
    });

    const view = renderCollapse(false);
    invokeHostOnLayout(screen.getByTestId("mobile-tablet-golink-collapse"), 180);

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
