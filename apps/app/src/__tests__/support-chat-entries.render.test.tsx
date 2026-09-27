import { SUPPORT_TOPICS } from "@gogocash/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * S13 — contextual entries into the support thread (in-app support chat plan
 * §10.1) and the thread's `?context=` / `?src=` landing (§8.2, §15).
 */

const state = vi.hoisted(() => ({
  params: {} as Record<string, string | undefined>,
  authed: true,
  variant: "v2" as "v2" | "legacy",
  supportChat: "live" as "live" | "hidden",
  chromeReads: 0,
  get: vi.fn(),
  post: vi.fn(),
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
vi.mock("@mobile/navigation/appChrome", () => {
  const chrome = () => ({ features: { chat: "live", support_chat: state.supportChat } });
  return {
    useSessionAppChrome: () => {
      state.chromeReads += 1;
      return chrome();
    },
    useSessionAppChromeStatus: () => ({ chrome: chrome(), settled: true }),
  };
});
vi.mock("@mobile/navigation/CustomerShellProvider", () => ({
  useCustomerShellVariant: () => state.variant,
}));
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (event: string, payload: unknown) => state.track(event, payload),
}));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: () => {} }));
vi.mock("@mobile/quest/useQuestRouteRefreshActive", () => ({
  useQuestRouteRefreshActive: () => true,
}));
vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  Redirect: ({ href }: { href: string }) => <span data-testid="redirect">{href}</span>,
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => false,
    dismissTo: state.push,
    navigate: state.push,
    push: state.push,
    replace: vi.fn(),
    setParams: state.setParams,
  }),
  usePathname: () => "/wallet/support",
  useLocalSearchParams: () => state.params,
  useFocusEffect: () => {},
}));

import { ApiError } from "@mobile/api/client";
import {
  clearHeldSupportContext,
  heldSupportContext,
  holdSupportContextForLogin,
} from "@mobile/chat/supportChatContextHandoff";
import {
  SupportChatEntryCardV2,
  SupportChatEntryScopeV2,
  SupportChatEntryV2,
} from "@mobile/components/v2/chat/SupportChatEntryV2";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { contrastAgainst, luminanceOf, parseHex } from "@mobile/spend/colourDarkening";
import { lightColors } from "@mobile/theme/colorPalettes";
import WalletSupportRoute from "../../app/wallet/support";

const CLAIM = "6512a1b2c3d4e5f6a7b8c9d0";
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

const server = {
  head: { items: [] as unknown[], next_before: null as string | null, latest: null as string | null },
  thread: null as unknown,
  send: null as null | ((body: Record<string, unknown>) => unknown),
};

function echo(body: Record<string, unknown>) {
  return {
    message: {
      id: `srv-${String(body.client_message_id).slice(-4)}`,
      author: "me",
      kind: body.kind,
      ...(body.context
        ? {
            context: {
              ...(body.context as object),
              snapshot: { shop_name: "Shopee", source_status: "under_review", occurred_at: iso(-HOUR) },
            },
          }
        : {}),
      created_at: new Date().toISOString(),
      delivery: "sent",
    },
    thread: { state: "self_serve", unread_count: 0, last_message_at: iso(0) },
  };
}

function wire() {
  state.get.mockImplementation(async (path: string) => {
    const url = new URL(`https://x${path}`);
    if (url.pathname === "/support/chat/messages") {
      return url.searchParams.get("after")
        ? { items: [], next_before: null, latest: url.searchParams.get("after") }
        : server.head;
    }
    if (url.pathname === "/support/chat") {
      return {
        thread: server.thread,
        topics: [...SUPPORT_TOPICS],
        support_hours: null,
        attachments_enabled: false,
      };
    }
    return {};
  });
  state.post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
    if (path === "/support/chat/messages") return server.send ? server.send(body) : echo(body);
    return undefined;
  });
}

const sends = () =>
  state.post.mock.calls
    .filter(([path]) => path === "/support/chat/messages")
    .map(([, body]) => body as Record<string, unknown>);

