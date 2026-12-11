import { useEffect, useState } from "react";
import { Text } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Foldable plan, slice 1.3 (knowledge/surfaces/foldable-dual-pane.md).
 *
 * AccountPageShell owns the page scroller for Wallet, Profile and every profile
 * sub-page, Quest and Invite. Folding, turning or resizing a large-screen phone
 * crosses two of its lines: the profile rail (768 wide with at least 600 of
 * height, and 1024) and the desktop line (1024), where pull to refresh used to
 * come and go. Both changed the element tree above the page, so React remounted
 * the page body and its state was lost. Play's Tier 3 "adaptive ready" check
 * fails an app that loses typed text or scroll position on a configuration
 * change, and a remount loses both.
 */
const windowSize = vi.hoisted(() => ({ height: 900, width: 390 }));
const route = vi.hoisted(() => ({ pathname: "/profile" }));
const lifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: windowSize.height,
      scale: 1,
      width: windowSize.width,
    }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => ({}),
    usePathname: () => route.pathname,
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => true,
      navigate: vi.fn(),
      push: vi.fn(),
      replace: vi.fn(),
    }),
  };
});

// The desktop footer pulls in links, markets and store badges; this suite is
// about which tree the shell renders, so it stands in as nothing.
vi.mock("@mobile/components/CustomerDesktopFooter", () => ({
  CustomerDesktopFooter: () => null,
}));

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { findRefreshControls } from "@mobile/test-support/refreshControls";

let draftSeed = 0;

/** Stands in for a page body: its state is created once per mount. */
function StatefulPage() {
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
  return <Text testID="page-state">{draft}</Text>;
}

type ShellProps = {
  activeRouteId: "profile" | "quest";
  onRefresh?: () => unknown;
  showProfileRail?: boolean;
};

let queryClient: QueryClient;

function tree(props: ShellProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <AccountPageShell {...props} title="Page">
        <StatefulPage />
      </AccountPageShell>
    </QueryClientProvider>
  );
}

function resize(
  view: ReturnType<typeof render>,
  props: ShellProps,
  next: { width: number; height?: number },
) {
  windowSize.width = next.width;
  if (next.height !== undefined) windowSize.height = next.height;
  view.rerender(tree(props));
}

const railShown = () => screen.queryByTestId("account-profile-rail") !== null;
const pageState = () => screen.getByTestId("page-state").textContent;
/** One entry per mounted RefreshControl: whether a pull works there. */
const pullWorks = (view: ReturnType<typeof render>) =>
  findRefreshControls(view.container).map((control) => control.enabled !== false);

describe("AccountPageShell keeps the page body mounted", () => {
  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    windowSize.width = 390;
    windowSize.height = 900;
    route.pathname = "/profile";
    lifecycle.mounts = 0;
    lifecycle.unmounts = 0;
    draftSeed = 0;
  });

  it("given the Profile hub on a foldable crossing the rail line (767 -> 768 -> 767 wide) > then the page keeps its state and only the rail comes and goes", () => {
    const props: ShellProps = { activeRouteId: "profile", showProfileRail: true };
    windowSize.width = 767;
    const view = render(tree(props));
    expect(railShown()).toBe(false);

    resize(view, props, { width: 768 });
    expect(railShown()).toBe(true);
    expect(pageState()).toBe("draft-1");

    resize(view, props, { width: 767 });
    expect(railShown()).toBe(false);
    expect(pageState()).toBe("draft-1");

    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("given a profile sub-page that has no rail on a phone (390 -> 768 -> 1024 -> 390 wide) > then the page keeps its state while the surface and rail appear around it", () => {
    route.pathname = "/profile/edit";
    const props: ShellProps = { activeRouteId: "profile" };
    const view = render(tree(props));
    expect(railShown()).toBe(false);

    resize(view, props, { width: 768 });
    expect(railShown()).toBe(true);

    resize(view, props, { width: 1024 });
    expect(railShown()).toBe(true);

    resize(view, props, { width: 390 });
    expect(railShown()).toBe(false);

    expect(pageState()).toBe("draft-1");
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("given a page with pull to refresh crossing the desktop line (1023 -> 1024 -> 1023 wide) > then the page keeps its state and the refresh control stays mounted, switched off on desktop", () => {
    route.pathname = "/quest";
    const props: ShellProps = { activeRouteId: "quest", onRefresh: vi.fn() };
    windowSize.width = 1023;
    const view = render(tree(props));
    expect(pullWorks(view)).toEqual([true]);

    resize(view, props, { width: 1024 });
    expect(pageState()).toBe("draft-1");
    expect(pullWorks(view)).toEqual([false]);

    resize(view, props, { width: 1023 });
    expect(pageState()).toBe("draft-1");
    expect(pullWorks(view)).toEqual([true]);

    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("given the same inputs as before the fix > then the rail and the page title show exactly where they did", () => {
    // [width, height, path, props, rail, title]. The title belongs to the surface
    // card, so a page without the card (Quest, a sub-page on a phone) has none.
    const cases: Array<[number, number, string, ShellProps, boolean, boolean]> = [
      [390, 900, "/profile", { activeRouteId: "profile", showProfileRail: true }, false, true],
      [767, 900, "/profile", { activeRouteId: "profile", showProfileRail: true }, false, true],
      [768, 900, "/profile", { activeRouteId: "profile", showProfileRail: true }, true, true],
      [768, 599, "/profile", { activeRouteId: "profile", showProfileRail: true }, false, true],
      [390, 900, "/profile/edit", { activeRouteId: "profile" }, false, false],
      [1023, 900, "/profile/edit", { activeRouteId: "profile" }, true, true],
      [1024, 500, "/profile/edit", { activeRouteId: "profile" }, true, true],
      [1280, 900, "/quest", { activeRouteId: "quest" }, false, false],
    ];
    const first = cases[0];
    route.pathname = first[2];
    const view = render(tree(first[3]));
    for (const [width, height, pathname, props, rail, title] of cases) {
      route.pathname = pathname;
      resize(view, props, { width, height });
      expect({
        width,
        height,
        pathname,
        rail: railShown(),
        title: screen.queryByText("Page") !== null,
      }).toEqual({ width, height, pathname, rail, title });
    }
  });

  it("given a layout that does not use a wrapper > then that wrapper renders with display: contents, so it adds no box and the page lays out as before", () => {
    // The three shell Views above the page body, outermost first: the desktop
    // cap, the surface card, and the content column.
    const shellBoxes = () => {
      const content = screen.getByTestId("page-state").parentElement as HTMLElement;
      const surface = content.parentElement as HTMLElement;
      const cap = surface.parentElement as HTMLElement;
      return [cap, surface, content].map((element) => getComputedStyle(element).display);
    };
    route.pathname = "/quest";
    const view = render(tree({ activeRouteId: "quest" }));
    expect(shellBoxes()).toEqual(["contents", "contents", "flex"]);

    route.pathname = "/profile";
    const hub: ShellProps = { activeRouteId: "profile", showProfileRail: true };
    resize(view, hub, { width: 767 });
    expect(shellBoxes()).toEqual(["contents", "flex", "flex"]);

    resize(view, hub, { width: 768 });
    expect(shellBoxes()).toEqual(["flex", "flex", "flex"]);
  });
});
