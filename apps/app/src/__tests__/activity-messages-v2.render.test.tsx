import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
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
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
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
import { CustomerActivityV2Screen } from "@mobile/screens/v2/activity/CustomerActivityV2Screen";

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

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <CustomerActivityV2Screen />
    </QueryClientProvider>,
  );
  return {
    ...view,
    rerenderScreen: () =>
      view.rerender(
        <QueryClientProvider client={client}>
          <CustomerActivityV2Screen />
        </QueryClientProvider>,
      ),
  };
}

const summaryCalls = () =>
  state.get.mock.calls.filter(([path]) => String(path).startsWith("/notifications/updates/summary"));

beforeEach(() => {
  resetSessionEntrances();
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

describe("Activity hub — flags off keep today's screen", () => {
  it("given the app flag off > then no segment control, tab=messages ignored, no chat request", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "");
    state.params = { tab: "messages" };
    mount();
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
    expect(screen.queryByTestId("activity-hub-tabs")).toBeNull();
    expect(screen.queryByTestId("activity-messages")).toBeNull();
    expect(summaryCalls()).toHaveLength(0);
  });

  it("given the market slot off > then no segment control and tab=messages is ignored", async () => {
    state.chat = "hidden";
    state.params = { tab: "messages" };
    mount();
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
    expect(screen.queryByTestId("activity-hub-tabs")).toBeNull();
    expect(screen.queryByTestId("activity-messages")).toBeNull();
    expect(summaryCalls()).toHaveLength(0);
  });

  it("given the API switched updates off (404) and support is off > then the control disappears", async () => {
    serve({ summary: new ApiError("off", 404, "UPDATES_DISABLED") });
    state.params = { tab: "messages" };
    mount();
    await waitFor(() => expect(summaryCalls().length).toBeGreaterThan(0));
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
    expect(screen.queryByTestId("activity-hub-tabs")).toBeNull();
    expect(screen.queryByTestId("activity-messages")).toBeNull();
  });
});

describe("Activity hub — segments", () => {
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
