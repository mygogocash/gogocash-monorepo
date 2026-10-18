import { beforeEach, describe, expect, it, vi } from "vitest";

const bus = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (event: string, payload: unknown) => bus.track(event, payload),
}));

import { ApiError } from "@mobile/api/client";
import {
  EMPTY_SUPPORT_TIMELINE,
  applySupportMessagesPage,
  classifySupportSendError,
  mergeSupportMessages,
  newestIncomingMessageId,
  nextQueuedSupportMessage,
  parseSupportChatHome,
  parseSupportChatMessage,
  parseSupportChatMessagesPage,
  parseSupportChatSendResult,
  supportChatHomePath,
  supportChatMessagesPath,
  supportAfterPageFull,
  supportChatPollIntervalMs,
  supportHeadRefreshDue,
  supportOutboxReducer,
  supportSendBody,
  type SupportOutboxEntry,
} from "@mobile/chat/supportChatResource";
import {
  trackSupportChatOpened,
  trackSupportMessageFailed,
  trackSupportMessageSent,
  trackSupportSelfServeOutcome,
  trackSupportTopicSelected,
} from "@mobile/chat/supportChatTelemetry";

/*
 * S12 — the support thread's data layer (in-app support chat plan §5.3, §6.1):
 * untrusted-response parsing, the polling ladder, the ordered idempotent
 * outbox, timeline merging and the analytics payloads (no text, ever).
 */

const T0 = Date.parse("2026-09-27T03:00:00.000Z");
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

const message = (overrides: Record<string, unknown> = {}) => ({
  id: "m1",
  author: "support",
  kind: "text",
  body: "Hi, how can we help?",
  created_at: iso(0),
  delivery: "sent",
  ...overrides,
});

const thread = { state: "with_team", unread_count: 1, last_message_at: iso(0) };

beforeEach(() => {
  bus.track.mockReset();
});

describe("parsing (every response is untrusted)", () => {
  it("reads the home payload, drops unknown topics and ignores malformed hours", () => {
    expect(
      parseSupportChatHome({
        thread,
        topics: ["missing_cashback", "refund_everything", "coupon", "coupon"],
        support_hours: { open_now: true, next_open_at: null, label: "Mon–Fri, 09:00–18:00 (GMT+7)" },
        attachments_enabled: false,
      }),
    ).toEqual({
      thread,
      topics: ["missing_cashback", "coupon"],
      support_hours: { open_now: true, next_open_at: null, label: "Mon–Fri, 09:00–18:00 (GMT+7)" },
      attachments_enabled: false,
    });
    const noHours = parseSupportChatHome({
      thread: null,
      topics: [],
      support_hours: { open_now: "yes", label: "" },
      attachments_enabled: "true",
    });
    expect(noHours).toEqual({ thread: null, topics: [], support_hours: null, attachments_enabled: false });
    expect(parseSupportChatHome({ thread: { state: "vip", unread_count: 1, last_message_at: null } })).toBeNull();
    expect(parseSupportChatHome(null)).toBeNull();
  });

  it("keeps only allowlisted message fields and drops malformed messages", () => {
    const parsed = parseSupportChatMessage({
      ...message({ author: "support", kind: "auto_reply", system_code: "status_answer" }),
      context: {
        type: "missing_order",
        ref_id: "6512a1b2c3d4e5f6a7b8c9d0",
        snapshot: { shop_name: "Shopee", source_status: "pending", amount_minor: 1.5, currency: "THB", occurred_at: iso(0) },
      },
      sent_by_admin_id: "leak",
      provider_message_id: "leak",
    });
    expect(parsed).toEqual({
      id: "m1",
      author: "support",
      kind: "auto_reply",
      body: "Hi, how can we help?",
      system_code: "status_answer",
      created_at: iso(0),
      delivery: "sent",
      context: {
        type: "missing_order",
        ref_id: "6512a1b2c3d4e5f6a7b8c9d0",
        snapshot: { shop_name: "Shopee", source_status: "pending", amount_minor: null, currency: "THB", occurred_at: iso(0) },
      },
    });
    expect(parseSupportChatMessage(message({ author: "staff-alice" }))).toBeNull();
    expect(parseSupportChatMessage(message({ body: 42 }))).toBeNull();
    expect(parseSupportChatMessage(message({ created_at: "yesterday" }))).toBeNull();
    expect(parseSupportChatMessage(message({ system_code: "promise_refund" }))).not.toHaveProperty("system_code");
  });

  it("parses a page, dropping bad items but refusing bad cursors", () => {
    const page = parseSupportChatMessagesPage({
      items: [message(), { id: "" }, message({ id: "m2", author: "me", delivery: "seen" })],
      next_before: "b",
      latest: "l",
    });
    expect(page?.items.map((item) => item.id)).toEqual(["m1", "m2"]);
    expect(parseSupportChatMessagesPage({ items: [], next_before: 5, latest: null })).toBeNull();
    expect(parseSupportChatMessagesPage({ items: "x", next_before: null, latest: null })).toBeNull();
  });

  it("a send result needs both the message and the thread", () => {
    expect(parseSupportChatSendResult({ message: message({ author: "me" }), thread })).toEqual({
      message: parseSupportChatMessage(message({ author: "me" })),
      thread,
    });
    expect(parseSupportChatSendResult({ message: message(), thread: null })).toBeNull();
    expect(parseSupportChatSendResult({ thread })).toBeNull();
  });
});

