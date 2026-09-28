import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  authed: true,
  ready: true,
  params: {} as Record<string, string | undefined>,
  chat: "live" as "live" | "hidden",
  supportChat: "hidden" as "live" | "hidden",
  settled: true,
  supportRoute: false,
  get: vi.fn(),
  push: vi.fn(),
  setParams: vi.fn(),
  track: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "https://api.test" }),
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: state.get, post: state.get }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ _id: "user-a", access_token: "user-a-token", region: "TH" }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: state.ready, isAuthed: state.authed }),
}));
vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ locale: "en", region: "TH" }),
  useRegion: () => ({ region: "TH", regionSource: "default", setRegion: () => {} }),
}));
vi.mock("@mobile/navigation/appChrome", () => {
  const chrome = () => ({
    features: {
      missing_order: "live",
      chat: state.chat,
      support_chat: state.supportChat,
    },
  });
  return {
    useSessionAppChrome: chrome,
    useSessionAppChromeStatus: () => ({ chrome: chrome(), settled: state.settled }),
  };
});
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (event: string, payload: unknown) => state.track(event, payload),
}));
// The render setup loads the analytics events module before this file's bus
// mock applies, so wallet_viewed is observed at its producer instead.
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  trackWalletViewed: (_client: unknown, args: unknown) => state.track("wallet_viewed", args),
}));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: () => {} }));
vi.mock("@mobile/components/openExternalUrl", () => ({ openExternalUrl: () => {} }));
vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  Redirect: () => null,
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => false,
    dismissTo: state.push,
    navigate: state.push,
    push: state.push,
    replace: state.push,
    setParams: state.setParams,
  }),
  usePathname: () => "/wallet",
  useLocalSearchParams: () => state.params,
  useFocusEffect: (effect: () => void | (() => void)) => {
    useEffect(() => effect(), [effect]);
  },
}));
vi.mock(
  "@mobile/screens/v2/activity/messages/activityMessagesModel",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    isSupportThreadRouteAvailable: () => state.supportRoute,
  }),
);

import { ApiError } from "@mobile/api/client";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import {
  BottomNavHostProvider,
  useHostedActiveTabPressDispatch,
} from "@mobile/navigation/bottomNavHost";
import {
  CustomerActivityV2Screen,
  type MessageModuleHost,
} from "@mobile/screens/v2/activity/CustomerActivityV2Screen";

const SUMMARY = {
  unread_count: 3,
  has_more_unread: false,
  latest: {
    id: "6512a1b2c3d4e5f6a7b8c9d0",
    title: "New shops this week",
    sent_at: new Date().toISOString(),
  },
};

function serve({
  summary = SUMMARY as unknown,
  support = { thread: null } as unknown,
}: { summary?: unknown; support?: unknown } = {}) {
  state.get.mockImplementation(async (path: string) => {
    if (path.startsWith("/notifications/updates/summary")) {
      if (summary instanceof Error) throw summary;
      return summary;
    }
    if (path === "/support/chat") {
      if (support instanceof Error) throw support;
      return support;
    }
    if (path.includes("list-check")) {
      return { allConversions: [], withdrawList: [], totalsByStatusAndCurrency: [] };
    }
    if (path.includes("check-my-cashback")) {
      return { availableTHB: 0, totalMyCashbackTHB: 0, myCashbackUserUnlinked: true };
    }
    if (path.includes("/withdraw/check")) return { netAmountTHB: 0, totalPayoutTHB: 0 };
    return {};
  });
}

/** What the hosted bar does when the member taps the tab they are on. */
function RetapMessageTab() {
  const dispatch = useHostedActiveTabPressDispatch();
  return (
    <button onClick={() => dispatch("wallet")} type="button">
      Re-tap Message
    </button>
  );
}

function mount(host: MessageModuleHost = "wallet") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <BottomNavHostProvider>
        <CustomerActivityV2Screen host={host} />
        <RetapMessageTab />
      </BottomNavHostProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return {
    ...view,
    rerenderScreen: () => view.rerender(tree()),
  };
}

const summaryCalls = () =>
  state.get.mock.calls.filter(([path]) => String(path).startsWith("/notifications/updates/summary"));
const walletCalls = () =>
  state.get.mock.calls.filter(([path]) => String(path).includes("list-check"));
