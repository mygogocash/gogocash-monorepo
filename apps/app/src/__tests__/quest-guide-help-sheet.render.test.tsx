import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NavigationContext } from "expo-router/react-navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Founder decision, 8 Nov 2026 (option A on the mockup): the Quest page keeps
 * two tabs, Leaderboard and Tasks. "How to earn points" is no longer a tab: a
 * round "?" button in the band's header, left of History and Share, opens the
 * same content in a sheet that slides up over the page. Closing it leaves the
 * member on the tab they were on. The bottom bar's Quest press still lands on
 * Leaderboard, and closes the sheet if it is open.
 *
 * The tree is the (tabs) layout's (as in quest-guide-opening-tab): the hosted
 * dock beside the Quest scene, the scene in a navigation context.
 */

vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest,guideDock";
});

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
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 812, scale: 2, width: 375 }) };
});

const { ToastProvider } = await import("@mobile/components/Toast");
const { CustomerMobileBottomNav } = await import("@mobile/components/CustomerMobileBottomNav");
const { BottomNavHostProvider, useHostedActiveTabPressDispatch } = await import("@mobile/navigation/bottomNavHost");
const { CustomerQuestScreen } = await import("@mobile/screens/CustomerQuestScreen");
const { HOME_TOP_BRANDS_HREF } = await import("@mobile/screens/home/homeSectionFocus");
const { translateCopy } = await import("@mobile/i18n/messages");

type Listener = () => void;

function questSceneNavigation() {
  const listeners = new Map<string, Set<Listener>>();
  const state = { focused: true };
  return {
    addListener: (event: string, listener: Listener) => {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    isFocused: () => state.focused,
  };
}

function HostedDock() {
  const onActiveTabPress = useHostedActiveTabPressDispatch();
  return createElement(CustomerMobileBottomNav, { bottomInset: 0, onActiveTabPress });
}

function renderQuestTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        ToastProvider,
        {},
        createElement(
          BottomNavHostProvider,
          null,
          createElement(NavigationContext.Provider, { value: questSceneNavigation() as never }, createElement(CustomerQuestScreen, {})),
          createElement(HostedDock),
        ),
      ),
    ),
  );
}

const HOW = "How to earn points";

/** The Quest page's own tab list (the dock is a tab list too). */
async function questTabList() {
  const leaderboard = await screen.findByRole("tab", { name: "Leaderboard" });
  const list = leaderboard.closest('[role="tablist"]');
  if (!(list instanceof HTMLElement)) throw new Error("no Quest tab list");
  return list;
}
const questTab = (name: "Leaderboard" | "Tasks") => screen.getByRole("tab", { name });
const helpButton = () => screen.getByRole("button", { name: HOW });
const howSheet = () => screen.queryByTestId("guide-quest-how-sheet");
const barQuest = () => within(screen.getByTestId("guide-dock")).getByRole("tab", { name: "Quest" });

async function switchToTasks() {
  fireEvent.click(await screen.findByRole("tab", { name: "Tasks" }));
  expect(questTab("Tasks").getAttribute("aria-selected")).toBe("true");
}

