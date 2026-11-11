import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { AccessibilityInfo } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  params: {} as Record<string, string | undefined>,
  authed: true,
  variant: "v2" as "v2" | "legacy",
  supportChat: "live" as "live" | "hidden",
  settled: true,
  get: vi.fn(),
  post: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  setParams: vi.fn(),
  track: vi.fn(),
}));

/** Route focus + app visibility, as `useQuestRouteRefreshActive` reports it. */
const live = vi.hoisted(() => ({ value: true, listeners: new Set<() => void>() }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "https://api.test" }),
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: state.get, post: state.post }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ _id: "user-a", access_token: "user-a-token", region: "TH" }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: state.authed }),
}));
vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ locale: "en", region: "TH" }),
  useRegion: () => ({ region: "TH", regionSource: "default", setRegion: () => {} }),
}));
vi.mock("@mobile/navigation/appChrome", () => ({
  useSessionAppChromeStatus: () => ({
    chrome: { features: { chat: "live", support_chat: state.supportChat } },
    settled: state.settled,
  }),
}));
vi.mock("@mobile/navigation/CustomerShellProvider", () => ({
  useCustomerShellVariant: () => state.variant,
}));
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (event: string, payload: unknown) => state.track(event, payload),
}));
// #6058: a spy rather than a no-op, so the context pick below can pin its moment.
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));
vi.mock("@mobile/quest/useQuestRouteRefreshActive", async () => {
  const React = await import("react");
  return {
    useQuestRouteRefreshActive: () =>
      React.useSyncExternalStore(
        (notify: () => void) => {
          live.listeners.add(notify);
          return () => live.listeners.delete(notify);
        },
        () => live.value,
      ),
  };
});
vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  Redirect: ({ href }: { href: string }) => <span data-testid="redirect">{href}</span>,
  useRouter: () => ({
    back: state.back,
    canGoBack: () => false,
    dismissTo: state.push,
    navigate: state.push,
    push: state.push,
    replace: state.replace,
    setParams: state.setParams,
  }),
  usePathname: () => "/wallet/support",
  useLocalSearchParams: () => state.params,
  useFocusEffect: () => {},
}));

import { SUPPORT_TOPICS } from "@gogocash/contracts";

import { ApiError } from "@mobile/api/client";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import WalletSupportRoute from "../../app/wallet/support";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLAIM = "6512a1b2c3d4e5f6a7b8c9d0";
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

type Page = { items: unknown[]; next_before: string | null; latest: string | null };

const server = {
  home: null as unknown,
  head: null as unknown,
  after: null as unknown,
  older: null as unknown,
  online: true,
  send: null as null | ((body: Record<string, unknown>) => Promise<unknown>),
};

const home = (overrides: Record<string, unknown> = {}) => ({
  thread: null,
  topics: [...SUPPORT_TOPICS],
  support_hours: null,
  attachments_enabled: false,
  ...overrides,
});

const threadSummary = (overrides: Record<string, unknown> = {}) => ({
  state: "with_team",
  unread_count: 0,
  last_message_at: iso(0),
  ...overrides,
});

const msg = (overrides: Record<string, unknown>) => ({
  author: "support",
  kind: "text",
  created_at: iso(-HOUR),
  delivery: "sent",
  ...overrides,
});

/** Echo a member send the way the API answers it. */
function echo(body: Record<string, unknown>, id = `srv-${String(body.client_message_id).slice(-4)}`) {
  return {
    message: {
      id,
      author: "me",
      kind: body.kind,
      ...(body.kind === "text" ? { body: body.body } : {}),
      ...(body.topic ? { topic: body.topic } : {}),
      ...(body.outcome ? { outcome: body.outcome } : {}),
      ...(body.context ? { context: { ...(body.context as object), snapshot: null } } : {}),
      created_at: new Date().toISOString(),
      delivery: "sent",
    },
    thread: threadSummary({ state: body.kind === "text" ? "with_team" : "self_serve" }),
  };
}