const tabNames = (tabs: HTMLElement) =>
  within(tabs)
    .getAllByRole("tab")
    .map((tab) => tab.textContent);

beforeEach(() => {
  resetSessionEntrances();
  state.authed = true;
  state.ready = true;
  vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
  vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "");
  state.params = {};
  state.chat = "live";
  state.supportChat = "hidden";
  state.settled = true;
  state.supportRoute = false;
  state.get.mockReset();
  state.push.mockReset();
  state.setParams.mockReset();
  state.track.mockReset();
  serve();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Message module — without Messages it is Activity with Promos | Activity", () => {
  it("given the app flag off (production) > then Promos | Activity, tab=messages opens Activity, no chat request", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "");
    state.params = { tab: "messages" };
    mount();
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Activity" })).toBeTruthy();
    const tabs = screen.getByTestId("activity-hub-tabs");
    expect(tabNames(tabs)).toEqual(["Promos", "Activity"]);
    expect(within(tabs).getByRole("tab", { name: "Activity" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByRole("tablist", { name: "Activity sections" })).toBeTruthy();
    expect(screen.queryByTestId("activity-messages")).toBeNull();
    expect(summaryCalls()).toHaveLength(0);
  });

  it("given the market slot off > then Promos | Activity and tab=messages is ignored", async () => {
    state.chat = "hidden";
    state.params = { tab: "messages" };
    mount();
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Activity" })).toBeTruthy();
    expect(tabNames(screen.getByTestId("activity-hub-tabs"))).toEqual(["Promos", "Activity"]);
    expect(screen.queryByTestId("activity-messages")).toBeNull();
    expect(summaryCalls()).toHaveLength(0);
  });

  it("given the API switched updates off (404) and support is off > then the Messages tab disappears", async () => {
    serve({ summary: new ApiError("off", 404, "UPDATES_DISABLED") });
    state.params = { tab: "messages" };
    mount();
    await waitFor(() => expect(summaryCalls().length).toBeGreaterThan(0));
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
    await waitFor(() =>
      expect(tabNames(screen.getByTestId("activity-hub-tabs"))).toEqual(["Promos", "Activity"]),
    );
    expect(screen.getByRole("heading", { name: "Activity" })).toBeTruthy();
    expect(screen.queryByTestId("activity-messages")).toBeNull();
  });
});

describe("Message module — tabs and title", () => {
  it("is titled Message, with Messages | Promos | Activity under the title", async () => {
    mount();
    expect(screen.getByRole("heading", { name: "Message" })).toBeTruthy();
    const tabs = await screen.findByTestId("activity-hub-tabs");
    await within(tabs).findByText("Messages 3");
    expect(tabNames(tabs)).toEqual(["Messages 3", "Promos", "Activity"]);
    expect(screen.getByRole("tablist", { name: "Message sections" })).toBeTruthy();
  });

  it("tab=promos shows the coupon feed, keeping Activity mounted but hidden", async () => {
    state.params = { tab: "promos" };
    mount();
    expect(await screen.findByTestId("deals-v2-screen")).toBeTruthy();
    expect(screen.getByText("Coupons and codes from partner brands")).toBeTruthy();
    expect(window.getComputedStyle(screen.getByTestId("activity-segment")).display).toBe("none");
    expect(screen.queryByTestId("activity-messages")).toBeNull();

    fireEvent.click(within(screen.getByTestId("activity-hub-tabs")).getByText("Activity"));
    expect(state.setParams).toHaveBeenCalledWith({ tab: undefined });
  });

  it("mounts Promos only once it is asked for", async () => {
    mount();
    await screen.findByTestId("activity-balance-available");
    expect(screen.queryByTestId("promos-segment")).toBeNull();
    fireEvent.click(within(screen.getByTestId("activity-hub-tabs")).getByText("Promos"));
    expect(state.setParams).toHaveBeenCalledWith({ tab: "promos" });
  });
});

