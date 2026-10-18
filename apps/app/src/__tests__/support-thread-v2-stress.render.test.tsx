import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Stress for the member's support thread (`/wallet/support`): rapid sends,
 * large threads, hostile text, a failing or silent network, unmount while work
 * is in flight. The behaviour tests live in support-thread-v2.render.test.tsx;
 * this file pushes the same screen past the happy path.
 */

const state = vi.hoisted(() => ({
  params: {} as Record<string, string | undefined>,
  get: vi.fn(),
  post: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  setParams: vi.fn(),
  track: vi.fn(),
}));

/** Route focus + app visibility, as `useQuestRouteRefreshActive` reports it. */
const live = vi.hoisted(() => ({ value: true, listeners: new Set<() => void>() }));

/** Every render of a message bubble, by its testID (parent-driven re-renders included). */
const bubbleRenders = vi.hoisted(() => ({ byId: new Map<string, number>() }));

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
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
}));
vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ locale: "en", region: "TH" }),
  useRegion: () => ({ region: "TH", regionSource: "default", setRegion: () => {} }),
}));
vi.mock("@mobile/navigation/appChrome", () => ({
  useSessionAppChromeStatus: () => ({
    chrome: { features: { chat: "live", support_chat: "live" } },
    settled: true,
  }),
}));
vi.mock("@mobile/navigation/CustomerShellProvider", () => ({
  useCustomerShellVariant: () => "v2",
}));
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (event: string, payload: unknown) => state.track(event, payload),
}));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: () => {} }));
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
/** One router object for every render, as expo-router's memoized `useRouter()` returns. */
const router = vi.hoisted(() => ({
  back: () => {},
  canGoBack: () => false,
  dismissTo: (href: string) => state.push(href),
  navigate: (href: string) => state.push(href),
  push: (href: string) => state.push(href),
  replace: (href: string) => state.replace(href),
  setParams: (params: unknown) => state.setParams(params),
}));

vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  Redirect: ({ href }: { href: string }) => <span data-testid="redirect">{href}</span>,
  useRouter: () => router,
  usePathname: () => "/wallet/support",
  useLocalSearchParams: () => state.params,
  useFocusEffect: () => {},
}));
vi.mock("@mobile/components/v2/chat/MessageBubbleV2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/components/v2/chat/MessageBubbleV2")>();
  function CountedBubble(props: ComponentProps<typeof actual.MessageBubbleV2>) {
    const id = props.testID ?? "?";
    bubbleRenders.byId.set(id, (bubbleRenders.byId.get(id) ?? 0) + 1);
    return <actual.MessageBubbleV2 {...props} />;
  }
  return { ...actual, MessageBubbleV2: CountedBubble };
});

import { SUPPORT_TOPICS } from "@gogocash/contracts";

import { ApiError } from "@mobile/api/client";
import { chatSurfaces } from "@mobile/components/v2/chat/chatTokens";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { ThemePreferenceOverride } from "@mobile/theme/ThemeProvider";
import WalletSupportRoute from "../../app/wallet/support";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

type Page = { items: unknown[]; next_before: string | null; latest: string | null };

const server = {
  home: null as unknown,
  head: null as unknown,
  after: null as unknown,
  online: true,
  /** A GET that never answers (a dead connection with no timeout). */
  hangReads: false,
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

/** `count` messages, alternating sides, one minute apart, oldest first, ending an hour ago. */
function thread(count: number) {
  return Array.from({ length: count }, (_, index) =>
    msg({
      id: `m${String(index).padStart(5, "0")}`,
      author: index % 2 === 0 ? "support" : "me",
      body: `Message number ${index}`,
      created_at: iso(-HOUR - (count - index) * MINUTE),
    }),
  );
}

function echo(body: Record<string, unknown>, id = `srv-${String(body.client_message_id)}`) {
  return {
    message: {
      id,
      author: "me",
      kind: body.kind,
      ...(body.kind === "text" ? { body: body.body } : {}),
      ...(body.topic ? { topic: body.topic } : {}),
      created_at: new Date().toISOString(),
      delivery: "sent",
    },
    thread: threadSummary(),
  };
}

function wire() {
  state.get.mockImplementation(async (path: string) => {
    if (server.hangReads) return new Promise(() => {});
    if (!server.online) throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
    const url = new URL(`https://x${path}`);
    if (url.pathname === "/support/chat/messages") {
      const value = url.searchParams.get("after")
        ? (server.after ?? { items: [], next_before: null, latest: url.searchParams.get("after") })
        : server.head;
      if (value instanceof Error) throw value;
      return value;
    }
    if (url.pathname === "/support/chat") {
      if (server.home instanceof Error) throw server.home;
      return server.home;
    }
    return {};
  });
  state.post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
    if (path === "/support/chat/messages") {
      if (!server.online) throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
      return server.send ? server.send(body) : echo(body);
    }
    return undefined;
  });
}

