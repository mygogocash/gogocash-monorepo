import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NavigationContext } from "expo-router/react-navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Founder ask, 8 Nov 2026: the Quest page opens on Leaderboard, and a tap on
 * Quest in the bottom bar always shows Leaderboard, even when the member had
 * moved to Tasks earlier (the (tabs) navigator keeps the Quest scene mounted).
 * How to earn points is a sheet now; quest-guide-help-sheet covers it. Coming back from a page Quest opened (History by the
 * clock button, a shop) keeps the tab the member was on: only the bar's own
 * Quest press resets it, never a focus.
 *
 * The bar is our own dock (the navigator's tab bar is hidden), so the
 * navigator's `tabPress` never fires for it. The tree below is the (tabs)
 * layout's: one hosted dock beside the Quest scene, the scene inside a
 * navigation context whose focus the test moves, as a push and a Back would.
 */

vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest,guideDock";
});

/** Where the router is, and what the bar and the page asked it to do. */
const nav = vi.hoisted(() => ({ navigate: vi.fn(), pathname: "/quest", push: vi.fn() }));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    usePathname: () => nav.pathname,
    useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: nav.navigate, push: nav.push, replace: vi.fn() }),
  };
});
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { android: { versionCode: 1 }, ios: { buildNumber: "1" }, version: "1.0.0" } },
}));
vi.mock("@mobile/api/questTaskAnalytics", () => ({ recordQuestTaskActivity: vi.fn(async () => true) }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock("@mobile/lib/haptics", () => ({
  haptics: { impact: vi.fn(async () => {}), moment: vi.fn(async () => {}), selection: vi.fn(async () => {}) },
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));
// A phone: the drawn Quest page and the drawn dock are the phone layout.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 812, scale: 2, width: 375 }) };
});

const { ToastProvider } = await import("@mobile/components/Toast");
const { CustomerMobileBottomNav } = await import("@mobile/components/CustomerMobileBottomNav");
const { BottomNavHostProvider, useHostedActiveTabPressDispatch } = await import("@mobile/navigation/bottomNavHost");
const { CustomerQuestScreen } = await import("@mobile/screens/CustomerQuestScreen");

type Listener = () => void;

/** The Quest scene's place in the navigator: focused, until a page is pushed over it or another tab opens. */
function questSceneNavigation() {
  const listeners = new Map<string, Set<Listener>>();
  const state = { focused: true };
  return {
    navigation: {
      addListener: (event: string, listener: Listener) => {
        const set = listeners.get(event) ?? new Set<Listener>();
        set.add(listener);
        listeners.set(event, set);
        return () => set.delete(listener);
      },
      isFocused: () => state.focused,
    },
    setFocused(next: boolean) {
      act(() => {
        if (state.focused === next) return;
        state.focused = next;
        listeners.get(next ? "focus" : "blur")?.forEach((listener) => listener());
      });
    },
  };
}

/** The (tabs) layout's dock: outside the scene, its re-tap handed to the focused screen. */
function HostedDock() {
  const onActiveTabPress = useHostedActiveTabPressDispatch();
  return createElement(CustomerMobileBottomNav, { bottomInset: 0, onActiveTabPress });
}

function renderQuestTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scene = questSceneNavigation();
  const tree = () =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        ToastProvider,
        {},
        createElement(
          BottomNavHostProvider,
          null,
          createElement(NavigationContext.Provider, { value: scene.navigation as never }, createElement(CustomerQuestScreen, {})),
          createElement(HostedDock),
        ),
      ),
    );
  const { rerender } = render(tree());
  return {
    scene,
    /** The router lands on `pathname`: the same tree draws again, so the dock reads where it is now. */
    moveTo(pathname: string) {
      nav.pathname = pathname;
      rerender(tree());
    },
  };
}

/** The Quest page's own tabs (the bar's tabs are Home, Wallet, Quest, Profile). */
const questTab = (name: "Leaderboard" | "Tasks") => screen.getByRole("tab", { name });
const barQuest = () => within(screen.getByTestId("guide-dock")).getByRole("tab", { name: "Quest" });
const band = () => screen.getByTestId("guide-quest-tab-band");

async function switchToTasks() {
  fireEvent.click(await screen.findByRole("tab", { name: "Tasks" }));
  expect(questTab("Tasks").getAttribute("aria-selected")).toBe("true");
  expect(within(band()).getByText("Points so far")).toBeTruthy();
}

function expectLeaderboardAtOnce() {
  expect(questTab("Leaderboard").getAttribute("aria-selected")).toBe("true");
  expect(questTab("Tasks").getAttribute("aria-selected")).toBe("false");
  expect(within(band()).getByTestId("guide-quest-my-card")).toBeTruthy();
  expect(within(band()).queryByText("Points so far")).toBeNull();
  // Landing on the opening tab is not a switch: it is simply there, not fading in.
  expect(getComputedStyle(band()).opacity).toBe("1");
  expect(getComputedStyle(screen.getByTestId("guide-quest-tab-sheet")).opacity).toBe("1");
}

beforeEach(() => {
  nav.navigate.mockClear();
  nav.push.mockClear();
  nav.pathname = "/quest";
});

afterEach(cleanup);

describe("Quest opens on Leaderboard, and the bar's Quest tap returns to it (founder, 8 Nov 2026)", () => {
  it("open > given the Quest tab > then Leaderboard is picked and its board is simply there", async () => {
    renderQuestTab();
    await screen.findByRole("tab", { name: "Leaderboard" });
    expectLeaderboardAtOnce();
    // How to earn points is a sheet behind the header's "?", not a tab (founder decision, 8 Nov 2026, option A).
    expect(screen.queryByRole("tab", { name: "How to earn points" })).toBeNull();
  });

  it("bar > given the member left Quest on Tasks for Home > then tapping Quest in the bar shows Leaderboard", async () => {
    const { moveTo, scene } = renderQuestTab();
    await switchToTasks();
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    expect(nav.navigate).toHaveBeenLastCalledWith("/");
    moveTo("/");
    scene.setFocused(false);
    // Another bar item is not Quest's: the scene behind Home is still on Tasks.
    expect(questTab("Tasks").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(barQuest());
    expect(nav.navigate).toHaveBeenLastCalledWith("/quest");
    moveTo("/quest");
    scene.setFocused(true);

    expectLeaderboardAtOnce();
  });

  it("bar > given the member is on Quest's Tasks > then tapping Quest in the bar again shows Leaderboard", async () => {
    renderQuestTab();
    await switchToTasks();

    fireEvent.click(barQuest());

    // A re-tap of the tab you are on: no navigation, the page itself goes back to Leaderboard.
    expect(nav.navigate).not.toHaveBeenCalled();
    expectLeaderboardAtOnce();
  });

  it("back > given Tasks and History opened from the clock button > then coming back keeps Tasks", async () => {
    const { scene } = renderQuestTab();
    await switchToTasks();

    fireEvent.click(screen.getByRole("button", { name: "Round history" }));
    expect(nav.push).toHaveBeenCalledWith("/quest/history");
    scene.setFocused(false);
    // Back from History: the scene is focused again, and no bar press happened.
    scene.setFocused(true);

    expect(questTab("Tasks").getAttribute("aria-selected")).toBe("true");
    expect(within(band()).getByText("Points so far")).toBeTruthy();
  });
});
