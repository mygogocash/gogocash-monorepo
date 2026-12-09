// @vitest-environment happy-dom
/**
 * Customer inbox (tab 12, #4275): one render test per drawn board 1A to 1M,
 * the role rules, the writes and their outcomes, and the parts that wait on
 * the server (#4273's later slices).
 */
import {
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
  ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE,
  ADMIN_V2_INBOX_NOTE_MESSAGE,
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
  SUPPORT_CHAT_PAGE_MAX,
  SUPPORT_UNANSWERED_STATUSES,
  type AdminV2InboxListQuery,
  type AdminV2InboxMessage,
  type AdminV2InboxNote,
  type AdminV2InboxSendResult,
  type AdminV2InboxThread,
  type AdminV2InboxThreadView,
} from "@gogocash/contracts";
import { QueryClientProvider, focusManager } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getInboxThreads: vi.fn(),
  getInboxThread: vi.fn(),
  markInboxThreadUnread: vi.fn(),
  setInboxThreadFollowing: vi.fn(),
  setInboxThreadAlerts: vi.fn(),
  blockInboxThread: vi.fn(),
  unblockInboxThread: vi.fn(),
  markInboxThreadRead: vi.fn(),
  sendInboxReply: vi.fn(),
  getInboxPhotoLink: vi.fn(),
  getInboxNotes: vi.fn(),
  addInboxNote: vi.fn(),
  deleteInboxNote: vi.fn(),
  getSavedReplies: vi.fn(),
  getCustomerInboxSummary: vi.fn(),
  getFeatureStatus: vi.fn(),
  lookupMember: vi.fn(),
  linkInboxThread: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "support" as string,
  granted: new Set<string>(["inbox:view", "inbox:manage"]),
}));

const url = vi.hoisted(() => ({ params: {} as Record<string, string> }));

vi.mock("@/lib/api/adminV2SettingsInboxStoreApi", () => ({
  getInboxThreads: api.getInboxThreads,
  getInboxThread: api.getInboxThread,
  markInboxThreadUnread: api.markInboxThreadUnread,
  setInboxThreadFollowing: api.setInboxThreadFollowing,
  setInboxThreadAlerts: api.setInboxThreadAlerts,
  blockInboxThread: api.blockInboxThread,
  unblockInboxThread: api.unblockInboxThread,
  markInboxThreadRead: api.markInboxThreadRead,
  sendInboxReply: api.sendInboxReply,
  getInboxPhotoLink: api.getInboxPhotoLink,
  getInboxNotes: api.getInboxNotes,
  addInboxNote: api.addInboxNote,
  deleteInboxNote: api.deleteInboxNote,
  getSavedReplies: api.getSavedReplies,
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  getCustomerInboxSummary: api.getCustomerInboxSummary,
  getFeatureStatus: api.getFeatureStatus,
  lookupMember: api.lookupMember,
}));

vi.mock("./inboxApi", () => ({ linkInboxThread: api.linkInboxThread }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => url.params[key] ?? null,
    toString: () => new URLSearchParams(url.params).toString(),
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/customer-inbox",
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    role: perms.apiRole,
    isHq: true,
    canMutateGlobal: true,
    can: (permission: string) => perms.granted.has(permission),
  }),
}));

import { makeQueryClient } from "@/lib/query/queryClient";

import { formatDateTimeLine } from "../format";
import CustomerInboxPage from "./CustomerInboxPage";
import {
  ARTHIT_ID,
  BOSS_ID,
  MEW_ID,
  NATTAYA_ID,
  NATTAYA_USER,
  inboxThreadViews,
  inboxThreads,
  message,
  thread,
} from "./inboxFixtures";

const UNANSWERED: readonly string[] = SUPPORT_UNANSWERED_STATUSES;

/** The server's state for the mocked routes; writes change it. */
const store = {
  threads: [] as AdminV2InboxThread[],
  views: {} as Record<string, AdminV2InboxThreadView>,
  notes: [] as AdminV2InboxNote[],
};

function patchThread(id: string, patch: Partial<AdminV2InboxThread>) {
  store.threads = store.threads.map((row) =>
    row.id === id ? { ...row, ...patch } : row,
  );
}

function apiError(status: number, message: string) {
  return { status, data: { statusCode: status, message } };
}

/** The open chat's query, for a test that plays the 10 s re-read itself. */
function threadKey(id: string) {
  return ["admin-v2", "customer-inbox", "thread", id];
}

/** A new message lands at the end of a chat's newest page. */
function addMessage(threadId: string, row: AdminV2InboxMessage) {
  store.views[threadId] = {
    ...store.views[threadId]!,
    messages: [...store.views[threadId]!.messages, row],
  };
}

/** The server marks a stored reply sent or failed. */
function setDelivery(
  threadId: string,
  messageId: string,
  deliveryState: AdminV2InboxMessage["deliveryState"],
) {
  store.views[threadId] = {
    ...store.views[threadId]!,
    messages: store.views[threadId]!.messages.map((row) =>
      row.id === messageId ? { ...row, deliveryState } : row,
    ),
  };
}

function sendResult(
  messageId: string,
  deliveryState: AdminV2InboxSendResult["deliveryState"],
  duplicate = false,
): AdminV2InboxSendResult {
  return {
    ok: true,
    providerMessageId: `p-${messageId}`,
    messageId,
    deliveryState,
    duplicate,
    deliveredVia: "in_app",
  };
}

function listOf(query: Omit<AdminV2InboxListQuery, "paged">) {
  const needle = query.search?.toLowerCase();
  const items = store.threads.filter((row) => {
    if (query.unanswered === "1" && !UNANSWERED.includes(row.status)) {
      return false;
    }
    if (query.channel && row.channel !== query.channel) return false;
    if (needle) {
      const words = [row.memberName.displayName, row.lastMessage?.preview]
        .join(" ")
        .toLowerCase();
      if (!words.includes(needle)) return false;
    }
    return true;
  });
  return { items, next_cursor: null };
}

const NOTE: AdminV2InboxNote = {
  id: "note_1",
  userId: NATTAYA_USER,
  text: "Asked about Shopee claims twice before. Prefers Thai.",
  createdAt: "2026-10-23T09:40:00.000Z",
  authorId: "a3",
  authorLabel: "ploy.k",
};

const SAVED_REPLY = {
  id: "reply_1",
  title: "Ask for the order number",
  body: "Send us the order number and the shop name, and we will check it.",
  updatedAt: "2026-10-02T02:00:00.000Z",
  updatedByLabel: "ploy.k",
};

function chatOn(enabled: boolean) {
  api.getFeatureStatus.mockResolvedValue({
    features: [
      {
        key: "support_chat",
        label: "In-app chat",
        enabled,
        when_off: "Members cannot start a chat in the app.",
      },
    ],
  });
}

let now = Date.now();

beforeEach(() => {
  now = Date.now();
  url.params = {};
  perms.apiRole = "support";
  perms.granted = new Set(["inbox:view", "inbox:manage"]);
  store.threads = inboxThreads(now);
  store.views = inboxThreadViews(now);
  store.notes = [NOTE];
  api.getInboxThreads.mockImplementation(async (query) => listOf(query));
  api.getInboxThread.mockImplementation(async (id: string) => {
    const view = store.views[id];
    if (!view) throw apiError(404, "Support thread not found.");
    return {
      ...view,
      thread: store.threads.find((row) => row.id === id) ?? view.thread,
    };
  });
  api.getCustomerInboxSummary.mockResolvedValue({
    summary: {
      counts: { all: 24, waiting: 5, in_app: 10, line_oa: 9, messenger: 5 },
      totals: {},
      items: {},
      asOf: new Date(now).toISOString(),
    },
  });
  chatOn(true);
  api.getInboxNotes.mockImplementation(async (userId: string) => ({
    items: store.notes.filter((note) => note.userId === userId),
  }));
  api.markInboxThreadRead.mockImplementation(async (id: string) => {
    patchThread(id, { unread: false });
  });
  api.markInboxThreadUnread.mockImplementation(async (id: string) => {
    patchThread(id, { unread: true });
    return { ok: true, unread: true };
  });
  api.setInboxThreadFollowing.mockImplementation(
    async (id: string, body: { following: boolean }) => {
      patchThread(id, { following: body.following });
      return { ok: true, following: body.following };
    },
  );
  api.setInboxThreadAlerts.mockImplementation(
    async (id: string, body: { muted: boolean }) => {
      patchThread(id, { alertsMuted: body.muted });
      return { ok: true, alertsMuted: body.muted };
    },
  );
  api.blockInboxThread.mockImplementation(
    async (id: string, body: { reason: string }) => {
      const block = {
        reason: body.reason,
        at: new Date(now).toISOString(),
        byLabel: "ploy.k",
      };
      patchThread(id, { block });
      return { ok: true, block };
    },
  );
  api.unblockInboxThread.mockImplementation(async (id: string) => {
    patchThread(id, { block: null });
    return { ok: true, block: null };
  });
  api.addInboxNote.mockImplementation(
    async (userId: string, body: { text: string }) => {
      const note = {
        ...NOTE,
        id: `note_${store.notes.length + 1}`,
        userId,
        text: body.text,
      };
      store.notes = [note, ...store.notes];
      return note;
    },
  );
  api.deleteInboxNote.mockImplementation(
    async (_userId: string, noteId: string) => {
      store.notes = store.notes.filter((note) => note.id !== noteId);
      return { ok: true };
    },
  );
  api.getSavedReplies.mockResolvedValue({ items: [SAVED_REPLY] });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

/** The app's own query client, with retries kept and their wait zeroed. */
function renderPage() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    ...client.getDefaultOptions(),
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <CustomerInboxPage />
      </QueryClientProvider>,
    ),
  };
}

/**
 * The app's own query client with its real retry waits (1 s, 2 s, then 4 s
 * on a 5xx), for what an admin sees while a read keeps failing (review r5,
 * M1). Use it under fake timers.
 */
function renderProd() {
  const client = makeQueryClient();
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <CustomerInboxPage />
      </QueryClientProvider>,
    ),
  };
}

async function chatRow(name: RegExp) {
  const list = await screen.findByRole("list", { name: /chats$/ });
  return within(list).getByRole("button", { name });
}

/** Opens a chat from the list and waits for its header. */
async function openChat(name: string) {
  const user = userEvent.setup();
  await user.click(await chatRow(new RegExp(name.replace(".", "\\."))));
  await screen.findByRole("heading", { level: 2, name });
  return user;
}

function chat(name: string) {
  return screen.getByRole("region", { name: `Chat with ${name}` });
}

function member() {
  return screen.getByRole("complementary", { name: "Member" });
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", {
      name: "More: mark as unread, following, mute, block",
    }),
  );
  return screen.getByRole("menu");
}

/** The list reads that carried a search: each is a logged read. */
function searchCalls() {
  return api.getInboxThreads.mock.calls.filter(([query]) => query.search);
}

/** The count on All, as the server answers it. */
function summaryWith(all: number) {
  return {
    summary: {
      counts: { all, waiting: 5, in_app: 10, line_oa: 9, messenger: 5 },
      totals: {},
      items: {},
      asOf: new Date(now).toISOString(),
    },
  };
}

/** The 300px list column: the view's title, the search box and the chats. */
function searchBox() {
  return screen.getByRole("searchbox", { name: "Search chats" });
}

/** A chat the server adds while the page is open (it matches "boss"). */
function bossN() {
  return thread(now, {
    id: "66e91b07c2d4f8a1b3c5e7c1",
    gogocashUserId: "66e91b07c2d4f8a1b3c5e7c4",
    memberName: { displayName: "boss.n", source: "username" },
  });
}

/** The admin proxy's own 503 (`upstreamMisconfiguredResponse`). */
const PROXY_UNAVAILABLE =
  "This service is temporarily unavailable. Please try again later, or contact an administrator if it continues.";