function mount({ dark = false }: { readonly dark?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const route = <WalletSupportRoute />;
  const view = render(
    <QueryClientProvider client={client}>
      {dark ? <ThemePreferenceOverride preference="dark">{route}</ThemePreferenceOverride> : route}
    </QueryClientProvider>,
  );
  return { ...view, client };
}

/** "#1F2421" or "rgba(31, 36, 33, 1.00)" → "31,36,33" (react-native-web writes rgba). */
function channels(color: string): string {
  if (color.startsWith("#")) {
    return [1, 3, 5].map((index) => Number.parseInt(color.slice(index, index + 2), 16)).join(",");
  }
  return (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).join(",");
}

function setLive(value: boolean) {
  live.value = value;
  for (const notify of live.listeners) notify();
}

/** A focused resume: the thread polls at once (as `useRefetchOnLiveResume` does on device). */
function pollNow() {
  act(() => setLive(false));
  act(() => setLive(true));
}

const sends = () =>
  state.post.mock.calls
    .filter(([path]) => path === "/support/chat/messages")
    .map(([, body]) => body as Record<string, unknown>);

const messageGets = () =>
  state.get.mock.calls.filter(([path]) => String(path).startsWith("/support/chat/messages"));

const composer = () => screen.getByTestId("support-composer") as HTMLTextAreaElement;
const sendButton = () => screen.getByTestId("support-composer-send");

function type(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
}

function totalBubbleRenders(): number {
  let total = 0;
  for (const count of bubbleRenders.byId.values()) total += count;
  return total;
}

beforeEach(() => {
  resetSessionEntrances();
  vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
  state.params = {};
  for (const fn of [state.get, state.post, state.push, state.replace, state.setParams, state.track]) {
    fn.mockReset();
  }
  live.value = true;
  live.listeners.clear();
  bubbleRenders.byId.clear();
  server.home = home();
  server.head = { items: [], next_before: null, latest: null } satisfies Page;
  server.after = null;
  server.online = true;
  server.hangReads = false;
  server.send = null;
  wire();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("support thread stress — composer", () => {
  it("50 rapid taps on Send post the draft once", async () => {
    mount();
    await screen.findByTestId("support-topics");
    type("Where is my cashback?");
    for (let tap = 0; tap < 50; tap += 1) fireEvent.click(sendButton());

    await waitFor(() => expect(sends()).toHaveLength(1));
    await screen.findByTestId(/^support-bubble-srv-[0-9a-f-]{36}$/);
    expect(screen.getAllByText("Where is my cashback?")).toHaveLength(1);
    expect(composer().value).toBe("");
  });

  it("50 different messages sent back to back all post once, in order, each with its own key", async () => {
    const pending: Array<() => void> = [];
    server.send = (body) => new Promise((resolve) => pending.push(() => resolve(echo(body))));
    mount();
    await screen.findByTestId("support-topics");
    for (let index = 0; index < 50; index += 1) {
      type(`message ${index}`);
      fireEvent.click(sendButton());
    }
    // Sends are serial: only the head is in flight while the server is slow.
    await waitFor(() => expect(sends()).toHaveLength(1));
    for (let index = 0; index < 50; index += 1) {
      await waitFor(() => expect(pending.length).toBeGreaterThan(index));
      await act(async () => pending[index]!());
    }
    await waitFor(() => expect(screen.queryAllByTestId(/^support-bubble-outbox-/)).toHaveLength(0));
    const bodies = sends().map((body) => body.body);
    expect(bodies).toEqual(Array.from({ length: 50 }, (_, index) => `message ${index}`));
    const keys = new Set(sends().map((body) => body.client_message_id));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(UUID_V4);
  });

  it("a 500 keeps the text in the thread with Retry; a retry posts the same key once", async () => {
    let attempt = 0;
    server.send = async (body) => {
      attempt += 1;
      if (attempt === 1) throw new ApiError("boom", 500);
      return echo(body, "srv-ok");
    };
    mount();
    await screen.findByTestId("support-topics");
    type("สวัสดีครับ ยอดเงินคืนหาย 😢🙏");
    fireEvent.click(sendButton());
    const retry = await screen.findByRole("button", { name: "Not sent · Tap to retry" });
    expect(screen.getByText("สวัสดีครับ ยอดเงินคืนหาย 😢🙏")).toBeTruthy();
    fireEvent.click(retry);
    const confirm = await screen.findByTestId("support-failed-retry");
    fireEvent.click(confirm);
    await screen.findByTestId("support-bubble-srv-ok");
    expect(sends()).toHaveLength(2);
    expect(sends()[1]!.client_message_id).toBe(sends()[0]!.client_message_id);
    expect(screen.getAllByText("สวัสดีครับ ยอดเงินคืนหาย 😢🙏")).toHaveLength(1);
  });

  it("exactly 2000 characters of Thai and emoji can be sent; 2001 cannot", async () => {
    mount();
    await screen.findByTestId("support-topics");
    const unit = "ก😀";
    const exact = unit.repeat(1000);
    type(exact);
    expect(screen.getByTestId("support-composer-counter").textContent).toBe("2000/2000");
    expect(sendButton().getAttribute("aria-disabled")).not.toBe("true");
    type(`${exact}x`);
    expect(screen.getByTestId("support-composer-counter").textContent).toBe("2001/2000");
    expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(sendButton());
    expect(sends()).toHaveLength(0);
    // Whitespace around the cap does not count.
    type(`   ${exact}   `);
    fireEvent.click(sendButton());
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.body).toBe(exact);
  });

  it("whitespace-only drafts never send", async () => {
    mount();
    await screen.findByTestId("support-topics");
    for (const blank of [" ", "\n\n", "\t  ", "　"]) {
      type(blank);
      fireEvent.click(sendButton());
    }
    expect(sends()).toHaveLength(0);
  });
});

describe("support thread stress — large threads", () => {
  it("a 1000-message thread renders a bounded window, not every message", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = { items: thread(1000), next_before: null, latest: "m00999" };
    const started = performance.now();
    mount();
    await screen.findByTestId("support-bubble-m00999");
    const elapsed = performance.now() - started;
    const rendered = screen.queryAllByTestId(/^support-bubble-m\d+$/).length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(200);
    // Generous for a loaded CI box; a quadratic build of 1000 rows blows well past it.
    expect(elapsed).toBeLessThan(5_000);
  });

  it("typing in the composer does not re-render the message rows", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = { items: thread(200), next_before: null, latest: "m00199" };
    mount();
    await screen.findByTestId("support-bubble-m00199");
    await act(async () => {});
    bubbleRenders.byId.clear();

    for (const draft of ["H", "He", "Hel", "Hell", "Hello"]) type(draft);

    expect(totalBubbleRenders()).toBe(0);
  });

  it("a poll that brings nothing new does not re-render the message rows", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = { items: thread(200), next_before: null, latest: "m00199" };
    mount();
    await screen.findByTestId("support-bubble-m00199");
    await act(async () => {});
    const before = messageGets().length;
    bubbleRenders.byId.clear();

    pollNow();
    await waitFor(() => expect(messageGets().length).toBeGreaterThan(before));
    await act(async () => {});

    expect(totalBubbleRenders()).toBe(0);
  });

  it("a new reply renders the new row, not the whole visible thread again", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = { items: thread(200), next_before: null, latest: "m00199" };
    mount();
    await screen.findByTestId("support-bubble-m00199");
    await act(async () => {});
    const visible = screen.queryAllByTestId(/^support-bubble-m\d+$/).length;
    expect(visible).toBeGreaterThan(10);
    bubbleRenders.byId.clear();

    server.after = {
      items: [msg({ id: "reply-1", body: "We are checking", created_at: iso(0) })],
      next_before: null,
      latest: "reply-1",
    };
    pollNow();
    await screen.findByTestId("support-bubble-reply-1");
    await act(async () => {});

    const rerendered = [...bubbleRenders.byId.keys()].filter((id) => id !== "support-bubble-reply-1");
    // The row the reply follows may restyle (grouping); the rest of the window must not.
    expect(rerendered.length).toBeLessThanOrEqual(2);
  });
});

