// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cryptoRandomBase36 } from "@/lib/securityPrimitives";

import type {
  CustomerInboxMessage,
  CustomerInboxThread,
  CustomerInboxThreadDetail,
} from "@/lib/api";

import CustomerInboxPanel from "./CustomerInboxPanel";
import {
  CUSTOMER_INBOX_LIST_POLL_MS,
  CUSTOMER_INBOX_THREAD_POLL_MS,
  describeInboxError,
  describeSendResult,
  formatContextAmount,
  newClientRequestId,
} from "./customerInboxModel";

const api = vi.hoisted(() => ({
  listCustomerInboxThreads: vi.fn(),
  getCustomerInboxThread: vi.fn(),
  sendCustomerInboxReply: vi.fn(),
  closeCustomerInboxThread: vi.fn(),
  markCustomerInboxThreadRead: vi.fn(),
  linkCustomerInboxThread: vi.fn(),
}));
const perms = vi.hoisted(() => ({ granted: new Set<string>() }));

vi.mock("@/lib/api", () => ({ default: api, apiClient: api }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => perms.granted.has(permission),
    canAny: () => true,
    ready: true,
    rolesLoaded: true,
  }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

const MEMBER_ID = "66f6a1b2c3d4e5f6a7b8c9d1";
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function thread(overrides: Partial<CustomerInboxThread>): CustomerInboxThread {
  return {
    id: "t-line",
    channel: "line_oa",
    channelUserId: "Uline123",
    gogocashUserId: null,
    linked: false,
    linkedHow: null,
    status: "open",
    lastInboundAt: "2026-09-27T03:00:00.000Z",
    messagingWindowEndsAt: null,
    lastMessageAt: "2026-09-27T03:00:00.000Z",
    staffLastReadAt: null,
    ...overrides,
  };
}

const IN_APP = thread({
  id: "t-app",
  channel: "in_app",
  channelUserId: MEMBER_ID,
  gogocashUserId: MEMBER_ID,
  linked: true,
  linkedHow: "app_session",
});
const LINE = thread({ id: "t-line" });
const MESSENGER = thread({
  id: "t-fb",
  channel: "messenger",
  channelUserId: "psid-1",
  status: "waiting_customer",
  // Far in the past: the 24h reply window is closed.
  lastInboundAt: "2026-01-01T00:00:00.000Z",
});

function message(
  overrides: Partial<CustomerInboxMessage>,
): CustomerInboxMessage {
  return {
    id: `m-${cryptoRandomBase36(10)}`,
    direction: "inbound",
    body: "hello",
    createdAt: "2026-09-27T03:00:00.000Z",
    sentByAdminId: null,
    kind: "text",
    ...overrides,
  };
}

function detail(
  forThread: CustomerInboxThread,
  messages: CustomerInboxMessage[],
  nextBefore: string | null = null,
): CustomerInboxThreadDetail {
  return {
    thread: forThread,
    messages,
    snapshot: {
      linked: forThread.linked,
      country: forThread.linked ? "TH" : null,
      lastConversion: null,
      openMissingOrders: 0,
    },
    next_before: nextBefore,
  };
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <CustomerInboxPanel />
    </QueryClientProvider>,
  );
}

async function openThread(label: RegExp) {
  const list = await screen.findByRole("list", { name: "Threads" });
  const buttons = within(list).getAllByRole("button");
  const target = buttons.find((button) => label.test(button.textContent ?? ""));
  if (!target) throw new Error(`No thread matches ${label}`);
  await userEvent.click(target);
}