function mount(node: ReactNode = <WalletSupportRoute />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  resetSessionEntrances();
  clearHeldSupportContext();
  vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
  state.params = {};
  state.authed = true;
  state.variant = "v2";
  state.supportChat = "live";
  state.chromeReads = 0;
  for (const fn of [state.get, state.post, state.push, state.setParams, state.track]) fn.mockReset();
  server.head = { items: [], next_before: null, latest: null };
  server.thread = null;
  server.send = null;
  wire();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/wallet/support — LINE landing and context links", () => {
  it("signed out: only the mapped src rides through login; the context is held off the URL", () => {
    state.authed = false;
    state.params = {
      src: "line_rich_menu",
      context: `missing_order:${CLAIM}`,
      token: "secret",
    };
    mount();
    const redirect = screen.getByTestId("redirect").textContent ?? "";
    expect(redirect).toBe(`/login?callbackUrl=${encodeURIComponent("/wallet/support?src=line_rich_menu")}`);
    expect(redirect).not.toContain(CLAIM);
    expect(heldSupportContext()).toEqual({ type: "missing_order", ref_id: CLAIM });
  });

  it("after login the held context attaches once, and is then let go", async () => {
    state.authed = false;
    state.params = { src: "missing_order_detail", context: `missing_order:${CLAIM}` };
    const signedOut = mount();
    signedOut.unmount();

    // The login screen returns to the callback: the src only.
    state.authed = true;
    state.params = { src: "missing_order_detail" };
    mount();
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).toEqual({
      client_message_id: expect.any(String),
      kind: "context",
      context: { type: "missing_order", ref_id: CLAIM },
    });
    expect(state.track).toHaveBeenCalledWith("support_chat_opened", {
      entry_point: "missing_order_detail",
      has_context: true,
    });
    expect(JSON.stringify(state.track.mock.calls)).not.toContain(CLAIM);
    expect(heldSupportContext()).toBeNull();
  });

  it("a signed-out landing without a context drops one held earlier", () => {
    holdSupportContextForLogin({ type: "withdrawal", ref_id: CLAIM });
    state.authed = false;
    state.params = { src: "line_rich_menu" };
    mount();
    expect(heldSupportContext()).toBeNull();
  });

  it("signed in from the LINE rich menu: support_chat_opened carries line_rich_menu", async () => {
    state.params = { src: "line_rich_menu" };
    mount();
    await screen.findByTestId("support-topics");
    expect(state.track).toHaveBeenCalledWith("support_chat_opened", {
      entry_point: "line_rich_menu",
      has_context: false,
    });
  });

  it("an unknown src never reaches analytics as written", async () => {
    state.params = { src: "partner_campaign_42" };
    mount();
    await screen.findByTestId("support-topics");
    expect(state.track).toHaveBeenCalledWith("support_chat_opened", {
      entry_point: "deep_link",
      has_context: false,
    });
    expect(JSON.stringify(state.track.mock.calls)).not.toContain("partner_campaign_42");
  });

  it("a claim link attaches the claim once; the card pins after the ownership-checked POST", async () => {
    state.params = { src: "missing_order_detail", context: `missing_order:${CLAIM}` };
    mount();
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).toEqual({
      client_message_id: expect.any(String),
      kind: "context",
      context: { type: "missing_order", ref_id: CLAIM },
    });
    expect(state.setParams).toHaveBeenCalledWith({ context: undefined });
    const pinned = await screen.findByTestId("support-thread-pinned-context");
    expect(within(pinned).getByText("Shopee")).toBeTruthy();
    expect(within(pinned).getByText("Pending")).toBeTruthy();
    expect(state.track).toHaveBeenCalledWith("support_chat_opened", {
      entry_point: "missing_order_detail",
      has_context: true,
    });
    expect(JSON.stringify(state.track.mock.calls)).not.toContain(CLAIM);
  });

  it("a claim that is not the member's own is refused: no card pins, the attempt reads Not sent", async () => {
    server.send = () => {
      throw new ApiError("That item was not found.", 404, "CONTEXT_NOT_FOUND");
    };
    state.params = { src: "missing_order_detail", context: `missing_order:${CLAIM}` };
    mount();
    expect(await screen.findByRole("button", { name: "Not sent · Tap to retry" })).toBeTruthy();
    expect(screen.getByText("Not sent")).toBeTruthy();
    expect(screen.queryByText("Sending")).toBeNull();
    expect(screen.queryByTestId("support-thread-pinned-context")).toBeNull();
    expect(screen.queryByTestId("redirect")).toBeNull();
    expect(state.track).toHaveBeenCalledWith("support_message_failed", { error_code: "CONTEXT_NOT_FOUND" });
  });

  it("the same claim already open on the thread is not sent again", async () => {
    server.thread = { state: "self_serve", unread_count: 0, last_message_at: iso(-HOUR) };
    server.head = {
      items: [
        {
          id: "c1",
          author: "me",
          kind: "context",
          created_at: iso(-HOUR),
          delivery: "sent",
          context: { type: "missing_order", ref_id: CLAIM, snapshot: { shop_name: "Shopee", source_status: "pending" } },
        },
      ],
      next_before: null,
      latest: "L1",
    };
    state.params = { context: `missing_order:${CLAIM.toUpperCase()}` };
    mount();
    await screen.findByTestId("support-thread-pinned-context");
    await waitFor(() => expect(state.setParams).toHaveBeenCalledWith({ context: undefined }));
    expect(sends()).toHaveLength(0);
  });

  it("a malformed context is ignored", async () => {
    state.params = { context: "missing_order:not-an-id" };
    mount();
    await screen.findByTestId("support-topics");
    expect(sends()).toHaveLength(0);
    expect(state.setParams).not.toHaveBeenCalled();
  });
});

