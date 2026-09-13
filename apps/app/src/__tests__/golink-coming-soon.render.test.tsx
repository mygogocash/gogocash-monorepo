import { router } from "expo-router";
import { createElement, useMemo } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const goLinkState = vi.hoisted(() => ({
  mode: "enabled" as "hidden" | "comingSoon" | "enabled",
}));

vi.mock("@mobile/navigation/appChrome", () => ({
  useAppChrome: () => ({
    bottom_nav_4: "quest",
    features: {
      golink:
        goLinkState.mode === "hidden"
          ? "hidden"
          : goLinkState.mode === "comingSoon"
            ? "coming_soon"
            : "live",
      quest: "live",
    },
    desktop: { quest_pill: true },
    profile_quest_history: true,
    mobile: { density: 5 },
  }),
  useMarketGoLinkMode: () => goLinkState.mode,
  useMarketSpendEnabled: () => false,
  useMarketCompareEnabled: () => false,
  resolveMarketGoLinkMode: (_chrome: unknown, envHidden: boolean) =>
    envHidden ? "hidden" : goLinkState.mode,
}));

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { MobileTabletHomeHeader } from "@mobile/screens/home/MobileTabletHomeHeader";
import { createHomeScreenStyles } from "@mobile/screens/home/customerHomeStyles";
import { HomeScreenThemeProvider } from "@mobile/screens/home/homeScreenHooks";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

// GoLink 3-state render coverage, driven by per-market chrome (not the
// leftover env fail-closed helper). Coming-soon is a country overlay.
// EXPO_PUBLIC_ENABLE_GOLINK=0 is still the store-wide hide.
// useCopy is stubbed to a passthrough by the render harness, so tc("X")
// renders "X" verbatim here.
// Home and shell both use the shared CustomerMobileBottomNav (#1148 Phase 2).

function findButton(el: HTMLElement | null): HTMLElement | null {
  return (el?.closest('[role="button"]') as HTMLElement | null) ?? null;
}

function NavHarness() {
  return createElement(CustomerMobileBottomNav, { bottomInset: 0 });
}

function HomeHeaderHarness({
  onGuideline,
  onResult,
}: {
  onGuideline: (() => void) & { mock?: unknown };
  onResult: ((href: string) => void) & { mock?: unknown };
}) {
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const styles = useThemedStyles((palette) => createHomeScreenStyles(palette, surfaces));
  const homeTheme = useMemo(() => ({ styles, colors, surfaces }), [styles, colors, surfaces]);
  return createElement(HomeScreenThemeProvider, {
    value: homeTheme,
    children: createElement(MobileTabletHomeHeader, {
      homeLayout: { contentWidth: 390, contentHorizontalPadding: 16 } as never,
      isGoLinkCovered: false,
      onOpenGoLinkGuideline: onGuideline,
      onOpenSearchPopover: () => {},
      onGoLinkResultHref: onResult,
    }),
  });
}