describe("paths", () => {
  it("never sends both cursors and falls back to English", () => {
    expect(supportChatHomePath("th")).toBe("/support/chat?locale=th");
    expect(supportChatHomePath("ja")).toBe("/support/chat?locale=en");
    expect(supportChatMessagesPath({ limit: 30, locale: "vi" })).toBe(
      "/support/chat/messages?locale=vi&limit=30",
    );
    expect(supportChatMessagesPath({ after: "a+b/c", before: "zzz", limit: 50, locale: "en" })).toBe(
      "/support/chat/messages?locale=en&limit=50&after=a%2Bb%2Fc",
    );
    expect(supportChatMessagesPath({ before: "b", limit: 30, locale: "en" })).toBe(
      "/support/chat/messages?locale=en&limit=30&before=b",
    );
  });
});

describe("polling ladder (plan §6.1)", () => {
  it("4s for a minute after activity, then 10s, then 30s after five idle minutes", () => {
    expect(supportChatPollIntervalMs(0, true)).toBe(4_000);
    expect(supportChatPollIntervalMs(59_999, true)).toBe(4_000);
    expect(supportChatPollIntervalMs(60_000, true)).toBe(10_000);
    expect(supportChatPollIntervalMs(299_999, true)).toBe(10_000);
    expect(supportChatPollIntervalMs(300_000, true)).toBe(30_000);
    expect(supportChatPollIntervalMs(Number.NaN, true)).toBe(4_000);
  });

  it("stops entirely while the thread is unfocused or the app is in the background", () => {
    expect(supportChatPollIntervalMs(0, false)).toBe(false);
    expect(supportChatPollIntervalMs(600_000, false)).toBe(false);
  });
});