beforeEach(() => {
  perms.granted = new Set(["inbox:view", "inbox:manage"]);
  for (const fn of Object.values(api)) fn.mockReset();
  api.listCustomerInboxThreads.mockResolvedValue({
    items: [IN_APP, LINE, MESSENGER],
    next_cursor: null,
  });
  api.getCustomerInboxThread.mockImplementation(async (id: string) => {
    if (id === IN_APP.id) return detail(IN_APP, [message({ body: "hi" })]);
    if (id === MESSENGER.id) return detail(MESSENGER, [message({})]);
    return detail(LINE, [message({ body: "line hello" })]);
  });
  api.sendCustomerInboxReply.mockResolvedValue({
    ok: true,
    messageId: "out-1",
    deliveryState: "sent",
    duplicate: false,
  });
  api.closeCustomerInboxThread.mockResolvedValue(undefined);
  api.markCustomerInboxThreadRead.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CustomerInboxPanel — list", () => {
  it("labels all three channels and shows in-app members as App member", async () => {
    renderPanel();
    const list = await screen.findByRole("list", { name: "Threads" });

    expect(within(list).getByText(/^In-app/)).toBeInTheDocument();
    expect(within(list).getByText(/^LINE OA/)).toBeInTheDocument();
    expect(within(list).getByText(/^Messenger/)).toBeInTheDocument();
    expect(within(list).getByText(/App member/)).toBeInTheDocument();
    // The in-app member's id is never shown as their name.
    expect(within(list).queryByText(new RegExp(MEMBER_ID))).toBeNull();
    expect(api.listCustomerInboxThreads).toHaveBeenCalledWith({
      cursor: undefined,
      limit: 30,
    });
  });

  it("maps each filter chip to the paged API query", async () => {
    renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    const filters = screen.getByRole("group", { name: "Filter threads" });

    const expectations: Array<[string, Record<string, unknown>]> = [
      ["Unanswered", { unanswered: true }],
      ["In-app", { channel: "in_app" }],
      ["LINE", { channel: "line_oa" }],
      ["Messenger", { channel: "messenger" }],
      ["Self-serve", { status: "self_serve" }],
    ];
    for (const [label, query] of expectations) {
      const chip = within(filters).getByRole("button", { name: label });
      await userEvent.click(chip);
      expect(chip).toHaveAttribute("aria-pressed", "true");
      await waitFor(() =>
        expect(api.listCustomerInboxThreads).toHaveBeenLastCalledWith({
          ...query,
          cursor: undefined,
          limit: 30,
        }),
      );
    }
  });

  it("says when a filter matches nothing", async () => {
    renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    api.listCustomerInboxThreads.mockResolvedValue({
      items: [],
      next_cursor: null,
    });
    await userEvent.click(screen.getByRole("button", { name: "Self-serve" }));
    expect(
      await screen.findByText("No threads match this filter."),
    ).toBeInTheDocument();
  });

  it("loads more threads with the next cursor", async () => {
    api.listCustomerInboxThreads
      .mockResolvedValueOnce({ items: [LINE], next_cursor: "c2" })
      .mockResolvedValueOnce({ items: [MESSENGER], next_cursor: null });
    renderPanel();
    await userEvent.click(
      await screen.findByRole("button", { name: "Load more threads" }),
    );
    await waitFor(() =>
      expect(api.listCustomerInboxThreads).toHaveBeenLastCalledWith({
        cursor: "c2",
        limit: 30,
      }),
    );
    const list = screen.getByRole("list", { name: "Threads" });
    expect(await within(list).findByText(/^Messenger/)).toBeInTheDocument();
  });

  it("shows a first-load error with the mapped code copy and a retry", async () => {
    api.listCustomerInboxThreads.mockRejectedValueOnce(
      Object.assign(new Error("raw server text"), {
        status: 400,
        code: "INVALID_CURSOR",
      }),
    );
    renderPanel();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load threads");
    expect(alert).toHaveTextContent("The page position is no longer valid");
    expect(alert).not.toHaveTextContent("raw server text");

    await userEvent.click(
      within(alert).getByRole("button", { name: "Try again" }),
    );
    expect(
      await screen.findByRole("list", { name: "Threads" }),
    ).toBeInTheDocument();
  });

  it("polls the list every 15s and the open thread every 5s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    const listCalls = api.listCustomerInboxThreads.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CUSTOMER_INBOX_LIST_POLL_MS);
    });
    expect(api.listCustomerInboxThreads.mock.calls.length).toBeGreaterThan(
      listCalls,
    );

    await openThread(/^LINE OA/);
    await screen.findByText("line hello");
    const threadCalls = api.getCustomerInboxThread.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CUSTOMER_INBOX_THREAD_POLL_MS);
    });
    expect(api.getCustomerInboxThread.mock.calls.length).toBeGreaterThan(
      threadCalls,
    );
    expect(CUSTOMER_INBOX_LIST_POLL_MS).toBe(15_000);
    expect(CUSTOMER_INBOX_THREAD_POLL_MS).toBe(5_000);
  });
});

