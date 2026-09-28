import { resolveAppChrome } from "@gogocash/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { createElement, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * S9 — the unread badge on the v2 Message bottom-bar tab (in-app support chat
 * plan §10.1, §6.1) and the `/wallet/*` fallback route (§9).
 *
 * The bar is rendered for real; only the network, session, chrome and router
 * are stubbed. Every count on screen comes from a stubbed server summary.
 */

const state = vi.hoisted(() => ({
  pathname: "/",
  chat: "live" as "live" | "hidden",
  supportChat: "hidden" as "live" | "hidden",
  supportRoute: false,
  get: vi.fn(),
  redirects: [] as string[],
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
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  const chrome = () => {
    const base = resolveAppChrome([], "TH");
    return {
      ...base,
      features: { ...base.features, chat: state.chat, support_chat: state.supportChat },
    };
  };
  return {
    ...actual,
    useAppChrome: chrome,
    useSessionAppChromeStatus: () => ({ chrome: chrome(), settled: true }),
  };
});
vi.mock(
  "@mobile/screens/v2/activity/messages/activityMessagesModel",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    isSupportThreadRouteAvailable: () => state.supportRoute,
  }),
);
vi.mock("expo-router", async () => {
  const { View } = await import("react-native");
  return {
    Redirect: ({ href }: { href: string }) => {
      state.redirects.push(href);
      return null;
    },
    Unmatched: () => createElement(View, { testID: "expo-router-unmatched" }),
    useLocalSearchParams: () => ({}),
    usePathname: () => state.pathname,
    useRouter: () => ({
      dismissTo: vi.fn(),
      navigate: vi.fn(),
      push: vi.fn(),
      replace: vi.fn(),
    }),
    useFocusEffect: (effect: () => void | (() => void)) => {
      useEffect(() => effect(), [effect]);
    },
  };
});

import { ApiError } from "@mobile/api/client";
import { resetReportedChatsAvailability } from "@mobile/chat/ActivityTabUnreadSource";
import { ActivityTabBadgeV2, activityTabBadgeInk } from "@mobile/components/v2/ActivityTabBadgeV2";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

import NotFoundRoute from "../../app/+not-found";

type Summary = { unread_count: number; has_more_unread: boolean; latest: null };

function summary(unread: number, hasMore = false): Summary {
  return { unread_count: unread, has_more_unread: hasMore, latest: null };
}

function serve({
  updates = summary(3) as Summary | Error,
  support = { thread: null } as unknown,
}: { updates?: Summary | Error; support?: unknown } = {}) {
  state.get.mockImplementation(async (path: string) => {
    if (path.startsWith("/notifications/updates/summary")) {
      if (updates instanceof Error) throw updates;
      return updates;
    }
    if (path === "/support/chat") {
      if (support instanceof Error) throw support;
      return support;
    }
    return {};
  });
}

function summaryCalls(prefix: string): number {
  return state.get.mock.calls.filter(([path]) => String(path).startsWith(prefix)).length;
}

let client: QueryClient;

function mount(variant: "legacy" | "v2" = "v2") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (children: ReactNode) =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(CustomerShellContext.Provider, { value: variant }, children),
    );
  return render(wrap(createElement(CustomerMobileBottomNav, { bottomInset: 0 })));
}

function setVisibility(value: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  state.pathname = "/";
  state.chat = "live";
  state.supportChat = "hidden";
  state.supportRoute = false;
  state.redirects = [];
  state.get.mockReset();
  vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
  vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "0");
  setVisibility("visible");
  resetReportedChatsAvailability();
});

afterEach(() => {
  vi.unstubAllEnvs();
  client?.clear();
});

