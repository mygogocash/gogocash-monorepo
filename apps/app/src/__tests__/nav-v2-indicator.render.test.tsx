import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import * as Reanimated from "react-native-reanimated";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * v2 bottom bar motion (Gojek "tab.select"): ONE marker per bar slides between
 * cells on motion.spring.indicator, started in the same frame as the navigate
 * call, over a primary glow; the tapped glyph dips to motion.scale.tabIconPress
 * and releases on spring.press. Reduce Motion snaps everything.
 *
 * The Reanimated stub settles animations instantly and computes animated
 * styles at render time, so these tests assert WHICH animation was commanded
 * (spied withSpring / withTiming) and re-render to read the resulting style.
 */

const state = vi.hoisted(() => ({
  authed: true,
  pathname: "/",
  reducedMotion: false,
  dismissTo: vi.fn(),
  navigate: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  return {
    ...actual,
    withSpring: vi.fn(actual.withSpring),
    withTiming: vi.fn(actual.withTiming),
  };
});

vi.mock("@mobile/components/GradientFill", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/components/GradientFill")>();
  return { ...actual, LinearGradientFill: vi.fn(() => null) };
});

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  usePathname: () => state.pathname,
  useRouter: () => ({
    back: vi.fn(),
    dismissTo: state.dismissTo,
    navigate: state.navigate,
    push: state.push,
    replace: state.replace,
  }),
}));

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => state.reducedMotion,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: state.authed, ready: true }),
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
import { LinearGradientFill } from "@mobile/components/GradientFill";
import type { BottomNavRouteId } from "@mobile/navigation/bottomNavActiveRoute";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";

const withSpringSpy = vi.mocked(Reanimated.withSpring);
const withTimingSpy = vi.mocked(Reanimated.withTiming);
const indicatorSpring = springConfig("indicator");
const microFade = timingConfig(motion.duration.micro, "out");

function dock(
  variant: "legacy" | "v2" = "v2",
  activeRouteId?: BottomNavRouteId,
) {
  return createElement(
    CustomerShellContext.Provider,
    { value: variant },
    createElement(CustomerMobileBottomNav, { activeRouteId, bottomInset: 0 }),
  );
}

/** A phone-width window: happy-dom reports 0, which would put every cell at 0. */
const PHONE_WIDTH = 390;

/**
 * Cells share the bar interior (window minus the 8dp bar padding each side):
 * four cells, Home / GoGoLink / Quest / Message. The chat flag is unset here,
 * as in production, so the last cell is named Activity (index 3, /wallet).
 */
function cellWidth(): number {
  return (PHONE_WIDTH - 16) / 4;
}

function indicatorSprings(): typeof withSpringSpy.mock.calls {
  return withSpringSpy.mock.calls.filter(([, config]) =>
    Object.is(
      (config as { stiffness?: number } | undefined)?.stiffness,
      indicatorSpring.stiffness,
    ) &&
    Object.is(
      (config as { damping?: number } | undefined)?.damping,
      indicatorSpring.damping,
    ) &&
    Object.is((config as { mass?: number } | undefined)?.mass, indicatorSpring.mass),
  );
}

function cell(index = 0): HTMLElement {
  return screen.getAllByTestId("customer-bottom-nav-indicator-cell")[index];
}

function expectCellAt(position: number, index = 0) {
  expect(cell(index).style.transform).toBe(
    `translateX(${position * cellWidth()}px)`,
  );
}