describe("GoLink coming-soon (mobile bottom-nav tab)", () => {
  beforeEach(() => {
    goLinkState.mode = "comingSoon";
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    globalThis.localStorage?.clear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("shared bottom nav > given coming-soon > then the GoGoLink tab is visible, badged 'Soon', and disabled", () => {
    const navigate = vi.spyOn(router, "navigate");
    render(createElement(NavHarness, {}));

    expect(screen.getByRole("button", { name: "GoGoLink" })).toBeTruthy();
    expect(screen.getByText("Soon")).toBeTruthy();

    const tab = screen.getByRole("button", { name: "GoGoLink" });
    expect(tab.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(tab);
    // A coming-soon market must not reach the route either — the tab is
    // disabled, so the press resolves to nothing at all.
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("GoLink coming-soon (home paste box)", () => {
  beforeEach(() => {
    goLinkState.mode = "comingSoon";
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    globalThis.localStorage?.clear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("home header > given coming-soon > then the GoLink box renders with a 'Coming soon' label", () => {
    render(
      createElement(HomeHeaderHarness, { onGuideline: vi.fn(), onResult: vi.fn() }),
    );
    expect(screen.getByText("Coming soon")).toBeTruthy();
  });

  it("home header > given coming-soon > then the paste input is read-only", () => {
    render(
      createElement(HomeHeaderHarness, { onGuideline: vi.fn(), onResult: vi.fn() }),
    );
    const input = screen.getByLabelText(webGoLinkFeature.inputLabel) as HTMLInputElement;
    expect(input.readOnly).toBe(true);
  });

  it("home header > given coming-soon > then the submit action is disabled and no-ops", () => {
    const onResult = vi.fn();
    render(
      createElement(HomeHeaderHarness, { onGuideline: vi.fn(), onResult }),
    );
    const action = findButton(screen.getByText(webGoLinkFeature.ctaLabel));
    expect(action?.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(action as HTMLElement);
    expect(onResult).not.toHaveBeenCalled();
  });
});

describe("GoLink enabled (mobile bottom-nav tab)", () => {
  beforeEach(() => {
    goLinkState.mode = "enabled";
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    globalThis.localStorage?.clear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("shared bottom nav > given enabled > then the GoGoLink tab has no Soon badge and navigates to /golink", () => {
    const navigate = vi.spyOn(router, "navigate");
    render(createElement(NavHarness, {}));

    expect(screen.getByRole("button", { name: "GoGoLink" })).toBeTruthy();
    expect(screen.queryByText("Soon")).toBeNull();

    const tab = screen.getByRole("button", { name: "GoGoLink" });
    expect(tab.getAttribute("aria-disabled")).not.toBe("true");

    fireEvent.click(tab);
    expect(navigate).toHaveBeenCalledWith("/golink");
  });

  it("shared bottom nav > given enabled > then the tab needs no host callback to work", () => {
    render(createElement(NavHarness, {}));

    expect(screen.getByRole("button", { name: "GoGoLink" })).toBeTruthy();
    expect(screen.queryByText("Soon")).toBeNull();

    const tab = screen.getByRole("button", { name: "GoGoLink" });
    expect(tab.getAttribute("aria-disabled")).not.toBe("true");
  });
});

describe("GoLink enabled (home paste box)", () => {
  beforeEach(() => {
    goLinkState.mode = "enabled";
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    globalThis.localStorage?.clear();
  });
  afterEach(() => vi.unstubAllEnvs());

  /*
   * #1413 — this asserted `input.readOnly === false`. That expectation was the
   * defect: an editable field raises a keyboard that covers the GoGoLink sheet
   * with no Done key, no tap-outside dismiss and no swipe-down. Nobody types a
   * product URL by hand — it always comes from the clipboard — so the field is
   * display-only now and the keyboard trap is gone rather than escapable.
   */
  it("home header > given enabled > then 'Coming soon' is absent and the input is display-only", () => {
    render(
      createElement(HomeHeaderHarness, { onGuideline: vi.fn(), onResult: vi.fn() }),
    );
    expect(screen.queryByText("Coming soon")).toBeNull();
    const input = screen.getByLabelText(webGoLinkFeature.inputLabel) as HTMLInputElement;
    expect(input.readOnly).toBe(true);
    // Still a field the member can read the pasted link back from.
    expect(input.placeholder).toBe(webGoLinkFeature.inputPlaceholder);
  });

  /*
   * #1413 — the source of truth moved from typed state to the clipboard, so
   * this drives the clipboard rather than `fireEvent.change`. Typing was never
   * how members used this; it was only how the test reached the handler.
   */
  it("home header > given enabled > then Paste and Go reads the clipboard and calls onResult with it", async () => {
    const onResult = vi.fn();
    const readText = vi.fn().mockResolvedValue("https://shopee.co.th/product/1");
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });

    render(createElement(HomeHeaderHarness, { onGuideline: vi.fn(), onResult }));

    const action = findButton(screen.getByText(webGoLinkFeature.ctaLabel));
    expect(action?.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(action as HTMLElement);

    await waitFor(() => {
      expect(onResult).toHaveBeenCalledWith("https://shopee.co.th/product/1");
    });
    expect(readText).toHaveBeenCalledTimes(1);
  });
});