describe("Message tab unread badge (v2 bar)", () => {
  it("shows the server's updates unread on the Message tab with a counted label", async () => {
    serve({ updates: summary(3) });
    mount();

    const tab = await screen.findByRole("button", { name: "Message, 3 unread messages" });
    expect(within(tab).getByTestId("activity-tab-badge").textContent).toBe("3");
    // Only the Message tab carries it.
    expect(screen.getAllByTestId("activity-tab-badge")).toHaveLength(1);
    // Hidden from assistive tech: the tab's label already says it.
    expect(within(tab).getByTestId("activity-tab-badge").getAttribute("aria-hidden")).toBe(
      "true",
    );
    // The support side is off, so it is never asked.
    expect(summaryCalls("/support/chat")).toBe(0);
  });

  it("adds support unread when support chat is on, and caps the badge at 9+", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
    state.supportChat = "live";
    state.supportRoute = true;
    serve({
      updates: summary(8),
      support: {
        thread: { state: "waiting_for_you", unread_count: 4, last_message_at: null },
      },
    });
    mount();

    const tab = await screen.findByRole("button", { name: "Message, 12 unread messages" });
    expect(within(tab).getByTestId("activity-tab-badge").textContent).toBe("9+");
  });

  it("reads 99+ in the label when the server caps the count", async () => {
    serve({ updates: summary(99, true) });
    mount();

    const tab = await screen.findByRole("button", { name: "Message, 99+ unread messages" });
    expect(within(tab).getByTestId("activity-tab-badge").textContent).toBe("9+");
  });

  it("shows no badge when the server says 0", async () => {
    serve({ updates: summary(0) });
    mount();

    await waitFor(() => expect(summaryCalls("/notifications/updates/summary")).toBe(1));
    expect(screen.getByRole("button", { name: "Message" })).toBeTruthy();
    expect(screen.queryByTestId("activity-tab-badge")).toBeNull();
  });

  it("never guesses: a failed or switched-off summary shows no badge", async () => {
    serve({ updates: new ApiError("boom", 500) });
    const first = mount();
    await waitFor(() => expect(summaryCalls("/notifications/updates/summary")).toBe(1));
    expect(screen.queryByTestId("activity-tab-badge")).toBeNull();
    // A failure is not "switched off": Messages still exists.
    expect(screen.getByRole("button", { name: "Message" })).toBeTruthy();
    first.unmount();
    client.clear();

    state.get.mockReset();
    serve({ updates: new ApiError("Not found", 404) });
    mount();
    await waitFor(() => expect(summaryCalls("/notifications/updates/summary")).toBe(1));
    expect(screen.queryByTestId("activity-tab-badge")).toBeNull();
    // Switched off (404) with support off: no Messages, so the tab is Activity
    // again — the same availability the module reads.
    expect(await screen.findByRole("button", { name: "Activity" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Message" })).toBeNull();
  });

  it("the market's feature.chat slot off: no badge, no request, and the tab is Activity", async () => {
    state.chat = "hidden";
    serve();
    mount();

    expect(await screen.findByRole("button", { name: "Activity" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Message" })).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("activity-tab-badge")).toBeNull();
    expect(state.get).not.toHaveBeenCalled();
  });

  it("EXPO_PUBLIC_ENABLE_CHAT_HUB unset (production): no badge, no request, and the tab is Activity", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "");
    serve();
    mount();

    expect(await screen.findByRole("button", { name: "Activity" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Message" })).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("activity-tab-badge")).toBeNull();
    expect(state.get).not.toHaveBeenCalled();
  });

  it("the legacy bar never mounts the badge or asks for chat data", async () => {
    serve();
    mount("legacy");

    expect(await screen.findByRole("button", { name: "Wallet" })).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("activity-tab-badge")).toBeNull();
    expect(state.get).not.toHaveBeenCalled();
  });

  it("refreshes when the app returns to the foreground", async () => {
    serve({ updates: summary(3) });
    mount();
    await screen.findByRole("button", { name: "Message, 3 unread messages" });
    const before = summaryCalls("/notifications/updates/summary");

    serve({ updates: summary(5) });
    act(() => setVisibility("hidden"));
    act(() => setVisibility("visible"));

    const tab = await screen.findByRole("button", { name: "Message, 5 unread messages" });
    expect(within(tab).getByTestId("activity-tab-badge").textContent).toBe("5");
    expect(summaryCalls("/notifications/updates/summary")).toBeGreaterThan(before);
  });

  it("refreshes when a push invalidates the member's chat queries", async () => {
    serve({ updates: summary(1) });
    mount();
    await screen.findByRole("button", { name: "Message, 1 unread message" });

    // What the push bridge does on a received updates push.
    serve({ updates: summary(2) });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["campaign-updates", "user-a"] });
    });

    expect(await screen.findByRole("button", { name: "Message, 2 unread messages" })).toBeTruthy();
  });
});

describe("ActivityTabBadgeV2", () => {
  it("renders nothing without a count", () => {
    const { container } = render(createElement(ActivityTabBadgeV2, { unread: null }));
    expect(container.textContent).toBe("");
    render(createElement(ActivityTabBadgeV2, { unread: { count: 0, hasMore: false } }));
    expect(screen.queryByTestId("activity-tab-badge")).toBeNull();
  });

  it("its count text clears WCAG AA on the danger disc in light and dark", () => {
    const channel = (value: number) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    for (const colors of [lightColors, darkColors]) {
      expect(contrast(activityTabBadgeInk(colors), colors.danger)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("app/+not-found.tsx", () => {
  it("lands an unknown /wallet/* path on the Messages segment", () => {
    state.pathname = "/wallet/support";
    render(createElement(NotFoundRoute));
    expect(state.redirects).toEqual(["/wallet?tab=messages"]);
    expect(screen.queryByTestId("expo-router-unmatched")).toBeNull();
  });

  it("keeps expo-router's Unmatched screen for any other unknown path", () => {
    state.pathname = "/no-such-page";
    render(createElement(NotFoundRoute));
    expect(state.redirects).toEqual([]);
    expect(screen.getByTestId("expo-router-unmatched")).toBeTruthy();
  });
});
