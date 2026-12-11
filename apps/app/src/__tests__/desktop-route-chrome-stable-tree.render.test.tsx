import { createElement, useEffect, useState } from "react";
import type { ComponentType } from "react";
import { Text } from "react-native";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Foldable plan, slice 1.1 (knowledge/surfaces/foldable-dual-pane.md).
 *
 * The root layout wraps the whole navigator in CustomerDesktopRouteChrome. A
 * window that crosses the desktop line (1024dp: Google's 4:3 test foldable turned
 * sideways, a split-screen resize, a browser resize), or a desktop-wide visit that
 * moves into or out of a self-chrome route, must keep the routed screens mounted.
 * Play's Tier 3 "adaptive ready" check fails an app that loses scroll position or
 * typed text on a configuration change, and a remount loses both.
 */
const windowSize = vi.hoisted(() => ({ width: 390 }));
const route = vi.hoisted(() => ({ pathname: "/wallet" }));
const lifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  const { createElement: create, forwardRef } = await import("react");
  // View flattening happens only on native, and react-native-web drops the
  // `collapsable` prop, so this View passes the value it receives on as a
  // data attribute that the DOM keeps.
  const BaseView = actual.View as unknown as ComponentType<
    Record<string, unknown>
  >;
  const View = forwardRef<unknown, Record<string, unknown>>((props, ref) =>
    create(BaseView, {
      ...props,
      dataSet: {
        ...(props.dataSet as object | undefined),
        collapsable: String(props.collapsable),
      },
      ref,
    }),
  );
  return {
    ...actual,
    View,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 768,
      scale: 1,
      width: windowSize.width,
    }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, usePathname: () => route.pathname };
});

// The real header pulls in search, auth and navigation; this suite is about
// which tree the chrome renders, so a marker stands in for it.
vi.mock("@mobile/components/CustomerDesktopHeader", async () => {
  const { View } = await import("react-native");
  const { createElement: create } = await import("react");
  return {
    CustomerDesktopHeader: () => create(View, { testID: "desktop-header" }),
  };
});

import { CustomerDesktopRouteChrome } from "@mobile/components/CustomerDesktopRouteChrome";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

let draftSeed = 0;

/** Stands in for a routed screen: its state is created once per mount. */
function StatefulScreen() {
  const [draft] = useState(() => {
    draftSeed += 1;
    return `draft-${draftSeed}`;
  });
  useEffect(() => {
    lifecycle.mounts += 1;
    return () => {
      lifecycle.unmounts += 1;
    };
  }, []);
  return createElement(Text, { testID: "screen-state" }, draft);
}

function tree() {
  return createElement(
    ThemeProvider,
    {},
    createElement(
      CustomerDesktopRouteChrome,
      null,
      createElement(StatefulScreen),
    ),
  );
}

function rerenderAt(
  view: ReturnType<typeof render>,
  next: { width?: number; pathname?: string },
) {
  if (next.width !== undefined) windowSize.width = next.width;
  if (next.pathname !== undefined) route.pathname = next.pathname;
  view.rerender(tree());
}

const headerShown = () => screen.queryByTestId("desktop-header") !== null;

/** The chrome's root View: the parent of the View that holds the routed screens. */
const chromeRoot = () =>
  screen.getByTestId("screen-state").parentElement?.parentElement ?? null;

describe("CustomerDesktopRouteChrome keeps the routed screens mounted", () => {
  beforeEach(() => {
    windowSize.width = 390;
    route.pathname = "/wallet";
    lifecycle.mounts = 0;
    lifecycle.unmounts = 0;
    draftSeed = 0;
  });

  it("given a 4:3 foldable turned sideways (1023 -> 1024 -> 1023 wide) > then the screen keeps its state and only the header comes and goes", () => {
    windowSize.width = 1023;
    const view = render(tree());
    expect(headerShown()).toBe(false);

    rerenderAt(view, { width: 1024 });
    expect(headerShown()).toBe(true);
    expect(screen.getByTestId("desktop-route-chrome")).toBeTruthy();

    rerenderAt(view, { width: 1023 });
    expect(headerShown()).toBe(false);
    expect(screen.queryByTestId("desktop-route-chrome")).toBeNull();

    expect(screen.getByTestId("screen-state").textContent).toBe("draft-1");
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("given a phone that unfolds straight to a desktop-wide window (390 -> 1280) > then the screen keeps its state", () => {
    const view = render(tree());
    rerenderAt(view, { width: 1280 });

    expect(headerShown()).toBe(true);
    expect(screen.getByTestId("screen-state").textContent).toBe("draft-1");
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("given a desktop-wide window moving between a chrome route and a self-chrome route > then the navigator below is not rebuilt", () => {
    windowSize.width = 1280;
    const view = render(tree());
    expect(headerShown()).toBe(true);

    rerenderAt(view, { pathname: "/" });
    expect(headerShown()).toBe(false);

    rerenderAt(view, { pathname: "/login" });
    expect(headerShown()).toBe(false);

    rerenderAt(view, { pathname: "/wallet" });
    expect(headerShown()).toBe(true);

    expect(screen.getByTestId("screen-state").textContent).toBe("draft-1");
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("given either side of the desktop line > then the root View is never flattened on native, so the navigator keeps one native parent", () => {
    windowSize.width = 1023;
    const view = render(tree());
    const root = chromeRoot();
    expect(root?.dataset.collapsable).toBe("false");

    rerenderAt(view, { width: 1024 });
    expect(screen.getByTestId("desktop-route-chrome")).toBe(root);
    expect(root?.dataset.collapsable).toBe("false");
  });

  it("given the same inputs as before the fix > then the header shows exactly where it did", () => {
    const cases: Array<[number, string, boolean]> = [
      [390, "/wallet", false],
      [768, "/wallet", false],
      [1023, "/wallet", false],
      [1024, "/wallet", true],
      [1024, "/", false],
      [1024, "/login", false],
      [1024, "/terms-of-service/", false],
      [1440, "/shops", true],
    ];
    const view = render(tree());
    for (const [width, pathname, expected] of cases) {
      rerenderAt(view, { width, pathname });
      expect({ width, pathname, header: headerShown() }).toEqual({
        width,
        pathname,
        header: expected,
      });
    }
  });
});