describe("1A Customer inbox, all chats", () => {
  it("lists every chat: name, newest message, unread in bold with a dot", async () => {
    renderPage();
    const arthit = await chatRow(/arthit\.k/);
    expect(arthit).toHaveTextContent("I can’t change my phone number.");
    expect(within(arthit).getByText("Unread")).toHaveClass("sr-only");
    expect(
      within(arthit).getByText("I can’t change my phone number."),
    ).toHaveClass("font-bold");
    // Unread is never a bold name (owner, 24 Oct).
    expect(within(arthit).getByText("arthit.k")).not.toHaveClass("font-bold");

    const nattaya = await chatRow(/nattaya\.s/);
    expect(within(nattaya).queryByText("Unread")).toBeNull();
    expect(
      within(nattaya).getByText(
        "Order 2410186XK3. The cashback is still not there.",
      ),
    ).not.toHaveClass("font-bold");

    const mew = await chatRow(/LINE chat/);
    expect(mew).toHaveTextContent("Not linked");
    const boss = await chatRow(/boss\.t/);
    expect(boss).toHaveTextContent(
      "You: Please send a photo of your order receipt.",
    );
  });

  it("draws the views as the owner's menu, with the count on All", async () => {
    renderPage();
    const views = await screen.findByRole("navigation", { name: "Chat views" });
    await within(views).findByRole("link", { name: "All (24)" });
    expect(
      within(views)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["All (24)", "Waiting", "In-app", "LINE", "Messenger"]);
    expect(
      within(views).getByRole("link", { name: "All (24)" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(views).getByRole("link", { name: "Waiting" }),
    ).toHaveAttribute("href", "/customer-inbox?view=waiting");
    expect(screen.getByText("Sample data")).toBeInTheDocument();
    expect(api.getInboxThreads).toHaveBeenCalledWith(
      expect.not.objectContaining({ search: expect.anything() }),
    );
  });

  it("the count on All is not read on the list's 15 s poll (r4 L3)", async () => {
    // Each read runs five counts, and for a country admin each joins users
    // (support-inbox.service.ts): the server asks for a view change instead.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      await screen.findByRole("link", { name: "All (24)" });
      const counts = api.getCustomerInboxSummary.mock.calls.length;
      const lists = api.getInboxThreads.mock.calls.length;
      api.getCustomerInboxSummary.mockResolvedValue(summaryWith(25));
      await vi.advanceTimersByTimeAsync(31_000);
      await waitFor(() =>
        expect(api.getInboxThreads.mock.calls.length).toBeGreaterThan(lists),
      );
      expect(api.getCustomerInboxSummary.mock.calls.length).toBe(counts);
      expect(
        screen.getByRole("link", { name: "All (24)" }),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("each view change reads the count on All again (r4 L3)", async () => {
    const { client, rerender } = renderPage();
    const page = (
      <QueryClientProvider client={client}>
        <CustomerInboxPage />
      </QueryClientProvider>
    );
    await screen.findByRole("link", { name: "All (24)" });
    api.getCustomerInboxSummary.mockResolvedValue(summaryWith(25));
    url.params = { view: "waiting" };
    rerender(page);
    expect(
      await screen.findByRole("link", { name: "All (25)" }),
    ).toBeInTheDocument();
    // Back to a view read a moment ago: read again, not kept from then.
    api.getCustomerInboxSummary.mockResolvedValue(summaryWith(26));
    url.params = {};
    rerender(page);
    expect(
      await screen.findByRole("link", { name: "All (26)" }),
    ).toBeInTheDocument();
  });

  it("a change reads the count on All again; marking a chat read does not (r4 L3, L5)", async () => {
    renderPage();
    await screen.findByRole("link", { name: "All (24)" });
    const counts = api.getCustomerInboxSummary.mock.calls.length;
    const user = await openChat("arthit.k");
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1),
    );
    const more = screen.getByRole("button", {
      name: "More: mark as unread, following, mute, block",
    });
    // The mark-read and the reads after it are done.
    await waitFor(() =>
      expect(more).not.toHaveAttribute("aria-disabled", "true"),
    );
    // No count turns on read or unread: the lists are read, the count is not.
    expect(api.getCustomerInboxSummary.mock.calls.length).toBe(counts);
    api.getCustomerInboxSummary.mockResolvedValue(summaryWith(25));
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Mark as following",
      }),
    );
    await screen.findByText("Marked as following");
    expect(
      await screen.findByRole("link", { name: "All (25)" }),
    ).toBeInTheDocument();
  });

  it("a blocked chat shows Blocked on its row in the list (r3 L4)", async () => {
    patchThread(NATTAYA_ID, {
      block: {
        reason: "Spam",
        at: new Date(now).toISOString(),
        byLabel: "ploy.k",
      },
    });
    renderPage();
    expect(await chatRow(/nattaya\.s/)).toHaveTextContent("Blocked");
    expect(await chatRow(/arthit\.k/)).not.toHaveTextContent("Blocked");
  });

  it("opens a chat: header, messages, the member card and the notes", async () => {
    renderPage();
    await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    expect(pane).toHaveTextContent(
      "In-app · Missing cashback · waiting 3 h 12 m",
    );
    expect(within(pane).getByText("waiting 3 h 12 m")).toHaveClass(
      "text-ggc-warning",
    );
    const log = within(pane).getByRole("log", { name: "Messages" });
    // ARIA allows no `log` role on an <ol>: the log wraps the list (r1 L3).
    expect(log.tagName).not.toBe("OL");
    expect(within(log).getByRole("list")).toBeInTheDocument();
    expect(log).toHaveTextContent("nattaya.s attached a claim");
    expect(log).toHaveTextContent("Missing-order claim");
    expect(log).toHaveTextContent("Shopee TH · Submitted");
    expect(log).toHaveTextContent("Quick answers did not help");
    expect(log).toHaveTextContent("Auto-reply");
    expect(log).toHaveTextContent(
      "Hi, I bought from Shopee on 18/10 and the cashback is still not there.",
    );
    expect(
      within(pane).getByRole("textbox", { name: "Reply" }),
    ).toHaveAttribute("placeholder", "Reply in the app as GoGoCash Support…");
    // Saved replies are on the server (#5597). Photos are not: that control
    // stays greyed.
    expect(
      within(pane).getByRole("button", { name: "Saved replies" }),
    ).toBeEnabled();
    expect(
      within(pane).getByRole("button", {
        name: "Add a photo (waiting on the server)",
      }),
    ).toBeDisabled();

    const card = member();
    expect(
      within(card).getByRole("heading", { level: 3, name: "nattaya.s" }),
    ).toBeInTheDocument();
    expect(card).toHaveTextContent(NATTAYA_USER);
    expect(
      within(card).getByRole("button", { name: "Copy User ID" }),
    ).toBeInTheDocument();
    expect(card).toHaveTextContent("CountryThailand");
    expect(card).toHaveTextContent("Last conversionApproved · 20/10/2026");
    expect(card).toHaveTextContent("Open missing orders1");
    expect(card).toHaveTextContent("Linked bySigned in to the app");
    expect(
      within(card).getByRole("link", { name: "Open member profile" }),
    ).toHaveAttribute("href", expect.stringContaining(NATTAYA_USER));
    expect(await within(card).findByText(NOTE.text)).toBeInTheDocument();
    expect(card).toHaveTextContent("ploy.k · ");
    expect(api.getInboxNotes).toHaveBeenCalledWith(NATTAYA_USER);
    // The newest page is the server's largest, so a long chat opens with as
    // many messages as it allows before Show older messages (r4 L5, M23).
    expect(api.getInboxThread).toHaveBeenCalledWith(NATTAYA_ID, {
      limit: SUPPORT_CHAT_PAGE_MAX,
    });
  });

  it("opening an unread chat marks it read once; a read chat is not marked", async () => {
    renderPage();
    await openChat("arthit.k");
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledWith(ARTHIT_ID),
    );
    // The list is read again, so Arthit's row loses its unread mark now,
    // not at the next 15 s poll.
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: /chats$/ })).getByRole(
          "button",
          { name: /arthit\.k/ },
        ),
      ).not.toHaveTextContent("Unread"),
    );
    await openChat("nattaya.s");
    // Let the open chat settle: still one read, for Arthit only.
    await within(member()).findByText(NOTE.text);
    expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1);
  });

  it("marks a chat read once per member message, even when it stays unread", async () => {
    // The server answers the read but the chat comes back unread.
    api.markInboxThreadRead.mockResolvedValue(undefined);
    renderPage();
    const user = await openChat("arthit.k");
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1),
    );
    const more = screen.getByRole("button", {
      name: "More: mark as unread, following, mute, block",
    });
    await waitFor(() =>
      expect(more).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Mark as following",
      }),
    );
    await screen.findByText("Marked as following");
    expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1);
  });

  it("a mark-read with no clear answer is tried again at the next read of the chat (r3 L3)", async () => {
    api.markInboxThreadRead
      .mockRejectedValueOnce(apiError(502, "Bad gateway"))
      .mockImplementation(async (id: string) => {
        patchThread(id, { unread: false });
      });
    const { client } = renderPage();
    await openChat("arthit.k");
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1),
    );
    const more = screen.getByRole("button", {
      name: "More: mark as unread, following, mute, block",
    });
    await waitFor(() =>
      expect(more).not.toHaveAttribute("aria-disabled", "true"),
    );
    // Not in a loop: the next try waits for the chat's own next read.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1);
    // The 10 s re-read of the open chat.
    await client.refetchQueries({ queryKey: threadKey(ARTHIT_ID) });
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: /chats$/ })).getByRole(
          "button",
          { name: /arthit\.k/ },
        ),
      ).not.toHaveTextContent("Unread"),
    );
  });

  it("after a mark-read the open chat is read again at once (r4 L5)", async () => {
    renderPage();
    await openChat("arthit.k");
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1),
    );
    // Not at the next 10 s poll.
    await waitFor(() =>
      expect(
        api.getInboxThread.mock.calls.filter(([id]) => id === ARTHIT_ID).length,
      ).toBeGreaterThanOrEqual(2),
    );
  });

  it("a mark-read that saved but lost its answer reads the list again at once (r3 L3)", async () => {
    api.markInboxThreadRead.mockImplementation(async (id: string) => {
      patchThread(id, { unread: false });
      throw new Error("Request timed out.");
    });
    renderPage();
    await openChat("arthit.k");
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1),
    );
    // Not at the next 15 s poll: the row shows what the server now has.
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: /chats$/ })).getByRole(
          "button",
          { name: /arthit\.k/ },
        ),
      ).not.toHaveTextContent("Unread"),
    );
  });

  it("a refused mark-read is not tried again while the chat stays open (r3 L3)", async () => {
    api.markInboxThreadRead.mockRejectedValue(
      apiError(403, "This chat is outside your countries."),
    );
    const { client } = renderPage();
    await openChat("arthit.k");
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1),
    );
    const more = screen.getByRole("button", {
      name: "More: mark as unread, following, mute, block",
    });
    await waitFor(() =>
      expect(more).not.toHaveAttribute("aria-disabled", "true"),
    );
    await client.refetchQueries({ queryKey: threadKey(ARTHIT_ID) });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1);
  });

  it("More waits while opening the chat marks it read, so Mark as unread cannot race it", async () => {
    let finish: () => void = () => undefined;
    api.markInboxThreadRead.mockImplementation(
      (id: string) =>
        new Promise<void>((resolve) => {
          finish = () => {
            patchThread(id, { unread: false });
            resolve();
          };
        }),
    );
    renderPage();
    await openChat("arthit.k");
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledWith(ARTHIT_ID),
    );
    const more = screen.getByRole("button", {
      name: "More: mark as unread, following, mute, block",
    });
    await waitFor(() => expect(more).toHaveAttribute("aria-disabled", "true"));
    finish();
    await waitFor(() =>
      expect(more).not.toHaveAttribute("aria-disabled", "true"),
    );
  });

  it("a 403 on the open chat shows the server's words with no Try again", async () => {
    api.getInboxThread.mockRejectedValue(
      apiError(403, "This chat is outside your countries."),
    );
    renderPage();
    await userEvent.setup().click(await chatRow(/nattaya\.s/));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This chat is outside your countries.",
    );
    expect(screen.queryByText("Could not load this chat")).toBeNull();
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
  });

  it("a pause from the classic page shows until it ends", async () => {
    const until = new Date(now + 2 * 86_400_000).toISOString();
    patchThread(NATTAYA_ID, { supportBlockedUntil: until });
    renderPage();
    await openChat("nattaya.s");
    expect(chat("nattaya.s")).toHaveTextContent(
      `Member messages in the app are paused until ${formatDateTimeLine(until)}.`,
    );
  });

  it("a failed re-read keeps the chats and the open chat on screen", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const reads = api.getInboxThreads.mock.calls.length;
    api.getInboxThreads.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Mark as following",
      }),
    );
    await screen.findByText("Marked as following");
    await waitFor(() =>
      expect(api.getInboxThreads.mock.calls.length).toBeGreaterThan(reads),
    );
    // The chats stay, and the column says the list is not up to date (r4 M1).
    expect(
      await screen.findByText(
        "Could not refresh the list. Internal server error",
      ),
    ).toHaveAttribute("role", "status");
    expect(screen.queryByText("Could not load the chats")).toBeNull();
    expect(await chatRow(/nattaya\.s/)).toBeInTheDocument();
    expect(chat("nattaya.s")).toBeInTheDocument();
  });

  it("the open chat's poll that fails says so until a read works, and the chat stays (r4 M1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      await within(member()).findByText(NOTE.text);
      const reads = api.getInboxThread.getMockImplementation()!;
      api.getInboxThread.mockRejectedValue(
        apiError(500, "Internal server error"),
      );
      await vi.advanceTimersByTimeAsync(11_000);
      const pane = chat("nattaya.s");
      expect(
        await within(pane).findByText(
          "Could not refresh this chat. Internal server error",
        ),
      ).toHaveAttribute("role", "status");
      expect(within(pane).getByRole("log")).toHaveTextContent(
        "the cashback is still not there.",
      );
      expect(
        within(pane).getByRole("textbox", { name: "Reply" }),
      ).toBeInTheDocument();
      api.getInboxThread.mockImplementation(reads);
      await vi.advanceTimersByTimeAsync(11_000);
      await waitFor(() =>
        expect(
          within(chat("nattaya.s")).queryByText(/Could not refresh this chat/),
        ).toBeNull(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("nothing polls in a background tab: the list and the open chat wait (r4 L5)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      await within(member()).findByText(NOTE.text);
      const lists = api.getInboxThreads.mock.calls.length;
      const chats = api.getInboxThread.mock.calls.length;
      // Each read of the open chat is a logged read of a member's messages.
      focusManager.setFocused(false);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(api.getInboxThreads.mock.calls.length).toBe(lists);
      expect(api.getInboxThread.mock.calls.length).toBe(chats);
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  it("no role has a Close: chats never close", async () => {
    renderPage();
    await openChat("nattaya.s");
    expect(screen.queryByRole("button", { name: /^close/i })).toBeNull();
    const user = userEvent.setup();
    const menu = await openMenu(user);
    expect(within(menu).queryByRole("menuitem", { name: /close/i })).toBeNull();
  });

  it("marks the open chat's row as the current one", async () => {
    renderPage();
    await openChat("nattaya.s");
    expect(await chatRow(/nattaya\.s/)).toHaveAttribute("aria-current", "true");
    expect(await chatRow(/arthit\.k/)).not.toHaveAttribute("aria-current");
  });

  it("the open chat reads itself again every 10 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      await within(member()).findByText(NOTE.text);
      const reads = api.getInboxThread.mock.calls.length;
      // The list and the count poll every 15 s; only the chat polls by 11 s.
      await vi.advanceTimersByTimeAsync(11_000);
      await waitFor(() =>
        expect(api.getInboxThread.mock.calls.length).toBeGreaterThan(reads),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("a first read of the chat that fails says why, and Try again reads it with focus kept in the chat (r5 L1, M1)", async () => {
    renderPage();
    await chatRow(/nattaya\.s/);
    const reads = api.getInboxThread.getMockImplementation()!;
    api.getInboxThread.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    const user = userEvent.setup();
    await user.click(await chatRow(/nattaya\.s/));
    const board = await screen.findByRole("alert");
    expect(board).toHaveTextContent("Could not load this chat");
    expect(board).toHaveTextContent("Internal server error");
    let answer: () => void = () => undefined;
    api.getInboxThread.mockImplementation(
      (id: string, query?: unknown) =>
        new Promise((resolve, reject) => {
          answer = () => void reads(id, query).then(resolve, reject);
        }),
    );
    await user.click(within(board).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Loading the chat")).toBeInTheDocument();
    // The board leaves while the chat reads again: focus waits in the
    // chat's column, not on the page.
    const column = screen.getByRole("region", { name: "Chat" });
    expect(document.activeElement).toBe(column);
    answer();
    expect(
      await screen.findByRole("heading", { level: 2, name: "nattaya.s" }),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(chat("nattaya.s"));
  });

  it("Could not load this chat stays while the chat keeps failing: nothing reads it again until Try again (r5 M1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderProd();
      await chatRow(/nattaya\.s/);
      api.getInboxThread.mockRejectedValue(
        apiError(500, "Internal server error"),
      );
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      // The app's own retry waits run out first: 1 s, 2 s, then 4 s.
      await vi.advanceTimersByTimeAsync(8_000);
      const title = await screen.findByText("Could not load this chat");
      const board = title.closest('[role="alert"]')!;
      const tryAgain = within(board as HTMLElement).getByRole("button", {
        name: "Try again",
      });
      tryAgain.focus();
      const reads = api.getInboxThread.mock.calls.length;
      for (let step = 0; step < 60; step += 1) {
        await vi.advanceTimersByTimeAsync(500);
        expect(screen.queryByText("Loading the chat")).toBeNull();
      }
      expect(screen.getByText("Could not load this chat")).toBe(title);
      expect(document.activeElement).toBe(tryAgain);
      expect(api.getInboxThread.mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the chat's refresh line stays while its next read runs, and goes once one works (r5 L1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      await within(member()).findByText(NOTE.text);
      const reads = api.getInboxThread.getMockImplementation()!;
      api.getInboxThread.mockRejectedValue(
        apiError(500, "Internal server error"),
      );
      await vi.advanceTimersByTimeAsync(11_000);
      const line = await within(chat("nattaya.s")).findByText(
        "Could not refresh this chat. Internal server error",
      );
      let answer: () => void = () => undefined;
      api.getInboxThread.mockImplementation(
        (id: string, query?: unknown) =>
          new Promise((resolve, reject) => {
            answer = () => void reads(id, query).then(resolve, reject);
          }),
      );
      const calls = api.getInboxThread.mock.calls.length;
      await vi.advanceTimersByTimeAsync(11_000);
      expect(api.getInboxThread.mock.calls.length).toBeGreaterThan(calls);
      // The next read runs: the messages are still the last ones read.
      expect(line).toBeInTheDocument();
      answer();
      await waitFor(() =>
        expect(
          within(chat("nattaya.s")).queryByText(/Could not refresh this chat/),
        ).toBeNull(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("a chat whose later read answers 404 leaves the screen as on a first read, and is not read again (r5 L5)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      await within(member()).findByText(NOTE.text);
      api.getInboxThread.mockRejectedValue(
        apiError(404, "Support thread not found."),
      );
      await vi.advanceTimersByTimeAsync(11_000);
      const board = await screen.findByRole("alert");
      expect(board).toHaveTextContent("Could not load this chat");
      expect(board).toHaveTextContent("Support thread not found.");
      // The member's messages, their card and the reply box go with it.
      expect(screen.queryByRole("log")).toBeNull();
      expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
      expect(
        screen.queryByRole("complementary", { name: "Member" }),
      ).toBeNull();
      expect(screen.queryByText(NOTE.text)).toBeNull();
      expect(screen.queryByText(/Could not refresh this chat/)).toBeNull();
      const reads = api.getInboxThread.mock.calls.length;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(api.getInboxThread.mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a chat whose later read answers 403 shows only the server's words (r5 L5)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      await within(member()).findByText(NOTE.text);
      api.getInboxThread.mockRejectedValue(
        apiError(403, "This chat is outside your countries."),
      );
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "This chat is outside your countries.",
      );
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.queryByRole("log")).toBeNull();
      expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
      expect(
        screen.queryByRole("complementary", { name: "Member" }),
      ).toBeNull();
      const reads = api.getInboxThread.mock.calls.length;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(api.getInboxThread.mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a refused mark-read says why in the chat (r5 L6)", async () => {
    api.markInboxThreadRead.mockRejectedValue(
      apiError(403, "This chat is outside your countries."),
    );
    renderPage();
    await openChat("arthit.k");
    expect(
      await within(chat("arthit.k")).findByRole("alert"),
    ).toHaveTextContent(
      "Could not mark this chat as read. This chat is outside your countries.",
    );
  });

  it("while the list reads, only its column is busy, and the open chat stays with its reply (r5 L3, L1)", async () => {
    // The gate exists before any read starts. The render that settles the
    // search already shows Loading chats, but TanStack Query starts the read in
    // an effect after that render, so a resolver bound inside the read could
    // still be unset when the test lets go, and the read would never finish
    // (CI flake on b8233e2, 13 Nov 2026).
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.getInboxThreads.mockImplementation(
      async (query: Omit<AdminV2InboxListQuery, "paged">) => {
        if (query.search) await gate;
        return listOf(query);
      },
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const box = within(chat("nattaya.s")).getByRole("textbox", {
      name: "Reply",
    });
    await user.type(box, "Half a reply");
    await user.type(searchBox(), "boss");
    const loading = await screen.findByText(
      "Loading chats",
      {},
      { timeout: 3000 },
    );
    expect(loading.closest('[aria-busy="true"]')).not.toBeNull();
    // The open chat, its messages and its reply box are not part of the read,
    // and neither is the search box the admin is typing in.
    expect(chat("nattaya.s").closest('[aria-busy="true"]')).toBeNull();
    expect(searchBox().closest('[aria-busy="true"]')).toBeNull();
    expect(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
    ).toBe(box);
    expect(box).toHaveValue("Half a reply");
    release();
    expect(await chatRow(/boss\.t/)).toBeInTheDocument();
    expect(box).toHaveValue("Half a reply");
  });

  it("a count read that fails drops the number rather than keep an old one (r5 L4)", async () => {
    renderPage();
    await screen.findByRole("link", { name: "All (24)" });
    api.getCustomerInboxSummary.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    const user = await openChat("nattaya.s");
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Mark as following",
      }),
    );
    await screen.findByText("Marked as following");
    expect(
      await screen.findByRole("link", { name: "All" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^All \(/ })).toBeNull();
    // A count that reads again brings it back.
    api.getCustomerInboxSummary.mockResolvedValue(summaryWith(25));
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Stop following",
      }),
    );
    expect(
      await screen.findByRole("link", { name: "All (25)" }),
    ).toBeInTheDocument();
  });

  it("a change says it worked at the re-read's first answer, not after its retries (r5 L2)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderProd();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      await screen.findByRole("heading", { level: 2, name: "nattaya.s" });
      api.getInboxThreads.mockRejectedValue(
        apiError(500, "Internal server error"),
      );
      const more = screen.getByRole("button", {
        name: "More: mark as unread, following, mute, block",
      });
      await user.click(
        within(await openMenu(user)).getByRole("menuitem", {
          name: "Mark as following",
        }),
      );
      // Long before the list's retries end (1 s, 2 s, then 4 s: 7 s).
      expect(
        await screen.findByText("Marked as following", {}, { timeout: 3000 }),
      ).toBeInTheDocument();
      expect(more).not.toHaveAttribute("aria-disabled", "true");
      // The list's retries go on behind it; the column says so once they end.
      await vi.advanceTimersByTimeAsync(8_000);
      expect(
        await screen.findByText(
          "Could not refresh the list. Internal server error",
        ),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a reply the server took empties the box at the re-read's first answer (r5 L2)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.sendInboxReply.mockImplementation(
        async (id: string, body: { body: string }) => {
          addMessage(
            id,
            message({
              id: "m-new",
              direction: "outbound",
              body: body.body,
              createdAt: new Date(now).toISOString(),
            }),
          );
          return sendResult("m-new", "sent");
        },
      );
      renderProd();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/nattaya\.s/));
      await screen.findByRole("heading", { level: 2, name: "nattaya.s" });
      api.getInboxThreads.mockRejectedValue(
        apiError(500, "Internal server error"),
      );
      const pane = chat("nattaya.s");
      const box = within(pane).getByRole("textbox", { name: "Reply" });
      await user.type(box, "On it.");
      await user.click(
        within(pane).getByRole("button", { name: "Send reply" }),
      );
      // Long before the list's retries end (1 s, 2 s, then 4 s: 7 s).
      expect(
        await screen.findByText("Reply sent", {}, { timeout: 3000 }),
      ).toBeInTheDocument();
      expect(box).toHaveValue("");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("1B More menu: unread, following, mute alerts, block", () => {
  it("lists the four changes and Escape closes it back on More", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Mark as unread",
      "Mark as following",
      "Mute alerts for nattaya.sThey can still write; no alerts",
      "Block nattaya.s…",
    ]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", {
        name: "More: mark as unread, following, mute, block",
      }),
    );
  });

  it("a click outside the menu closes it (r3 L4)", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    await openMenu(user);
    await user.click(
      screen.getByRole("heading", { level: 2, name: "nattaya.s" }),
    );
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Mark as unread sends once, reads the list again and says so", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const listReads = api.getInboxThreads.mock.calls.length;
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Mark as unread" }),
    );
    expect(await screen.findByText("Marked as unread")).toBeInTheDocument();
    expect(api.markInboxThreadUnread).toHaveBeenCalledTimes(1);
    expect(api.markInboxThreadUnread).toHaveBeenCalledWith(NATTAYA_ID);
    expect(api.getInboxThreads.mock.calls.length).toBeGreaterThan(listReads);
    // The row is bold again, and opening it again does not undo the change.
    await waitFor(async () =>
      expect(await chatRow(/nattaya\.s/)).toHaveTextContent("Unread"),
    );
    expect(api.markInboxThreadRead).not.toHaveBeenCalledWith(NATTAYA_ID);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a refusal shows the server's words and says nothing worked", async () => {
    api.markInboxThreadUnread.mockRejectedValue(
      apiError(403, "Forbidden resource"),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Mark as unread" }),
    );
    expect(
      await within(chat("nattaya.s")).findByRole("alert"),
    ).toHaveTextContent("Forbidden resource");
    expect(screen.queryByText("Marked as unread")).toBeNull();
  });

  it("after a refused Mark as unread, a new member message is marked read as usual", async () => {
    api.markInboxThreadUnread.mockRejectedValue(
      apiError(403, "Forbidden resource"),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Mark as unread" }),
    );
    await within(chat("nattaya.s")).findByRole("alert");
    expect(api.markInboxThreadRead).not.toHaveBeenCalled();
    // The member writes again while the chat is open; the next read of the
    // chat (here, after Mark as following) shows it unread.
    patchThread(NATTAYA_ID, {
      unread: true,
      lastInboundAt: new Date(now).toISOString(),
    });
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Mark as following",
      }),
    );
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledWith(NATTAYA_ID),
    );
  });

  it("a timeout may have saved: the chat is read again and the words say so", async () => {
    api.setInboxThreadFollowing.mockRejectedValue(
      new Error("Request timed out."),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const reads = api.getInboxThread.mock.calls.length;
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Mark as following" }),
    );
    expect(
      await within(chat("nattaya.s")).findByRole("alert"),
    ).toHaveTextContent("may have been saved");
    expect(api.getInboxThread.mock.calls.length).toBeGreaterThan(reads);
  });

  it("one change at a time: More does not open while a change runs", async () => {
    let finish: () => void = () => undefined;
    api.markInboxThreadUnread.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, unread: true });
        }),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Mark as unread" }),
    );
    const more = screen.getByRole("button", {
      name: "More: mark as unread, following, mute, block",
    });
    await waitFor(() => expect(more).toHaveAttribute("aria-disabled", "true"));
    await user.click(more);
    expect(screen.queryByRole("menu")).toBeNull();
    finish();
    await screen.findByText("Marked as unread");
    expect(api.markInboxThreadUnread).toHaveBeenCalledTimes(1);
  });

  it("a menu already open when the chat is marked read waits for it too (r2 L2)", async () => {
    let finish: () => void = () => undefined;
    api.markInboxThreadRead.mockImplementation(
      (id: string) =>
        new Promise<void>((resolve) => {
          finish = () => {
            patchThread(id, { unread: false });
            resolve();
          };
        }),
    );
    const { client } = renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    // A member message lands while the menu is open: the re-read shows the
    // chat unread, so the open chat marks it read.
    patchThread(NATTAYA_ID, {
      unread: true,
      lastInboundAt: new Date(now).toISOString(),
    });
    await client.invalidateQueries({ queryKey: threadKey(NATTAYA_ID) });
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(1),
    );
    const unread = within(menu).getByRole("menuitem", {
      name: "Mark as unread",
    });
    await waitFor(() =>
      expect(unread).toHaveAttribute("aria-disabled", "true"),
    );
    // A read landing after Mark as unread would undo it: the pick waits.
    await user.click(unread);
    expect(api.markInboxThreadUnread).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBe(menu);
    finish();
    await waitFor(() => expect(unread).not.toHaveAttribute("aria-disabled"));
    await user.click(unread);
    expect(await screen.findByText("Marked as unread")).toBeInTheDocument();
    expect(api.markInboxThreadUnread).toHaveBeenCalledTimes(1);
  });

  it("Up and Down move through every item, the one that cannot be picked too (r4 L4)", async () => {
    renderPage();
    // A LINE chat: Block is drawn off. It stays in the order, so a screen
    // reader reaches it and reads why it is off (WAI-ARIA menu pattern).
    const user = await openChat("boss.t");
    const menu = await openMenu(user);
    const item = (name: string | RegExp) =>
      within(menu).getByRole("menuitem", { name });
    await waitFor(() =>
      expect(document.activeElement).toBe(item("Mark as unread")),
    );
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item("Mark as following"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item(/^Mute alerts for boss\.t/));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item(/^Block boss\.t/));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item("Mark as unread"));
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(item(/^Block boss\.t/));
  });

  it("Tab leaves the More menu and closes it (r4 L5)", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(menu).getByRole("menuitem", { name: "Mark as unread" }),
      ),
    );
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("1C A chat marked as following", () => {
  it("Mark as following saves for the team and shows Following", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Mark as following" }),
    );
    expect(api.setInboxThreadFollowing).toHaveBeenCalledWith(NATTAYA_ID, {
      following: true,
    });
    expect(await screen.findByText("Marked as following")).toBeInTheDocument();
    const pane = chat("nattaya.s");
    await within(pane).findByText("Following");
    expect(await chatRow(/nattaya\.s/)).toHaveTextContent("Following");
    const again = await openMenu(user);
    await user.click(
      within(again).getByRole("menuitem", { name: "Stop following" }),
    );
    expect(api.setInboxThreadFollowing).toHaveBeenLastCalledWith(NATTAYA_ID, {
      following: false,
    });
    expect(await screen.findByText("Stopped following")).toBeInTheDocument();
    await waitFor(() =>
      expect(within(pane).queryByText("Following")).toBeNull(),
    );
  });
});

