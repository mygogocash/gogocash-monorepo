import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  params: {} as Record<string, string | undefined>,
  authed: true,
  variant: "v2" as "v2" | "legacy",
  chat: "live" as "live" | "hidden",
  settled: true,
  get: vi.fn(),
  post: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  track: vi.fn(),
  cardRenders: {} as Record<string, number>,
}));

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
    chrome: { features: { chat: state.chat } },
    settled: state.settled,
  }),
}));
vi.mock("@mobile/navigation/CustomerShellProvider", () => ({
  useCustomerShellVariant: () => state.variant,
}));
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (event: string, payload: unknown) => state.track(event, payload),
}));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: () => {} }));
// Counts renders per card id; otherwise the real card.
vi.mock("@mobile/screens/v2/activity/messages/UpdateCardV2", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/screens/v2/activity/messages/UpdateCardV2")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    UpdateCardV2: (props: Parameters<typeof actual.UpdateCardV2>[0]) => {
      state.cardRenders[props.item.id] = (state.cardRenders[props.item.id] ?? 0) + 1;
      return createElement(actual.UpdateCardV2, props);
    },
  };
});
vi.mock("expo-router", () => {
  // One router object for every call, as expo-router's useRouter returns.
  const router = {
    back: vi.fn(),
    canGoBack: () => false,
    dismissTo: (...args: unknown[]) => state.push(...args),
    navigate: (...args: unknown[]) => state.push(...args),
    push: (...args: unknown[]) => state.push(...args),
    replace: (...args: unknown[]) => state.replace(...args),
    setParams: vi.fn(),
  };
  return {
    Link: ({ children }: { children: ReactNode }) => children,
    Redirect: ({ href }: { href: string }) => <span data-testid="redirect">{href}</span>,
    useRouter: () => router,
    usePathname: () => "/wallet/updates",
    useLocalSearchParams: () => state.params,
    useFocusEffect: () => {},
  };
});

import { ApiError } from "@mobile/api/client";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { customerQueryDefaults } from "@mobile/query/queryDefaults";
import { UpdatesFeedScreenV2 } from "@mobile/screens/v2/activity/messages/UpdatesFeedScreenV2";
import WalletUpdatesRoute from "../../app/wallet/updates";

const A = "6512a1b2c3d4e5f6a7b8c9d0";
const B = "6512a1b2c3d4e5f6a7b8c9d1";
const C = "6512a1b2c3d4e5f6a7b8c9d2";
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

const item = (overrides: Record<string, unknown>) => ({
  id: A,
  category: "service",
  title: "Your account is verified",
  body: "Thanks for confirming your phone number.",
  cta: null,
  sent_at: iso(-HOUR),
  expires_at: null,
  state: "active",
  unread: false,
  ...overrides,
});

type Page = { items: unknown[]; next_cursor: string | null };

function serve(pages: Record<string, Page | Error>) {
  state.get.mockImplementation(async (path: string) => {
    if (!path.startsWith("/notifications/updates?")) return {};
    const cursor = new URL(`https://x${path}`).searchParams.get("cursor") ?? "first";
    const page = pages[cursor];
    if (!page) throw new ApiError("missing", 500);
    if (page instanceof Error) throw page;
    return page;
  });
}

function mount(node: ReactNode = <UpdatesFeedScreenV2 />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

/** The app's own query defaults (5-minute staleTime), so a warm cache behaves as on a device. */
function appQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { ...customerQueryDefaults, retry: false } },
  });
}