describe("timeline", () => {
  it("merges by id in server order, a later copy replacing an earlier one", () => {
    const a = parseSupportChatMessage(message({ id: "a", author: "me", created_at: iso(0) }))!;
    const b = parseSupportChatMessage(message({ id: "b", created_at: iso(1000) }))!;
    const seenA = { ...a, delivery: "seen" as const };
    expect(mergeSupportMessages([b], [a]).map((item) => item.id)).toEqual(["a", "b"]);
    expect(mergeSupportMessages([a, b], [seenA])[0]?.delivery).toBe("seen");
    expect(mergeSupportMessages([a, b], [a, b])).toHaveLength(2);
  });

  it("a repeat of messages already on screen (the API's after-poll overlap) changes nothing", () => {
    const a = parseSupportChatMessage(message({ id: "a", author: "me", created_at: iso(0) }))!;
    const b = parseSupportChatMessage(message({ id: "b", created_at: iso(1000) }))!;
    const existing = [a, b];
    // A fresh parse of the same JSON: equal content, new objects.
    const repeat = [parseSupportChatMessage(message({ id: "b", created_at: iso(1000) }))!];
    expect(mergeSupportMessages(existing, repeat)).toBe(existing);
    const timeline = { items: existing, nextBefore: null, latest: "L1", loaded: true };
    const after = applySupportMessagesPage(timeline, { items: repeat, next_before: null, latest: "L1" }, "after");
    expect(after.items).toBe(existing);
    // A real change (a "Seen" mark) still replaces the copy.
    const seenB = parseSupportChatMessage(message({ id: "b", created_at: iso(1000), delivery: "seen" }))!;
    expect(mergeSupportMessages(existing, [seenB])[1]).toBe(seenB);
  });

  it("the first head sets both cursors; after moves latest; before moves only the older cursor", () => {
    const head = applySupportMessagesPage(
      EMPTY_SUPPORT_TIMELINE,
      { items: [parseSupportChatMessage(message({ id: "a" }))!], next_before: "old", latest: "L1" },
      "head",
    );
    expect(head).toMatchObject({ loaded: true, nextBefore: "old", latest: "L1" });
    const after = applySupportMessagesPage(
      head,
      { items: [parseSupportChatMessage(message({ id: "b", created_at: iso(5) }))!], next_before: null, latest: "L2" },
      "after",
    );
    expect(after).toMatchObject({ nextBefore: "old", latest: "L2" });
    const empty = applySupportMessagesPage(after, { items: [], next_before: null, latest: "L2" }, "after");
    expect(empty.latest).toBe("L2");
    const older = applySupportMessagesPage(
      after,
      { items: [parseSupportChatMessage(message({ id: "z", created_at: iso(-5) }))!], next_before: null, latest: null },
      "before",
    );
    expect(older.items.map((item) => item.id)).toEqual(["z", "a", "b"]);
    expect(older).toMatchObject({ nextBefore: null, latest: "L2" });
  });

  it("a later head that does not overlap keeps latest, so the gap is still read", () => {
    const loaded = applySupportMessagesPage(
      EMPTY_SUPPORT_TIMELINE,
      { items: [parseSupportChatMessage(message({ id: "a" }))!], next_before: null, latest: "L1" },
      "head",
    );
    const gap = applySupportMessagesPage(
      loaded,
      { items: [parseSupportChatMessage(message({ id: "far", created_at: iso(99) }))!], next_before: "x", latest: "L9" },
      "head",
    );
    expect(gap.latest).toBe("L1");
    expect(gap.nextBefore).toBeNull();
  });

  it("re-reads the head for Seen marks only while an own message is unseen, at most every 30s", () => {
    const mine = [parseSupportChatMessage(message({ author: "me", delivery: "sent" }))!];
    const seen = [parseSupportChatMessage(message({ author: "me", delivery: "seen" }))!];
    expect(supportHeadRefreshDue(mine, 0, 30_000)).toBe(true);
    expect(supportHeadRefreshDue(mine, 10_000, 30_000)).toBe(false);
    expect(supportHeadRefreshDue(seen, 0, 30_000)).toBe(false);
  });

  it("an after page counts as full (more waiting) only for 50 unseen rows and a moved cursor, never for overlap repeats", () => {
    const rows = (prefix: string, count: number) =>
      Array.from(
        { length: count },
        (_, index) => parseSupportChatMessage(message({ id: `${prefix}${index}`, created_at: iso(index) }))!,
      );
    const known = rows("k", 60);
    const timeline = { items: known, nextBefore: null, latest: "L1", loaded: true };
    const page = (items: ReturnType<typeof rows>, latest: string | null) => ({ items, next_before: null, latest });
    // 60 repeats from just behind the cursor, nothing newer: the cursor stays.
    expect(supportAfterPageFull(timeline, page(known, "L1"), "L1")).toBe(false);
    // 60 repeats plus 10 new rows: the cursor moves, but only 10 were unseen.
    expect(supportAfterPageFull(timeline, page([...known, ...rows("n", 10)], "L2"), "L1")).toBe(false);
    // A full page of rows the screen did not have, cursor moved: read on.
    expect(supportAfterPageFull(timeline, page([...known, ...rows("n", 50)], "L2"), "L1")).toBe(true);
    // 50 unseen rows but the cursor did not move (or is unknown): not more waiting.
    expect(supportAfterPageFull(timeline, page(rows("n", 50), "L1"), "L1")).toBe(false);
    expect(supportAfterPageFull(timeline, page(rows("n", 50), null), "L1")).toBe(false);
  });

  it("finds the newest reply that is not the member's own", () => {
    expect(
      newestIncomingMessageId([
        parseSupportChatMessage(message({ id: "s1" }))!,
        parseSupportChatMessage(message({ id: "me1", author: "me" }))!,
      ]),
    ).toBe("s1");
    expect(newestIncomingMessageId([])).toBeNull();
  });
});

