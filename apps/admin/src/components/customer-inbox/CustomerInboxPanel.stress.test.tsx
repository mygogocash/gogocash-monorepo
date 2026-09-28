// @vitest-environment happy-dom
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CustomerInboxListQuery,
  CustomerInboxThread,
  CustomerInboxThreadDetail,
  CustomerInboxThreadPage,
} from "@/lib/api";

import { formatDateTime } from "@/lib/dateFormat";

import CustomerInboxPanel from "./CustomerInboxPanel";
import {
  CUSTOMER_INBOX_LIST_POLL_MS,
  CUSTOMER_INBOX_PAGE_SIZE,
  mergeInboxHead,
} from "./customerInboxModel";

/*
 * Stress for the Customer Inbox: 500 threads over many pages, filters switched
 * faster than the API answers, hostile member text, and replies sent twice or
 * by two staff at once. Behaviour tests live in CustomerInboxPanel.test.tsx.
 */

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
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

const BASE = Date.parse("2026-09-27T03:00:00.000Z");
const CHANNELS = ["in_app", "line_oa", "messenger"] as const;

function makeThread(index: number): CustomerInboxThread {
  const channel = CHANNELS[index % 3]!;
  const at = new Date(BASE - index * 60_000).toISOString();
  return {
    id: `t-${String(index).padStart(4, "0")}`,
    channel,
    channelUserId:
      channel === "in_app"
        ? `66f6a1b2c3d4e5f6a7b8${String(index).padStart(4, "0")}`
        : `U${index}`,
    gogocashUserId: null,
    linked: channel === "in_app",
    linkedHow: channel === "in_app" ? "app_session" : null,
    status: index % 5 === 0 ? "self_serve" : "open",
    lastInboundAt: at,
    messagingWindowEndsAt: null,
    lastMessageAt: at,
    staffLastReadAt: null,
  };
}

const ALL = Array.from({ length: 500 }, (_, index) => makeThread(index));

/** A keyset-paged server over `ALL`, newest first, honouring the panel's filters. */
function pagedList(query: CustomerInboxListQuery): CustomerInboxThreadPage {
  const matching = ALL.filter(
    (thread) =>
      (!query.channel || thread.channel === query.channel) &&
      (!query.status || thread.status === query.status) &&
      (!query.unanswered || thread.status === "open"),
  );
  const start = query.cursor ? Number(query.cursor) : 0;
  const limit = query.limit ?? CUSTOMER_INBOX_PAGE_SIZE;
  const items = matching.slice(start, start + limit);
  const next = start + limit < matching.length ? String(start + limit) : null;
  return { items, next_cursor: next };
}