describe("1D Alerts muted: the member can still write", () => {
  it("mutes alerts only: the chat says so and the reply box stays", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", {
        name: /Mute alerts for nattaya\.s/,
      }),
    );
    expect(api.setInboxThreadAlerts).toHaveBeenCalledWith(NATTAYA_ID, {
      muted: true,
    });
    const pane = chat("nattaya.s");
    await waitFor(() => expect(pane).toHaveTextContent("alerts muted"));
    expect(await chatRow(/nattaya\.s/)).toHaveTextContent("Muted");
    expect(within(pane).getByRole("textbox", { name: "Reply" })).toBeEnabled();
    const again = await openMenu(user);
    await user.click(
      within(again).getByRole("menuitem", {
        name: "Turn alerts back on for nattaya.s",
      }),
    );
    expect(api.setInboxThreadAlerts).toHaveBeenLastCalledWith(NATTAYA_ID, {
      muted: false,
    });
  });
});

describe("1E Block a member: give a reason", () => {
  it("asks why, sends the reason, and shows the block", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Block nattaya.s…" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Block nattaya.s?",
    });
    expect(dialog).toHaveTextContent(
      "nattaya.s can’t send us messages until an admin unblocks them.",
    );
    const confirm = within(dialog).getByRole("button", {
      name: "Block nattaya.s",
    });
    expect(confirm).toBeDisabled();
    await user.type(
      within(dialog).getByRole("textbox", {
        name: "Why are you blocking this member?",
      }),
      "Swore at the team in 6 messages.",
    );
    await user.click(confirm);
    expect(api.blockInboxThread).toHaveBeenCalledTimes(1);
    expect(api.blockInboxThread).toHaveBeenCalledWith(NATTAYA_ID, {
      reason: "Swore at the team in 6 messages.",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Blocked nattaya.s")).toBeInTheDocument();
    const pane = chat("nattaya.s");
    await within(pane).findByText("Blocked");
    expect(pane).toHaveTextContent("Blocked by ploy.k");
    expect(pane).toHaveTextContent("Reason: Swore at the team in 6 messages.");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("the dialog is busy while the block is sent", async () => {
    let finish: () => void = () => undefined;
    api.blockInboxThread.mockImplementation(
      (id: string, body: { reason: string }) =>
        new Promise((resolve) => {
          finish = () => {
            const block = {
              reason: body.reason,
              at: new Date(now).toISOString(),
              byLabel: "ploy.k",
            };
            patchThread(id, { block });
            resolve({ ok: true, block });
          };
        }),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Block nattaya.s…",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox"), "Spam");
    const confirm = within(dialog).getByRole("button", {
      name: "Block nattaya.s",
    });
    await user.click(confirm);
    await waitFor(() => expect(dialog).toHaveAttribute("aria-busy", "true"));
    expect(confirm).toBeDisabled();
    finish();
    expect(await screen.findByText("Blocked nattaya.s")).toBeInTheDocument();
    expect(api.blockInboxThread).toHaveBeenCalledTimes(1);
  });

  it("a refused block keeps the dialog open with the server's words", async () => {
    api.blockInboxThread.mockRejectedValue(
      apiError(409, ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Block nattaya.s…" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox"), "Spam");
    await user.click(
      within(dialog).getByRole("button", { name: "Block nattaya.s" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
    );
    expect(screen.queryByText("Blocked nattaya.s")).toBeNull();
  });

  it("a block with no clear answer reads the chat again and says it may have saved (r3 L4)", async () => {
    api.blockInboxThread.mockRejectedValue(apiError(502, "Bad gateway"));
    renderPage();
    const user = await openChat("nattaya.s");
    const reads = api.getInboxThread.mock.calls.length;
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Block nattaya.s…",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox"), "Spam");
    await user.click(
      within(dialog).getByRole("button", { name: "Block nattaya.s" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "may have been saved",
    );
    expect(api.getInboxThread.mock.calls.length).toBeGreaterThan(reads);
  });

  it("a reason over 500 characters is not sent, and the dialog says why", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Block nattaya.s…",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("textbox"));
    await user.paste("x".repeat(501));
    await user.click(
      within(dialog).getByRole("button", { name: "Block nattaya.s" }),
    );
    expect(
      await within(dialog).findByText(ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE),
    ).toBeInTheDocument();
    expect(api.blockInboxThread).not.toHaveBeenCalled();
  });

  it("a reason of exactly 500 characters is sent (r4 L5)", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Block nattaya.s…",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("textbox"));
    await user.paste("x".repeat(500));
    await user.click(
      within(dialog).getByRole("button", { name: "Block nattaya.s" }),
    );
    expect(await screen.findByText("Blocked nattaya.s")).toBeInTheDocument();
    expect(api.blockInboxThread).toHaveBeenCalledWith(NATTAYA_ID, {
      reason: "x".repeat(500),
    });
  });

  it("a LINE chat cannot be blocked: the item is drawn off with the reason, and a press does nothing", async () => {
    renderPage();
    const user = await openChat("boss.t");
    const menu = await openMenu(user);
    const block = within(menu).getByRole("menuitem", { name: /Block boss\.t/ });
    // Off, but not `disabled`: it can take focus, so a screen reader reads
    // the reason (r4 L4).
    expect(block).toHaveAttribute("aria-disabled", "true");
    expect(block).not.toBeDisabled();
    expect(block).toHaveTextContent(ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE);
    await user.click(block);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("menu")).toBe(menu);
    expect(api.blockInboxThread).not.toHaveBeenCalled();
  });

  it("a blocked chat offers Unblock", async () => {
    patchThread(NATTAYA_ID, {
      block: {
        reason: "Spam",
        at: new Date(now).toISOString(),
        byLabel: "ploy.k",
      },
    });
    renderPage();
    const user = await openChat("nattaya.s");
    const menu = await openMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Unblock nattaya.s" }),
    );
    expect(api.unblockInboxThread).toHaveBeenCalledWith(NATTAYA_ID);
    expect(await screen.findByText("Unblocked nattaya.s")).toBeInTheDocument();
  });
});