describe("Message module on v2 /coupons (Promos first)", () => {
  it("a member lands on Promos; Activity mounts, and asks for the wallet, only once chosen", async () => {
    const view = mount("coupons");
    expect(await screen.findByTestId("deals-v2-screen")).toBeTruthy();
    const tabs = await screen.findByTestId("activity-hub-tabs");
    expect(within(tabs).getByRole("tab", { name: "Promos" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.queryByTestId("activity-segment")).toBeNull();
    expect(walletCalls()).toHaveLength(0);

    // Promos is this host's own tab, so choosing Activity writes the param.
    fireEvent.click(within(tabs).getByText("Activity"));
    expect(state.setParams).toHaveBeenCalledWith({ tab: "activity" });
    state.params = { tab: "activity" };
    view.rerenderScreen();
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
    expect(walletCalls().length).toBeGreaterThan(0);

    fireEvent.click(within(screen.getByTestId("activity-hub-tabs")).getByText("Promos"));
    expect(state.setParams).toHaveBeenLastCalledWith({ tab: undefined });
  });

  it.each([
    ["chat flag on", "1"],
    ["chat flag off (production)", ""],
  ])("a guest (%s) gets the Promos list alone, titled Promos: no tabs, no wallet, no chat", async (_, flag) => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", flag);
    state.authed = false;
    state.params = { tab: "activity" };
    mount("coupons");
    expect(await screen.findByTestId("deals-v2-screen")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Promos" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Message" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Activity" })).toBeNull();
    expect(screen.queryByTestId("activity-hub-tabs")).toBeNull();
    expect(screen.queryByTestId("activity-segment")).toBeNull();
    expect(walletCalls()).toHaveLength(0);
    expect(summaryCalls()).toHaveLength(0);
    expect(state.push).not.toHaveBeenCalled();
    expect(state.track.mock.calls.some(([event]) => event === "chat_hub_opened")).toBe(false);
  });

  it("before the session is ready it is Promos alone too, and the member's tabs appear once it is", async () => {
    state.ready = false;
    const view = mount("coupons");
    expect(await screen.findByTestId("deals-v2-screen")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Promos" })).toBeTruthy();
    expect(screen.queryByTestId("activity-hub-tabs")).toBeNull();
    // Nothing is pushed while hydrating (no second menu screen).
    expect(state.push).not.toHaveBeenCalled();

    state.ready = true;
    view.rerenderScreen();
    const tabs = await screen.findByTestId("activity-hub-tabs");
    await within(tabs).findByText("Messages 3");
    expect(tabNames(tabs)).toEqual(["Messages 3", "Promos", "Activity"]);
    expect(screen.getByRole("heading", { name: "Message" })).toBeTruthy();
  });
});

describe("Message module — the bar's Message tab", () => {
  it("a bar press into Messages (src=activity_tab) reports chat_hub_opened as activity_tab, not deep_link", async () => {
    state.params = { tab: "messages", src: "activity_tab" };
    mount();
    await screen.findByTestId("activity-messages-updates");
    await waitFor(() =>
      expect(state.track).toHaveBeenCalledWith(
        "chat_hub_opened",
        expect.objectContaining({ entry_point: "activity_tab" }),
      ),
    );
    expect(
      state.track.mock.calls.some(
        ([event, payload]) =>
          event === "chat_hub_opened" &&
          (payload as { entry_point?: string }).entry_point === "deep_link",
      ),
    ).toBe(false);
  });

  it.each([
    ["Activity (a bare /wallet)", {}],
    ["Promos", { tab: "promos" }],
  ])("re-tapping Message on %s opens Messages instead of only scrolling", async (_, params) => {
    state.params = params;
    mount();
    await screen.findByTestId("activity-hub-tabs");
    fireEvent.click(screen.getByRole("button", { name: "Re-tap Message" }));
    expect(state.setParams).toHaveBeenCalledWith({ tab: "messages" });
    expect(state.push).not.toHaveBeenCalled();
  });

  it("re-tapping Message on Messages keeps the scroll/refresh re-tap", async () => {
    state.params = { tab: "messages" };
    mount();
    await screen.findByTestId("activity-messages-updates");
    const before = summaryCalls().length;
    fireEvent.click(screen.getByRole("button", { name: "Re-tap Message" }));
    expect(state.setParams).not.toHaveBeenCalled();
    // At the top already, so the re-tap refreshes the rows.
    await waitFor(() => expect(summaryCalls().length).toBeGreaterThan(before));
  });

  it("without Messages, re-tapping keeps the scroll/refresh re-tap on Activity", async () => {
    state.chat = "hidden";
    mount();
    await screen.findByTestId("activity-balance-available");
    fireEvent.click(screen.getByRole("button", { name: "Re-tap Message" }));
    expect(state.setParams).not.toHaveBeenCalled();
  });
});

describe("Message module — Messages", () => {
  it("defaults to Activity with the server's unread total on the Messages pill", async () => {
    mount();
    const tabs = await screen.findByTestId("activity-hub-tabs");
    expect(await within(tabs).findByText("Messages 3")).toBeTruthy();
    expect(within(tabs).getByText("Activity")).toBeTruthy();
    expect(screen.queryByTestId("activity-messages")).toBeNull();
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
  });

  it("shows no count on the pill while the server has not answered, and never a 0", async () => {
    state.get.mockImplementation(() => new Promise(() => {}));
    mount();
    const tabs = await screen.findByTestId("activity-hub-tabs");
    expect(within(tabs).getByText("Messages")).toBeTruthy();
    expect(within(tabs).queryByText(/Messages \d/)).toBeNull();
  });

  it("switches segments in place (setParams), never pushing history", async () => {
    mount();
    const tabs = await screen.findByTestId("activity-hub-tabs");
    fireEvent.click(await within(tabs).findByText("Messages 3"));
    expect(state.setParams).toHaveBeenCalledWith({ tab: "messages" });
    expect(state.push).not.toHaveBeenCalled();
  });

  it("tab=messages shows the updates row and keeps the Activity segment mounted but hidden", async () => {
    state.params = { tab: "messages" };
    mount();
    const row = await screen.findByTestId("activity-messages-updates");
    expect(within(row).getByText("GoGoCash updates")).toBeTruthy();
    expect(within(row).getByText("New shops this week")).toBeTruthy();
    expect(within(row).getByTestId("activity-messages-updates-unread").textContent).toBe("3");
    expect(row.getAttribute("aria-label")).toContain("3 unread");
    expect(window.getComputedStyle(screen.getByTestId("activity-segment")).display).toBe("none");
    expect(screen.queryByTestId("activity-messages-support")).toBeNull();

    fireEvent.click(row);
    expect(state.push).toHaveBeenCalledWith("/wallet/updates?src=activity_messages");

    fireEvent.click(within(screen.getByTestId("activity-hub-tabs")).getByText("Activity"));
    expect(state.setParams).toHaveBeenCalledWith({ tab: undefined });
  });

  it("reports chat_hub_opened once per showing, with banded counts and the entry point", async () => {
    state.params = { tab: "messages" };
    const view = mount();
    await screen.findByTestId("activity-messages-updates");
    await waitFor(() =>
      expect(state.track).toHaveBeenCalledWith("chat_hub_opened", {
        entry_point: "deep_link",
        support_unread_band: "unknown",
        updates_unread_band: "2-5",
      }),
    );

    // Back to Activity, then the member taps Messages themselves.
    state.params = {};
    view.rerenderScreen();
    await waitFor(() => expect(screen.queryByTestId("activity-messages")).toBeNull());
    fireEvent.click(within(screen.getByTestId("activity-hub-tabs")).getByText("Messages 3"));
    state.params = { tab: "messages" };
    view.rerenderScreen();
    await screen.findByTestId("activity-messages-updates");
    await waitFor(() =>
      expect(
        state.track.mock.calls.filter(([event]) => event === "chat_hub_opened"),
      ).toHaveLength(2),
    );
    const last = state.track.mock.calls.filter(([event]) => event === "chat_hub_opened").at(-1);
    expect(last?.[1]).toMatchObject({ entry_point: "activity_tab" });
    for (const [, payload] of state.track.mock.calls) {
      expect(JSON.stringify(payload)).not.toContain("New shops this week");
    }
  });

  it("names the Messages tab with what the count means ('Messages, 3 unread'), not a bare number", async () => {
    mount();
    const tabs = await screen.findByTestId("activity-hub-tabs");
    await within(tabs).findByText("Messages 3");
    expect(within(tabs).getByRole("tab", { name: "Messages, 3 unread" })).toBeTruthy();
    expect(within(tabs).getByRole("tab", { name: "Activity" })).toBeTruthy();
  });

  it("names the Messages tab plainly while there is no count", async () => {
    state.get.mockImplementation(() => new Promise(() => {}));
    mount();
    const tabs = await screen.findByTestId("activity-hub-tabs");
    expect(within(tabs).getByRole("tab", { name: "Messages" })).toBeTruthy();
  });

  it("wallet_viewed waits until the member actually sees the Activity segment", async () => {
    const walletViews = () =>
      state.track.mock.calls.filter(([event]) => event === "wallet_viewed");
    state.params = { tab: "messages" };
    const view = mount();
    await screen.findByTestId("activity-messages-updates");
    // The hidden Activity body has loaded its live metrics by now.
    await screen.findByTestId("activity-balance-available");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(walletViews()).toHaveLength(0);

    state.params = {};
    view.rerenderScreen();
    await waitFor(() => expect(walletViews()).toHaveLength(1));

    // Once per mount: back to Messages and to Activity again reports nothing new.
    state.params = { tab: "messages" };
    view.rerenderScreen();
    state.params = {};
    view.rerenderScreen();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(walletViews()).toHaveLength(1);
  });

  it("wallet_viewed fires once on the default Activity segment", async () => {
    mount();
    await screen.findByTestId("activity-balance-available");
    await waitFor(() =>
      expect(state.track.mock.calls.filter(([event]) => event === "wallet_viewed")).toHaveLength(1),
    );
  });

  it("while the market's chrome is loading, a Messages deep link waits instead of flashing Activity", async () => {
    state.chat = "hidden";
    state.settled = false;
    state.params = { tab: "messages" };
    mount();
    expect(await screen.findByTestId("activity-messages-pending")).toBeTruthy();
    expect(screen.queryByTestId("activity-hub-tabs")).toBeNull();
  });
});

describe("Messages segment states", () => {
  it("loading: a labelled shimmer row, no count", async () => {
    state.params = { tab: "messages" };
    state.get.mockImplementation(async (path: string) =>
      path.startsWith("/notifications/updates/summary") ? new Promise(() => {}) : {},
    );
    mount();
    expect(await screen.findByTestId("activity-messages-updates-loading")).toBeTruthy();
    expect(screen.getAllByRole("progressbar", { name: "Loading messages" }).length).toBeGreaterThan(0);
  });

  it("error: an inline retry that refetches, leaving Activity alone", async () => {
    state.params = { tab: "messages" };
    serve({ summary: new ApiError("boom", 500) });
    mount();
    expect(await screen.findByText("Couldn't load messages")).toBeTruthy();
    const before = summaryCalls().length;
    serve();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await waitFor(() => expect(summaryCalls().length).toBeGreaterThan(before));
    expect(await screen.findByTestId("activity-messages-updates")).toBeTruthy();
  });

  it("offline: says so instead of a generic error", async () => {
    state.params = { tab: "messages" };
    serve({ summary: new ApiError("net", 0, "NETWORK_ERROR") });
    mount();
    expect(await screen.findByText("You're offline")).toBeTruthy();
  });

  it("support row: only with the flag, the slot and the thread screen; its unread joins the pill", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
    state.supportChat = "live";
    state.supportRoute = true;
    state.params = { tab: "messages" };
    serve({
      support: {
        thread: {
          state: "waiting_for_you",
          unread_count: 2,
          last_message_at: new Date().toISOString(),
        },
      },
    });
    mount();
    const row = await screen.findByTestId("activity-messages-support");
    expect(within(row).getByText("GoGoCash Support")).toBeTruthy();
    expect(within(row).getByText("GoGoCash Support replied")).toBeTruthy();
    expect(within(row).getByTestId("activity-messages-support-unread").textContent).toBe("2");
    expect(await within(screen.getByTestId("activity-hub-tabs")).findByText("Messages 5")).toBeTruthy();
    fireEvent.click(row);
    expect(state.push).toHaveBeenCalledWith("/wallet/support?src=activity_messages");
  });

  it("support row: hidden while the thread screen is not registered, and no request is made", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
    state.supportChat = "live";
    state.supportRoute = false;
    state.params = { tab: "messages" };
    mount();
    await screen.findByTestId("activity-messages-updates");
    expect(screen.queryByTestId("activity-messages-support")).toBeNull();
    expect(state.get.mock.calls.some(([path]) => path === "/support/chat")).toBe(false);
  });
});