function mountWith(client: QueryClient, node: ReactNode = <UpdatesFeedScreenV2 />) {
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const READ_PATH = "/notifications/updates/read";

const readPosts = () =>
  state.post.mock.calls
    .filter(([path]) => path === READ_PATH)
    .map(([, body]) => (body as { through_sent_at: string }).through_sent_at);

/** The lowest opacity from `node` up to and including `stop`. */
function lowestOpacityWithin(node: Element, stop: Element): number {
  let lowest = 1;
  for (let el: Element | null = node; el; el = el.parentElement) {
    const opacity = Number.parseFloat(window.getComputedStyle(el).opacity);
    if (Number.isFinite(opacity)) lowest = Math.min(lowest, opacity);
    if (el === stop) break;
  }
  return lowest;
}

const feedCalls = () =>
  state.get.mock.calls.filter(([path]) => String(path).startsWith("/notifications/updates?"));

beforeEach(() => {
  resetSessionEntrances();
  vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
  state.params = {};
  state.authed = true;
  state.variant = "v2";
  state.chat = "live";
  state.settled = true;
  state.get.mockReset();
  state.post.mockReset();
  state.post.mockResolvedValue(undefined);
  state.push.mockReset();
  state.replace.mockReset();
  state.track.mockReset();
  state.cardRenders = {};
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Updates feed — cards", () => {
  it("renders server copy, the unread dot, the Offer chip, expiry and an allowlisted button", async () => {
    serve({
      first: {
        items: [
          item({
            id: A,
            category: "promotional",
            title: "Double cashback weekend",
            body: "Shop this weekend for double cashback.",
            cta: { label: "Shop now", path: "/shop/abc" },
            expires_at: iso(5 * HOUR + 10 * 60_000),
            unread: true,
          }),
          item({ id: B }),
        ],
        next_cursor: null,
      },
    });
    mount();
    const card = await screen.findByTestId(`update-card-${A}`);
    expect(within(card).getByText("Double cashback weekend")).toBeTruthy();
    expect(within(card).getByLabelText("Unread")).toBeTruthy();
    expect(within(card).getByText("Offer")).toBeTruthy();
    expect(within(card).getByText("Ends in 5h")).toBeTruthy();
    expect(screen.queryByTestId(`update-card-${B}-offer`)).toBeNull();
    expect(screen.queryByTestId(`update-card-${B}-unread`)).toBeNull();

    fireEvent.click(within(card).getByRole("button", { name: "Shop now" }));
    expect(state.push).toHaveBeenCalledWith("/shop/abc");
    expect(state.track).toHaveBeenCalledWith("update_cta_tapped", {
      campaign_id: A,
      category: "promotional",
      state: "active",
    });
  });

  it("an ended offer is dimmed, its chip reads Ended and the button becomes a notice", async () => {
    serve({
      first: {
        items: [
          item({ id: A, state: "expired", expires_at: iso(-2 * HOUR), cta: null }),
          item({
            id: B,
            expires_at: iso(-60_000),
            cta: { label: "Claim", path: "/quest" },
          }),
        ],
        next_cursor: null,
      },
    });
    mount();
    for (const id of [A, B]) {
      const card = await screen.findByTestId(`update-card-${id}`);
      expect(within(card).getByText("Ended")).toBeTruthy();
      expect(within(card).getByText("This offer has ended")).toBeTruthy();
      expect(within(card).queryByRole("button", { name: "Claim" })).toBeNull();
    }
  });

  it("an ended card keeps its text at full opacity, so the chip and notice stay at 4.5:1", async () => {
    serve({
      first: {
        items: [item({ id: A, state: "expired", expires_at: iso(-2 * HOUR), unread: true })],
        next_cursor: null,
      },
    });
    mount();
    const card = await screen.findByTestId(`update-card-${A}`);
    const notice = within(card).getByTestId(`update-card-${A}-ended`);
    const chip = within(card).getByTestId(`update-card-${A}-expiry`);
    const title = within(card).getByText("Your account is verified");
    for (const node of [notice, chip, title]) {
      expect(lowestOpacityWithin(node, card)).toBe(1);
    }
  });

  it("under an hour left reads 'Ends in under 1h', never a rounded-up hour", async () => {
    serve({
      first: {
        items: [item({ id: A, category: "promotional", expires_at: iso(5 * 60_000) })],
        next_cursor: null,
      },
    });
    mount();
    const card = await screen.findByTestId(`update-card-${A}`);
    expect(within(card).getByText("Ends in under 1h")).toBeTruthy();
    expect(within(card).queryByText("Ends in 1h")).toBeNull();
  });

  it("collapses a long body behind Read more", async () => {
    serve({ first: { items: [item({ id: A, body: "Long news. ".repeat(40) })], next_cursor: null } });
    mount();
    const toggle = await screen.findByTestId(`update-card-${A}-read-more`);
    expect(within(toggle).getByText("Read more")).toBeTruthy();
    fireEvent.click(toggle);
    expect(within(toggle).getByText("Show less")).toBeTruthy();
  });
});

describe("Updates feed — read marking and analytics", () => {
  it("marks read through the newest item once and reports the open with a band", async () => {
    const newest = iso(-HOUR);
    serve({
      first: {
        items: [
          item({ id: A, unread: true, sent_at: newest }),
          item({ id: B, unread: true, sent_at: iso(-2 * HOUR) }),
          item({ id: C, unread: false, sent_at: iso(-3 * HOUR) }),
        ],
        next_cursor: null,
      },
    });
    state.params = { src: "activity_messages" };
    mount();
    await screen.findByTestId(`update-card-${A}`);
    await waitFor(() =>
      expect(state.post).toHaveBeenCalledWith(
        "/notifications/updates/read",
        { through_sent_at: newest },
        undefined,
        expect.anything(),
      ),
    );
    expect(state.post).toHaveBeenCalledTimes(1);
    expect(state.track).toHaveBeenCalledWith("updates_feed_opened", {
      entry_point: "activity_messages",
      unread_band: "2-5",
    });
  });

  it("does not post a read when nothing is unread, and maps an unknown src to deep_link", async () => {
    serve({ first: { items: [item({ id: A })], next_cursor: null } });
    state.params = { src: "javascript:alert(1)" };
    mount();
    await screen.findByTestId(`update-card-${A}`);
    await waitFor(() =>
      expect(state.track).toHaveBeenCalledWith("updates_feed_opened", {
        entry_point: "deep_link",
        unread_band: "0",
      }),
    );
    expect(state.post).not.toHaveBeenCalled();
  });
});

describe("Updates feed — freshness: every open reads the server, and every newer unread is marked", () => {
  it("reopening within the app's stale window fetches again, shows the new update and marks it read", async () => {
    const client = appQueryClient();
    const older = iso(-2 * HOUR);
    const newer = iso(-HOUR / 2);
    serve({ first: { items: [item({ id: A, unread: true, sent_at: older })], next_cursor: null } });
    const first = mountWith(client);
    await waitFor(() => expect(readPosts()).toEqual([older]));
    first.unmount();

    // Campaign B is delivered after the first visit; A is now read on the server.
    serve({
      first: {
        items: [
          item({ id: B, unread: true, sent_at: newer }),
          item({ id: A, unread: false, sent_at: older }),
        ],
        next_cursor: null,
      },
    });
    const callsBefore = feedCalls().length;
    mountWith(client);
    expect(await screen.findByTestId(`update-card-${B}`)).toBeTruthy();
    expect(feedCalls().length).toBeGreaterThan(callsBefore);
    await waitFor(() => expect(readPosts()).toEqual([older, newer]));
    // A was marked read on the first visit: no stale unread tint survives.
    expect(screen.queryByTestId(`update-card-${A}-unread`)).toBeNull();
  });

  it("a push tap's ?focus=<id> on a warm cache waits for this open's fetch and finds the new card", async () => {
    const client = appQueryClient();
    serve({ first: { items: [item({ id: A })], next_cursor: null } });
    const first = mountWith(client);
    await screen.findByTestId(`update-card-${A}`);
    first.unmount();

    serve({
      first: {
        items: [item({ id: B, unread: true, sent_at: iso(-HOUR / 4) }), item({ id: A })],
        next_cursor: null,
      },
    });
    state.params = { focus: B };
    mountWith(client);
    expect(await screen.findByTestId(`update-card-${B}-focus`)).toBeTruthy();
  });

  it("a first load that fails, then recovers on Try again, still marks the feed read (opened once)", async () => {
    const newest = iso(-HOUR);
    serve({ first: new ApiError("boom", 500) });
    mount();
    expect(await screen.findByText("Can't load updates")).toBeTruthy();
    serve({ first: { items: [item({ id: A, unread: true, sent_at: newest })], next_cursor: null } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await screen.findByTestId(`update-card-${A}`);
    await waitFor(() => expect(readPosts()).toEqual([newest]));
    expect(
      state.track.mock.calls.filter(([event]) => event === "updates_feed_opened"),
    ).toHaveLength(1);
  });

  it("a refetch while the feed is open (push received, pull to refresh) marks the newer item read", async () => {
    const client = appQueryClient();
    const older = iso(-2 * HOUR);
    const newer = iso(-HOUR / 2);
    serve({ first: { items: [item({ id: A, unread: true, sent_at: older })], next_cursor: null } });
    mountWith(client);
    await waitFor(() => expect(readPosts()).toEqual([older]));

    serve({
      first: {
        items: [
          item({ id: B, unread: true, sent_at: newer }),
          item({ id: A, unread: false, sent_at: older }),
        ],
        next_cursor: null,
      },
    });
    // What the push bridge does on receipt: invalidate this member's updates.
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["campaign-updates"] });
    });
    expect(await screen.findByTestId(`update-card-${B}`)).toBeTruthy();
    await waitFor(() => expect(readPosts()).toEqual([older, newer]));
  });

  it("a failed read post is not retried in a loop; the next newer item tries again", async () => {
    const client = appQueryClient();
    const older = iso(-2 * HOUR);
    serve({ first: { items: [item({ id: A, unread: true, sent_at: older })], next_cursor: null } });
    state.post.mockRejectedValueOnce(new ApiError("down", 503));
    mountWith(client);
    await waitFor(() => expect(readPosts()).toEqual([older]));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(readPosts()).toEqual([older]);

    const newer = iso(-HOUR / 2);
    serve({
      first: {
        items: [
          item({ id: B, unread: true, sent_at: newer }),
          item({ id: A, unread: true, sent_at: older }),
        ],
        next_cursor: null,
      },
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["campaign-updates"] });
    });
    await waitFor(() => expect(readPosts()).toEqual([older, newer]));
  });
});