describe("1F Link a LINE chat: User ID or email, find, link", () => {
  it("finds the member by email and links the chat", async () => {
    api.lookupMember.mockResolvedValue({
      member: {
        userId: "66e91b07c2d4f8a1b3c5e7ff",
        name: { displayName: "mew.k", source: "username" },
        status: "active",
        walletFrozen: false,
        walletFrozenAt: null,
        matchedBy: "email",
      },
      ambiguous: false,
    });
    api.linkInboxThread.mockImplementation(async (id: string) => {
      patchThread(id, {
        linked: true,
        gogocashUserId: "66e91b07c2d4f8a1b3c5e7ff",
        linkedHow: "admin",
        memberName: { displayName: "mew.k", source: "username" },
      });
    });
    renderPage();
    const user = await openChat("LINE chat");
    const card = member();
    expect(card).toHaveTextContent("LINE · not linked");
    expect(card).toHaveTextContent("Link to a member");
    await user.type(
      within(card).getByRole("textbox", { name: "User ID or email" }),
      "mew.k@example.com",
    );
    await waitFor(() =>
      expect(api.lookupMember).toHaveBeenCalledWith("mew.k@example.com"),
    );
    const link = await within(card).findByRole("button", { name: "Link" });
    await user.click(link);
    expect(api.linkInboxThread).toHaveBeenCalledTimes(1);
    expect(api.linkInboxThread).toHaveBeenCalledWith(MEW_ID, {
      userId: "66e91b07c2d4f8a1b3c5e7ff",
    });
    expect(await screen.findByText("Linked to mew.k")).toBeInTheDocument();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(member()).getByRole("heading", { level: 3, name: "mew.k" }),
      ),
    );
  });

  it("a refused link shows the server's words", async () => {
    api.lookupMember.mockResolvedValue({
      member: {
        userId: "66e91b07c2d4f8a1b3c5e7ff",
        name: { displayName: null, source: null },
        status: "active",
        walletFrozen: false,
        walletFrozenAt: null,
        matchedBy: "user_id",
      },
      ambiguous: false,
    });
    api.linkInboxThread.mockRejectedValue(
      apiError(409, "This chat is already linked."),
    );
    renderPage();
    const user = await openChat("LINE chat");
    await user.type(
      within(member()).getByRole("textbox", { name: "User ID or email" }),
      "66e91b07c2d4f8a1b3c5e7ff",
    );
    await user.click(
      await within(member()).findByRole("button", { name: "Link" }),
    );
    expect(await within(member()).findByRole("alert")).toHaveTextContent(
      "This chat is already linked.",
    );
  });

  it("a link with no clear answer reads the chat again and says it may have saved (r3 L4)", async () => {
    perms.apiRole = "inbox_team";
    perms.granted = new Set(["inbox:view", "inbox:manage"]);
    patchThread(MEW_ID, { unread: false });
    api.linkInboxThread.mockRejectedValue(new Error("Request timed out."));
    renderPage();
    const user = await openChat("LINE chat");
    await user.type(
      within(member()).getByRole("textbox", { name: "User ID" }),
      "66e91b07c2d4f8a1b3c5e7ff",
    );
    const reads = api.getInboxThread.mock.calls.length;
    await user.click(within(member()).getByRole("button", { name: "Link" }));
    expect(await within(member()).findByRole("alert")).toHaveTextContent(
      "may have been saved",
    );
    expect(api.getInboxThread.mock.calls.length).toBeGreaterThan(reads);
  });

  it("a linked LINE chat's card shows the member's User ID, not the LINE ID (r3 L4)", async () => {
    renderPage();
    await openChat("boss.t");
    const card = member();
    expect(card).toHaveTextContent("66e91b07c2d4f8a1b3c5e702");
    expect(card).not.toHaveTextContent("U77c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4");
  });

  it("a custom role links by User ID: finding a member is Support and up", async () => {
    perms.apiRole = "inbox_team";
    perms.granted = new Set(["inbox:view", "inbox:manage"]);
    api.linkInboxThread.mockImplementation(async (id: string) => {
      patchThread(id, {
        linked: true,
        gogocashUserId: "66e91b07c2d4f8a1b3c5e7ff",
        linkedHow: "admin",
        memberName: { displayName: "mew.k", source: "username" },
      });
    });
    renderPage();
    const user = await openChat("LINE chat");
    const card = member();
    // `GET /admin/members/lookup` refuses every custom role.
    expect(
      within(card).queryByRole("textbox", { name: "User ID or email" }),
    ).toBeNull();
    const box = within(card).getByRole("textbox", { name: "User ID" });
    await user.type(box, "mew.k@example.com");
    expect(within(card).queryByRole("button", { name: "Link" })).toBeNull();
    await user.clear(box);
    await user.type(box, "66e91b07c2d4f8a1b3c5e7ff");
    await user.click(within(card).getByRole("button", { name: "Link" }));
    expect(api.linkInboxThread).toHaveBeenCalledTimes(1);
    expect(api.linkInboxThread).toHaveBeenCalledWith(MEW_ID, {
      userId: "66e91b07c2d4f8a1b3c5e7ff",
    });
    expect(api.lookupMember).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Linked to 66e91b07c2d4f8a1b3c5e7ff"),
    ).toBeInTheDocument();
  });

  it("a custom role's link to an unknown User ID shows the server's words", async () => {
    perms.apiRole = "inbox_team";
    perms.granted = new Set(["inbox:view", "inbox:manage"]);
    api.linkInboxThread.mockRejectedValue(apiError(404, "User not found."));
    renderPage();
    const user = await openChat("LINE chat");
    await user.type(
      within(member()).getByRole("textbox", { name: "User ID" }),
      "66e91b07c2d4f8a1b3c5e7ff",
    );
    await user.click(within(member()).getByRole("button", { name: "Link" }));
    expect(await within(member()).findByRole("alert")).toHaveTextContent(
      "User not found.",
    );
  });

  it("Link keeps focus while it runs and after a refusal (r2 L5)", async () => {
    perms.apiRole = "inbox_team";
    perms.granted = new Set(["inbox:view", "inbox:manage"]);
    let refuse: () => void = () => undefined;
    api.linkInboxThread.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          refuse = () => reject(apiError(404, "User not found."));
        }),
    );
    renderPage();
    const user = await openChat("LINE chat");
    const box = within(member()).getByRole("textbox", { name: "User ID" });
    await user.type(box, "66e91b07c2d4f8a1b3c5e7ff");
    const link = within(member()).getByRole("button", { name: "Link" });
    await user.click(link);
    // A disabled button would drop focus to the page.
    await waitFor(() => expect(link).toHaveAttribute("aria-disabled", "true"));
    expect(link).not.toBeDisabled();
    expect(link).toHaveTextContent("Linking…");
    expect(document.activeElement).toBe(link);
    await user.click(link);
    expect(api.linkInboxThread).toHaveBeenCalledTimes(1);
    refuse();
    expect(await within(member()).findByRole("alert")).toHaveTextContent(
      "User not found.",
    );
    expect(document.activeElement).toBe(link);
    expect(link).not.toHaveAttribute("aria-disabled");
    expect(box).toBeEnabled();
  });
});