function wire() {
  state.get.mockImplementation(async (path: string) => {
    if (!server.online) throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
    const url = new URL(`https://x${path}`);
    if (url.pathname === "/support/chat/messages") {
      const value = url.searchParams.get("after")
        ? (server.after ?? { items: [], next_before: null, latest: url.searchParams.get("after") })
        : url.searchParams.get("before")
          ? server.older
          : server.head;
      if (value instanceof Error) throw value;
      return value;
    }
    if (url.pathname === "/support/chat") {
      if (server.home instanceof Error) throw server.home;
      return server.home;
    }
    if (url.pathname === "/withdraw") return { data: [] };
    return {};
  });
  state.post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
    if (path === "/support/chat/messages") {
      if (!server.online) throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
      return server.send ? server.send(body) : echo(body);
    }
    if (path === "/support/chat/read") return undefined;
    if (path === "/offer/missing-order") {
      return {
        data: [
          { id: CLAIM, merchantName: "Shopee", orderId: "SECRET-ORDER", purchaseDate: "2026-09-20T05:00:00.000Z", status: "under_review" },
        ],
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
      };
    }
    return undefined;
  });
}

function mount(node: ReactNode = <WalletSupportRoute />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  return { ...view, client };
}

function setLive(value: boolean) {
  live.value = value;
  for (const notify of live.listeners) notify();
}

const sends = () =>
  state.post.mock.calls
    .filter(([path]) => path === "/support/chat/messages")
    .map(([, body]) => body as Record<string, unknown>);

const messageGets = () =>
  state.get.mock.calls.filter(([path]) => String(path).startsWith("/support/chat/messages"));

const composer = () => screen.getByTestId("support-composer") as HTMLTextAreaElement;

function type(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
}

/** Scroll the inverted list `offset` dp away from the newest message (0 = at the bottom). */
function scrollList(offset: number) {
  const list = screen.getByTestId("support-thread-list");
  for (const [key, value] of [
    ["scrollTop", offset],
    ["scrollHeight", 2_000],
    ["offsetHeight", 600],
  ] as const) {
    Object.defineProperty(list, key, { configurable: true, value });
  }
  fireEvent.scroll(list);
}

/** A focused resume: the thread polls at once (as `useRefetchOnLiveResume` does on device). */
function pollNow() {
  act(() => setLive(false));
  act(() => setLive(true));
}

beforeEach(() => {
  resetSessionEntrances();
  vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
  state.params = {};
  state.authed = true;
  state.variant = "v2";
  state.supportChat = "live";
  state.settled = true;
  for (const fn of [state.get, state.post, state.push, state.replace, state.back, state.setParams, state.track]) {
    fn.mockReset();
  }
  live.value = true;
  live.listeners.clear();
  server.home = home();
  server.head = { items: [], next_before: null, latest: null } satisfies Page;
  server.after = null;
  server.older = null;
  server.online = true;
  server.send = null;
  wire();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("/wallet/support — gates", () => {
  it("flag off, market slot off or the legacy shell → back to /wallet, with no request", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "0");
    const first = mount();
    expect(screen.getByTestId("redirect").textContent).toBe("/wallet");
    first.unmount();

    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
    state.supportChat = "hidden";
    const second = mount();
    expect(screen.getByTestId("redirect").textContent).toBe("/wallet");
    second.unmount();

    state.supportChat = "live";
    state.variant = "legacy";
    mount();
    expect(screen.getByTestId("redirect").textContent).toBe("/wallet");
    expect(state.get).not.toHaveBeenCalled();
  });

  it("waits for the market's chrome instead of bouncing a deep link", () => {
    state.settled = false;
    state.supportChat = "hidden";
    mount();
    expect(screen.getByTestId("wallet-support-loading")).toBeTruthy();
    expect(screen.queryByTestId("redirect")).toBeNull();
  });

  it("signed out → login, returning to the thread", () => {
    state.authed = false;
    mount();
    expect(screen.getByTestId("redirect").textContent).toBe("/login?callbackUrl=%2Fwallet%2Fsupport");
  });

  it("the API switched support chat off (404) → /wallet", async () => {
    server.home = new ApiError("off", 404, "SUPPORT_CHAT_DISABLED");
    server.head = new ApiError("off", 404, "SUPPORT_CHAT_DISABLED");
    mount();
    expect((await screen.findByTestId("redirect")).textContent).toBe("/wallet");
  });

  it("a hard error offers Try again", async () => {
    server.head = new ApiError("boom", 500);
    mount();
    expect(await screen.findByText("Can't load chat")).toBeTruthy();
    server.head = { items: [], next_before: null, latest: null };
    fireEvent.click(screen.getByTestId("support-thread-retry"));
    expect(await screen.findByTestId("support-topics")).toBeTruthy();
  });
});