describe("Updates feed — states", () => {
  it("loading: labelled shimmer cards", async () => {
    state.get.mockImplementation(() => new Promise(() => {}));
    mount();
    expect(await screen.findByRole("progressbar", { name: "Loading updates" })).toBeTruthy();
  });

  it("empty: the illustrated promise, no fake items", async () => {
    serve({ first: { items: [], next_cursor: null } });
    mount();
    expect(await screen.findByText("Updates from GoGoCash will appear here")).toBeTruthy();
    expect(screen.getByText("New shops, cashback boosts and important account news.")).toBeTruthy();
  });

  it("error: full-view retry that recovers", async () => {
    serve({ first: new ApiError("boom", 500) });
    mount();
    expect(await screen.findByText("Can't load updates")).toBeTruthy();
    serve({ first: { items: [item({ id: A })], next_cursor: null } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(await screen.findByTestId(`update-card-${A}`)).toBeTruthy();
  });

  it("offline: says so", async () => {
    serve({ first: new ApiError("net", 0, "NETWORK_ERROR") });
    mount();
    expect(await screen.findByText("You're offline")).toBeTruthy();
    expect(screen.getByText("Check your connection and try again.")).toBeTruthy();
  });

  it("API switched off (404): leaves for /wallet", async () => {
    serve({ first: new ApiError("off", 404, "UPDATES_DISABLED") });
    mount();
    expect((await screen.findByTestId("redirect")).textContent).toBe("/wallet");
  });

  it("Back with no history returns to the Messages segment", async () => {
    serve({ first: { items: [], next_cursor: null } });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(state.replace).toHaveBeenCalledWith("/wallet?tab=messages");
  });
});

describe("Updates feed — ?focus=<id>", () => {
  it("rings the focused card", async () => {
    serve({ first: { items: [item({ id: A }), item({ id: B })], next_cursor: null } });
    state.params = { focus: B };
    mount();
    expect(await screen.findByTestId(`update-card-${B}-focus`)).toBeTruthy();
    expect(screen.queryByTestId(`update-card-${A}-focus`)).toBeNull();
  });

  it("ringing the focused card does not redraw the other cards", async () => {
    serve({ first: { items: [item({ id: A }), item({ id: B })], next_cursor: null } });
    state.params = { focus: B };
    mount();
    expect(await screen.findByTestId(`update-card-${B}-focus`)).toBeTruthy();

    // B redraws for its ring; A's props are unchanged, so it renders once.
    expect(state.cardRenders[B]).toBeGreaterThanOrEqual(2);
    expect(state.cardRenders[A]).toBe(1);
  });

  it("pages (a little) to find an older focused card", async () => {
    serve({
      first: { items: [item({ id: A })], next_cursor: "page2" },
      page2: { items: [item({ id: B })], next_cursor: null },
    });
    state.params = { focus: B };
    mount();
    expect(await screen.findByTestId(`update-card-${B}-focus`)).toBeTruthy();
    expect(feedCalls().some(([path]) => String(path).includes("cursor=page2"))).toBe(true);
  });

  it("ignores a focus id that is not a campaign id", async () => {
    serve({ first: { items: [item({ id: A })], next_cursor: null } });
    state.params = { focus: "../../admin" };
    mount();
    await screen.findByTestId(`update-card-${A}`);
    expect(screen.queryByTestId(`update-card-${A}-focus`)).toBeNull();
  });
});

describe("/wallet/updates route gate", () => {
  it("flag off: redirects to /wallet without fetching", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "");
    mount(<WalletUpdatesRoute />);
    expect(screen.getByTestId("redirect").textContent).toBe("/wallet");
    expect(feedCalls()).toHaveLength(0);
  });

  it("market slot off: redirects to /wallet", async () => {
    state.chat = "hidden";
    mount(<WalletUpdatesRoute />);
    expect(screen.getByTestId("redirect").textContent).toBe("/wallet");
  });

  it("chrome still loading: waits rather than bouncing a live market's deep link", async () => {
    state.chat = "hidden";
    state.settled = false;
    mount(<WalletUpdatesRoute />);
    expect(screen.getByTestId("wallet-updates-loading")).toBeTruthy();
    expect(screen.queryByTestId("redirect")).toBeNull();
  });

  it("legacy shell: the legacy wallet stays untouched", async () => {
    state.variant = "legacy";
    mount(<WalletUpdatesRoute />);
    expect(screen.getByTestId("redirect").textContent).toBe("/wallet");
  });

  it("signed out: sends the member to login and back to the feed", async () => {
    state.authed = false;
    mount(<WalletUpdatesRoute />);
    expect(screen.getByTestId("redirect").textContent).toBe(
      "/login?callbackUrl=%2Fwallet%2Fupdates",
    );
  });

  it("everything on: renders the feed", async () => {
    serve({ first: { items: [item({ id: A })], next_cursor: null } });
    mount(<WalletUpdatesRoute />);
    expect(await screen.findByTestId("updates-feed-v2")).toBeTruthy();
  });
});