describe("1G A reply that did not send", () => {
  it("shows Not sent with Try again, which resends with the same key", async () => {
    const failed = message({
      id: "m-failed",
      direction: "outbound",
      body: "Hi Nattaya, we sent your claim to Shopee today.",
      createdAt: new Date(now).toISOString(),
      senderDisplayName: "ploy.k",
      deliveryState: "failed",
    });
    api.sendInboxReply
      .mockImplementationOnce(async () => {
        store.views[NATTAYA_ID] = {
          ...store.views[NATTAYA_ID]!,
          messages: [...store.views[NATTAYA_ID]!.messages, failed],
        };
        throw apiError(502, "Bad Gateway");
      })
      .mockImplementationOnce(async () => {
        store.views[NATTAYA_ID] = {
          ...store.views[NATTAYA_ID]!,
          messages: store.views[NATTAYA_ID]!.messages.map((row) =>
            row.id === "m-failed" ? { ...row, deliveryState: "sent" } : row,
          ),
        };
        return {
          ok: true,
          providerMessageId: "p1",
          messageId: "m-failed",
          deliveryState: "sent",
          duplicate: false,
          deliveredVia: "in_app",
        };
      });
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    await user.type(
      within(pane).getByRole("textbox", { name: "Reply" }),
      "Hi Nattaya, we sent your claim to Shopee today.",
    );
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    expect(await within(pane).findByText("Not sent")).toBeInTheDocument();
    // The re-read shows the failed row, so the words say so plainly.
    expect(await within(pane).findByRole("alert")).toHaveTextContent(
      "Not sent. Use Try again on the message.",
    );
    const firstKey = api.sendInboxReply.mock.calls[0]![1].client_request_id;
    expect(firstKey).toMatch(/^[0-9a-f-]{36}$/);

    await user.click(
      within(pane).getByRole("button", {
        name: "Try again: send this reply again",
      }),
    );
    expect(api.sendInboxReply).toHaveBeenCalledTimes(2);
    expect(api.sendInboxReply.mock.calls[1]).toEqual([
      NATTAYA_ID,
      {
        body: "Hi Nattaya, we sent your claim to Shopee today.",
        client_request_id: firstKey,
      },
    ]);
    expect(await screen.findByText("Reply sent")).toBeInTheDocument();
    await waitFor(() =>
      expect(within(pane).queryByText("Not sent")).toBeNull(),
    );
    expect(document.activeElement).toBe(
      within(pane).getByRole("textbox", { name: "Reply" }),
    );
    // The reply went out: the box no longer holds it, so Send cannot deliver
    // it a second time under a new key (r1 M1).
    expect(within(pane).getByRole("textbox", { name: "Reply" })).toHaveValue(
      "",
    );
    expect(
      within(pane).getByRole("button", { name: "Send reply" }),
    ).toBeDisabled();
  });

  it("Try again keeps new words the admin typed in the box meanwhile", async () => {
    const failed = message({
      id: "m-failed",
      direction: "outbound",
      body: "First words",
      createdAt: new Date(now).toISOString(),
      deliveryState: "failed",
    });
    api.sendInboxReply
      .mockImplementationOnce(async () => {
        store.views[NATTAYA_ID] = {
          ...store.views[NATTAYA_ID]!,
          messages: [...store.views[NATTAYA_ID]!.messages, failed],
        };
        throw apiError(502, "Bad Gateway");
      })
      .mockResolvedValueOnce({
        ok: true,
        providerMessageId: "p1",
        messageId: "m-failed",
        deliveryState: "sent",
        duplicate: false,
        deliveredVia: "in_app",
      });
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    const box = within(pane).getByRole("textbox", { name: "Reply" });
    await user.type(box, "First words");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await within(pane).findByText("Not sent");
    await user.type(box, " and more");
    await user.click(
      within(pane).getByRole("button", {
        name: "Try again: send this reply again",
      }),
    );
    await screen.findByText("Reply sent");
    expect(box).toHaveValue("First words and more");
  });

  it("a send that worked keeps words typed while it ran (r5 L1)", async () => {
    let finish: () => void = () => undefined;
    api.sendInboxReply.mockImplementationOnce(
      (id: string, body: { body: string }) =>
        new Promise((resolve) => {
          finish = () => {
            addMessage(
              id,
              message({
                id: "m-new",
                direction: "outbound",
                body: body.body,
                createdAt: new Date(now).toISOString(),
              }),
            );
            resolve(sendResult("m-new", "sent"));
          };
        }),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    const box = within(pane).getByRole("textbox", { name: "Reply" });
    await user.type(box, "Checking now.");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await user.type(box, " One more thing:");
    finish();
    await screen.findByText("Reply sent");
    expect(box).toHaveValue("Checking now. One more thing:");
  });

  it("the same words sent again after a success are a new reply with a new key", async () => {
    api.sendInboxReply.mockResolvedValue({
      ok: true,
      providerMessageId: "p1",
      messageId: "m1",
      deliveryState: "sent",
      duplicate: false,
      deliveredVia: "in_app",
    });
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    const box = within(pane).getByRole("textbox", { name: "Reply" });
    await user.type(box, "Thanks!");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await screen.findByText("Reply sent");
    await waitFor(() => expect(box).toHaveValue(""));
    await user.type(box, "Thanks!");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(api.sendInboxReply).toHaveBeenCalledTimes(2));
    const [first, second] = api.sendInboxReply.mock.calls;
    expect(second![1].body).toBe("Thanks!");
    expect(second![1].client_request_id).not.toBe(first![1].client_request_id);
  });

  it("once in-app chat is switched off, a failed in-app reply loses Try again", async () => {
    api.sendInboxReply.mockImplementationOnce(async () => {
      store.views[NATTAYA_ID] = {
        ...store.views[NATTAYA_ID]!,
        messages: [
          ...store.views[NATTAYA_ID]!.messages,
          message({
            id: "m-failed",
            direction: "outbound",
            body: "Hello",
            createdAt: new Date(now).toISOString(),
            deliveryState: "failed",
          }),
        ],
      };
      throw apiError(502, "Bad Gateway");
    });
    const { client } = renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    await user.type(
      within(pane).getByRole("textbox", { name: "Reply" }),
      "Hello",
    );
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    expect(
      await within(pane).findByRole("button", {
        name: "Try again: send this reply again",
      }),
    ).toBeInTheDocument();
    chatOn(false);
    await client.invalidateQueries({
      queryKey: ["admin-v2", "customer-inbox", "feature-status"],
    });
    expect(
      await within(pane).findByText("Replies in the app are off"),
    ).toBeInTheDocument();
    expect(within(pane).getByText("Not sent")).toBeInTheDocument();
    expect(
      within(pane).queryByRole("button", { name: /Try again/ }),
    ).toBeNull();
  });

  it("a refused reply keeps the words, shows the server's reason, and offers no retry", async () => {
    api.sendInboxReply.mockRejectedValue(
      apiError(403, "The Messenger reply window has closed."),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    const box = within(pane).getByRole("textbox", { name: "Reply" });
    await user.type(box, "Hello");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    expect(await within(pane).findByRole("alert")).toHaveTextContent(
      "The Messenger reply window has closed.",
    );
    expect(box).toHaveValue("Hello");
    expect(
      within(pane).queryByRole("button", { name: /Try again/ }),
    ).toBeNull();
  });

  it("a double click sends one reply", async () => {
    let finish: () => void = () => undefined;
    api.sendInboxReply.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              ok: true,
              providerMessageId: "p1",
              messageId: "m1",
              deliveryState: "sent",
              duplicate: false,
              deliveredVia: "in_app",
            });
        }),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    await user.type(within(pane).getByRole("textbox", { name: "Reply" }), "Hi");
    const send = within(pane).getByRole("button", { name: "Send reply" });
    await user.dblClick(send);
    finish();
    expect(await screen.findByText("Reply sent")).toBeInTheDocument();
    expect(api.sendInboxReply).toHaveBeenCalledTimes(1);
    expect(within(pane).getByRole("textbox", { name: "Reply" })).toHaveValue(
      "",
    );
  });

  it("new words after a failure get a new key", async () => {
    api.sendInboxReply
      .mockRejectedValueOnce(apiError(502, "Bad Gateway"))
      .mockResolvedValueOnce({
        ok: true,
        providerMessageId: "p2",
        messageId: "m2",
        deliveryState: "sent",
        duplicate: false,
        deliveredVia: "in_app",
      });
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    const box = within(pane).getByRole("textbox", { name: "Reply" });
    await user.type(box, "Hi");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    // No failed row came back: the reply may have gone out.
    expect(await within(pane).findByRole("alert")).toHaveTextContent(
      "No clear answer came back, so this reply may have been sent.",
    );
    await user.type(box, " Nattaya");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await screen.findByText("Reply sent");
    const [first, second] = api.sendInboxReply.mock.calls;
    expect(second![1].body).toBe("Hi Nattaya");
    expect(second![1].client_request_id).not.toBe(first![1].client_request_id);
  });

  it("a failed reply from before has no Try again: its key is not known here", async () => {
    store.views[NATTAYA_ID] = {
      ...store.views[NATTAYA_ID]!,
      messages: [
        ...store.views[NATTAYA_ID]!.messages,
        message({
          id: "m-old-failed",
          direction: "outbound",
          body: "Sent yesterday from another tab.",
          createdAt: new Date(now - 60_000).toISOString(),
          deliveryState: "failed",
        }),
      ],
    };
    renderPage();
    await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    expect(await within(pane).findByText("Not sent")).toBeInTheDocument();
    expect(
      within(pane).queryByRole("button", { name: /Try again/ }),
    ).toBeNull();
  });

  it("Try again sits only on the reply whose key the page holds", async () => {
    const old = message({
      id: "m-old-failed",
      direction: "outbound",
      body: "Sent yesterday from another tab.",
      createdAt: new Date(now - 60_000).toISOString(),
      deliveryState: "failed",
    });
    store.views[NATTAYA_ID] = {
      ...store.views[NATTAYA_ID]!,
      messages: [...store.views[NATTAYA_ID]!.messages, old],
    };
    api.sendInboxReply.mockImplementationOnce(async () => {
      store.views[NATTAYA_ID] = {
        ...store.views[NATTAYA_ID]!,
        messages: [
          ...store.views[NATTAYA_ID]!.messages,
          message({
            id: "m-new-failed",
            direction: "outbound",
            body: "Hello again",
            createdAt: new Date(now).toISOString(),
            deliveryState: "failed",
          }),
        ],
      };
      throw apiError(502, "Bad Gateway");
    });
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    await user.type(
      within(pane).getByRole("textbox", { name: "Reply" }),
      "Hello again",
    );
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await waitFor(() =>
      expect(within(pane).getAllByText("Not sent")).toHaveLength(2),
    );
    const retries = within(pane).getAllByRole("button", {
      name: "Try again: send this reply again",
    });
    expect(retries).toHaveLength(1);
    expect(retries[0]!.closest("li")).toHaveTextContent("Hello again");
  });

  it("a duplicate answered as still sending keeps its key, so a later failure gets Try again under it (r2 L1)", async () => {
    const words = "Hi Nattaya, we sent your claim to Shopee today.";
    api.sendInboxReply
      .mockImplementationOnce(async () => {
        // The server took the claim and is still calling LINE.
        addMessage(
          NATTAYA_ID,
          message({
            id: "m-x",
            direction: "outbound",
            body: words,
            createdAt: new Date(now).toISOString(),
            deliveryState: "pending",
          }),
        );
        throw apiError(504, "Gateway Timeout");
      })
      .mockResolvedValueOnce(sendResult("m-x", "pending", true))
      .mockResolvedValueOnce(sendResult("m-x", "sent"));
    const { client } = renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    const box = within(pane).getByRole("textbox", { name: "Reply" });
    await user.type(box, words);
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    expect(await within(pane).findByRole("alert")).toHaveTextContent(
      "No clear answer came back",
    );
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    expect(await screen.findByText("Reply sending")).toBeInTheDocument();
    const firstKey = api.sendInboxReply.mock.calls[0]![1].client_request_id;
    expect(api.sendInboxReply.mock.calls[1]![1].client_request_id).toBe(
      firstKey,
    );
    // The first request's LINE call then fails on the server.
    setDelivery(NATTAYA_ID, "m-x", "failed");
    await client.invalidateQueries({ queryKey: threadKey(NATTAYA_ID) });
    await user.click(
      await within(pane).findByRole("button", {
        name: "Try again: send this reply again",
      }),
    );
    await waitFor(() => expect(api.sendInboxReply).toHaveBeenCalledTimes(3));
    // The same claim and LINE retry key: LINE sends it at most once.
    expect(api.sendInboxReply.mock.calls[2]).toEqual([
      NATTAYA_ID,
      { body: words, client_request_id: firstKey },
    ]);
  });

  it("once the reply still sending shows as sent, the same words again are a new reply (r2 L1)", async () => {
    api.sendInboxReply
      .mockImplementationOnce(async () => {
        addMessage(
          NATTAYA_ID,
          message({
            id: "m-x",
            direction: "outbound",
            body: "Thanks!",
            createdAt: new Date(now).toISOString(),
            deliveryState: "pending",
          }),
        );
        return sendResult("m-x", "pending", true);
      })
      .mockResolvedValueOnce(sendResult("m-y", "sent"));
    const { client } = renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    const box = within(pane).getByRole("textbox", { name: "Reply" });
    await user.type(box, "Thanks!");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await screen.findByText("Reply sending");
    await within(pane).findByText("Sending…");
    setDelivery(NATTAYA_ID, "m-x", "sent");
    await client.invalidateQueries({ queryKey: threadKey(NATTAYA_ID) });
    await waitFor(() =>
      expect(within(pane).queryByText("Sending…")).toBeNull(),
    );
    await user.type(box, "Thanks!");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(api.sendInboxReply).toHaveBeenCalledTimes(2));
    const [first, second] = api.sendInboxReply.mock.calls;
    expect(second![1].client_request_id).not.toBe(first![1].client_request_id);
  });

  it("a reply the server answers as failed keeps its words and its key", async () => {
    api.sendInboxReply
      .mockImplementationOnce(async () => {
        addMessage(
          NATTAYA_ID,
          message({
            id: "m-f",
            direction: "outbound",
            body: "Hello",
            createdAt: new Date(now).toISOString(),
            deliveryState: "failed",
          }),
        );
        return sendResult("m-f", "failed", true);
      })
      .mockImplementationOnce(async () => {
        setDelivery(NATTAYA_ID, "m-f", "sent");
        return sendResult("m-f", "sent");
      });
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    const box = within(pane).getByRole("textbox", { name: "Reply" });
    await user.type(box, "Hello");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    expect(await within(pane).findByRole("alert")).toHaveTextContent(
      "Not sent. Use Try again on the message.",
    );
    expect(box).toHaveValue("Hello");
    expect(screen.queryByText("Reply sending")).toBeNull();
    await user.click(
      await within(pane).findByRole("button", {
        name: "Try again: send this reply again",
      }),
    );
    expect(await screen.findByText("Reply sent")).toBeInTheDocument();
    const [first, second] = api.sendInboxReply.mock.calls;
    expect(second![1].client_request_id).toBe(first![1].client_request_id);
  });

  it("no clear answer, with only an older failed reply on screen, says this one may have gone", async () => {
    addMessage(
      NATTAYA_ID,
      message({
        id: "m-old-failed",
        direction: "outbound",
        body: "Sent yesterday from another tab.",
        createdAt: new Date(now - 60_000).toISOString(),
        deliveryState: "failed",
      }),
    );
    api.sendInboxReply.mockRejectedValueOnce(apiError(502, "Bad Gateway"));
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    await user.type(within(pane).getByRole("textbox", { name: "Reply" }), "Hi");
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    expect(await within(pane).findByRole("alert")).toHaveTextContent(
      "No clear answer came back, so this reply may have been sent.",
    );
  });

  it("Try again waits while another change runs, and keeps focus (r3 L2)", async () => {
    api.sendInboxReply.mockImplementationOnce(async () => {
      addMessage(
        NATTAYA_ID,
        message({
          id: "m-failed",
          direction: "outbound",
          body: "Hello",
          createdAt: new Date(now).toISOString(),
          deliveryState: "failed",
        }),
      );
      throw apiError(502, "Bad Gateway");
    });
    let finish: () => void = () => undefined;
    api.setInboxThreadFollowing.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, following: true });
        }),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    await user.type(
      within(pane).getByRole("textbox", { name: "Reply" }),
      "Hello",
    );
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    const retry = await within(pane).findByRole("button", {
      name: "Try again: send this reply again",
    });
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Mark as following",
      }),
    );
    // Not taken away or `disabled`: either would drop focus to the page.
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    expect(retry).toBeInTheDocument();
    expect(retry).not.toBeDisabled();
    retry.focus();
    await user.keyboard("{Enter}");
    await user.click(retry);
    expect(document.activeElement).toBe(retry);
    expect(api.sendInboxReply).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(retry).not.toHaveAttribute("aria-disabled"));
    expect(retry).toBeInTheDocument();
  });
});