describe("/wallet/support — thread", () => {
  it("shows configured hours, the date chip, bubbles, Seen and the unread bar, and marks read", async () => {
    server.home = home({
      thread: threadSummary({ state: "waiting_for_you", unread_count: 1 }),
      support_hours: { open_now: true, next_open_at: null, label: "Mon–Fri, 09:00–18:00 (GMT+7)" },
    });
    server.head = {
      items: [
        msg({ id: "m1", author: "me", body: "Where is my cashback?", delivery: "seen", created_at: iso(-2 * 60_000) }),
        msg({ id: "s1", body: "We are checking it now.", created_at: iso(-60_000) }),
      ],
      next_before: null,
      latest: "L1",
    };
    state.params = { src: "activity_messages" };
    mount();
    expect(await screen.findByText("We are checking it now.")).toBeTruthy();
    expect(screen.getByTestId("support-thread-hours").textContent).toBe(
      "Support hours: Mon–Fri, 09:00–18:00 (GMT+7)",
    );
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Where is my cashback?")).toBeTruthy();
    expect(within(screen.getByTestId("support-bubble-m1")).getByText("Seen")).toBeTruthy();
    // Unread bar is latched in an effect after home+timeline both settle
    // (unreadAtOpen → unreadBeforeId). Messages can paint one commit earlier;
    // sync getByTestId flakes under coverage load. Wait for the bar itself.
    expect(await screen.findByTestId("support-thread-unread")).toBeTruthy();
    await waitFor(() =>
      expect(state.post).toHaveBeenCalledWith("/support/chat/read", { through: "L1" }, undefined, expect.anything()),
    );
    expect(state.track).toHaveBeenCalledWith("support_chat_opened", {
      entry_point: "activity_messages",
      has_context: false,
    });
  });

  it("no hours configured → no hours line (never an ETA)", async () => {
    mount();
    await screen.findByTestId("support-topics");
    expect(screen.queryByTestId("support-thread-hours")).toBeNull();
  });

  it("empty thread: a topic tap sends it, opens the claim picker, and a pick sends the context", async () => {
    mount();
    const topics = await screen.findByTestId("support-topics");
    expect(within(topics).getByText("Missing cashback")).toBeTruthy();
    fireEvent.click(within(topics).getByRole("button", { name: "Missing cashback" }));

    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).toEqual({
      client_message_id: expect.stringMatching(UUID_V4),
      kind: "topic",
      topic: "missing_cashback",
    });
    expect(state.track).toHaveBeenCalledWith("support_topic_selected", { topic: "missing_cashback" });

    const option = await screen.findByTestId(`support-picker-option-${CLAIM}`);
    expect(within(option).getByText("Shopee")).toBeTruthy();
    expect(within(option).getByText("Reviewing")).toBeTruthy();
    playHaptic.mockClear();
    fireEvent.click(option);
    // A pick from the list (nothing is pre-selected): the first thing felt is the selection tick.
    expect(playHaptic.mock.calls[0]).toEqual(["segmentChange"]);
    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1]).toEqual({
      client_message_id: expect.stringMatching(UUID_V4),
      kind: "context",
      context: { type: "missing_order", ref_id: CLAIM },
    });
    expect(sends()[1]!.client_message_id).not.toBe(sends()[0]!.client_message_id);
    expect(JSON.stringify(state.track.mock.calls)).not.toContain("SECRET-ORDER");
  });

  it("after a status answer: That answers it sends the outcome and reports it", async () => {
    server.home = home({ thread: threadSummary({ state: "self_serve" }) });
    server.head = {
      items: [
        msg({
          id: "ctx",
          author: "me",
          kind: "context",
          context: { type: "withdrawal", ref_id: CLAIM, snapshot: { shop_name: null, source_status: "paid", amount_minor: null, currency: "THB", occurred_at: iso(-HOUR) } },
        }),
        msg({ id: "ans", kind: "auto_reply", system_code: "status_answer", body: "Withdrawal on 27 Sept 2026: Paid.", context: { type: "withdrawal", ref_id: CLAIM }, created_at: iso(-HOUR + 1_000) }),
      ],
      next_before: null,
      latest: "L2",
    };
    mount();
    const chips = await screen.findByTestId("support-self-serve");
    expect(screen.getByTestId("support-thread-pinned-context")).toBeTruthy();
    fireEvent.click(within(chips).getByRole("button", { name: "That answers it" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).toMatchObject({ kind: "self_serve_outcome", outcome: "helped" });
    expect(state.track).toHaveBeenCalledWith("support_self_serve_outcome", {
      topic: "withdrawal",
      outcome: "helped",
    });
  });

  it("staff text links only to gogocash.co, naming the domain; the app's own links open in-app", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = {
      items: [msg({ id: "s1", body: "Check https://app.gogocash.co/missing-orders or https://evil.test/x" })],
      next_before: null,
      latest: "L1",
    };
    mount();
    const bubble = await screen.findByTestId("support-bubble-s1");
    const link = within(bubble).getByRole("link", { name: "Open app.gogocash.co" });
    expect(within(bubble).queryByRole("link", { name: /evil/ })).toBeNull();
    fireEvent.click(link);
    expect(state.push).toHaveBeenCalledWith("/missing-orders");
  });

  it("the coupon help card links to the coupon FAQs and My coupons", async () => {
    server.home = home({ thread: threadSummary({ state: "self_serve" }) });
    server.head = {
      items: [msg({ id: "c1", kind: "auto_reply", system_code: "coupon_help", body: "Coupon questions: see the FAQs." })],
      next_before: null,
      latest: "L1",
    };
    mount();
    fireEvent.click(await screen.findByTestId("support-coupon-coupons"));
    expect(state.push).toHaveBeenCalledWith("/coupons");
    fireEvent.click(screen.getByTestId("support-coupon-faqs"));
    expect(state.push).toHaveBeenCalledWith("/faqs");
  });
});