describe("outbox (optimistic, ordered, idempotent)", () => {
  const enqueue = (
    outbox: readonly SupportOutboxEntry[],
    id: string,
    body = `text ${id}`,
  ) => supportOutboxReducer(outbox, { type: "enqueue", clientMessageId: id, payload: { kind: "text", body }, now: T0 });

  it("sends in insertion order; a lost connection requeues without losing the place", () => {
    let outbox = enqueue(enqueue([], "A"), "B");
    expect(nextQueuedSupportMessage(outbox)?.clientMessageId).toBe("A");
    outbox = supportOutboxReducer(outbox, { type: "sending", clientMessageId: "A" });
    expect(nextQueuedSupportMessage(outbox)?.clientMessageId).toBe("B");
    outbox = supportOutboxReducer(outbox, { type: "requeue", clientMessageId: "A" });
    expect(nextQueuedSupportMessage(outbox)?.clientMessageId).toBe("A");
    expect(outbox.map((entry) => entry.clientMessageId)).toEqual(["A", "B"]);
    outbox = supportOutboxReducer(outbox, { type: "sent", clientMessageId: "A" });
    expect(nextQueuedSupportMessage(outbox)?.clientMessageId).toBe("B");
  });

  it("a retry reuses the same client_message_id and counts as a retry", () => {
    let outbox = enqueue([], "A");
    outbox = supportOutboxReducer(outbox, { type: "sending", clientMessageId: "A" });
    outbox = supportOutboxReducer(outbox, { type: "failed", clientMessageId: "A", code: "SERVER_ERROR" });
    expect(nextQueuedSupportMessage(outbox)).toBeNull();
    expect(outbox[0]).toMatchObject({ status: "failed", errorCode: "SERVER_ERROR", attempts: 1 });
    outbox = supportOutboxReducer(outbox, { type: "retry", clientMessageId: "A" });
    expect(outbox[0]).toMatchObject({ clientMessageId: "A", status: "queued", errorCode: null, attempts: 1 });
    expect(supportSendBody(outbox[0]!)).toEqual({ client_message_id: "A", kind: "text", body: "text A" });
    outbox = supportOutboxReducer(outbox, { type: "discard", clientMessageId: "A" });
    expect(outbox).toEqual([]);
  });

  it("a failure that stops the queue holds every later message until the member retries or deletes it", () => {
    const failedHead = (code: "RATE_LIMITED" | "SERVER_ERROR" | "SUPPORT_CHAT_PAUSED" | "UNKNOWN_ERROR" | "MESSAGE_TOO_LONG" | "CONTEXT_NOT_FOUND") => {
      let outbox = enqueue(enqueue([], "A"), "B");
      outbox = supportOutboxReducer(outbox, { type: "sending", clientMessageId: "A" });
      return supportOutboxReducer(outbox, { type: "failed", clientMessageId: "A", code });
    };
    // A refusal that would refuse the next message too keeps B waiting (order kept, no wasted request).
    for (const code of ["RATE_LIMITED", "SERVER_ERROR", "SUPPORT_CHAT_PAUSED", "UNKNOWN_ERROR"] as const) {
      expect(nextQueuedSupportMessage(failedHead(code))).toBeNull();
    }
    // A refusal of that one message alone does not hold the queue.
    expect(nextQueuedSupportMessage(failedHead("MESSAGE_TOO_LONG"))?.clientMessageId).toBe("B");
    expect(nextQueuedSupportMessage(failedHead("CONTEXT_NOT_FOUND"))?.clientMessageId).toBe("B");
    // Retry puts A back at the head; Delete releases B.
    const blocked = failedHead("RATE_LIMITED");
    expect(nextQueuedSupportMessage(supportOutboxReducer(blocked, { type: "retry", clientMessageId: "A" }))?.clientMessageId).toBe("A");
    expect(nextQueuedSupportMessage(supportOutboxReducer(blocked, { type: "discard", clientMessageId: "A" }))?.clientMessageId).toBe("B");
  });

  it("ignores a second enqueue of the same key", () => {
    const once = enqueue([], "A");
    expect(enqueue(once, "A", "different")).toBe(once);
  });

  it("builds an allowlisted body per kind (never an attachment)", () => {
    const entry = (payload: SupportOutboxEntry["payload"]): SupportOutboxEntry => ({
      clientMessageId: "K",
      payload,
      status: "queued",
      attempts: 0,
      createdAt: T0,
      errorCode: null,
    });
    expect(supportSendBody(entry({ kind: "topic", topic: "coupon" }))).toEqual({
      client_message_id: "K",
      kind: "topic",
      topic: "coupon",
    });
    expect(
      supportSendBody(entry({ kind: "context", context: { type: "withdrawal", ref_id: "6512a1b2c3d4e5f6a7b8c9d0" } })),
    ).toEqual({
      client_message_id: "K",
      kind: "context",
      context: { type: "withdrawal", ref_id: "6512a1b2c3d4e5f6a7b8c9d0" },
    });
    expect(supportSendBody(entry({ kind: "self_serve_outcome", outcome: "need_help" }))).toEqual({
      client_message_id: "K",
      kind: "self_serve_outcome",
      outcome: "need_help",
    });
  });

  it("classifies send failures: offline queues, 404 leaves, the rest fail with a stable code", () => {
    expect(classifySupportSendError(new ApiError("down", 0, "NETWORK_ERROR"))).toEqual({ kind: "offline" });
    expect(classifySupportSendError(new ApiError("off", 404, "SUPPORT_CHAT_DISABLED"))).toEqual({ kind: "disabled" });
    expect(classifySupportSendError(new ApiError("gone", 404, "CONTEXT_NOT_FOUND"))).toEqual({
      kind: "failed",
      code: "CONTEXT_NOT_FOUND",
      stop: false,
    });
    expect(classifySupportSendError(new ApiError("slow", 429))).toEqual({ kind: "failed", code: "RATE_LIMITED", stop: true });
    expect(classifySupportSendError(new ApiError("boom", 503, "SUPPORT_STORAGE_NOT_READY"))).toEqual({
      kind: "failed",
      code: "SERVER_ERROR",
      stop: true,
    });
    expect(classifySupportSendError(new ApiError("long", 400, "MESSAGE_TOO_LONG"))).toEqual({
      kind: "failed",
      code: "MESSAGE_TOO_LONG",
      stop: false,
    });
    expect(classifySupportSendError(new ApiError("muted", 403, "SUPPORT_CHAT_PAUSED"))).toEqual({
      kind: "failed",
      code: "SUPPORT_CHAT_PAUSED",
      stop: true,
    });
    expect(classifySupportSendError(new Error("weird"))).toEqual({ kind: "failed", code: "UNKNOWN_ERROR", stop: true });
  });
});

