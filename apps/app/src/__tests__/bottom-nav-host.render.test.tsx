import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import {
  BottomNavHostProvider,
  useBottomNavHosted,
  useHostedActiveTabPress,
  useHostedActiveTabPressDispatch,
  useHostedBottomNavSuppressed,
  useSuppressHostedBottomNav,
} from "@mobile/navigation/bottomNavHost";

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(BottomNavHostProvider, null, children);

describe("bottom nav host", () => {
  it("given no provider > then nothing is hosted and every signal is inert", () => {
    /*
     * This is what keeps the stack routes that render their own dock — /spend,
     * /shop/[id], /login, wallet — working untouched. They never see a
     * provider, so the hooks answer false and their own dock still renders.
     */
    const { result } = renderHook(() => ({
      hosted: useBottomNavHosted(),
      suppressed: useHostedBottomNavSuppressed(),
    }));
    expect(result.current.hosted).toBe(false);
    expect(result.current.suppressed).toBe(false);
  });

  it("given the provider > then screens underneath know the layout owns the dock", () => {
    const { result } = renderHook(() => useBottomNavHosted(), { wrapper });
    expect(result.current).toBe(true);
  });

  it("given a screen registers a re-tap handler > then the hosted dock reaches it", () => {
    const calls: string[] = [];
    const { result } = renderHook(
      () => {
        useHostedActiveTabPress((routeId) => calls.push(routeId));
        return useHostedActiveTabPressDispatch();
      },
      { wrapper },
    );
    act(() => result.current("home"));
    expect(calls).toEqual(["home"]);
  });

  it("keeps retained Home and Profile handlers separate and clears only the unmounted route", () => {
    const calls: string[] = [];
    const home = () => calls.push("home");
    const profile = () => calls.push("profile");
    const { result, rerender } = renderHook(({ profileMounted }) => {
      useHostedActiveTabPress(home, "home");
      useHostedActiveTabPress(profileMounted ? profile : undefined, "profile");
      return useHostedActiveTabPressDispatch();
    }, { wrapper, initialProps: { profileMounted: true } });
    act(() => result.current("home"));
    act(() => result.current("profile"));
    act(() => result.current("home"));
    expect(calls).toEqual(["home", "profile", "home"]);
    rerender({ profileMounted: false });
    act(() => result.current("home"));
    act(() => result.current("profile"));
    expect(calls).toEqual(["home", "profile", "home", "home"]);
  });

  it("given the screen unmounts > then the dock can no longer scroll it", () => {
    // A dock that outlives the screen it was scrolling is the whole risk of
    // moving the callback out of the screen.
    const calls: string[] = [];
    let dispatch: ((routeId: "home") => void) | undefined;
    const { unmount } = renderHook(
      () => {
        useHostedActiveTabPress((routeId) => calls.push(routeId));
        dispatch = useHostedActiveTabPressDispatch();
      },
      { wrapper },
    );
    unmount();
    act(() => dispatch?.("home"));
    expect(calls).toEqual([]);
  });

  it("given an overlay owns the bottom > then the dock stands down, and returns when it closes", () => {
    const { result, rerender } = renderHook(
      ({ active }: { active: boolean }) => {
        useSuppressHostedBottomNav(active);
        return useHostedBottomNavSuppressed();
      },
      { wrapper, initialProps: { active: false } },
    );
    expect(result.current).toBe(false);
    rerender({ active: true });
    expect(result.current).toBe(true);
    rerender({ active: false });
    expect(result.current).toBe(false);
  });

  it("given two overlays > then the first to close does not uncover the second", () => {
    // Counted, not boolean: the consent banner and a sheet can overlap.
    const { result, rerender } = renderHook(
      ({ a, b }: { a: boolean; b: boolean }) => {
        useSuppressHostedBottomNav(a);
        useSuppressHostedBottomNav(b);
        return useHostedBottomNavSuppressed();
      },
      { wrapper, initialProps: { a: true, b: true } },
    );
    expect(result.current).toBe(true);
    rerender({ a: false, b: true });
    expect(result.current).toBe(true);
    rerender({ a: false, b: false });
    expect(result.current).toBe(false);
  });
});