describe("CustomerInboxPanel — thread", () => {
  it("renders member text as inert text: no script, no image, no auto-link", async () => {
    const hostile =
      '<script>window.__inboxPwned = true</script><img src=x onerror="window.__inboxPwned=true"> visit https://evil.example/login';
    api.getCustomerInboxThread.mockResolvedValue(
      detail(IN_APP, [message({ body: hostile })]),
    );
    const { container } = renderPanel();
    await openThread(/^In-app/);

    const messages = await screen.findByRole("list", { name: "Messages" });
    expect(within(messages).getByText(hostile)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('a[href*="evil.example"]')).toBeNull();
    expect(
      (window as unknown as { __inboxPwned?: boolean }).__inboxPwned,
    ).toBeUndefined();
  });

  it("hides the link control for in-app threads and links the user page instead", async () => {
    renderPanel();
    await openThread(/^In-app/);
    await screen.findByText("hi");

    expect(screen.queryByLabelText("GoGoCash user id to link")).toBeNull();
    const userLinks = screen.getAllByRole("link", { name: "Open user page" });
    expect(userLinks[0]).toHaveAttribute("href", `/users?search=${MEMBER_ID}`);
    expect(screen.getByText(/Signed-in app member/)).toBeInTheDocument();

    await openThread(/^LINE OA/);
    expect(
      await screen.findByLabelText("GoGoCash user id to link"),
    ).toBeInTheDocument();
  });

  it("links a LINE thread to the GoGoCash user id the operator types", async () => {
    api.linkCustomerInboxThread.mockResolvedValue(
      detail(
        {
          ...LINE,
          linked: true,
          linkedHow: "admin",
          gogocashUserId: MEMBER_ID,
        },
        [message({ body: "line hello" })],
      ),
    );
    renderPanel();
    await openThread(/^LINE OA/);
    await userEvent.type(
      await screen.findByLabelText("GoGoCash user id to link"),
      ` ${MEMBER_ID} `,
    );
    await userEvent.click(screen.getByRole("button", { name: "Link" }));

    expect(
      await screen.findByText("Thread linked to the member."),
    ).toBeInTheDocument();
    expect(api.linkCustomerInboxThread).toHaveBeenCalledWith(
      LINE.id,
      MEMBER_ID,
    );
  });

  it("reuses the client_request_id on retry and rotates it for new text", async () => {
    api.sendCustomerInboxReply
      .mockRejectedValueOnce(
        Object.assign(new Error("Couldn't reach the server."), { status: 0 }),
      )
      .mockResolvedValueOnce({
        ok: true,
        messageId: "out-1",
        deliveryState: "sent",
        duplicate: false,
      })
      .mockResolvedValue({
        ok: true,
        messageId: "out-2",
        deliveryState: "sent",
        duplicate: false,
      });
    renderPanel();
    await openThread(/^LINE OA/);
    const composer = await screen.findByLabelText("Reply");
    const sendButton = screen.getByRole("button", { name: "Send" });

    await userEvent.type(composer, "First reply");
    await userEvent.click(sendButton);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Reply not sent");
    expect(alert).toHaveTextContent("reuses the same request key");

    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Reply sent.");

    const [first, second] = api.sendCustomerInboxReply.mock.calls;
    expect(first[0]).toBe(LINE.id);
    expect(first[1]).toBe("First reply");
    expect(first[2]).toMatch(UUID_V4);
    expect(second[2]).toBe(first[2]);
    expect(composer).toHaveValue("");

    await userEvent.type(composer, "Second reply");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(api.sendCustomerInboxReply).toHaveBeenCalledTimes(3),
    );
    const third = api.sendCustomerInboxReply.mock.calls[2];
    expect(third[2]).toMatch(UUID_V4);
    expect(third[2]).not.toBe(first[2]);
  });

  it("uses a new key when the text is edited after a failed attempt", async () => {
    api.sendCustomerInboxReply.mockRejectedValueOnce(
      Object.assign(new Error("boom"), { status: 502 }),
    );
    renderPanel();
    await openThread(/^LINE OA/);
    const composer = await screen.findByLabelText("Reply");

    await userEvent.type(composer, "Draft");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("alert");
    await userEvent.type(composer, " edited");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(api.sendCustomerInboxReply).toHaveBeenCalledTimes(2),
    );

    const [first, second] = api.sendCustomerInboxReply.mock.calls;
    expect(second[1]).toBe("Draft edited");
    expect(second[2]).not.toBe(first[2]);
  });

  it("shows a clear state for IN_APP_DISABLED instead of the server message", async () => {
    api.sendCustomerInboxReply.mockRejectedValueOnce(
      Object.assign(
        new Error("Replies to in-app threads are not enabled yet."),
        {
          status: 409,
          code: "IN_APP_DISABLED",
        },
      ),
    );
    renderPanel();
    await openThread(/^In-app/);
    await userEvent.type(await screen.findByLabelText("Reply"), "Hello");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Reply not sent");
    expect(alert).toHaveTextContent("SUPPORT_CHAT_ENABLED");
    expect(alert).toHaveTextContent("Nothing was sent");
  });

  it("reports a duplicate send honestly", async () => {
    api.sendCustomerInboxReply.mockResolvedValueOnce({
      ok: true,
      messageId: "out-1",
      deliveryState: "pending",
      duplicate: true,
    });
    renderPanel();
    await openThread(/^LINE OA/);
    await userEvent.type(await screen.findByLabelText("Reply"), "Again");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText(
        "This reply is already being delivered. Nothing new was sent.",
      ),
    ).toBeInTheDocument();
  });

  it("closes and marks read with explicit confirmations", async () => {
    renderPanel();
    await openThread(/^In-app/);
    await screen.findByText("hi");

    await userEvent.click(screen.getByRole("button", { name: "Mark read" }));
    expect(await screen.findByText("Marked as read.")).toBeInTheDocument();
    expect(api.markCustomerInboxThreadRead).toHaveBeenCalledWith(IN_APP.id);

    await userEvent.click(screen.getByRole("button", { name: "Close thread" }));
    expect(
      await screen.findByText(
        "Thread closed. A new customer message re-opens it.",
      ),
    ).toBeInTheDocument();
    expect(api.closeCustomerInboxThread).toHaveBeenCalledWith(IN_APP.id);
  });

  it("disables Close on a closed thread", async () => {
    const closed = { ...IN_APP, status: "closed" as const };
    api.listCustomerInboxThreads.mockResolvedValue({
      items: [closed],
      next_cursor: null,
    });
    api.getCustomerInboxThread.mockResolvedValue(detail(closed, [message({})]));
    renderPanel();
    await openThread(/^In-app/);
    expect(
      await screen.findByRole("button", { name: "Closed" }),
    ).toBeDisabled();
  });

  it("is read-only without inbox:manage", async () => {
    perms.granted = new Set(["inbox:view"]);
    renderPanel();
    await openThread(/^LINE OA/);
    expect(
      await screen.findByText(
        "Read-only. You can view this thread but not reply.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Reply")).toBeNull();
    expect(screen.queryByRole("button", { name: "Close thread" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark read" })).toBeNull();
    expect(screen.queryByLabelText("GoGoCash user id to link")).toBeNull();
  });

  it("renders system, auto-reply, topic and context kinds", async () => {
    api.getCustomerInboxThread.mockResolvedValue(
      detail(IN_APP, [
        message({ kind: "topic", topic: "missing_cashback", body: "x" }),
        message({
          kind: "context",
          body: "[record]",
          context: {
            type: "missing_order",
            refId: "66f6a1b2c3d4e5f6a7b8cb01",
            snapshot: {
              shop_name: "Mock Shop",
              source_status: "pending",
              amount_minor: 14900,
              currency: "THB",
              occurred_at: "2026-09-20T00:00:00.000Z",
            },
          },
        }),
        message({
          kind: "auto_reply",
          direction: "outbound",
          body: "Thanks — your message is with our team.",
        }),
        message({
          kind: "system",
          direction: "outbound",
          body: "Thread closed",
        }),
      ]),
    );
    renderPanel();
    await openThread(/^In-app/);
    const messages = await screen.findByRole("list", { name: "Messages" });

    expect(
      within(messages).getByText("Topic picked: Missing cashback"),
    ).toBeInTheDocument();
    expect(
      within(messages).getByText("Missing-order claim"),
    ).toBeInTheDocument();
    expect(within(messages).getByText("Mock Shop")).toBeInTheDocument();
    expect(within(messages).getByText("pending")).toBeInTheDocument();
    expect(within(messages).getByText("149.00 THB")).toBeInTheDocument();
    expect(within(messages).getByText("Auto-reply")).toBeInTheDocument();
    expect(within(messages).getByText("System")).toBeInTheDocument();
    expect(
      within(messages).getByRole("link", { name: "Open user page" }),
    ).toHaveAttribute("href", `/users?search=${MEMBER_ID}`);
  });

  it("shows outbound delivery state", async () => {
    api.getCustomerInboxThread.mockResolvedValue(
      detail(LINE, [
        message({
          direction: "outbound",
          sentByAdminId: "admin-1",
          body: "pending reply",
          deliveryKind: "line_push",
          deliveryState: "pending",
        }),
        message({
          direction: "outbound",
          sentByAdminId: "admin-1",
          body: "failed reply",
          deliveryKind: "line_push",
          deliveryState: "failed",
        }),
      ]),
    );
    renderPanel();
    await openThread(/^LINE OA/);
    const messages = await screen.findByRole("list", { name: "Messages" });
    expect(within(messages).getByText(/Sending…/)).toBeInTheDocument();
    expect(within(messages).getByText(/Not delivered/)).toBeInTheDocument();
    expect(within(messages).getAllByText(/LINE push/)).toHaveLength(2);
  });

  it("keeps the Messenger 24h banner Messenger-only and blocks sends after it closes", async () => {
    renderPanel();
    await openThread(/^Messenger/);
    expect(
      await screen.findByText(/24-hour reply window has closed/),
    ).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Reply"), "Too late");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();

    await openThread(/^LINE OA/);
    await screen.findByText("line hello");
    expect(screen.queryByText(/reply window/)).toBeNull();
  });

  it("loads earlier messages with the before cursor, oldest on top", async () => {
    api.getCustomerInboxThread.mockImplementation(
      async (_id: string, page: { before?: string } = {}) =>
        page.before === "older"
          ? detail(LINE, [message({ id: "old", body: "older message" })])
          : detail(
              LINE,
              [message({ id: "new", body: "newest message" })],
              "older",
            ),
    );
    renderPanel();
    await openThread(/^LINE OA/);
    await userEvent.click(
      await screen.findByRole("button", { name: "Load earlier messages" }),
    );
    const messages = screen.getByRole("list", { name: "Messages" });
    await within(messages).findByText("older message");
    const texts = within(messages)
      .getAllByRole("listitem")
      .map((item) => item.textContent ?? "");
    expect(texts[0]).toContain("older message");
    expect(texts[1]).toContain("newest message");
    expect(api.getCustomerInboxThread).toHaveBeenCalledWith(LINE.id, {
      before: "older",
      limit: 30,
    });
  });
});

describe("customerInboxModel", () => {
  it("maps every admin error code to its own copy", () => {
    const cases: Array<[string, RegExp]> = [
      ["IN_APP_DISABLED", /SUPPORT_CHAT_ENABLED/],
      ["IDEMPOTENCY_KEY_REUSED", /different text/],
      ["THREAD_LINK_FORBIDDEN", /can't be linked by hand/],
      ["THREAD_ALREADY_LINKED", /already linked/],
      ["INVALID_CURSOR", /page position/],
      ["INVALID_LIMIT", /page size/],
      ["SUPPORT_STORAGE_NOT_READY", /still being prepared/],
      ["RATE_LIMITED", /Too many requests/],
    ];
    for (const [code, copy] of cases) {
      const state = describeInboxError(
        Object.assign(new Error("server text"), { status: 409, code }),
        "send",
      );
      expect(state.detail).toMatch(copy);
      expect(state.detail).not.toContain("server text");
    }
  });

  it("falls back to status copy, then the API message", () => {
    expect(
      describeInboxError(
        Object.assign(new Error("x"), { status: 404 }),
        "thread",
      ).detail,
    ).toMatch(/no longer exists/);
    // Close/read may 404 on an API without the S10 routes: never claim the
    // thread itself is gone.
    const closeMissing = describeInboxError(
      Object.assign(new Error("Cannot POST"), { status: 404 }),
      "close",
    ).detail;
    expect(closeMissing).toMatch(/doesn't offer this action yet/);
    expect(closeMissing).not.toContain("Cannot POST");
    expect(
      describeInboxError(Object.assign(new Error("x"), { status: 0 }), "close")
        .detail,
    ).toMatch(/Couldn't reach the server/);
    expect(
      describeInboxError(
        Object.assign(new Error("Messenger 24-hour window has closed."), {
          status: 403,
        }),
        "send",
      ).detail,
    ).toBe("Messenger 24-hour window has closed.");
  });

  it("formats context money from minor units with the currency exponent", () => {
    const base = { shop_name: null, source_status: null, occurred_at: null };
    expect(
      formatContextAmount({ ...base, amount_minor: 14900, currency: "THB" }),
    ).toBe("149.00 THB");
    expect(
      formatContextAmount({ ...base, amount_minor: 50000, currency: "vnd" }),
    ).toBe("50,000 VND");
    expect(
      formatContextAmount({ ...base, amount_minor: 100, currency: null }),
    ).toBeNull();
    expect(
      formatContextAmount({ ...base, amount_minor: 1.5, currency: "THB" }),
    ).toBeNull();
  });

  it("generates RFC 4122 v4 request ids", () => {
    const a = newClientRequestId();
    const b = newClientRequestId();
    expect(a).toMatch(UUID_V4);
    expect(b).toMatch(UUID_V4);
    expect(a).not.toBe(b);
  });

  it("describes send results", () => {
    expect(describeSendResult({ ok: true, duplicate: false }).text).toBe(
      "Reply sent.",
    );
    expect(
      describeSendResult({ ok: true, duplicate: true, deliveryState: "sent" })
        .text,
    ).toBe("This reply was already sent. Nothing new was sent.");
  });
});