describe("support thread stress — hostile and extreme text", () => {
  it("renders markup as inert text and links only gogocash.co hosts", async () => {
    server.home = home({ thread: threadSummary() });
    const hostile = [
      "<script>alert(1)</script>",
      "<img src=x onerror=alert(1)>",
      "javascript:alert(1)",
      "https://app.gogocash.co.evil.com/wallet",
      "https://evil.com/?next=https://app.gogocash.co/wallet",
      "https://app.gogocash.co@evil.com/",
      "https://evil.com\\.gogocash.co/",
      "http://app.gogocash.co/wallet",
      "https://app.gogocash.co/wallet",
    ].join(" ");
    server.head = {
      items: [msg({ id: "h1", body: hostile, created_at: iso(-MINUTE) })],
      next_before: null,
      latest: "h1",
    };
    const { container } = mount();
    await screen.findByTestId("support-bubble-h1");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img[src='x']")).toBeNull();
    expect(container.querySelector("a[href^='javascript']")).toBeNull();
    const links = screen.queryAllByRole("link", { name: /^Open / });
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual(["Open app.gogocash.co"]);
    fireEvent.click(links[0]!);
    expect(state.push).toHaveBeenCalledWith("/wallet");
  });

  it("a 2000-character unbroken string and a long URL render whole in a width-capped bubble", async () => {
    server.home = home({ thread: threadSummary() });
    const unbroken = "ก".repeat(1000) + "W".repeat(1000);
    const url = `https://app.gogocash.co/wallet?${"x".repeat(1500)}=1`;
    server.head = {
      items: [
        msg({ id: "long1", body: unbroken, created_at: iso(-2 * MINUTE) }),
        msg({ id: "long2", body: url, created_at: iso(-MINUTE) }),
      ],
      next_before: null,
      latest: "long2",
    };
    mount();
    const first = await screen.findByTestId("support-bubble-long1");
    expect(first.textContent).toContain(unbroken);
    expect(screen.getByTestId("support-bubble-long2").textContent).toContain(url);
    // The body text is never clamped to a line count (it wraps; RN-web breaks long words).
    for (const node of [screen.getByText(unbroken), screen.getByText(url)]) {
      const style = getComputedStyle(node);
      expect(style.webkitLineClamp ?? "").toMatch(/^(|none)$/);
      expect(style.whiteSpace).not.toBe("nowrap");
    }
    // The link button names the domain only, never the 1.5k-character address.
    expect(screen.getByRole("link", { name: "Open app.gogocash.co" }).textContent).toBe("app.gogocash.co");
  });
});