async function flushFrame() {
  await act(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
}

describe("v2 bottom bar indicator", () => {
  beforeAll(() => {
    // react-native-web reads the window from documentElement.clientWidth and
    // refreshes it on `resize`.
    Object.defineProperty(document.documentElement, "clientWidth", {
      configurable: true,
      value: PHONE_WIDTH,
    });
    window.dispatchEvent(new Event("resize"));
  });

  afterAll(() => {
    Reflect.deleteProperty(document.documentElement, "clientWidth");
    window.dispatchEvent(new Event("resize"));
  });

  beforeEach(() => {
    state.authed = true;
    state.pathname = "/";
    state.reducedMotion = false;
    state.dismissTo.mockClear();
    state.navigate.mockClear();
    state.push.mockClear();
    state.replace.mockClear();
    withSpringSpy.mockClear();
    withTimingSpy.mockClear();
    vi.mocked(LinearGradientFill).mockClear();
  });

  it("renders ONE decorative marker for the whole bar, never one per tab", () => {
    render(dock());

    expect(screen.getAllByTestId("customer-bottom-nav-indicator")).toHaveLength(1);
    expect(
      screen.getAllByTestId("customer-bottom-nav-indicator-cell"),
    ).toHaveLength(1);
    expect(
      screen
        .getByTestId("customer-bottom-nav-indicator")
        .getAttribute("aria-hidden"),
    ).toBe("true");
    // The marker is not a control: the bar exposes exactly the four tabs.
    expect(
      screen.getAllByRole("button").map((node) => node.getAttribute("aria-label")),
    ).toEqual(["Home", "GoGoLink", "Quest", "Activity"]);
  });

  it("legacy keeps its per-tab selection and renders no sliding marker", () => {
    render(dock("legacy"));

    expect(screen.queryByTestId("customer-bottom-nav-indicator")).toBeNull();
    expect(screen.getByTestId("bottom-nav-active-rim-home")).toBeTruthy();
  });

  it("draws the glow with LinearGradientFill: primary at 12% fading to transparent", () => {
    render(dock());

    expect(vi.mocked(LinearGradientFill)).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: "toBottom",
        stops: [
          ["0%", "rgba(0, 204, 153, 0.12)"],
          ["100%", "rgba(0, 204, 153, 0)"],
        ],
      }),
      undefined,
    );
  });

  it("a tab press starts the slide on spring.indicator before navigation is called", () => {
    render(dock());
    withSpringSpy.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Activity" }));

    expect(state.navigate).toHaveBeenCalledWith("/wallet");
    const springs = indicatorSprings();
    expect(springs).toHaveLength(1);
    expect(springs[0][0]).toBe(3);
    const springOrder =
      withSpringSpy.mock.invocationCallOrder[
        withSpringSpy.mock.calls.indexOf(springs[0])
      ];
    expect(springOrder).toBeLessThan(state.navigate.mock.invocationCallOrder[0]);
  });

  it("the route change that follows a press does not restart the spring", () => {
    const view = render(dock());
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    withSpringSpy.mockClear();

    state.pathname = "/wallet";
    view.rerender(dock());

    expect(indicatorSprings()).toHaveLength(0);
    expectCellAt(3);
    expect(
      screen.getByRole("button", { name: "Activity" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("a rapid second switch re-aims the running spring at the newest tab", () => {
    const view = render(dock());
    withSpringSpy.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Quest" }));
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));

    expect(indicatorSprings().map(([toValue]) => toValue)).toEqual([2, 3]);

    withSpringSpy.mockClear();
    state.pathname = "/wallet";
    view.rerender(dock());
    expect(indicatorSprings()).toHaveLength(0);
    expectCellAt(3);
  });

  it("a route change without a press (back gesture, deep link) still slides", () => {
    const view = render(dock());
    withSpringSpy.mockClear();

    state.pathname = "/wallet";
    view.rerender(dock());

    expect(indicatorSprings().map(([toValue]) => toValue)).toEqual([3]);
  });

  it("Profile (opened from Home's avatar) selects no tab: the marker fades out, then lands back on Home in place", () => {
    const view = render(dock());
    withSpringSpy.mockClear();
    withTimingSpy.mockClear();

    state.pathname = "/profile";
    view.rerender(dock());
    expect(withTimingSpy).toHaveBeenCalledWith(0, microFade);
    view.rerender(dock());
    expect(cell().style.opacity).toBe("0");
    expect(
      screen
        .getAllByRole("button")
        .map((node) => node.getAttribute("aria-selected")),
    ).toEqual(["false", "false", "false", "false"]);

    // Back to Home: no sweep, a fade-in on the Home cell.
    withTimingSpy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(indicatorSprings()).toHaveLength(0);
    expect(withTimingSpy).toHaveBeenCalledWith(1, microFade);
    expect(state.navigate).toHaveBeenCalledWith("/");
    state.pathname = "/";
    view.rerender(dock());
    expectCellAt(0);
    expect(cell().style.opacity).toBe("1");
  });

  it("a screen that pins Profile (legal, GoGoTrack) hides the marker under v2", () => {
    render(dock());
    withTimingSpy.mockClear();

    state.pathname = "/gototrack";
    render(dock("v2", "profile"));

    expect(withTimingSpy).toHaveBeenCalledWith(0, microFade);
  });

  it("re-tapping the selected tab leaves the marker where it is", () => {
    render(dock());
    withSpringSpy.mockClear();
    withTimingSpy.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Home" }));

    expect(indicatorSprings()).toHaveLength(0);
    expect(withTimingSpy).not.toHaveBeenCalled();
  });

  it("Reduce Motion: the marker jumps — no spring, no fade", () => {
    state.reducedMotion = true;
    const view = render(dock());
    withSpringSpy.mockClear();
    withTimingSpy.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    state.pathname = "/wallet";
    view.rerender(dock());

    expect(withSpringSpy).not.toHaveBeenCalled();
    expect(withTimingSpy).not.toHaveBeenCalled();
    expectCellAt(3);
    expect(cell().style.opacity).toBe("1");
  });

  it("no selected tab hides the marker; arriving from there lands in place and fades in", () => {
    state.pathname = "/";
    const view = render(dock());
    withTimingSpy.mockClear();

    // Home -> a shop page: no tab owns it, so the marker fades out.
    state.pathname = "/shop/abc";
    view.rerender(dock());
    expect(withTimingSpy).toHaveBeenCalledWith(0, microFade);
    view.rerender(dock());
    expect(cell().style.opacity).toBe("0");

    // Shop page -> Activity: no sweep across cells the user never left.
    withSpringSpy.mockClear();
    withTimingSpy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(indicatorSprings()).toHaveLength(0);
    expect(withTimingSpy).toHaveBeenCalledWith(1, microFade);
    state.pathname = "/wallet";
    view.rerender(dock());
    expectCellAt(3);
    expect(cell().style.opacity).toBe("1");
  });

  it("a pushed screen's own dock carries the marker on instead of snapping it", () => {
    // Hosted dock under the tabs, then a shop page pushes its own dock.
    render(dock());
    withTimingSpy.mockClear();

    state.pathname = "/shop/abc";
    render(dock());

    // Not a cold start: the incoming dock animates from the one underneath.
    expect(withTimingSpy).toHaveBeenCalledWith(0, microFade);
  });

  it("a covered dock never writes, even when its own route mapping changes", () => {
    // Hosted dock (follows the pathname) under a money screen whose own dock
    // pins Activity.
    const underneath = render(dock());
    state.pathname = "/withdraw";
    render(dock("v2", "wallet"));
    withSpringSpy.mockClear();
    withTimingSpy.mockClear();

    // The covered dock now maps the pathname to "no tab" — it must not hide
    // the marker the visible dock is showing.
    state.pathname = "/shop/abc";
    underneath.rerender(dock());

    expect(withSpringSpy).not.toHaveBeenCalled();
    expect(withTimingSpy).not.toHaveBeenCalled();
    expectCellAt(3, 0);
    expect(cell(0).style.opacity).toBe("1");
  });

  it("after a pop, the revealed dock re-aims even when its cell never changed", async () => {
    // Activity's own dock (override: wallet), then a shop page on top of it.
    const underneath = render(dock("v2", "wallet"));
    state.pathname = "/shop/abc";
    const top = render(dock());
    withTimingSpy.mockClear();

    // Pop: the Activity dock is visible again and its props never changed, so
    // only the deferred resync can bring the marker back.
    top.unmount();
    await flushFrame();
    expect(withTimingSpy).toHaveBeenCalledWith(1, microFade);
    underneath.rerender(dock("v2", "wallet"));
    expectCellAt(3);
    expect(cell().style.opacity).toBe("1");
  });

  it("icon press dips to tabIconPress and releases on spring.press", async () => {
    render(dock());
    withSpringSpy.mockClear();
    withTimingSpy.mockClear();
    const quest = screen.getByRole("button", { name: "Quest" });

    // react-native-web holds press-in for 50ms (DEFAULT_PRESS_DELAY_MS).
    await act(async () => {
      fireEvent.mouseDown(quest);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(withTimingSpy).toHaveBeenCalledWith(
      motion.scale.tabIconPress,
      microFade,
    );
    expect(withSpringSpy).not.toHaveBeenCalledWith(1, springConfig("press"));

    await act(async () => {
      fireEvent.mouseUp(quest);
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(withSpringSpy).toHaveBeenCalledWith(1, springConfig("press"));
  });

  it("Reduce Motion: the icon does not dip on press", async () => {
    state.reducedMotion = true;
    render(dock());
    withTimingSpy.mockClear();
    withSpringSpy.mockClear();
    const quest = screen.getByRole("button", { name: "Quest" });

    await act(async () => {
      fireEvent.mouseDown(quest);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await act(async () => {
      fireEvent.mouseUp(quest);
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(withTimingSpy).not.toHaveBeenCalledWith(
      motion.scale.tabIconPress,
      expect.anything(),
    );
    expect(withSpringSpy).not.toHaveBeenCalledWith(1, springConfig("press"));
  });
});