describe("contextual entry components", () => {
  const entry = (href = "/wallet/support?src=faqs_footer") => (
    <SupportChatEntryV2
      actionLabel="Chat with us"
      body="Ask GoGoCash Support here in the app."
      href={href}
      testID="entry"
      title="Still need help?"
    />
  );

  it("renders nothing in the legacy shell, with the flag off, or with the market slot hidden", () => {
    state.variant = "legacy";
    const legacy = mount(entry());
    expect(screen.queryByTestId("entry")).toBeNull();
    legacy.unmount();

    state.variant = "v2";
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "0");
    const flagOff = mount(entry());
    expect(screen.queryByTestId("entry")).toBeNull();
    flagOff.unmount();
    // Neither read the market's chrome: the cheap gates answered first.
    expect(state.chromeReads).toBe(0);

    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
    state.supportChat = "hidden";
    mount(entry());
    expect(screen.queryByTestId("entry")).toBeNull();
  });

  it("on: the helping-hand card opens the thread with its src", () => {
    mount(entry());
    const card = screen.getByTestId("entry");
    expect(within(card).getByRole("heading", { name: "Still need help?" })).toBeTruthy();
    expect(within(card).getByText("Ask GoGoCash Support here in the app.")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Chat with us" }));
    expect(state.push).toHaveBeenCalledWith("/wallet/support?src=faqs_footer");
  });

  it("a scope reads the market's chrome once for a whole list of inline entries", () => {
    mount(
      <SupportChatEntryScopeV2>
        {["a", "b", "c"].map((id) => (
          <SupportChatEntryV2
            accessibilityLabel="Chat with us about this claim"
            actionLabel="Chat with us"
            href={`/wallet/support?src=missing_order_detail&context=missing_order:${CLAIM}`}
            key={id}
            layout="inline"
            testID={`entry-${id}`}
            title="Need a hand?"
          />
        ))}
      </SupportChatEntryScopeV2>,
    );
    expect(screen.getAllByRole("button", { name: "Chat with us about this claim" })).toHaveLength(3);
    expect(state.chromeReads).toBe(1);
    fireEvent.click(within(screen.getByTestId("entry-b")).getByRole("button"));
    expect(state.push).toHaveBeenCalledWith(
      `/wallet/support?src=missing_order_detail&context=missing_order:${CLAIM}`,
    );
  });

  it("a scope off renders no entry and reads nothing", () => {
    state.variant = "legacy";
    mount(
      <SupportChatEntryScopeV2>
        <SupportChatEntryV2 actionLabel="Chat with us" href="/wallet/support" layout="inline" testID="entry" title="Need a hand?" />
      </SupportChatEntryScopeV2>,
    );
    expect(screen.queryByTestId("entry")).toBeNull();
    expect(state.chromeReads).toBe(0);
  });

  it("the card's supporting line clears 4.5:1 on the card (15pt regular text)", () => {
    mount(
      <SupportChatEntryCardV2
        actionLabel="Chat with us"
        body="Ask GoGoCash Support here in the app."
        onPress={() => {}}
        testID="card"
        title="Need a hand?"
      />,
    );
    const color = screen.getByText("Ask GoGoCash Support here in the app.").style.color;
    const rgb = (color.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    expect(rgb).toHaveLength(3);
    expect(contrastAgainst(rgb, luminanceOf(parseHex(lightColors.card)!))).toBeGreaterThanOrEqual(4.5);
  });

  it("the presentational card is a 44dp outline button with its own label", () => {
    const onPress = vi.fn();
    mount(
      <SupportChatEntryCardV2
        accessibilityLabel="Chat with us about this withdrawal"
        actionLabel="Chat with us"
        body="Ask GoGoCash Support about this withdrawal."
        onPress={onPress}
        testID="card"
        title="Need a hand?"
      />,
    );
    const button = screen.getByRole("button", { name: "Chat with us about this withdrawal" });
    expect(within(button).getByText("Chat with us")).toBeTruthy();
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