describe("support thread stress — screen reader", () => {
  it("every bubble reads sender, time, text and delivery; the composer and Send are labelled", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = {
      items: [
        msg({ id: "in1", body: "Hi, how can we help?", created_at: iso(-3 * MINUTE) }),
        msg({ id: "out1", author: "me", body: "My claim", created_at: iso(-2 * MINUTE), delivery: "seen" }),
      ],
      next_before: null,
      latest: "out1",
    };
    mount();
    await screen.findByTestId("support-bubble-out1");
    expect(screen.getByLabelText(/^GoGoCash Support, \d{2}:\d{2}: Hi, how can we help\?$/)).toBeTruthy();
    expect(screen.getByLabelText(/^You, \d{2}:\d{2}: My claim, Seen$/)).toBeTruthy();
    expect(screen.getByLabelText("Message GoGoCash Support").tagName).toBe("TEXTAREA");
    const send = screen.getByRole("button", { name: "Send message" });
    expect(send.getAttribute("aria-disabled")).toBe("true");
    type("hello");
    expect(screen.getByRole("button", { name: "Send message" }).getAttribute("aria-disabled")).not.toBe("true");
  });
});

describe("support thread stress — dark mode", () => {
  it("paints bubbles, their text and the composer from the dark chat surfaces", async () => {
    server.home = home({ thread: threadSummary() });
    server.head = {
      items: [
        msg({ id: "in1", body: "Incoming", created_at: iso(-2 * MINUTE) }),
        msg({ id: "out1", author: "me", body: "Outgoing", created_at: iso(-MINUTE) }),
      ],
      next_before: null,
      latest: "out1",
    };
    mount({ dark: true });
    await screen.findByTestId("support-bubble-out1");
    const dark = chatSurfaces({ isDark: true });
    const incoming = screen.getByLabelText(/^GoGoCash Support, .*: Incoming$/);
    const outgoing = screen.getByLabelText(/^You, .*: Outgoing, Sent$/);
    expect(channels(getComputedStyle(incoming).backgroundColor)).toBe(channels(dark.incoming));
    expect(channels(getComputedStyle(outgoing).backgroundColor)).toBe(channels(dark.outgoing));
    expect(channels(getComputedStyle(screen.getByText("Incoming")).color)).toBe(channels(dark.text));
    expect(channels(getComputedStyle(screen.getByText("Outgoing")).color)).toBe(channels(dark.text));
    // Never the light bubble on a dark page.
    expect(channels(getComputedStyle(incoming).backgroundColor)).not.toBe(channels(chatSurfaces({ isDark: false }).incoming));
  });
});