describe("/wallet/support — sending", () => {
  it("a message appears at once as sending, posts one UUIDv4 key, then shows the server's copy", async () => {
    let resolveSend: ((value: unknown) => void) | null = null;
    server.send = (body) =>
      new Promise((resolve) => {
        resolveSend = () => resolve(echo(body, "srv-1"));
      });
    mount();
    await screen.findByTestId("support-topics");
    type("My cashback is missing");
    fireEvent.click(screen.getByTestId("support-composer-send"));

    expect(await screen.findByText("My cashback is missing")).toBeTruthy();
    expect(composer().value).toBe("");
    await waitFor(() => expect(sends()).toHaveLength(1));
    const key = sends()[0]!.client_message_id;
    expect(sends()[0]).toEqual({ client_message_id: expect.stringMatching(UUID_V4), kind: "text", body: "My cashback is missing" });
    expect(screen.getByTestId(`support-bubble-outbox-${key}`)).toBeTruthy();
    expect(screen.getByLabelText(/You, .*: My cashback is missing, Sending/)).toBeTruthy();

    await act(async () => {
      resolveSend?.(undefined);
    });
    expect(await screen.findByTestId("support-bubble-srv-1")).toBeTruthy();
    expect(screen.queryByTestId(`support-bubble-outbox-${key}`)).toBeNull();
    expect(state.track).toHaveBeenCalledWith("support_message_sent", {
      kind: "text",
      length_band: "21-100",
      has_attachment: false,
      is_retry: false,
    });
    expect(JSON.stringify(state.track.mock.calls)).not.toContain("My cashback is missing");
  });

  it("a failed message offers Retry, which reuses the same client_message_id", async () => {
    let attempt = 0;
    server.send = async (body) => {
      attempt += 1;
      if (attempt === 1) throw new ApiError("boom", 500);
      return echo(body, "srv-retry");
    };
    mount();
    await screen.findByTestId("support-topics");
    type("Please help");
    fireEvent.click(screen.getByTestId("support-composer-send"));

    fireEvent.click(await screen.findByRole("button", { name: "Not sent · Tap to retry" }));
    expect(state.track).toHaveBeenCalledWith("support_message_failed", { error_code: "SERVER_ERROR" });
    fireEvent.click(await screen.findByTestId("support-failed-retry"));

    expect(await screen.findByTestId("support-bubble-srv-retry")).toBeTruthy();
    expect(sends()).toHaveLength(2);
    expect(sends()[1]!.client_message_id).toBe(sends()[0]!.client_message_id);
    expect(state.track).toHaveBeenCalledWith("support_message_sent", {
      kind: "text",
      length_band: "1-20",
      has_attachment: false,
      is_retry: true,
    });
  });

  it("Delete removes a failed message locally without sending", async () => {
    server.send = async () => {
      throw new ApiError("long", 400, "MESSAGE_TOO_LONG");
    };
    mount();
    await screen.findByTestId("support-topics");
    type("Too long for the server");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect(await screen.findByText("Messages can be up to 2,000 characters.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not sent · Tap to retry" }));
    fireEvent.click(await screen.findByTestId("support-failed-delete"));
    await waitFor(() => expect(screen.queryByText("Too long for the server")).toBeNull());
    expect(sends()).toHaveLength(1);
  });

  it("offline: messages queue in order and send when the connection is back", async () => {
    mount();
    await screen.findByTestId("support-topics");
    server.online = false;
    type("first");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect(await screen.findByTestId("support-thread-offline")).toBeTruthy();
    type("second");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect(await screen.findByText("second")).toBeTruthy();
    expect(screen.getByText("first")).toBeTruthy();
    // While offline only the head of the queue is tried; "second" waits its turn.
    expect(sends().every((body) => body.body === "first")).toBe(true);

    server.online = true;
    act(() => setLive(false));
    act(() => setLive(true));

    await waitFor(() => expect(sends().filter((body) => body.body === "second")).toHaveLength(1));
    const order = sends().map((body) => body.body);
    expect(order.lastIndexOf("first")).toBeLessThan(order.indexOf("second"));
    const firstKeys = new Set(sends().filter((body) => body.body === "first").map((body) => body.client_message_id));
    expect(firstKeys.size).toBe(1);
    await waitFor(() => expect(screen.queryByTestId("support-thread-offline")).toBeNull());
  });

  it("shows the counter from 1800 characters and refuses more than 2000", async () => {
    mount();
    await screen.findByTestId("support-topics");
    type("a".repeat(1800));
    expect(screen.getByTestId("support-composer-counter").textContent).toBe("1800/2000");
    type("a".repeat(2001));
    expect(screen.getByTestId("support-composer-counter").textContent).toBe("2001/2000");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect(sends()).toHaveLength(0);
  });

  it("the counter is announced once when it appears and once when the draft goes over, never per keystroke", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    mount();
    await screen.findByTestId("support-topics");
    type("a".repeat(1799));
    type("a".repeat(1800));
    // Not a live region: TalkBack would read "1801/2000", "1802/2000", … on every key.
    expect(screen.getByTestId("support-composer-counter").getAttribute("aria-live")).toBeNull();
    type("a".repeat(1801));
    type("a".repeat(1850));
    expect(announce.mock.calls).toEqual([["1800/2000"]]);
    type("a".repeat(2001));
    type("a".repeat(2002));
    expect(announce.mock.calls).toEqual([["1800/2000"], ["Messages can be up to 2,000 characters."]]);
    announce.mockRestore();
  });

  it("the composer grows to five full lines inside its vertical padding before it scrolls", async () => {
    mount();
    await screen.findByTestId("support-composer");
    const style = getComputedStyle(composer());
    const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    const lineHeight = Number.parseFloat(style.lineHeight);
    expect(padding).toBeGreaterThan(0);
    expect(Number.parseFloat(style.maxHeight)).toBe(lineHeight * 5 + padding);
  });

  it("the draft is never written to storage and does not survive the screen", async () => {
    const localSet = vi.spyOn(window.localStorage, "setItem");
    const view = mount();
    await screen.findByTestId("support-topics");
    type("half-typed secret draft");
    view.unmount();
    mount();
    await screen.findByTestId("support-topics");
    expect(composer().value).toBe("");
    const written = localSet.mock.calls.map((call) => call.join("|")).join("\n");
    expect(written).not.toContain("half-typed secret draft");
    localSet.mockRestore();
  });
});