function detail(
  thread: CustomerInboxThread,
  body = "hello",
): CustomerInboxThreadDetail {
  return {
    thread,
    messages: [
      {
        id: `m-${thread.id}`,
        direction: "inbound",
        body,
        createdAt: thread.lastInboundAt,
        sentByAdminId: null,
        kind: "text",
      },
    ],
    snapshot: {
      linked: thread.linked,
      country: null,
      lastConversion: null,
      openMissingOrders: 0,
    },
    next_before: null,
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

function threadButtons(): HTMLElement[] {
  return within(screen.getByRole("list", { name: "Threads" })).getAllByRole(
    "button",
  );
}

beforeEach(() => {
  perms.granted = new Set(["inbox:view", "inbox:manage"]);
  for (const fn of Object.values(api)) fn.mockReset();
  api.listCustomerInboxThreads.mockImplementation(
    async (query: CustomerInboxListQuery) => pagedList(query),
  );
  api.getCustomerInboxThread.mockImplementation(async (id: string) =>
    detail(ALL.find((thread) => thread.id === id) ?? ALL[0]!),
  );
  api.sendCustomerInboxReply.mockResolvedValue({
    ok: true,
    messageId: "out-1",
    deliveryState: "sent",
    duplicate: false,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// Rendering 500 threads in happy-dom is heavy by design; under a loaded
// machine (parallel suites) it can exceed vitest's 30s default. Give this
// suite an explicit budget instead of letting load decide the outcome.
describe("Customer Inbox stress — 500 threads", { timeout: 120_000 }, () => {
  it("pages through all 500 threads with no duplicate or missing row, one request per page", async () => {
    renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    for (
      let page = 1;
      page < Math.ceil(ALL.length / CUSTOMER_INBOX_PAGE_SIZE);
      page += 1
    ) {
      const more = await screen.findByRole("button", {
        name: "Load more threads",
      });
      fireEvent.click(more);
      await waitFor(() =>
        expect(threadButtons().length).toBe(
          Math.min(ALL.length, (page + 1) * CUSTOMER_INBOX_PAGE_SIZE),
        ),
      );
    }
    expect(
      screen.queryByRole("button", { name: "Load more threads" }),
    ).toBeNull();
    const rows = threadButtons();
    expect(rows).toHaveLength(500);
    // No in-app member id is ever shown as a name, even at scale.
    const list = screen.getByRole("list", { name: "Threads" });
    expect(list.textContent).not.toMatch(/66f6a1b2c3d4e5f6a7b8\d{4}/);
    // Work budget instead of a wall-clock one: a wall-clock limit measures how
    // busy the machine is, not the panel. Each later page is requested exactly
    // once (by its own cursor), so paging never refetches or loops. First-page
    // calls are excluded because the panel's poll also asks for the first page,
    // and how many polls land depends on how long the run takes.
    const pages = Math.ceil(ALL.length / CUSTOMER_INBOX_PAGE_SIZE);
    const pagingCursors = api.listCustomerInboxThreads.mock.calls
      .map(([query]) => (query as CustomerInboxListQuery).cursor)
      .filter((cursor): cursor is string => Boolean(cursor));
    expect(pagingCursors).toHaveLength(pages - 1);
    expect(new Set(pagingCursors).size).toBe(pages - 1);
    const names = rows.map(
      (row) => row.getAttribute("aria-label") ?? row.textContent,
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it("with all 17 pages loaded, one poll makes one list call (the first page) and merges it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    const pages = Math.ceil(ALL.length / CUSTOMER_INBOX_PAGE_SIZE);
    expect(pages).toBe(17);
    for (let page = 1; page < pages; page += 1) {
      fireEvent.click(
        await screen.findByRole("button", { name: "Load more threads" }),
      );
      await waitFor(() =>
        expect(threadButtons().length).toBe(
          Math.min(ALL.length, (page + 1) * CUSTOMER_INBOX_PAGE_SIZE),
        ),
      );
    }
    expect(api.listCustomerInboxThreads).toHaveBeenCalledTimes(17);

    // Between polls, a thread from deep in the list (page 10) gets a new
    // message: the server now sorts it first.
    const moved: CustomerInboxThread = {
      ...ALL[300]!,
      status: "open",
      lastMessageAt: new Date(BASE + 60_000).toISOString(),
    };
    api.listCustomerInboxThreads.mockImplementation(
      async (query: CustomerInboxListQuery) => {
        const reordered = [moved, ...ALL.filter((t) => t.id !== moved.id)];
        const start = query.cursor ? Number(query.cursor) : 0;
        const limit = query.limit ?? CUSTOMER_INBOX_PAGE_SIZE;
        return {
          items: reordered.slice(start, start + limit),
          next_cursor:
            start + limit < reordered.length ? String(start + limit) : null,
        };
      },
    );
    api.listCustomerInboxThreads.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CUSTOMER_INBOX_LIST_POLL_MS);
    });

    expect(api.listCustomerInboxThreads).toHaveBeenCalledTimes(1);
    expect(api.listCustomerInboxThreads.mock.calls[0]![0]).toMatchObject({
      limit: CUSTOMER_INBOX_PAGE_SIZE,
    });
    expect(api.listCustomerInboxThreads.mock.calls[0]![0].cursor).toBe(
      undefined,
    );
    // The moved thread now leads the list, once (its old row is gone), and
    // every other loaded row stays.
    const movedAt = formatDateTime(moved.lastMessageAt!);
    const oldAt = formatDateTime(ALL[300]!.lastMessageAt!);
    await waitFor(() =>
      expect(threadButtons()[0]!.textContent).toContain(movedAt),
    );
    const rows = threadButtons();
    expect(rows).toHaveLength(500);
    expect(
      rows.filter((row) => row.textContent?.includes(movedAt)),
    ).toHaveLength(1);
    expect(rows.filter((row) => row.textContent?.includes(oldAt))).toHaveLength(
      0,
    );
  });

  it("a failed full reload (window focus) does not stop the list poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    api.listCustomerInboxThreads.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByText(/Live updates paused/);
    api.listCustomerInboxThreads.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CUSTOMER_INBOX_LIST_POLL_MS);
    });
    expect(api.listCustomerInboxThreads).toHaveBeenCalledTimes(1);
    // The head poll succeeded after the failed reload: live updates are
    // flowing again, so the banner goes even though the full reload is still
    // in error (nothing refetches it until the next focus or mount).
    await waitFor(() =>
      expect(screen.queryByText(/Live updates paused/)).toBeNull(),
    );
    // A second successful poll keeps it hidden.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CUSTOMER_INBOX_LIST_POLL_MS);
    });
    expect(api.listCustomerInboxThreads).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Live updates paused/)).toBeNull();
    focusManager.setFocused(undefined);
  });

  it("a failed head poll shows the banner until a later poll succeeds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    expect(screen.queryByText(/Live updates paused/)).toBeNull();
    api.listCustomerInboxThreads.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CUSTOMER_INBOX_LIST_POLL_MS);
    });
    await screen.findByText(/Live updates paused/);
    // The loaded rows stay on screen while paused.
    expect(threadButtons()).toHaveLength(CUSTOMER_INBOX_PAGE_SIZE);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CUSTOMER_INBOX_LIST_POLL_MS);
    });
    await waitFor(() =>
      expect(screen.queryByText(/Live updates paused/)).toBeNull(),
    );
  });

  it("filters switched faster than the API answers never show another filter's threads", async () => {
    const pending: Array<() => void> = [];
    api.listCustomerInboxThreads.mockImplementation(
      (query: CustomerInboxListQuery) =>
        new Promise<CustomerInboxThreadPage>((resolve) =>
          pending.push(() => resolve(pagedList(query))),
        ),
    );
    renderPanel();
    const filters = screen.getByRole("group", { name: "Filter threads" });
    for (const label of [
      "LINE",
      "Messenger",
      "Self-serve",
      "Unanswered",
      "In-app",
    ]) {
      fireEvent.click(within(filters).getByRole("button", { name: label }));
    }
    // Answer every request newest-first: the stale ones land last.
    await act(async () => {
      for (const resolve of [...pending].reverse()) resolve();
    });
    await screen.findByRole("list", { name: "Threads" });
    const rows = threadButtons();
    expect(rows.length).toBe(CUSTOMER_INBOX_PAGE_SIZE);
    for (const row of rows) expect(row.textContent).toMatch(/^In-app/);
    expect(
      within(filters).getByRole("button", { name: "In-app" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Customer Inbox stress — merging the polled first page", () => {
  const page = (
    items: CustomerInboxThread[],
    next: string | null = "more",
  ): CustomerInboxThreadPage => ({ items, next_cursor: next });
  const ids = (threads: CustomerInboxThread[]) => threads.map((t) => t.id);
  const loaded = [page(ALL.slice(0, 3)), page(ALL.slice(3, 6))];

  it("a thread pushed out of the first page by a newer one keeps its place", () => {
    const fresh = { ...makeThread(-1), id: "t-new" };
    const head = page([fresh, ALL[0]!, ALL[1]!]);
    expect(ids(mergeInboxHead(head, loaded))).toEqual([
      "t-new",
      "t-0000",
      "t-0001",
      "t-0002",
      "t-0003",
      "t-0004",
      "t-0005",
    ]);
  });

  it("a thread with new activity moves up and shows once, with its fresh copy", () => {
    const moved = {
      ...ALL[4]!,
      status: "waiting_customer" as const,
      lastMessageAt: new Date(BASE + 1).toISOString(),
    };
    const merged = mergeInboxHead(page([moved, ALL[0]!, ALL[1]!]), loaded);
    expect(ids(merged)).toEqual([
      "t-0004",
      "t-0000",
      "t-0001",
      "t-0002",
      "t-0003",
      "t-0005",
    ]);
    expect(merged[0]!.status).toBe("waiting_customer");
  });

  it("a loaded thread that sorts inside the first page but is missing from it left the filter", () => {
    // t-0001 was answered and no longer matches "Unanswered".
    const head = page([ALL[0]!, ALL[2]!, ALL[3]!]);
    expect(ids(mergeInboxHead(head, loaded))).toEqual([
      "t-0000",
      "t-0002",
      "t-0003",
      "t-0004",
      "t-0005",
    ]);
  });

  it("a first page that is the whole list leaves nothing else", () => {
    const head = page([ALL[0]!, ALL[2]!], null);
    expect(ids(mergeInboxHead(head, loaded))).toEqual(["t-0000", "t-0002"]);
  });

  it("before any poll the loaded pages show as loaded", () => {
    expect(ids(mergeInboxHead(undefined, loaded))).toEqual(
      ids(ALL.slice(0, 6)),
    );
  });
});

describe("Customer Inbox stress — hostile member text", () => {
  it("renders a huge, markup-laden, Thai and emoji message as inert text", async () => {
    const hostile = `<img src=x onerror=alert(1)><script>alert(2)</script>{"$gt":""} ${"สวัสดี😀".repeat(500)} ${"W".repeat(5_000)}`;
    api.getCustomerInboxThread.mockImplementation(async (id: string) =>
      detail(ALL.find((thread) => thread.id === id) ?? ALL[0]!, hostile),
    );
    const { container } = renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    fireEvent.click(threadButtons()[1]!);
    await screen.findByText((text) => text.includes("W".repeat(5_000)));
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img[src='x']")).toBeNull();
    expect(container.textContent).toContain('{"$gt":""}');
  });
});

describe("Customer Inbox stress — replies", () => {
  it("a double-click on Send posts one reply", async () => {
    let resolveSend: (() => void) | null = null;
    api.sendCustomerInboxReply.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSend = () =>
            resolve({
              ok: true,
              messageId: "out-1",
              deliveryState: "sent",
              duplicate: false,
            });
        }),
    );
    renderPanel();
    await screen.findByRole("list", { name: "Threads" });
    fireEvent.click(threadButtons()[1]!);
    const composer = await screen.findByLabelText("Reply");
    await userEvent.type(composer, "On it");
    const send = screen.getByRole("button", { name: "Send" });
    await userEvent.dblClick(send);
    await act(async () => resolveSend?.());
    await screen.findByText("Reply sent.");
    expect(api.sendCustomerInboxReply).toHaveBeenCalledTimes(1);
  });

  it("two staff replying at once: each tab sends its own key; a replayed key is reported as a duplicate", async () => {
    const seen = new Set<string>();
    api.sendCustomerInboxReply.mockImplementation(
      async (_thread: string, _body: string, key: string) => {
        const duplicate = seen.has(key);
        seen.add(key);
        return {
          ok: true,
          messageId: `out-${seen.size}`,
          deliveryState: "sent",
          duplicate,
        };
      },
    );
    renderPanel();
    renderPanel();
    await waitFor(() =>
      expect(screen.getAllByRole("list", { name: "Threads" })).toHaveLength(2),
    );
    const [listA, listB] = screen.getAllByRole("list", { name: "Threads" });
    fireEvent.click(within(listA!).getAllByRole("button")[1]!);
    fireEvent.click(within(listB!).getAllByRole("button")[1]!);
    await waitFor(() =>
      expect(screen.getAllByLabelText("Reply")).toHaveLength(2),
    );
    const [composerA, composerB] = screen.getAllByLabelText("Reply");
    fireEvent.change(composerA!, { target: { value: "Staff A here" } });
    fireEvent.change(composerB!, { target: { value: "Staff B here" } });
    const [sendA, sendB] = screen.getAllByRole("button", { name: "Send" });
    fireEvent.click(sendA!);
    fireEvent.click(sendB!);
    await waitFor(() =>
      expect(api.sendCustomerInboxReply).toHaveBeenCalledTimes(2),
    );
    const keys = api.sendCustomerInboxReply.mock.calls.map((call) => call[2]);
    expect(new Set(keys).size).toBe(2);
    expect(await screen.findAllByText("Reply sent.")).toHaveLength(2);

    // A replay of a key the server already claimed (e.g. a retry after a lost answer).
    api.sendCustomerInboxReply.mockResolvedValueOnce({
      ok: true,
      messageId: "out-1",
      deliveryState: "pending",
      duplicate: true,
    });
    fireEvent.change(screen.getAllByLabelText("Reply")[0]!, {
      target: { value: "Staff A again" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Send" })[0]!);
    expect(
      await screen.findByText(
        "This reply is already being delivered. Nothing new was sent.",
      ),
    ).toBeInTheDocument();
  });
});
