import { createElement, type ReactNode } from "react";
import { Text } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const screenSize = vi.hoisted(() => ({ width: 393 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { BottomNavHostProvider, useHostedActiveTabPressDispatch } from "@mobile/navigation/bottomNavHost";
import { findRefreshControls, getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

/*
 * The account shell owns the page scroller for Wallet, Profile, Invite, All
 * transactions and the other account pages, so it owns their pull to refresh:
 * one native control, wired to the page's own refetch, and a re-tap of the
 * hosted dock's active tab at the top of the page refreshes it too. On desktop
 * widths there is no pull, so the control is switched off; it stays mounted so
 * a page crossing the desktop line keeps its place in the tree (see
 * account-page-shell-stable-tree.render.test.tsx).
 */

function withClient(node: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client: queryClient }, node);
}

function shell(onRefresh?: () => unknown) {
  return createElement(AccountPageShell, {
    activeRouteId: "wallet",
    children: createElement(Text, null, "Wallet rows"),
    onRefresh,
    title: "Wallet",
  });
}

let dispatch: ((routeId: "wallet") => void) | null = null;
function HostedDock() {
  dispatch = useHostedActiveTabPressDispatch();
  return null;
}

beforeEach(() => {
  screenSize.width = 393;
  dispatch = null;
});

describe("AccountPageShell pull to refresh", () => {
  it("phone > given onRefresh > one RefreshControl on the page scroller, and a pull calls the page's refetch", async () => {
    const refetch = vi.fn(async () => undefined);
    const { container } = render(withClient(shell(refetch)));
    expect(findRefreshControls(container).map((control) => control.enabled)).toEqual([true]);
    await pullToRefresh(container);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });

  it("phone > given no onRefresh > no RefreshControl", () => {
    const { container } = render(withClient(shell()));
    expect(findRefreshControls(container)).toHaveLength(0);
  });

  it("desktop > given onRefresh > the RefreshControl stays mounted, switched off (there is no pull on a desktop)", () => {
    screenSize.width = 1280;
    const { container } = render(withClient(shell(vi.fn())));
    expect(findRefreshControls(container).map((control) => control.enabled)).toEqual([false]);
  });

  it("hosted dock > given a re-tap of the active tab at the top > refreshes the page", async () => {
    const refetch = vi.fn(async () => undefined);
    render(withClient(createElement(BottomNavHostProvider, null, shell(refetch), createElement(HostedDock))));
    expect(dispatch).not.toBeNull();
    await act(async () => {
      dispatch?.("wallet");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