/** The nearest ancestor (inside the sheet's panel) that scrolls vertically, or null. */
function scrollerAround(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node && node.getAttribute("data-testid") !== "guide-quest-how-sheet"; node = node.parentElement) {
    if (["auto", "scroll"].includes(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

async function openHowSheet() {
  fireEvent.click(await screen.findByRole("button", { name: HOW }));
  const sheet = await screen.findByTestId("guide-quest-how-sheet");
  return sheet;
}

beforeEach(() => {
  nav.navigate.mockClear();
  nav.push.mockClear();
  nav.pathname = "/quest";
});

afterEach(cleanup);

describe("Quest: two tabs and a ? button that opens How to earn points (founder, 8 Nov 2026, option A)", () => {
  it("tabs > given the Quest page > then only Leaderboard and Tasks are tabs, in that order", async () => {
    renderQuestTab();
    const tabs = within(await questTabList()).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Leaderboard", "Tasks"]);
    expect(screen.queryByRole("tab", { name: HOW })).toBeNull();
    expect(questTab("Leaderboard").getAttribute("aria-selected")).toBe("true");
  });

  it("? button > given the band's header > then it is labelled How to earn points, sits left of History and Share, and is a 44 target", async () => {
    renderQuestTab();
    await questTabList();
    const actions = screen.getByTestId("guide-quest-header-actions");
    const names = within(actions)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual([HOW, "Round history", "Share"]);
    const help = helpButton();
    expect(help.getAttribute("role")).toBe("button");
    expect(getComputedStyle(help).width).toBe("44px");
    expect(getComputedStyle(help).height).toBe("44px");
    // Same round button as History beside it: same size and fill.
    const history = within(actions).getByRole("button", { name: "Round history" });
    expect(getComputedStyle(help).backgroundColor).toBe(getComputedStyle(history).backgroundColor);
    expect(getComputedStyle(help).borderRadius).toBe(getComputedStyle(history).borderRadius);
  });

  it("? > given a press > then a sheet titled How to earn points slides up with the rate, the round line, the ways to earn, the prizes and how points add up", async () => {
    renderQuestTab();
    const sheet = within(await openHowSheet());
    expect(sheet.getByRole("heading", { name: HOW })).toBeTruthy();
    expect(sheet.getByText("1 Baht")).toBeTruthy();
    expect(sheet.getByText("= 1 Point")).toBeTruthy();
    expect(sheet.getByTestId("guide-quest-timeline")).toBeTruthy();
    for (const way of ["Shop through GoGoCash", "Shop a listed brand for the first time", "Watch ads", "Invite friends", "Finish in the top 10 to win cash"]) {
      expect(sheet.getByText(way)).toBeTruthy();
    }
    expect(sheet.getByText("How points add up")).toBeTruthy();
    // The long content scrolls inside the sheet: the body sits in a vertical scroller within the panel.
    expect(scrollerAround(sheet.getByTestId("guide-quest-how-body"))).not.toBeNull();
    const close = sheet.getByRole("button", { name: "Close" });
    expect(getComputedStyle(close).width).toBe("44px");
    expect(getComputedStyle(close).height).toBe("44px");
  });

  it("close > given Tasks, then ? > then Close dismisses the sheet and Tasks is still the tab", async () => {
    renderQuestTab();
    await switchToTasks();
    const sheet = await openHowSheet();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(howSheet()).toBeNull());
    expect(questTab("Tasks").getAttribute("aria-selected")).toBe("true");
    expect(questTab("Leaderboard").getAttribute("aria-selected")).toBe("false");
    expect(within(screen.getByTestId("guide-quest-tab-band")).getByText("Points so far")).toBeTruthy();
  });

  it("bar > given Tasks and the sheet open > then the bar's Quest press closes the sheet and shows Leaderboard", async () => {
    renderQuestTab();
    await switchToTasks();
    await openHowSheet();
    act(() => {
      fireEvent.click(barQuest());
    });
    await waitFor(() => expect(howSheet()).toBeNull());
    expect(questTab("Leaderboard").getAttribute("aria-selected")).toBe("true");
    expect(within(screen.getByTestId("guide-quest-tab-band")).getByTestId("guide-quest-my-card")).toBeTruthy();
  });

  it("shop now > given the sheet > then Shop now closes it before opening the shops, so it never stays over another page", async () => {
    renderQuestTab();
    const sheet = await openHowSheet();
    fireEvent.click(within(sheet).getByRole("link", { name: "Shop now" }));
    expect(nav.push).toHaveBeenCalledWith(HOME_TOP_BRANDS_HREF);
    await waitFor(() => expect(howSheet()).toBeNull());
  });

  it("words > given the ? label and the sheet's title > then both are reviewed copy in Thai and Vietnamese", () => {
    // No new string: the removed tab's own label, so a reword here would silently drop both translations.
    expect(translateCopy(HOW, "th")).toBe("วิธีได้คะแนน");
    expect(translateCopy(HOW, "vi")).toBe("Cách nhận điểm");
  });

  it("bar > given the sheet was closed > then the bar's Quest press still resets Tasks to Leaderboard", async () => {
    renderQuestTab();
    await switchToTasks();
    fireEvent.click(barQuest());
    expect(questTab("Leaderboard").getAttribute("aria-selected")).toBe("true");
    expect(howSheet()).toBeNull();
  });
});