describe("/wallet/support — polling", () => {
  it("polls on the ladder while focused and stops when the thread is unfocused", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    server.home = home({ thread: threadSummary() });
    server.head = { items: [msg({ id: "s1", body: "Hello" })], next_before: null, latest: "L1" };
    mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByText("Hello")).toBeTruthy();
    const afterOpen = messageGets().length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_100);
    });
    expect(messageGets().length).toBe(afterOpen + 1);
    expect(String(messageGets().at(-1)?.[0])).toContain("after=L1");

    act(() => setLive(false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(messageGets().length).toBe(afterOpen + 1);
  });
});

describe("/wallet/support — queue holds behind a refusal", () => {
  it("a message refused as too fast holds the next one through a poll until it is retried", async () => {
    let rejectFirst: ((error: unknown) => void) | null = null;
    let firstAttempts = 0;
    server.send = (body) => {
      if (body.body === "first") {
        firstAttempts += 1;
        if (firstAttempts === 1) {
          return new Promise((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
      }
      return Promise.resolve(echo(body, `srv-${String(body.body)}`));
    };
    mount();
    await screen.findByTestId("support-topics");
    type("first");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    await waitFor(() => expect(sends()).toHaveLength(1));
    type("second");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    await act(async () => {
      rejectFirst?.(new ApiError("slow", 429, "RATE_LIMITED"));
    });
    expect(await screen.findByText("You're sending messages too fast. Try again in a moment.")).toBeTruthy();

    // A good poll does not lift the pause: "second" never overtakes "first".
    const pollsBefore = messageGets().length;
    pollNow();
    await waitFor(() => expect(messageGets().length).toBeGreaterThan(pollsBefore));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(sends().map((body) => body.body)).toEqual(["first"]);
    expect(screen.getByText("second")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Not sent · Tap to retry" }));
    fireEvent.click(await screen.findByTestId("support-failed-retry"));
    await waitFor(() => expect(sends().map((body) => body.body)).toEqual(["first", "first", "second"]));
    expect(sends()[1]!.client_message_id).toBe(sends()[0]!.client_message_id);
    expect(await screen.findByTestId("support-bubble-srv-second")).toBeTruthy();
  });

  it("a message held behind a paused refusal reads Waiting to send, never Sending", async () => {
    server.send = async (body) => {
      if (body.body === "first") throw new ApiError("muted", 403, "SUPPORT_CHAT_PAUSED");
      return echo(body, "srv-second");
    };
    mount();
    await screen.findByTestId("support-topics");
    type("first");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect(await screen.findByText("Support chat is paused for this account.")).toBeTruthy();
    type("second");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect(await screen.findByLabelText(/You, .*: second, Waiting to send/)).toBeTruthy();
    expect(screen.queryByLabelText(/, Sending$/)).toBeNull();
    expect(sends().map((body) => body.body)).toEqual(["first"]);
  });

  it("deleting the refused message releases the one behind it", async () => {
    server.send = async (body) => {
      if (body.body === "first") throw new ApiError("muted", 403, "SUPPORT_CHAT_PAUSED");
      return echo(body, "srv-second");
    };
    mount();
    await screen.findByTestId("support-topics");
    type("first");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect(await screen.findByText("Support chat is paused for this account.")).toBeTruthy();
    type("second");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect(await screen.findByText("second")).toBeTruthy();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(sends().map((body) => body.body)).toEqual(["first"]);

    fireEvent.click(screen.getByRole("button", { name: "Not sent · Tap to retry" }));
    fireEvent.click(await screen.findByTestId("support-failed-delete"));
    expect(await screen.findByTestId("support-bubble-srv-second")).toBeTruthy();
    expect(sends().map((body) => body.body)).toEqual(["first", "second"]);
  });
});

describe("/wallet/support — read cursor and switched off by a send", () => {
  it("still marks read when GET /support/chat fails but the messages load", async () => {
    server.home = new ApiError("boom", 500);
    server.head = { items: [msg({ id: "s1", body: "We replied." })], next_before: null, latest: "L1" };
    mount();
    expect(await screen.findByText("We replied.")).toBeTruthy();
    await waitFor(() =>
      expect(state.post).toHaveBeenCalledWith("/support/chat/read", { through: "L1" }, undefined, expect.anything()),
    );
  });

  it("a send the API answers with 404 SUPPORT_CHAT_DISABLED leaves for /wallet and sends nothing more", async () => {
    server.send = async () => {
      throw new ApiError("off", 404, "SUPPORT_CHAT_DISABLED");
    };
    mount();
    await screen.findByTestId("support-topics");
    type("hello");
    fireEvent.click(screen.getByTestId("support-composer-send"));
    expect((await screen.findByTestId("redirect")).textContent).toBe("/wallet");
    expect(sends()).toHaveLength(1);
    expect(state.track).not.toHaveBeenCalledWith("support_message_failed", expect.anything());
  });
});

describe("/wallet/support — older messages", () => {
  it("reaching the oldest loaded message reads the page before it; a failed page offers Try again", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = { items: [msg({ id: "s2", body: "Newer reply" })], next_before: "B1", latest: "L1" };
    server.older = new ApiError("boom", 500);
    mount();
    expect(await screen.findByText("Newer reply")).toBeTruthy();

    scrollList(1_400);
    expect(await screen.findByTestId("support-thread-older-failed")).toBeTruthy();
    expect(screen.getByText("Couldn't load messages")).toBeTruthy();
    const olderGets = () => messageGets().filter(([path]) => String(path).includes("before="));
    expect(String(olderGets()[0]?.[0])).toContain("before=B1");

    server.older = {
      items: [msg({ id: "s1", body: "Older reply", created_at: iso(-2 * HOUR) })],
      next_before: null,
      latest: "L0",
    };
    fireEvent.click(within(screen.getByTestId("support-thread-older-failed")).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Older reply")).toBeTruthy();
    expect(screen.getByText("Newer reply")).toBeTruthy();
    expect(screen.queryByTestId("support-thread-older-failed")).toBeNull();
    expect(olderGets()).toHaveLength(2);
  });
});

describe("/wallet/support — replies that arrive together", () => {
  it("scrolled up: the scroll-to-latest badge counts every reply a poll brings", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = { items: [msg({ id: "s1", body: "Hello" })], next_before: null, latest: "L1" };
    mount();
    expect(await screen.findByText("Hello")).toBeTruthy();
    scrollList(400);
    expect(await screen.findByTestId("chat-scroll-latest")).toBeTruthy();

    server.after = {
      items: [
        msg({ id: "s2", body: "First of two", created_at: iso(-1_000) }),
        msg({ id: "s3", body: "Second of two", created_at: iso(-500) }),
      ],
      next_before: null,
      latest: "L3",
    };
    pollNow();
    expect(await screen.findByText("Second of two")).toBeTruthy();
    const latest = screen.getByTestId("chat-scroll-latest");
    await waitFor(() =>
      expect(latest.getAttribute("aria-label")).toBe("Scroll to latest messages, 2 new messages"),
    );
    expect(within(latest).getByText("2")).toBeTruthy();
  });

  it("scrolled up: one reply reads in the singular", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = { items: [msg({ id: "s1", body: "Hello" })], next_before: null, latest: "L1" };
    mount();
    expect(await screen.findByText("Hello")).toBeTruthy();
    scrollList(400);
    server.after = { items: [msg({ id: "s2", body: "Just one", created_at: iso(-1_000) })], next_before: null, latest: "L2" };
    pollNow();
    expect(await screen.findByText("Just one")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("chat-scroll-latest").getAttribute("aria-label")).toBe(
        "Scroll to latest messages, 1 new message",
      ),
    );
  });

  it("at the bottom: every reply in the batch is announced, in order", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    server.home = home({ thread: threadSummary() });
    server.head = { items: [msg({ id: "s1", body: "Hello" })], next_before: null, latest: "L1" };
    mount();
    expect(await screen.findByText("Hello")).toBeTruthy();
    server.after = {
      items: [
        msg({ id: "s2", body: "First of two", created_at: iso(-1_000) }),
        msg({ id: "s3", body: "Second of two", created_at: iso(-500) }),
      ],
      next_before: null,
      latest: "L3",
    };
    pollNow();
    expect(await screen.findByText("Second of two")).toBeTruthy();
    await waitFor(() => expect(announce).toHaveBeenCalledTimes(1));
    expect(announce).toHaveBeenCalledWith("GoGoCash Support: First of two\nSecond of two");
    announce.mockRestore();
  });
});