describe("older messages", () => {
  it("reads the next older page through before and draws it above", async () => {
    store.views[NATTAYA_ID] = {
      ...store.views[NATTAYA_ID]!,
      next_before: "cursor-1",
    };
    const older = message({
      id: "m-older",
      body: "My first message, last week.",
      createdAt: new Date(now - 7 * 86_400_000).toISOString(),
    });
    renderPage();
    const user = await openChat("nattaya.s");
    api.getInboxThread.mockImplementationOnce(async () => ({
      ...store.views[NATTAYA_ID]!,
      messages: [older],
      next_before: null,
    }));
    await user.click(
      within(chat("nattaya.s")).getByRole("button", {
        name: "Show older messages",
      }),
    );
    expect(api.getInboxThread).toHaveBeenCalledWith(NATTAYA_ID, {
      before: "cursor-1",
      limit: 50,
    });
    const log = within(chat("nattaya.s")).getByRole("log");
    await within(log).findByText("My first message, last week.");
    expect(within(log).getAllByRole("listitem")[0]).toHaveTextContent(
      "My first message, last week.",
    );
    expect(
      within(chat("nattaya.s")).queryByRole("button", {
        name: "Show older messages",
      }),
    ).toBeNull();
  });

  it("keeps every message, once each, as new ones push the newest page on (r1 L1)", async () => {
    const numbered = (i: number) =>
      message({
        id: `m${i}`,
        body: `Message number ${i}`,
        createdAt: new Date(now - (100 - i) * 60_000).toISOString(),
      });
    const all = [1, 2, 3, 4, 5].map(numbered);
    // A newest page of 3 stands in for the server's 50.
    api.getInboxThread.mockImplementation(
      async (id: string, query?: { before?: string }) => {
        const base = {
          ...store.views[id]!,
          thread:
            store.threads.find((row) => row.id === id) ??
            store.views[id]!.thread,
        };
        if (query?.before) {
          // The older page overlaps the newest at m3 (two messages on one
          // time at the cursor): the log still shows it once.
          return { ...base, messages: all.slice(0, 3), next_before: null };
        }
        return { ...base, messages: all.slice(-3), next_before: "cursor-3" };
      },
    );
    api.sendInboxReply.mockImplementation(
      async (_id: string, body: { body: string }) => {
        // A member message landed meanwhile, so the newest page moves on by
        // two: m4 is then in neither the newest page nor the older one.
        all.push(
          numbered(6),
          message({
            id: "m7",
            direction: "outbound",
            body: body.body,
            createdAt: new Date(now).toISOString(),
          }),
        );
        return {
          ok: true,
          providerMessageId: "p7",
          messageId: "m7",
          deliveryState: "sent",
          duplicate: false,
          deliveredVia: "in_app",
        };
      },
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    await user.click(
      within(pane).getByRole("button", { name: "Show older messages" }),
    );
    const log = within(pane).getByRole("log");
    await within(log).findByText("Message number 1");
    await user.type(
      within(pane).getByRole("textbox", { name: "Reply" }),
      "A reply",
    );
    await user.click(within(pane).getByRole("button", { name: "Send reply" }));
    await screen.findByText("Reply sent");
    await within(log).findByText("A reply");
    const order = [1, 2, 3, 4, 5, 6].map((i) => {
      const found = within(log).getAllByText(`Message number ${i}`);
      expect(found).toHaveLength(1);
      return found[0]!;
    });
    // Oldest first, the reply last.
    for (let i = 1; i < order.length; i += 1) {
      expect(
        order[i - 1]!.compareDocumentPosition(order[i]!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(within(log).getAllByRole("listitem").at(-1)).toHaveTextContent(
      "A reply",
    );
  });

  it("Show older messages keeps focus while it reads, then hands it to the messages (r2 L5)", async () => {
    store.views[NATTAYA_ID] = {
      ...store.views[NATTAYA_ID]!,
      next_before: "cursor-1",
    };
    renderPage();
    const user = await openChat("nattaya.s");
    let answer: () => void = () => undefined;
    api.getInboxThread.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({
              ...store.views[NATTAYA_ID]!,
              messages: [
                message({
                  id: "m-older",
                  body: "My first message, last week.",
                  createdAt: new Date(now - 7 * 86_400_000).toISOString(),
                }),
              ],
              next_before: null,
            });
        }),
    );
    const log = within(chat("nattaya.s")).getByRole("log", {
      name: "Messages",
    });
    const older = within(log).getByRole("button", {
      name: "Show older messages",
    });
    await user.click(older);
    await waitFor(() => expect(older).toHaveAttribute("aria-disabled", "true"));
    expect(older).not.toBeDisabled();
    await user.click(older);
    expect(
      api.getInboxThread.mock.calls.filter(([, query]) => query?.before),
    ).toHaveLength(1);
    answer();
    await within(log).findByText("My first message, last week.");
    // The button is gone with the last older page: focus goes to the log.
    await waitFor(() => expect(document.activeElement).toBe(log));
  });

  it("Show older messages that fails says why under it, and stays (r5 L1)", async () => {
    store.views[NATTAYA_ID] = {
      ...store.views[NATTAYA_ID]!,
      next_before: "cursor-1",
    };
    renderPage();
    const user = await openChat("nattaya.s");
    const reads = api.getInboxThread.getMockImplementation()!;
    api.getInboxThread.mockImplementation(
      async (id: string, query?: { before?: string }) => {
        if (query?.before) throw apiError(500, "Internal server error");
        return reads(id, query);
      },
    );
    const pane = chat("nattaya.s");
    await user.click(
      within(pane).getByRole("button", { name: "Show older messages" }),
    );
    expect(await within(pane).findByRole("alert")).toHaveTextContent(
      "Could not load older messages. Internal server error",
    );
    expect(
      within(pane).getByRole("button", { name: "Show older messages" }),
    ).toBeInTheDocument();
  });
});

/**
 * Chats never close, so a chat grows without end, and it opens with up to
 * 50 messages (review r2, M1). The messages scroll in their own box, which
 * opens on the newest, with the reply box pinned under it.
 */
describe("a long chat", () => {
  it("scrolls the messages in their own box, which opens on the newest", async () => {
    const tall = vi
      .spyOn(Element.prototype, "scrollHeight", "get")
      .mockReturnValue(4000);
    try {
      renderPage();
      await openChat("nattaya.s");
      const pane = chat("nattaya.s");
      const log = within(pane).getByRole("log", { name: "Messages" });
      expect(log).toHaveClass("min-h-0", "flex-1", "overflow-y-auto");
      // A box that scrolls takes focus, so the keyboard can scroll it too.
      expect(log).toHaveAttribute("tabindex", "0");
      await waitFor(() => expect(log.scrollTop).toBe(4000));
      expect(within(log).queryByRole("textbox", { name: "Reply" })).toBeNull();
      // The chat list and the member card scroll on their own as well.
      expect(
        screen.getByRole("list", { name: "All chats" }).parentElement,
      ).toHaveClass("overflow-y-auto");
      expect(member()).toHaveClass("overflow-y-auto");
    } finally {
      tall.mockRestore();
    }
  });

  it("follows new messages at the newest, and leaves an admin who scrolled up where they are", async () => {
    let height = 4000;
    const tall = vi
      .spyOn(Element.prototype, "scrollHeight", "get")
      .mockImplementation(() => height);
    try {
      const { client } = renderPage();
      const user = await openChat("nattaya.s");
      const pane = chat("nattaya.s");
      const log = within(pane).getByRole("log", { name: "Messages" });
      await waitFor(() => expect(log.scrollTop).toBe(4000));

      height = 4100;
      addMessage(
        NATTAYA_ID,
        message({
          id: "m-new-1",
          body: "Any news?",
          createdAt: new Date(now).toISOString(),
        }),
      );
      await client.invalidateQueries({ queryKey: threadKey(NATTAYA_ID) });
      await within(log).findByText("Any news?");
      await waitFor(() => expect(log.scrollTop).toBe(4100));

      // The admin scrolls up to read: the next message leaves them there.
      log.scrollTop = 200;
      fireEvent.scroll(log);
      height = 4200;
      addMessage(
        NATTAYA_ID,
        message({
          id: "m-new-2",
          body: "Hello?",
          createdAt: new Date(now).toISOString(),
        }),
      );
      await client.invalidateQueries({ queryKey: threadKey(NATTAYA_ID) });
      await within(log).findByText("Hello?");
      expect(log.scrollTop).toBe(200);

      // Their own reply takes them back to the newest.
      api.sendInboxReply.mockImplementationOnce(
        async (_id: string, body: { body: string }) => {
          addMessage(
            NATTAYA_ID,
            message({
              id: "m-new-3",
              direction: "outbound",
              body: body.body,
              createdAt: new Date(now).toISOString(),
            }),
          );
          return sendResult("m-new-3", "sent");
        },
      );
      height = 4300;
      await user.type(
        within(pane).getByRole("textbox", { name: "Reply" }),
        "On it.",
      );
      await user.click(
        within(pane).getByRole("button", { name: "Send reply" }),
      );
      await within(log).findByText("On it.");
      await waitFor(() => expect(log.scrollTop).toBe(4300));
    } finally {
      tall.mockRestore();
    }
  });
});

describe("1H A member who clicked quick answers", () => {
  it("draws the topic and each quick answer as plain lines", async () => {
    renderPage();
    await openChat("arthit.k");
    const log = within(chat("arthit.k")).getByRole("log", { name: "Messages" });
    const lines = within(log)
      .getAllByRole("listitem")
      .map((item) => item.textContent ?? "");
    expect(lines[0]).toMatch(/^Topic picked: Account · /);
    expect(lines[1]).toMatch(/^Clicked quick answer · /);
    expect(lines[2]).toMatch(/^Clicked quick answer · /);
    expect(lines[3]).toContain("I can’t change my phone number.");
    // The quick answers' own words are not drawn as team bubbles.
    expect(log).not.toHaveTextContent("Coupons apply at checkout.");
  });
});

describe("1I Waiting", () => {
  it("asks for the members waiting on the team and shows how long", async () => {
    url.params = { view: "waiting" };
    renderPage();
    const list = await screen.findByRole("list", { name: "Waiting chats" });
    expect(api.getInboxThreads).toHaveBeenCalledWith(
      expect.objectContaining({ unanswered: "1" }),
    );
    expect(within(list).queryByRole("button", { name: /boss\.t/ })).toBeNull();
    const nattaya = within(list).getByRole("button", { name: /nattaya\.s/ });
    expect(nattaya).toHaveTextContent("3 h 12 m");
    expect(within(nattaya).getByText("3 h 12 m")).toHaveClass(
      "text-ggc-warning",
    );
    expect(screen.getByRole("link", { name: "Waiting" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("a channel view asks for its channel", async () => {
    url.params = { view: "line" };
    renderPage();
    await screen.findByRole("list", { name: "LINE chats" });
    expect(api.getInboxThreads).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "line_oa" }),
    );
  });
});

describe("1J Loading", () => {
  it("draws grey blocks while the chats load", async () => {
    api.getInboxThreads.mockImplementation(() => new Promise(() => undefined));
    const { container } = renderPage();
    expect(await screen.findByText("Loading chats")).toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByRole("list", { name: /chats$/ })).toBeNull();
  });
});

describe("1K No one is waiting", () => {
  it("says every member has an answer", async () => {
    url.params = { view: "waiting" };
    store.threads = [];
    renderPage();
    expect(await screen.findByText("No one is waiting.")).toBeInTheDocument();
    expect(screen.getByText("Every member has an answer")).toBeInTheDocument();
    expect(screen.getByText("New messages show up here.")).toBeInTheDocument();
  });
});

describe("1L Could not load", () => {
  it("draws Could not load with Try again, which reads again", async () => {
    api.getInboxThreads.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    expect(
      await screen.findByText(
        "Could not load the chats",
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    const calls = api.getInboxThreads.mock.calls.length;
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(api.getInboxThreads.mock.calls.length).toBeGreaterThan(calls),
    );
  });

  it("a 403 shows the server's words with no Try again", async () => {
    api.getInboxThreads.mockRejectedValue(apiError(403, "Forbidden resource"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Forbidden resource",
    );
    expect(screen.queryByText("Could not load the chats")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("stays while the list keeps failing: nothing reads it again until Try again (r5 M1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getInboxThreads.mockRejectedValue(
        apiError(500, "Internal server error"),
      );
      renderProd();
      // The app's own retry waits run out first: 1 s, 2 s, then 4 s.
      await vi.advanceTimersByTimeAsync(8_000);
      const board = await screen.findByRole("alert");
      expect(board).toHaveTextContent("Could not load the chats");
      const tryAgain = within(board).getByRole("button", { name: "Try again" });
      tryAgain.focus();
      const reads = api.getInboxThreads.mock.calls.length;
      // A minute in half-second steps: the board never turns back into
      // Loading, so Try again keeps focus and the alert is not said again.
      for (let step = 0; step < 120; step += 1) {
        await vi.advanceTimersByTimeAsync(500);
        expect(screen.queryByText("Loading chats")).toBeNull();
      }
      expect(screen.getByRole("alert")).toBe(board);
      expect(document.activeElement).toBe(tryAgain);
      expect(api.getInboxThreads.mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a 403 is sent once: the same read gets the same answer (r5 M1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getInboxThreads.mockRejectedValue(
        apiError(403, "Forbidden resource"),
      );
      renderProd();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Forbidden resource");
      await vi.advanceTimersByTimeAsync(61_000);
      expect(api.getInboxThreads).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("alert")).toBe(alert);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Try again hands focus to the list's title while it reads, never to the page (r5 M1)", async () => {
    api.getInboxThreads.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    await screen.findByText("Could not load the chats", {}, { timeout: 3000 });
    let answer: () => void = () => undefined;
    api.getInboxThreads.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          answer = () => reject(apiError(500, "Internal server error"));
        }),
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    const title = screen.getByRole("heading", { level: 2, name: "All" });
    // The board leaves while the list reads again.
    expect(await screen.findByText("Loading chats")).toBeInTheDocument();
    expect(document.activeElement).toBe(title);
    answer();
    expect(
      await screen.findByText(
        "Could not load the chats",
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(title);
    // Tab goes from the title to the search box, then to Try again.
    await user.tab();
    expect(document.activeElement).toBe(searchBox());
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Try again" }),
    );
  });

  it("the plain list is tried again on a 5xx before it says it could not load (r5 L1)", async () => {
    api.getInboxThreads.mockRejectedValueOnce(apiError(502, "Bad gateway"));
    renderPage();
    expect(await chatRow(/arthit\.k/)).toBeInTheDocument();
    expect(screen.queryByText("Could not load the chats")).toBeNull();
    expect(api.getInboxThreads).toHaveBeenCalledTimes(2);
  });

  it("a 403 on a later read takes the chats off the screen, as on a first read (r5 L5)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      await chatRow(/arthit\.k/);
      api.getInboxThreads.mockRejectedValue(
        apiError(403, "Forbidden resource"),
      );
      await vi.advanceTimersByTimeAsync(16_000);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Forbidden resource",
      );
      // The names and the newest words leave with the right to read them.
      expect(screen.queryByRole("list", { name: /chats$/ })).toBeNull();
      expect(screen.queryByText(/arthit\.k/)).toBeNull();
      expect(screen.queryByText(/Could not refresh the list/)).toBeNull();
      const reads = api.getInboxThreads.mock.calls.length;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(api.getInboxThreads.mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("1M In-app chat switched off", () => {
  it("says so on top; in-app chats lose the reply box, LINE keeps it", async () => {
    chatOn(false);
    renderPage();
    expect(
      await screen.findByText("In-app chat is switched off."),
    ).toBeInTheDocument();
    await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    expect(pane).toHaveTextContent("Replies in the app are off");
    expect(within(pane).queryByRole("textbox", { name: "Reply" })).toBeNull();
    await openChat("boss.t");
    expect(
      within(chat("boss.t")).getByRole("textbox", { name: "Reply" }),
    ).toHaveAttribute(
      "placeholder",
      "Each LINE reply counts as a paid LINE message. Reply on LINE as GoGoCash…",
    );
  });

  it("with the switch on there is no notice", async () => {
    renderPage();
    await chatRow(/arthit\.k/);
    await waitFor(() => expect(api.getFeatureStatus).toHaveBeenCalled());
    expect(screen.queryByText("In-app chat is switched off.")).toBeNull();
  });

  it("when the switch's state is unknown, the reply box stays (the server decides)", async () => {
    api.getFeatureStatus.mockResolvedValue({ features: [] });
    renderPage();
    await openChat("nattaya.s");
    await waitFor(() => expect(api.getFeatureStatus).toHaveBeenCalled());
    expect(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("In-app chat is switched off.")).toBeNull();
  });
});

describe("more chats", () => {
  it("says the list stops updating once more chats are shown, and Refresh reads it again", async () => {
    api.getInboxThreads.mockImplementation(
      async (query: Omit<AdminV2InboxListQuery, "paged">) =>
        query.cursor
          ? { items: [], next_cursor: null }
          : { ...listOf(query), next_cursor: "cursor-2" },
    );
    renderPage();
    await chatRow(/arthit\.k/);
    expect(screen.queryByText(/stops updating/)).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show more chats" }));
    expect(
      await screen.findByText(
        "This list stops updating while more chats are shown.",
      ),
    ).toBeInTheDocument();
    const reads = api.getInboxThreads.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Refresh list" }));
    await waitFor(() =>
      expect(api.getInboxThreads.mock.calls.length).toBeGreaterThan(reads),
    );
  });

  it("polls with one page, and stops once more chats are shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getInboxThreads.mockImplementation(
        async (query: Omit<AdminV2InboxListQuery, "paged">) =>
          query.cursor
            ? { items: [], next_cursor: null }
            : { ...listOf(query), next_cursor: "cursor-2" },
      );
      renderPage();
      await chatRow(/arthit\.k/);
      const first = api.getInboxThreads.mock.calls.length;
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() =>
        expect(api.getInboxThreads.mock.calls.length).toBeGreaterThan(first),
      );
      const user = userEvent.setup({
        advanceTimers: vi.advanceTimersByTime,
      });
      await user.click(screen.getByRole("button", { name: "Show more chats" }));
      await screen.findByText(
        "This list stops updating while more chats are shown.",
      );
      const shown = api.getInboxThreads.mock.calls.length;
      // Polling now would re-read every loaded page, twice a poll.
      await vi.advanceTimersByTimeAsync(31_000);
      expect(api.getInboxThreads.mock.calls.length).toBe(shown);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Show more chats and Refresh list keep focus while they read (r2 L5)", async () => {
    const pim = thread(now, {
      id: "66e91b07c2d4f8a1b3c5e7b1",
      gogocashUserId: "66e91b07c2d4f8a1b3c5e7b4",
      memberName: { displayName: "pim.p", source: "username" },
    });
    let answer: () => void = () => undefined;
    api.getInboxThreads.mockImplementation(
      async (query: Omit<AdminV2InboxListQuery, "paged">) =>
        query.cursor
          ? new Promise((resolve) => {
              answer = () => resolve({ items: [pim], next_cursor: null });
            })
          : { ...listOf(query), next_cursor: "cursor-2" },
    );
    renderPage();
    await chatRow(/arthit\.k/);
    const user = userEvent.setup();
    const pageReads = (next: boolean) =>
      api.getInboxThreads.mock.calls.filter(([query]) =>
        next ? query.cursor : !query.cursor,
      ).length;
    const more = screen.getByRole("button", { name: "Show more chats" });
    await user.click(more);
    await waitFor(() => expect(more).toHaveAttribute("aria-disabled", "true"));
    expect(more).not.toBeDisabled();
    // A second press while it reads is ignored.
    await user.click(more);
    expect(pageReads(true)).toBe(1);
    answer();
    // The last page is in, so the button goes: focus moves to the first new
    // chat, not to the page.
    await waitFor(async () =>
      expect(document.activeElement).toBe(await chatRow(/pim\.p/)),
    );

    const refresh = screen.getByRole("button", { name: "Refresh list" });
    await user.click(refresh);
    await waitFor(() =>
      expect(refresh).toHaveAttribute("aria-disabled", "true"),
    );
    expect(refresh).not.toBeDisabled();
    const firstPageReads = pageReads(false);
    await user.click(refresh);
    expect(pageReads(false)).toBe(firstPageReads);
    answer();
    await waitFor(() => expect(refresh).not.toHaveAttribute("aria-disabled"));
    expect(document.activeElement).toBe(refresh);
  });

  it("Show more chats that fails says why under the chats, and stays (r4 M1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let holdPoll = false;
      let answerPoll: () => void = () => undefined;
      api.getInboxThreads.mockImplementation(
        async (query: Omit<AdminV2InboxListQuery, "paged">) => {
          if (query.cursor) throw apiError(500, "Internal server error");
          const page = { ...listOf(query), next_cursor: "cursor-2" };
          if (!holdPoll) return page;
          return new Promise((resolve) => {
            answerPoll = () => resolve(page);
          });
        },
      );
      renderPage();
      await chatRow(/arthit\.k/);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(screen.getByRole("button", { name: "Show more chats" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Could not load more chats. Internal server error",
      );
      const more = screen.getByRole("button", { name: "Show more chats" });
      expect(more).not.toHaveAttribute("aria-disabled");
      expect(await chatRow(/arthit\.k/)).toBeInTheDocument();
      // The list's next 15 s read has not failed: while it runs, the column
      // still says what did.
      holdPoll = true;
      const firstPages = () =>
        api.getInboxThreads.mock.calls.filter(([query]) => !query.cursor)
          .length;
      const before = firstPages();
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() => expect(firstPages()).toBeGreaterThan(before));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not load more chats.",
      );
      expect(screen.queryByText(/Could not refresh the list/)).toBeNull();
      answerPoll();
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  it("after a failed poll, Show more chats still reading is not said to have failed (r4 M1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let failPoll = false;
      let failMore = false;
      let rejectMore: () => void = () => undefined;
      api.getInboxThreads.mockImplementation(
        async (query: Omit<AdminV2InboxListQuery, "paged">) => {
          if (query.cursor) {
            if (failMore) throw apiError(500, "Internal server error");
            return new Promise((_resolve, reject) => {
              rejectMore = () => reject(apiError(500, "Internal server error"));
            });
          }
          if (failPoll) throw apiError(502, "Bad gateway");
          return { ...listOf(query), next_cursor: "cursor-2" };
        },
      );
      renderPage();
      await chatRow(/arthit\.k/);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      failPoll = true;
      await vi.advanceTimersByTimeAsync(16_000);
      expect(
        await screen.findByText("Could not refresh the list. Bad gateway"),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Show more chats" }));
      await screen.findByText("Loading more chats…");
      expect(
        screen.getByText("Could not refresh the list. Bad gateway"),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Could not load more chats/)).toBeNull();
      failMore = true;
      rejectMore();
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Could not load more chats. Internal server error",
      );
      expect(screen.queryByText(/Could not refresh the list/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Refresh list that fails says why, and the chats stay (r4 M1)", async () => {
    let fail = false;
    api.getInboxThreads.mockImplementation(
      async (query: Omit<AdminV2InboxListQuery, "paged">) => {
        if (fail) throw apiError(500, "Internal server error");
        return query.cursor
          ? { items: [], next_cursor: null }
          : { ...listOf(query), next_cursor: "cursor-2" };
      },
    );
    renderPage();
    await chatRow(/arthit\.k/);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show more chats" }));
    await screen.findByText(
      "This list stops updating while more chats are shown.",
    );
    fail = true;
    await user.click(screen.getByRole("button", { name: "Refresh list" }));
    expect(
      await screen.findByText(
        "Could not refresh the list. Internal server error",
      ),
    ).toHaveAttribute("role", "status");
    expect(await chatRow(/arthit\.k/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Refresh list" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Could not load the chats")).toBeNull();
  });
});

describe("roles", () => {
  it("a viewer reads every chat with no menu, reply, note box or link step", async () => {
    perms.apiRole = "viewer";
    perms.granted = new Set(["inbox:view"]);
    renderPage();
    await openChat("nattaya.s");
    const pane = chat("nattaya.s");
    expect(pane).toHaveTextContent("You can read this chat.");
    expect(screen.queryByRole("button", { name: /^More/ })).toBeNull();
    expect(within(pane).queryByRole("textbox", { name: "Reply" })).toBeNull();
    expect(await within(member()).findByText(NOTE.text)).toBeInTheDocument();
    expect(
      within(member()).queryByRole("button", { name: "Save note" }),
    ).toBeNull();
    expect(
      within(member()).queryByRole("button", { name: "Delete note" }),
    ).toBeNull();
    await openChat("LINE chat");
    expect(member()).toHaveTextContent("Not linked to a member yet.");
    expect(within(member()).queryByRole("textbox")).toBeNull();
    // A viewer opening an unread chat changes nothing.
    expect(api.markInboxThreadRead).not.toHaveBeenCalled();
  });

  it("the Accountant ranks as viewer: no changes, even with inbox:manage", async () => {
    perms.apiRole = "accountant";
    perms.granted = new Set(["inbox:view", "inbox:manage"]);
    renderPage();
    await openChat("nattaya.s");
    expect(screen.queryByRole("button", { name: /^More/ })).toBeNull();
  });

  it("a custom role with Reply in customer inbox can change chats", async () => {
    perms.apiRole = "inbox_team";
    perms.granted = new Set(["inbox:view", "inbox:manage"]);
    renderPage();
    await openChat("nattaya.s");
    expect(screen.getByRole("button", { name: /^More/ })).toBeInTheDocument();
  });

  it("a Support admin without Reply in customer inbox cannot", async () => {
    perms.apiRole = "support";
    perms.granted = new Set(["inbox:view"]);
    renderPage();
    await openChat("nattaya.s");
    expect(screen.queryByRole("button", { name: /^More/ })).toBeNull();
  });
});

describe("search", () => {
  it("searches the list after typing stops; the count never gets the words", async () => {
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    await user.type(
      screen.getByRole("searchbox", { name: "Search chats" }),
      "boss",
    );
    await waitFor(() =>
      expect(api.getInboxThreads).toHaveBeenCalledWith(
        expect.objectContaining({ search: "boss" }),
      ),
    );
    // Each list search is a logged read: none goes out per letter.
    for (const partial of ["b", "bo", "bos"]) {
      expect(api.getInboxThreads).not.toHaveBeenCalledWith(
        expect.objectContaining({ search: partial }),
      );
    }
    const list = await screen.findByRole("list", { name: "All chats" });
    await waitFor(() =>
      expect(within(list).getAllByRole("button")).toHaveLength(1),
    );
    // `/summary?search=` writes no access-log row (#5295 review, L2), so the
    // words go to the list only, whose read is logged. All keeps its count.
    expect(api.getCustomerInboxSummary).toHaveBeenCalled();
    for (const call of api.getCustomerInboxSummary.mock.calls) {
      expect(call[0] ?? {}).not.toHaveProperty("search");
    }
    expect(screen.getByRole("link", { name: "All (24)" })).toBeInTheDocument();
  });

  it("a search the server cannot answer (500) is tried once more, then board 1L in the list column (r4 L1, M2)", async () => {
    let fail = true;
    api.getInboxThreads.mockImplementation(async (query) => {
      if (query.search && fail) throw apiError(500, "Internal server error");
      return listOf(query);
    });
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    await user.type(searchBox(), "boss");
    expect(
      await screen.findByText(
        "Could not load the chats",
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    // A 500 may clear, so it is tried once more, soon. Not 4 times over 7 s:
    // each try is a logged read the server may run for its whole 5 s cap.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(searchCalls()).toHaveLength(2);
    // The search box stays with its words, so the admin can change them.
    expect(searchBox()).toHaveValue("boss");
    fail = false;
    await user.click(screen.getByRole("button", { name: /Try again/ }));
    const list = await screen.findByRole("list", { name: "All chats" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
  });

  it("a search the server cannot answer is not sent again while board 1L shows (r5 M1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getInboxThreads.mockImplementation(async (query) => {
        if (query.search) throw apiError(500, "Internal server error");
        return listOf(query);
      });
      renderProd();
      await chatRow(/arthit\.k/);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.type(searchBox(), "boss");
      // The pause after typing, then one more try half a second later.
      expect(
        await screen.findByText(
          "Could not load the chats",
          {},
          { timeout: 3000 },
        ),
      ).toBeInTheDocument();
      expect(searchCalls()).toHaveLength(2);
      // Each search is a logged read the server may run for its whole 5 s
      // cap: the board stays, and the search waits for the admin.
      await vi.advanceTimersByTimeAsync(46_000);
      expect(searchCalls()).toHaveLength(2);
      expect(screen.getByText("Could not load the chats")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a search the server refuses (400) is sent once (r5 L1)", async () => {
    api.getInboxThreads.mockImplementation(async (query) => {
      if (query.search) throw apiError(400, ADMIN_V2_INBOX_SEARCH_MESSAGE);
      return listOf(query);
    });
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    await user.type(searchBox(), "boss");
    await screen.findByRole("alert", {}, { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(searchCalls()).toHaveLength(1);
  });

  it("the admin proxy's own 503 on a search is a fault, not the time cap (r4 L1)", async () => {
    api.getInboxThreads.mockImplementation(async (query) => {
      if (query.search) {
        throw {
          status: 503,
          data: { message: PROXY_UNAVAILABLE, code: "upstream_missing" },
        };
      }
      return listOf(query);
    });
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    await user.type(searchBox(), "boss");
    expect(
      await screen.findByText(
        "Could not load the chats",
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(PROXY_UNAVAILABLE)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE),
    ).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(searchCalls()).toHaveLength(2);
  });

  it("a searched list's next page past the time cap says why, and is sent once (r4 M1)", async () => {
    let pageTwo = 0;
    api.getInboxThreads.mockImplementation(
      async (query: Omit<AdminV2InboxListQuery, "paged">) => {
        if (query.cursor) {
          pageTwo += 1;
          throw apiError(503, ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE);
        }
        return { ...listOf(query), next_cursor: "cursor-2" };
      },
    );
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    await user.type(searchBox(), "boss");
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "All chats" })).getAllByRole(
          "button",
        ),
      ).toHaveLength(1),
    );
    await user.click(screen.getByRole("button", { name: "Show more chats" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Could not load more chats. ${ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE}`,
    );
    expect(pageTwo).toBe(1);
    // It is not read again by itself either: the column says so.
    expect(
      screen.getByText("This list stops updating until the search changes."),
    ).toBeInTheDocument();
    expect(await chatRow(/boss\.t/)).toBeInTheDocument();
  });

  it("a searched list whose poll runs past the time cap keeps its chats, says why, and offers Refresh list (r4 M1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let fail = false;
      api.getInboxThreads.mockImplementation(async (query) => {
        if (query.search && fail) {
          throw apiError(503, ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE);
        }
        return listOf(query);
      });
      renderPage();
      await chatRow(/arthit\.k/);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.type(searchBox(), "boss");
      await waitFor(() =>
        expect(
          within(screen.getByRole("list", { name: "All chats" })).getAllByRole(
            "button",
          ),
        ).toHaveLength(1),
      );
      fail = true;
      const before = searchCalls().length;
      await vi.advanceTimersByTimeAsync(16_000);
      expect(
        await screen.findByText(
          `Could not refresh the list. ${ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE}`,
        ),
      ).toHaveAttribute("role", "status");
      expect(
        screen.getByText("This list stops updating until the search changes."),
      ).toBeInTheDocument();
      // The reason does not replace the chats the search found.
      expect(await chatRow(/boss\.t/)).toBeInTheDocument();
      expect(searchCalls()).toHaveLength(before + 1);
      // A new match on the server: the list stays as it is until the admin
      // asks, and Refresh list reads it.
      store.threads = [bossN(), ...store.threads];
      fail = false;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(searchCalls()).toHaveLength(before + 1);
      await user.click(screen.getByRole("button", { name: "Refresh list" }));
      expect(await chatRow(/boss\.n/)).toBeInTheDocument();
      expect(screen.queryByText(/stops updating/)).toBeNull();
      expect(screen.queryByText(/Could not refresh the list/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a search past the time cap is not sent again when the open chat is marked read (r4 L2)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // Each failed mark-read is tried again at the chat's next read, and
      // reads the lists again (r3 L3): never this search.
      api.markInboxThreadRead.mockRejectedValue(
        apiError(500, "Internal server error"),
      );
      api.getInboxThreads.mockImplementation(async (query) => {
        if (query.search) {
          throw apiError(503, ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE);
        }
        return listOf(query);
      });
      renderPage();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await chatRow(/arthit\.k/));
      await screen.findByRole("heading", { level: 2, name: "arthit.k" });
      await user.type(searchBox(), "zzz");
      await screen.findByText(
        ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
        {},
        { timeout: 3000 },
      );
      const searched = searchCalls().length;
      const marks = api.markInboxThreadRead.mock.calls.length;
      const counts = api.getCustomerInboxSummary.mock.calls.length;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(api.markInboxThreadRead.mock.calls.length).toBeGreaterThan(marks);
      expect(searchCalls()).toHaveLength(searched);
      // No count turns on read or unread: a failing mark-read every 10 s
      // does not read the five counts every 10 s either (r4 L3).
      expect(api.getCustomerInboxSummary.mock.calls.length).toBe(counts);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a search the server refuses (400) stays in the list column with its words", async () => {
    api.getInboxThreads.mockImplementation(async (query) => {
      if (query.search) throw apiError(400, ADMIN_V2_INBOX_SEARCH_MESSAGE);
      return listOf(query);
    });
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    await user.type(
      screen.getByRole("searchbox", { name: "Search chats" }),
      "boss",
    );
    expect(
      await screen.findByRole("alert", {}, { timeout: 3000 }),
    ).toHaveTextContent(ADMIN_V2_INBOX_SEARCH_MESSAGE);
    expect(screen.queryByText("Could not load the chats")).toBeNull();
    // The search never ran, so the right pane says nothing of a match (r3 L1).
    expect(screen.queryByText(/No chat matches this search/)).toBeNull();
    expect(screen.queryByText(/Check the spelling/)).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search chats" })).toHaveValue(
      "boss",
    );
  });

  it("a search past the server's time cap keeps the page and says why", async () => {
    api.getInboxThreads.mockImplementation(async (query) => {
      if (query.search)
        throw apiError(503, ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE);
      return listOf(query);
    });
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    await user.type(
      screen.getByRole("searchbox", { name: "Search chats" }),
      "mew",
    );
    expect(
      await screen.findByText(
        ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
        {},
        {
          timeout: 3000,
        },
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Could not load the chats")).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search chats" })).toHaveValue(
      "mew",
    );
    expect(screen.queryByText(/No chat matches this search/)).toBeNull();
    expect(screen.queryByText(/Check the spelling/)).toBeNull();
  });

  it("a search past the time cap is sent once: it is the server's answer (r3 M1)", async () => {
    api.getInboxThreads.mockImplementation(async (query) => {
      if (query.search)
        throw apiError(503, ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE);
      return listOf(query);
    });
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    await user.type(
      screen.getByRole("searchbox", { name: "Search chats" }),
      "mew",
    );
    await screen.findByText(
      ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
      {},
      { timeout: 3000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Each try runs to the server's 5 s cap: one search, one scan.
    expect(
      api.getInboxThreads.mock.calls.filter(([query]) => query.search),
    ).toHaveLength(1);
  });

  it("a search past the time cap is not read again every 15 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getInboxThreads.mockImplementation(async (query) => {
        if (query.search) {
          throw apiError(503, ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE);
        }
        return listOf(query);
      });
      renderPage();
      await chatRow(/arthit\.k/);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.type(
        screen.getByRole("searchbox", { name: "Search chats" }),
        "mew",
      );
      await screen.findByText(
        ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
        {},
        { timeout: 3000 },
      );
      const searched = () =>
        api.getInboxThreads.mock.calls.filter(([query]) => query.search).length;
      const before = searched();
      // Each search is a logged read that ran 5 s on the server.
      await vi.advanceTimersByTimeAsync(31_000);
      expect(searched()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a search with no match offers Clear filters, which brings every chat back", async () => {
    renderPage();
    const user = userEvent.setup();
    await chatRow(/arthit\.k/);
    const box = screen.getByRole("searchbox", { name: "Search chats" });
    await user.type(box, "nobody");
    expect(
      await screen.findByText(
        "No chat matches this search",
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(box).toHaveValue("");
    expect(await chatRow(/arthit\.k/)).toBeInTheDocument();
    // The empty state is gone: focus goes back to the search box.
    expect(document.activeElement).toBe(box);
  });

  it("over 100 characters nothing is sent and the box says why", async () => {
    renderPage();
    await chatRow(/arthit\.k/);
    const box = screen.getByRole("searchbox", { name: "Search chats" });
    const user = userEvent.setup();
    await user.click(box);
    await user.paste("x".repeat(101));
    expect(
      await screen.findByText(ADMIN_V2_INBOX_SEARCH_MESSAGE),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(api.getInboxThreads).not.toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.anything() }),
    );
  });

  it("over 100 characters the list keeps the last search the server can take (r1 L5)", async () => {
    renderPage();
    await chatRow(/arthit\.k/);
    const user = userEvent.setup();
    const box = screen.getByRole("searchbox", { name: "Search chats" });
    await user.type(box, "boss");
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "All chats" })).getAllByRole(
          "button",
        ),
      ).toHaveLength(1),
    );
    await user.paste("x".repeat(100));
    expect(
      await screen.findByText(ADMIN_V2_INBOX_SEARCH_MESSAGE),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(
      within(screen.getByRole("list", { name: "All chats" })).getAllByRole(
        "button",
      ),
    ).toHaveLength(1);
    // Back under the cap, the new words are searched.
    await user.clear(box);
    await user.type(box, "nattaya");
    await waitFor(() =>
      expect(api.getInboxThreads).toHaveBeenCalledWith(
        expect.objectContaining({ search: "nattaya" }),
      ),
    );
  });
});

describe("a list read that fails keeps the open chat (r4 M2)", () => {
  it("a search that fails keeps the open chat, the reply being typed and the search box", async () => {
    let fail = true;
    api.getInboxThreads.mockImplementation(async (query) => {
      if (query.search && fail) throw apiError(500, "Internal server error");
      return listOf(query);
    });
    renderPage();
    const user = await openChat("nattaya.s");
    const words = "Hi Nattaya, I checked order 2410186XK3 and";
    await user.type(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
      words,
    );
    await user.type(searchBox(), "boss");
    expect(
      await screen.findByText(
        "Could not load the chats",
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    expect(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
    ).toHaveValue(words);
    expect(searchBox()).toHaveValue("boss");
    // The words can change: cleared, the list is every chat again.
    await user.clear(searchBox());
    expect(await chatRow(/arthit\.k/)).toBeInTheDocument();
    await user.type(searchBox(), "boss");
    await screen.findByText("Could not load the chats", {}, { timeout: 3000 });
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await chatRow(/boss\.t/)).toBeInTheDocument();
    expect(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
    ).toHaveValue(words);
  });

  it("a view whose first read fails keeps the open chat and the reply being typed", async () => {
    let fail = true;
    api.getInboxThreads.mockImplementation(
      async (query: Omit<AdminV2InboxListQuery, "paged">) => {
        if (query.unanswered === "1" && fail) {
          throw apiError(502, "Bad gateway");
        }
        return listOf(query);
      },
    );
    const { client, rerender } = renderPage();
    const user = await openChat("nattaya.s");
    const words = "Hi Nattaya, the partner confirmed";
    await user.type(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
      words,
    );
    url.params = { view: "waiting" };
    rerender(
      <QueryClientProvider client={client}>
        <CustomerInboxPage />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText(
        "Could not load the chats",
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    expect(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
    ).toHaveValue(words);
    expect(searchBox()).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("list", { name: "Waiting chats" }),
    ).toBeInTheDocument();
    expect(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
    ).toHaveValue(words);
  });

  it("a change does not read again a list that never answered: board 1L stays (r5 M1)", async () => {
    api.getInboxThreads.mockImplementation(async (query) => {
      if (query.search) throw apiError(500, "Internal server error");
      return listOf(query);
    });
    renderPage();
    const user = await openChat("nattaya.s");
    await user.type(searchBox(), "boss");
    const board = await screen.findByText(
      "Could not load the chats",
      {},
      { timeout: 3000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const searched = searchCalls().length;
    await user.click(
      within(await openMenu(user)).getByRole("menuitem", {
        name: "Mark as following",
      }),
    );
    await screen.findByText("Marked as following");
    await new Promise((resolve) => setTimeout(resolve, 50));
    // It waits for Try again or new words, as it does for the 15 s poll.
    expect(searchCalls()).toHaveLength(searched);
    expect(screen.getByText("Could not load the chats")).toBe(board);
  });

  it("each chat keeps its own unsent reply when the admin opens another", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    await user.type(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
      "Checking your order now.",
    );
    await openChat("arthit.k");
    expect(
      within(chat("arthit.k")).getByRole("textbox", { name: "Reply" }),
    ).toHaveValue("");
    await openChat("nattaya.s");
    expect(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
    ).toHaveValue("Checking your order now.");
  });
});

describe("notes for admins", () => {
  it("saves a note and reads the notes again", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const card = member();
    await within(card).findByText(NOTE.text);
    await user.type(
      within(card).getByRole("textbox", { name: "Note for other admins" }),
      "Called her back on 26/10.",
    );
    await user.click(within(card).getByRole("button", { name: "Save note" }));
    expect(api.addInboxNote).toHaveBeenCalledWith(NATTAYA_USER, {
      text: "Called her back on 26/10.",
    });
    expect(
      await within(card).findByText("Called her back on 26/10."),
    ).toBeInTheDocument();
    expect(await screen.findByText("Note saved")).toBeInTheDocument();
  });

  it("deletes a note after asking, and focus stays on the page", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const card = member();
    await within(card).findByText(NOTE.text);
    const bin = within(card).getByRole("button", { name: "Delete note" });
    // Every box and button is 36px (D1), the bin too (r1 L4).
    expect(bin).toHaveClass("h-9", "w-9");
    await user.click(bin);
    const dialog = await screen.findByRole("dialog", {
      name: "Delete this note?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Delete note" }),
    );
    expect(api.deleteInboxNote).toHaveBeenCalledWith(NATTAYA_USER, "note_1");
    await waitFor(() => expect(within(card).queryByText(NOTE.text)).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(card).getByRole("heading", { name: "Notes for admins" }),
      ),
    );
  });

  it("a note delete with no clear answer reads the notes again (r3 L4)", async () => {
    api.deleteInboxNote.mockRejectedValue(apiError(504, "Gateway timeout"));
    renderPage();
    const user = await openChat("nattaya.s");
    const card = member();
    await within(card).findByText(NOTE.text);
    const reads = api.getInboxNotes.mock.calls.length;
    await user.click(within(card).getByRole("button", { name: "Delete note" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Delete this note?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Delete note" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "may have been saved",
    );
    expect(api.getInboxNotes.mock.calls.length).toBeGreaterThan(reads);
  });

  it("Send reply, Save note and Delete note keep focus while another change runs (r3 L2)", async () => {
    // The chat comes back unread: opening it marks it read, held here.
    patchThread(NATTAYA_ID, { unread: true });
    let finish: () => void = () => undefined;
    api.markInboxThreadRead.mockImplementation(
      (id: string) =>
        new Promise<void>((resolve) => {
          finish = () => {
            patchThread(id, { unread: false });
            resolve();
          };
        }),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    const card = member();
    await within(card).findByText(NOTE.text);
    await user.type(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
      "Checking now.",
    );
    await user.type(
      within(card).getByRole("textbox", { name: "Note for other admins" }),
      "Called her back.",
    );
    await waitFor(() =>
      expect(api.markInboxThreadRead).toHaveBeenCalledWith(NATTAYA_ID),
    );
    const send = within(chat("nattaya.s")).getByRole("button", {
      name: "Send reply",
    });
    const save = within(card).getByRole("button", { name: "Save note" });
    const bin = within(card).getByRole("button", { name: "Delete note" });
    // A disabled button would drop focus to the page.
    for (const button of [send, save, bin]) {
      await waitFor(() =>
        expect(button).toHaveAttribute("aria-disabled", "true"),
      );
      expect(button).not.toBeDisabled();
    }
    send.focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(send);
    await user.click(save);
    await user.click(bin);
    expect(api.sendInboxReply).not.toHaveBeenCalled();
    expect(api.addInboxNote).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    finish();
    for (const button of [send, save, bin]) {
      await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
    }
  });

  it("a note over 1000 characters is not sent, and the box says why", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const card = member();
    await within(card).findByText(NOTE.text);
    await user.click(
      within(card).getByRole("textbox", { name: "Note for other admins" }),
    );
    await user.paste("x".repeat(1001));
    await user.click(within(card).getByRole("button", { name: "Save note" }));
    expect(
      await within(card).findByText(ADMIN_V2_INBOX_NOTE_MESSAGE),
    ).toBeInTheDocument();
    expect(api.addInboxNote).not.toHaveBeenCalled();
  });

  it("a note of exactly 1000 characters is sent (r4 L5)", async () => {
    renderPage();
    const user = await openChat("nattaya.s");
    const card = member();
    await within(card).findByText(NOTE.text);
    await user.click(
      within(card).getByRole("textbox", { name: "Note for other admins" }),
    );
    await user.paste("x".repeat(1000));
    await user.click(within(card).getByRole("button", { name: "Save note" }));
    expect(await screen.findByText("Note saved")).toBeInTheDocument();
    expect(api.addInboxNote).toHaveBeenCalledWith(NATTAYA_USER, {
      text: "x".repeat(1000),
    });
  });

  it("a 403 on the notes shows the server's words with no Try again", async () => {
    api.getInboxNotes.mockRejectedValue(
      apiError(403, "Notes are outside your countries."),
    );
    renderPage();
    await openChat("nattaya.s");
    expect(await within(member()).findByRole("alert")).toHaveTextContent(
      "Notes are outside your countries.",
    );
    expect(
      within(member()).queryByRole("button", { name: /Try again/ }),
    ).toBeNull();
  });
});

describe("parts that wait on the server (#4273's later slices)", () => {
  it("on the real API, notes and saved replies render and photos still wait", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    renderPage();
    const user = await openChat("nattaya.s");
    const card = member();
    expect(await within(card).findByText(NOTE.text)).toBeInTheDocument();
    expect(within(card).queryByText("Waiting on the server")).toBeNull();
    expect(
      within(card).getByRole("button", { name: "Save note" }),
    ).toBeInTheDocument();
    expect(api.getInboxNotes).toHaveBeenCalledWith(NATTAYA_USER);

    const pane = chat("nattaya.s");
    expect(
      within(pane).getByRole("button", { name: "Saved replies" }),
    ).toBeEnabled();
    expect(
      within(pane).queryByRole("button", {
        name: "Saved replies (waiting on the server)",
      }),
    ).toBeNull();
    expect(api.getSavedReplies).toHaveBeenCalled();
    await user.click(
      within(pane).getByRole("button", { name: "Saved replies" }),
    );
    await user.click(
      await within(pane).findByRole("button", { name: SAVED_REPLY.title }),
    );
    expect(within(pane).getByRole("textbox", { name: "Reply" })).toHaveValue(
      SAVED_REPLY.body,
    );

    const log = within(pane).getByRole("log");
    expect(log).toHaveTextContent("Waiting on the server");
    expect(
      within(log).queryByRole("button", { name: "Open photo" }),
    ).toBeNull();
    expect(
      within(pane).getByRole("button", {
        name: "Add a photo (waiting on the server)",
      }),
    ).toBeDisabled();
    expect(api.getInboxPhotoLink).not.toHaveBeenCalled();
    expect(screen.queryByText("Sample data")).toBeNull();
  });

  it("on the real API a viewer sees the notes and no note box", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    perms.apiRole = "viewer";
    perms.granted = new Set(["inbox:view"]);
    renderPage();
    await openChat("nattaya.s");
    const card = member();
    expect(card).toHaveTextContent("Notes for admins");
    expect(await within(card).findByText(NOTE.text)).toBeInTheDocument();
    expect(within(card).queryByText("Waiting on the server")).toBeNull();
    expect(card.querySelector("textarea")).toBeNull();
    expect(card).not.toHaveTextContent("Save note");
  });

  it("on the mock, a member's photo opens through its short link", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    api.getInboxPhotoLink.mockResolvedValue({
      url: "https://files.example.com/receipt.jpg",
      expiresAt: new Date(now + 300_000).toISOString(),
    });
    renderPage();
    const user = await openChat("nattaya.s");
    await user.click(
      within(chat("nattaya.s")).getByRole("button", { name: "Open photo" }),
    );
    expect(api.getInboxPhotoLink).toHaveBeenCalledWith(
      NATTAYA_ID,
      "att_receipt_1",
    );
    expect(open).toHaveBeenCalledWith(
      "https://files.example.com/receipt.jpg",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("on the mock, an unsafe photo link is refused without opening a window", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    api.getInboxPhotoLink.mockResolvedValue({
      url: "javascript:alert(1)",
      expiresAt: new Date(now + 300_000).toISOString(),
    });
    try {
      renderPage();
      const user = await openChat("nattaya.s");
      const pane = chat("nattaya.s");
      await user.click(
        within(pane).getByRole("button", { name: "Open photo" }),
      );
      expect(await within(pane).findByRole("alert")).toHaveTextContent(
        "Could not open the photo. Invalid photo link.",
      );
      expect(open).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });

  it("on the mock, a photo link that fails says why (r5 L1)", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    api.getInboxPhotoLink.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    try {
      renderPage();
      const user = await openChat("nattaya.s");
      const pane = chat("nattaya.s");
      await user.click(
        within(pane).getByRole("button", { name: "Open photo" }),
      );
      expect(await within(pane).findByRole("alert")).toHaveTextContent(
        "Could not open the photo. Internal server error",
      );
      expect(open).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });

  it("on the mock, a photo the server cannot open is greyed (r3 L4)", async () => {
    const view = store.views[NATTAYA_ID]!;
    store.views[NATTAYA_ID] = {
      ...view,
      messages: view.messages.map((row) =>
        row.id === "m-n5" ? { ...row, attachments: [] } : row,
      ),
    };
    renderPage();
    await openChat("nattaya.s");
    const log = within(chat("nattaya.s")).getByRole("log");
    expect(log).toHaveTextContent("Waiting on the server");
    expect(
      within(log).queryByRole("button", { name: "Open photo" }),
    ).toBeNull();
  });

  it("renders from a real-shape row that lacks the newer keys", async () => {
    const bare = thread(now, { id: ARTHIT_ID, status: "open" });
    for (const key of [
      "memberName",
      "lastMessage",
      "topic",
      "following",
      "alertsMuted",
      "block",
    ] as const) {
      delete (bare as Partial<AdminV2InboxThread>)[key];
    }
    store.threads = [bare];
    renderPage();
    const row = await chatRow(/In-app chat/);
    expect(row).toHaveTextContent("No message yet");
  });
});

describe("a late answer lands on its own chat", () => {
  it("a reply sent in one chat does not show in the next one opened", async () => {
    let finish: () => void = () => undefined;
    api.sendInboxReply.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          finish = () => reject(apiError(403, "Refused for Nattaya."));
        }),
    );
    renderPage();
    const user = await openChat("nattaya.s");
    await user.type(
      within(chat("nattaya.s")).getByRole("textbox", { name: "Reply" }),
      "Hi",
    );
    await user.click(
      within(chat("nattaya.s")).getByRole("button", { name: "Send reply" }),
    );
    await openChat("boss.t");
    finish();
    await waitFor(() => expect(api.sendInboxReply).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      within(chat("boss.t")).queryByText("Refused for Nattaya."),
    ).toBeNull();
    expect(BOSS_ID).not.toBe(NATTAYA_ID);
  });
});