describe("support thread stress — large text", () => {
  it("the header's hours line wraps instead of clipping the hours (offline, long label)", async () => {
    server.home = home({
      thread: threadSummary(),
      support_hours: {
        open_now: false,
        next_open_at: iso(10 * HOUR),
        label: "Mon–Fri 09:00–18:00, Sat 10:00–14:00 (Bangkok time)",
      },
    });
    server.head = { items: [msg({ id: "s1", body: "Hello" })], next_before: null, latest: "s1" };
    mount();
    const hours = await screen.findByTestId("support-thread-hours");
    expect(hours.textContent).toBe(
      "Offline now · Support hours: Mon–Fri 09:00–18:00, Sat 10:00–14:00 (Bangkok time)",
    );
    // numberOfLines={1} renders as a one-line ellipsis: at 200% text (or in Thai, where
    // "Offline now" alone is 22 characters) the hours themselves would be cut off.
    const style = getComputedStyle(hours);
    expect(style.whiteSpace).not.toBe("nowrap");
    expect(style.textOverflow).not.toBe("ellipsis");
  });
});

describe("support thread stress — network failure", () => {
  it("offline on open → a retry that recovers without a second screen", async () => {
    server.online = false;
    mount();
    expect(await screen.findByTestId("support-thread-offline-full")).toBeTruthy();
    server.online = true;
    fireEvent.click(screen.getByTestId("support-thread-retry"));
    expect(await screen.findByTestId("support-topics")).toBeTruthy();
  });

  it("a 500 on open → Can't load chat with Try again", async () => {
    server.head = new ApiError("boom", 500);
    mount();
    expect(await screen.findByTestId("support-thread-error")).toBeTruthy();
    expect(screen.getByText("Can't load chat")).toBeTruthy();
  });

  it("a read that never answers stays on the skeleton and unmounts cleanly", async () => {
    server.hangReads = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = mount();
    expect(await screen.findByTestId("support-thread-loading")).toBeTruthy();
    view.unmount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("a send that never answers does not freeze the thread: polls go on, a reply shows, the stuck message offers retry and the queue moves on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    server.home = home({ thread: threadSummary() });
    server.head = {
      items: [msg({ id: "s1", body: "Hello", created_at: iso(-MINUTE) })],
      next_before: null,
      latest: "L1",
    };
    // The first POST hangs (a half-open connection with no timeout); later ones answer.
    let posts = 0;
    server.send = (body) => {
      posts += 1;
      return posts === 1 ? new Promise(() => {}) : Promise.resolve(echo(body));
    };
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    mount();
    await advance(50);
    expect(screen.getByText("Hello")).toBeTruthy();

    type("stuck message");
    fireEvent.click(sendButton());
    type("second message");
    fireEvent.click(sendButton());
    await advance(50);
    expect(sends()).toHaveLength(1);

    // Polls keep reading while the send hangs, and a staff reply shows.
    const readsBefore = messageGets().length;
    server.after = {
      items: [msg({ id: "reply-1", body: "We are on it", created_at: iso(0) })],
      next_before: null,
      latest: "reply-1",
    };
    await advance(10_000);
    expect(messageGets().length).toBeGreaterThan(readsBefore);
    expect(screen.getByTestId("support-bubble-reply-1")).toBeTruthy();

    // The send gives up: its text stays with Retry, and the queue moves on.
    await advance(15_000);
    expect(screen.getByRole("button", { name: "Not sent · Tap to retry" })).toBeTruthy();
    expect(screen.getByText("stuck message")).toBeTruthy();
    expect(sends()).toHaveLength(2);
    expect(sends()[1]!.body).toBe("second message");
    expect(screen.getByTestId(`support-bubble-srv-${String(sends()[1]!.client_message_id)}`)).toBeTruthy();

    // Retry sends the stuck message again under its original key.
    fireEvent.click(screen.getByRole("button", { name: "Not sent · Tap to retry" }));
    fireEvent.click(screen.getByTestId("support-failed-retry"));
    await advance(50);
    expect(sends()).toHaveLength(3);
    expect(sends()[2]!.client_message_id).toBe(sends()[0]!.client_message_id);
    expect(screen.getByTestId(`support-bubble-srv-${String(sends()[0]!.client_message_id)}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not sent · Tap to retry" })).toBeNull();
  });

  it("a poll that repeats messages already on screen (the server's overlap) does not re-render the message rows", async () => {
    server.home = home({ thread: threadSummary() });
    const items = thread(200);
    server.head = { items, next_before: null, latest: "m00199" };
    mount();
    await screen.findByTestId("support-bubble-m00199");
    await act(async () => {});
    bubbleRenders.byId.clear();
    // The API repeats the rows just behind the cursor on every `after` poll
    // (fresh JSON each time, same content).
    server.after = {
      items: structuredClone(items.slice(-2)),
      next_before: null,
      latest: "m00199",
    };
    const before = messageGets().length;
    pollNow();
    await waitFor(() => expect(messageGets().length).toBeGreaterThan(before));
    await act(async () => {});

    expect(totalBubbleRenders()).toBe(0);
    expect(screen.getAllByTestId("support-bubble-m00199")).toHaveLength(1);
  });

  it("no poll timer outlives the screen", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    server.home = home({ thread: threadSummary() });
    server.head = { items: [msg({ id: "s1", body: "Hello" })], next_before: null, latest: "L1" };
    // Open and leave the thread 20 times: timers must not stack across mounts.
    for (let round = 0; round < 20; round += 1) {
      const view = mount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(screen.getByText("Hello")).toBeTruthy();
      view.unmount();
    }
    const afterUnmount = state.get.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(state.get.mock.calls.length).toBe(afterUnmount);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("support thread stress — polling cadence", () => {
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  /** `count` messages written within one second, oldest first. The member's own are already seen. */
  const burst = (count: number, prefix: string, author: "support" | "me" = "support") =>
    Array.from({ length: count }, (_, index) =>
      msg({
        id: `${prefix}${String(index).padStart(3, "0")}`,
        author,
        body: `Burst ${prefix} ${index}`,
        created_at: iso(-1_000 + index),
        delivery: author === "me" ? "seen" : "sent",
      }),
    );

  it("50+ messages inside the overlap window behind the cursor do not hold polling at the fastest rung", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const rows = burst(60, "b");
    server.home = home({ thread: threadSummary() });
    server.head = { items: rows, next_before: null, latest: "cursor-b059" };
    // Every `after` poll repeats the 60 rows from the 2 s just behind the
    // cursor (fresh JSON each time) and finds nothing newer: the cursor stays.
    const repeat = { items: rows, next_before: null, latest: "cursor-b059" };
    state.get.mockImplementation(async (path: string) => {
      const url = new URL(`https://x${path}`);
      if (url.pathname === "/support/chat") return server.home;
      if (url.pathname !== "/support/chat/messages") return {};
      return url.searchParams.get("after") ? structuredClone(repeat) : server.head;
    });
    mount();
    await advance(50);
    expect(screen.getByText("Burst b 59")).toBeTruthy();

    // Two quiet minutes: past the one-minute fast window.
    await advance(2 * MINUTE);
    const before = messageGets().length;
    await advance(MINUTE);

    // The 10 s rung reads 6 times a minute; the fastest (4 s) would read 15.
    expect(messageGets().length - before).toBeLessThanOrEqual(7);
    expect(screen.getAllByText("Burst b 59")).toHaveLength(1);
  });

  it("a full page of messages the screen did not have, with the cursor moving, still reads on at the fastest rung", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    server.home = home({ thread: threadSummary() });
    server.head = {
      items: [msg({ id: "s1", body: "Hello", created_at: iso(-MINUTE) })],
      next_before: null,
      latest: "L1",
    };
    mount();
    await advance(50);
    expect(screen.getByText("Hello")).toBeTruthy();
    // Quiet for two minutes: now on the 10 s rung.
    await advance(2 * MINUTE);

    // 50 of the member's own messages (sent from another device) arrive in
    // one poll: no reply among them, so only the full page speeds polling up.
    server.after = { items: burst(50, "o", "me"), next_before: null, latest: "cursor-o049" };
    const idle = messageGets().length;
    for (let step = 0; step < 11 && messageGets().length === idle; step += 1) await advance(1_000);
    expect(messageGets().length).toBe(idle + 1);
    expect(screen.getByText("Burst o 49")).toBeTruthy();

    server.after = null;
    const afterFullPage = messageGets().length;
    await advance(4_500);
    expect(messageGets().length).toBe(afterFullPage + 1);
  });
});
