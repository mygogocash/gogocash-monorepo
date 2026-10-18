import { act, render, renderHook } from "@testing-library/react";
import { NavigationContext } from "expo-router/react-navigation";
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
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";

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

  it("given two mounted tab screens > then the re-tap reaches the focused one, and follows focus", () => {
    /*
     * Tabs keep a visited scene mounted. With one handler slot, the last screen
     * to MOUNT kept the dock: open Wallet once, go back to Home, and a re-tap of
     * Home reached Wallet's handler (which ignores "home") — Home's re-tap to
     * scroll up or refresh was dead. The slot follows focus instead.
     */
    const calls: string[] = [];
    type Listener = () => void;
    const screens = new Map<string, { focused: boolean; listeners: Map<string, Set<Listener>> }>();
    const navigationFor = (name: string) => {
      const state = { focused: name === "home", listeners: new Map<string, Set<Listener>>() };
      screens.set(name, state);
      return {
        addListener: (event: string, listener: Listener) => {
          const set = state.listeners.get(event) ?? new Set<Listener>();
          set.add(listener);
          state.listeners.set(event, set);
          return () => set.delete(listener);
        },
        isFocused: () => state.focused,
      };
    };
    const focus = (name: string) =>
      act(() => {
        for (const [screenName, state] of screens) {
          const next = screenName === name;
          if (state.focused === next) continue;
          state.focused = next;
          state.listeners.get(next ? "focus" : "blur")?.forEach((listener) => listener());
        }
      });
    let dispatch: ((routeId: "home" | "wallet") => void) | undefined;
    function Screen({ name }: { name: "home" | "wallet" }) {
      useHostedActiveTabPress((routeId) => calls.push(`${name}:${routeId}`), useScreenFocused());
      return null;
    }
    function Dock() {
      dispatch = useHostedActiveTabPressDispatch();
      return null;
    }
    const homeNavigation = navigationFor("home");
    const walletNavigation = navigationFor("wallet");
    render(
      createElement(
        BottomNavHostProvider,
        null,
        createElement(NavigationContext.Provider, { value: homeNavigation as never }, createElement(Screen, { name: "home" })),
        createElement(NavigationContext.Provider, { value: walletNavigation as never }, createElement(Screen, { name: "wallet" })),
        createElement(Dock),
      ),
    );
    act(() => dispatch?.("home"));
    expect(calls).toEqual(["home:home"]);
    focus("wallet");
    act(() => dispatch?.("wallet"));
    focus("home");
    act(() => dispatch?.("home"));
    expect(calls).toEqual(["home:home", "wallet:wallet", "home:home"]);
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