describe("analytics (no text, ids, paths or raw src)", () => {
  it("support_message_sent carries a length band, never the words", () => {
    const secret = "my order 12345 at Shopee never tracked";
    trackSupportMessageSent({ payload: { kind: "text", body: secret }, isRetry: true });
    trackSupportMessageSent({ payload: { kind: "topic", topic: "withdrawal" }, isRetry: false });
    expect(bus.track).toHaveBeenNthCalledWith(1, "support_message_sent", {
      kind: "text",
      length_band: "21-100",
      has_attachment: false,
      is_retry: true,
    });
    expect(bus.track).toHaveBeenNthCalledWith(2, "support_message_sent", {
      kind: "topic",
      has_attachment: false,
      is_retry: false,
    });
    expect(JSON.stringify(bus.track.mock.calls)).not.toContain("Shopee");
    expect(JSON.stringify(bus.track.mock.calls)).not.toContain("12345");
  });

  it("the other support events are enums and booleans only", () => {
    trackSupportChatOpened({ entryPoint: "activity_messages", hasContext: false });
    trackSupportMessageFailed("RATE_LIMITED");
    trackSupportTopicSelected("missing_cashback");
    trackSupportSelfServeOutcome({ topic: "coupon", outcome: "helped" });
    expect(bus.track.mock.calls).toEqual([
      ["support_chat_opened", { entry_point: "activity_messages", has_context: false }],
      ["support_message_failed", { error_code: "RATE_LIMITED" }],
      ["support_topic_selected", { topic: "missing_cashback" }],
      ["support_self_serve_outcome", { topic: "coupon", outcome: "helped" }],
    ]);
  });
});
