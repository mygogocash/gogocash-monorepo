import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { Animated, Platform } from "react-native";
import * as Reanimated from "react-native-reanimated";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pathnameState = vi.hoisted(() => ({ pathname: "/" }));
const reducedMotionState = vi.hoisted(() => ({ enabled: false }));

vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  return { ...actual, useAnimatedStyle: vi.fn(actual.useAnimatedStyle) };
});

vi.mock("expo-router", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => pathnameState.pathname,
  useLocalSearchParams: () => ({}),
}));

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMotionState.enabled,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: false, ready: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => null,
}));

vi.mock("@mobile/lib/haptics", () => ({
  haptics: {
    impact: vi.fn(async () => {}),
    selection: vi.fn(async () => {}),
  },
}));

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { motion } from "@mobile/theme/motion";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";

const v2Dock = () =>
  createElement(
    CustomerShellContext.Provider,
    { value: "v2" },
    createElement(CustomerMobileBottomNav, { bottomInset: 0 }),
  );

describe("CustomerMobileBottomNav selection motion", () => {
  it.each(["legacy", "v2"] as const)(
    "%s omits web-only worklet dependencies on Android",
    async (variant) => {
      const originalPlatform = Platform.OS;
      const animatedStyle = vi.mocked(Reanimated.useAnimatedStyle);
      try {
        Platform.OS = "android";
        render(
          createElement(
            CustomerShellContext.Provider,
            { value: variant },
            createElement(CustomerMobileBottomNav, { bottomInset: 0 }),
          ),
        );
        await waitFor(() => expect(animatedStyle).toHaveBeenCalled());
        expect(
          animatedStyle.mock.calls.every((call) => call[1] === undefined),
        ).toBe(true);
      } finally {
        Platform.OS = originalPlatform;
      }
    },
  );
  beforeEach(() => {
    vi.mocked(Reanimated.useAnimatedStyle).mockClear();
    pathnameState.pathname = "/";
    reducedMotionState.enabled = false;
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    delete process.env.EXPO_PUBLIC_GOLINK_COMING_SOON;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("selected destination > enters with the calm 220ms crossfade and native-driver transform", () => {
    const timingSpy = vi.spyOn(Animated, "timing");

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(screen.getByTestId("bottom-nav-icon-home-inactive")).toBeTruthy();
    expect(screen.getByTestId("bottom-nav-icon-home-active")).toBeTruthy();
    expect(screen.getByTestId("bottom-nav-label-home-inactive")).toBeTruthy();
    expect(screen.getByTestId("bottom-nav-label-home-active")).toBeTruthy();
    expect(timingSpy).toHaveBeenCalledWith(
      expect.any(Animated.Value),
      expect.objectContaining({
        duration: 220,
        easing: motion.easing.out,
        toValue: 1,
        useNativeDriver: motion.useNativeDriver,
      }),
    );
  });

  it("signed-out Profile > crossfades the outline glyph instead of snapping its tint", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(screen.getByTestId("bottom-nav-icon-profile-inactive")).toBeTruthy();
    expect(screen.getByTestId("bottom-nav-icon-profile-active")).toBeTruthy();
  });

  it("driver separation > keeps JS-driven collapse values out of the native selection graph", () => {
    const multiplySpy = vi.spyOn(Animated, "multiply");

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(multiplySpy).not.toHaveBeenCalled();
  });

  it("route change > reverses the previous destination and activates the next destination", () => {
    const timingSpy = vi.spyOn(Animated, "timing");
    const view = render(
      createElement(CustomerMobileBottomNav, { bottomInset: 0 }),
    );
    timingSpy.mockClear();

    pathnameState.pathname = "/quest";
    view.rerender(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(timingSpy).toHaveBeenCalledTimes(2);
    expect(
      timingSpy.mock.calls.map(([, config]) => config.toValue).sort(),
    ).toEqual([0, 1]);
  });

  it("reduced motion > snaps to the selected state without starting a timing animation", () => {
    reducedMotionState.enabled = true;
    const timingSpy = vi.spyOn(Animated, "timing");

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(timingSpy).not.toHaveBeenCalled();
  });

  it("wallet mint > given Home is selected > then the overlay is hidden", () => {
    reducedMotionState.enabled = true;
    pathnameState.pathname = "/";

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(
      screen.getByTestId("bottom-nav-active-rim-wallet").style.opacity,
    ).toBe("0");
  });

  it("v2 > pulses only the newly selected icon and cancels it on a rapid switch", () => {
    const timingSpy = vi.spyOn(Animated, "timing");
    const view = render(v2Dock());
    const pulseIndex = timingSpy.mock.calls.findIndex(
      ([, config]) => config.duration === motion.duration.bottomNavIcon,
    );
    expect(pulseIndex).toBeGreaterThanOrEqual(0);
    const stopPulse = vi.spyOn(
      timingSpy.mock.results[pulseIndex].value,
      "stop",
    );
    timingSpy.mockClear();

    pathnameState.pathname = "/coupons";
    view.rerender(v2Dock());
    expect(stopPulse).toHaveBeenCalled();
    expect(
      timingSpy.mock.calls.filter(
        ([, config]) => config.duration === motion.duration.bottomNavIcon,
      ),
    ).toHaveLength(1);
    expect(timingSpy).toHaveBeenCalledWith(
      expect.any(Animated.Value),
      expect.objectContaining({
        duration: motion.duration.bottomNavIcon,
        useNativeDriver: motion.useNativeDriver,
        toValue: 1,
      }),
    );

    timingSpy.mockClear();
    view.rerender(v2Dock());
    expect(timingSpy).not.toHaveBeenCalled();
  });

  it("v2 > Reduce Motion skips both icon and selection timelines on route changes", () => {
    reducedMotionState.enabled = true;
    const timingSpy = vi.spyOn(Animated, "timing");
    const view = render(v2Dock());
    pathnameState.pathname = "/coupons";
    view.rerender(v2Dock());
    expect(timingSpy).not.toHaveBeenCalled();
    // v2 /coupons is the Message module on Promos: the module's tab (named
    // Activity while the chat flag is off) is selected.
    expect(
      screen
        .getByRole("button", { name: "Activity" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("wallet mint > given Wallet is selected > then the overlay is shown", () => {
    reducedMotionState.enabled = true;
    pathnameState.pathname = "/wallet";

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(
      screen.getByTestId("bottom-nav-active-rim-wallet").style.opacity,
    ).toBe("1");
  });
});