describe("/wallet/support — a context card that could not be sent", () => {
  it("shows why under the card, not only to a screen reader", async () => {
    server.send = async (body) => {
      if (body.kind === "context") throw new ApiError("gone", 404, "CONTEXT_NOT_FOUND");
      return echo(body);
    };
    state.params = { src: "missing_order_detail", context: `missing_order:${CLAIM}` };
    mount();
    const failed = await screen.findByText("We couldn't find that item.");
    expect(failed.closest("[data-testid^='support-context-']")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not sent · Tap to retry" })).toBeTruthy();
  });
});

describe("/wallet/support — the link's params leave the address bar", () => {
  it("clears ?src= and a handled ?context= once the thread has opened and reported", async () => {
    state.params = { src: "line_rich_menu", context: `missing_order:${CLAIM}` };
    mount();
    await waitFor(() =>
      expect(state.track).toHaveBeenCalledWith("support_chat_opened", {
        entry_point: "line_rich_menu",
        has_context: true,
      }),
    );
    // Each key explicitly (a matcher treats a missing key as undefined).
    const cleared = (key: string) =>
      state.setParams.mock.calls.some(
        ([params]) => Object.hasOwn(params as object, key) && (params as Record<string, unknown>)[key] === undefined,
      );
    await waitFor(() => expect(cleared("src")).toBe(true));
    expect(cleared("context")).toBe(true);
  });
});
