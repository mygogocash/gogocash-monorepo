import type { SupportChatMemberMessage } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { isSessionReplayAllowedPath } from "@mobile/analytics/sessionReplayPolicy";
import { translateCopy } from "@mobile/i18n/messages";
import type { SupportOutboxEntry } from "@mobile/chat/supportChatResource";
import { chatSurfaces } from "@mobile/components/v2/chat/chatTokens";
import {
  parseClaimOptions,
  parseWithdrawalOptions,
} from "@mobile/screens/v2/activity/support/supportContextOptions";
import {
  SUPPORT_THREAD_BACK_HREF,
  buildSupportThreadRows,
  formatSupportDate,
  formatSupportTime,
  pickerForTopic,
  resolveComposerState,
  supportActiveContext,
  supportDayLabel,
  supportFailureReason,
  supportHoursCaption,
  supportIncomingSince,
  supportKeyboardLayout,
  supportNewRepliesLabel,
  supportOptionCaption,
  supportPendingPicker,
  supportSelfServeChips,
  supportSourceStatus,
  supportTextLinks,
  supportTopicChipsVisible,
  unreadDividerMessageId,
} from "@mobile/screens/v2/activity/support/supportThreadModel";

/*
 * S12 — the support thread's pure view model (in-app support chat plan §10.4,
 * §10.5, §10.7, §10.8, §10.10).
 */

// 2026-09-27 10:00 in Bangkok.
const NOW = Date.parse("2026-09-27T03:00:00.000Z");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function msg(overrides: Partial<SupportChatMemberMessage> & { id: string }): SupportChatMemberMessage {
  return {
    author: "support",
    kind: "text",
    body: "Hello",
    created_at: at(0),
    delivery: "sent",
    ...overrides,
  };
}

function outboxEntry(overrides: Partial<SupportOutboxEntry> = {}): SupportOutboxEntry {
  return {
    clientMessageId: "00000000-0000-4000-8000-000000000001",
    payload: { kind: "text", body: "Still waiting" },
    status: "queued",
    attempts: 0,
    createdAt: NOW + 5 * MIN,
    errorCode: null,
    ...overrides,
  };
}

describe("composer (plan §10.5)", () => {
  it("send is off while empty or over 2000 characters; the counter shows from 1800", () => {
    expect(resolveComposerState("")).toMatchObject({ canSend: false, showCounter: false });
    expect(resolveComposerState("   \n ")).toMatchObject({ canSend: false, length: 0 });
    expect(resolveComposerState("a".repeat(1799))).toMatchObject({ canSend: true, showCounter: false });
    expect(resolveComposerState("a".repeat(1800))).toMatchObject({ canSend: true, showCounter: true });
    expect(resolveComposerState("a".repeat(2000))).toMatchObject({ canSend: true, tooLong: false });
    expect(resolveComposerState("a".repeat(2001))).toMatchObject({ canSend: false, tooLong: true });
  });

  it("counts characters as the member sees them (an emoji is one)", () => {
    expect(resolveComposerState("👍".repeat(2000))).toMatchObject({ length: 2000, canSend: true });
  });
});

describe("thread rows", () => {
  it("dates each Bangkok day, groups runs, and says Seen only on the newest seen message", () => {
    const rows = buildSupportThreadRows({
      items: [
        msg({ id: "y1", author: "me", created_at: at(-DAY), delivery: "seen" }),
        msg({ id: "t1", author: "me", created_at: at(0), delivery: "seen" }),
        msg({ id: "t2", author: "me", created_at: at(MIN), delivery: "sent" }),
        msg({ id: "t3", author: "support", created_at: at(2 * MIN) }),
        msg({ id: "t4", author: "support", created_at: at(20 * MIN) }),
      ],
      outbox: [],
      unreadBeforeId: null,
      nowMs: NOW,
      locale: "en",
    });
    expect(rows.map((row) => row.kind)).toEqual(["date", "bubble", "date", "bubble", "bubble", "bubble", "bubble"]);
    expect(rows[0]).toMatchObject({ kind: "date", day: { kind: "yesterday" } });
    expect(rows[2]).toMatchObject({ kind: "date", day: { kind: "today" } });
    const bubbles = rows.filter((row) => row.kind === "bubble");
    expect(bubbles.map((row) => row.kind === "bubble" && row.groupStart)).toEqual([true, true, false, true, true]);
    expect(bubbles.map((row) => row.kind === "bubble" && row.showSeen)).toEqual([false, true, false, false, false]);
    expect(bubbles.map((row) => row.kind === "bubble" && row.delivery)).toEqual(["seen", "seen", "sent", null, null]);
  });

  it("puts the unread bar before the first unread reply and centres system lines", () => {
    const rows = buildSupportThreadRows({
      items: [
        msg({ id: "a", author: "me" }),
        msg({ id: "b", created_at: at(MIN) }),
        msg({ id: "c", author: "system", kind: "system", system_code: "closed", body: undefined, created_at: at(2 * MIN) }),
        msg({ id: "d", author: "system", kind: "csat_prompt", body: "How did we do?", created_at: at(3 * MIN) }),
      ],
      outbox: [],
      unreadBeforeId: "b",
      nowMs: NOW,
      locale: "en",
    });
    expect(rows.map((row) => row.kind)).toEqual(["date", "bubble", "unread", "bubble", "system"]);
    expect(rows[4]).toMatchObject({ kind: "system", text: { kind: "copy", english: "Conversation closed" } });
  });

  it("renders the member's structured taps as copy and context as a card; links only in replies", () => {
    const rows = buildSupportThreadRows({
      items: [
        msg({ id: "topic", author: "me", kind: "topic", topic: "missing_cashback", body: undefined }),
        msg({
          id: "ctx",
          author: "me",
          kind: "context",
          body: undefined,
          context: {
            type: "missing_order",
            ref_id: "6512a1b2c3d4e5f6a7b8c9d0",
            snapshot: { shop_name: "Shopee", source_status: "pending", amount_minor: null, currency: "THB", occurred_at: at(-DAY) },
          },
        }),
        msg({ id: "mine-link", author: "me", body: "see https://app.gogocash.co/wallet" }),
        msg({ id: "staff-link", body: "Open https://app.gogocash.co/missing-orders please" }),
      ],
      outbox: [],
      unreadBeforeId: null,
      nowMs: NOW,
      locale: "en",
    });
    expect(rows[1]).toMatchObject({ kind: "bubble", text: { kind: "copy", english: "Missing cashback" } });
    expect(rows[2]).toMatchObject({ kind: "context", contextType: "missing_order", shopName: "Shopee", sourceStatus: "pending" });
    expect(rows[3]).toMatchObject({ kind: "bubble", links: [] });
    expect(rows[4]).toMatchObject({
      kind: "bubble",
      links: [{ domain: "app.gogocash.co", inAppPath: "/missing-orders" }],
    });
  });

  it("appends the outbox after the server's messages, sending or failed", () => {
    const rows = buildSupportThreadRows({
      items: [msg({ id: "a" })],
      outbox: [
        outboxEntry(),
        outboxEntry({
          clientMessageId: "00000000-0000-4000-8000-000000000002",
          payload: { kind: "self_serve_outcome", outcome: "need_help" },
          status: "failed",
          errorCode: "SERVER_ERROR",
        }),
      ],
      unreadBeforeId: null,
      nowMs: NOW,
      locale: "en",
    });
    expect(rows.slice(-2)).toMatchObject([
      { kind: "bubble", side: "out", delivery: "sending", text: { kind: "raw", text: "Still waiting" }, clientMessageId: "00000000-0000-4000-8000-000000000001" },
      { kind: "bubble", side: "out", delivery: "failed", text: { kind: "copy", english: "I still need help" } },
    ]);
  });

  it("a message held behind a refusal that stops the queue reads waiting, not sending", () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const rows = buildSupportThreadRows({
      items: [],
      outbox: [
        outboxEntry({ clientMessageId: id(1), status: "failed", errorCode: "SUPPORT_CHAT_PAUSED" }),
        outboxEntry({ clientMessageId: id(2), payload: { kind: "text", body: "held" } }),
        outboxEntry({
          clientMessageId: id(3),
          payload: { kind: "context", context: { type: "missing_order", ref_id: "6512a1b2c3d4e5f6a7b8c9d0" } },
        }),
      ],
      unreadBeforeId: null,
      nowMs: NOW,
      locale: "en",
    });
    expect(rows.filter((row) => row.kind !== "date").map((row) => "delivery" in row && row.delivery)).toEqual([
      "failed",
      "waiting",
      "waiting",
    ]);

    // A refusal of that one message alone (too long, not found) holds nothing.
    const alone = buildSupportThreadRows({
      items: [],
      outbox: [
        outboxEntry({ clientMessageId: id(1), status: "failed", errorCode: "MESSAGE_TOO_LONG" }),
        outboxEntry({ clientMessageId: id(2) }),
      ],
      unreadBeforeId: null,
      nowMs: NOW,
      locale: "en",
    });
    expect(alone.filter((row) => row.kind !== "date").map((row) => "delivery" in row && row.delivery)).toEqual([
      "failed",
      "sending",
    ]);
    expect(translateCopy("Waiting to send", "th")).not.toBe("Waiting to send");
    expect(translateCopy("Waiting to send", "vi")).not.toBe("Waiting to send");
  });

  it("the unread bar sits before the first of the last N replies", () => {
    const items = [
      msg({ id: "s1" }),
      msg({ id: "m1", author: "me", created_at: at(1) }),
      msg({ id: "s2", created_at: at(2) }),
      msg({ id: "s3", created_at: at(3) }),
    ];
    expect(unreadDividerMessageId(items, 2)).toBe("s2");
    expect(unreadDividerMessageId(items, 0)).toBeNull();
    expect(unreadDividerMessageId(items, null)).toBeNull();
  });

  it("finds every reply that arrived after the last one already seen (a poll can bring several)", () => {
    const items = [
      msg({ id: "s1" }),
      msg({ id: "m1", author: "me", created_at: at(1) }),
      msg({ id: "s2", created_at: at(2) }),
      msg({ id: "sys", author: "system", kind: "auto_reply", system_code: "ack", created_at: at(3) }),
      msg({ id: "csat", author: "system", kind: "csat_prompt", created_at: at(4) }),
      msg({ id: "s3", created_at: at(5) }),
    ];
    expect(supportIncomingSince(items, "s1").map((message) => message.id)).toEqual(["s2", "sys", "s3"]);
    expect(supportIncomingSince(items, "s3")).toEqual([]);
    // No reply before: every reply is new.
    expect(supportIncomingSince(items, null).map((message) => message.id)).toEqual(["s1", "s2", "sys", "s3"]);
    // The last seen reply is no longer loaded: only the newest counts, never a guess.
    expect(supportIncomingSince(items, "gone").map((message) => message.id)).toEqual(["s3"]);
  });

  it("the scroll-to-latest count reads in the singular for one reply, in Thai too", () => {
    expect(supportNewRepliesLabel(1)).toEqual({ english: "1 new message" });
    expect(supportNewRepliesLabel(3)).toEqual({ english: "{count} new messages", values: { count: "3" } });
    expect(translateCopy("1 new message", "th")).toBe("ข้อความใหม่ 1 ข้อความ");
    expect(translateCopy("1 new message", "vi")).toBe("1 tin nhắn mới");
  });
});

describe("keyboard (plan §10.5: the composer stays above the keys)", () => {
  it("Android avoids the keyboard too: it draws edge-to-edge, so the window no longer resizes", () => {
    expect(supportKeyboardLayout({ platform: "android", keyboardVisible: false, bottomInset: 24, gap: 8 }).behavior).toBe("height");
    expect(supportKeyboardLayout({ platform: "ios", keyboardVisible: false, bottomInset: 34, gap: 8 }).behavior).toBe("padding");
  });

  it("the composer keeps the home-indicator / nav-bar inset only while the keyboard is down", () => {
    expect(supportKeyboardLayout({ platform: "ios", keyboardVisible: false, bottomInset: 34, gap: 8 }).composerPaddingBottom).toBe(42);
    // The avoidance lifts it by the keyboard's full height, which already covers that area.
    expect(supportKeyboardLayout({ platform: "ios", keyboardVisible: true, bottomInset: 34, gap: 8 }).composerPaddingBottom).toBe(8);
    expect(supportKeyboardLayout({ platform: "android", keyboardVisible: true, bottomInset: 24, gap: 8 }).composerPaddingBottom).toBe(8);
  });
});

describe("chips and panels", () => {
  it("topic chips show on an empty or closed thread, never over a pending send", () => {
    expect(supportTopicChipsVisible([], null, 0)).toBe(true);
    expect(supportTopicChipsVisible([msg({ id: "a" })], "closed", 0)).toBe(true);
    expect(supportTopicChipsVisible([msg({ id: "a" })], "with_team", 0)).toBe(false);
    expect(supportTopicChipsVisible([], null, 1)).toBe(false);
  });

  it("the self-serve answers follow a status answer until the member replies", () => {
    const answer = msg({
      id: "ans",
      kind: "auto_reply",
      system_code: "status_answer",
      context: { type: "withdrawal", ref_id: "6512a1b2c3d4e5f6a7b8c9d0" },
    });
    expect(supportSelfServeChips([answer], "self_serve", 0)).toEqual({ topic: "withdrawal" });
    expect(supportSelfServeChips([msg({ id: "c", kind: "auto_reply", system_code: "coupon_help" })], "self_serve", 0)).toEqual({ topic: "coupon" });
    expect(supportSelfServeChips([answer, msg({ id: "m", author: "me", created_at: at(1) })], "with_team", 0)).toBeNull();
    expect(supportSelfServeChips([answer], "closed", 0)).toBeNull();
    expect(supportSelfServeChips([msg({ id: "ack", kind: "auto_reply", system_code: "ack" })], "with_team", 0)).toBeNull();
  });

  it("offers the picker again when a topic was chosen but no item yet", () => {
    expect(supportPendingPicker([msg({ id: "t", author: "me", kind: "topic", topic: "withdrawal" })], 0)).toBe("withdrawal");
    expect(supportPendingPicker([msg({ id: "t", author: "me", kind: "topic", topic: "coupon" })], 0)).toBeNull();
    expect(supportPendingPicker([msg({ id: "t", author: "me", kind: "topic", topic: "missing_cashback" })], 1)).toBeNull();
    expect(pickerForTopic("missing_cashback")).toBe("missing_order");
    expect(pickerForTopic("account")).toBeNull();
  });

  it("pins the newest context until the thread closes", () => {
    const items = [
      msg({
        id: "ctx",
        author: "me",
        kind: "context",
        context: {
          type: "missing_order",
          ref_id: "6512a1b2c3d4e5f6a7b8c9d0",
          snapshot: { shop_name: "Lazada", source_status: "under_review", amount_minor: null, currency: null, occurred_at: null },
        },
      }),
    ];
    expect(supportActiveContext(items, "self_serve")).toEqual({
      type: "missing_order",
      shopName: "Lazada",
      occurredAt: null,
      sourceStatus: "under_review",
    });
    expect(supportActiveContext(items, "closed")).toBeNull();
    expect(supportActiveContext([msg({ id: "a" })], "with_team")).toBeNull();
  });
});

describe("source status (product truth)", () => {
  it("#3115 > shows the source state only; a claim reads its own word; anything else is unavailable", () => {
    expect(supportSourceStatus("missing_order", "pending")).toEqual({ label: "Submitted", tone: "pending" });
    expect(supportSourceStatus("missing_order", "under_review")).toEqual({ label: "Reviewing", tone: "pending" });
    expect(supportSourceStatus("missing_order", "approved")).toEqual({ label: "Confirmed", tone: "success" });
    expect(supportSourceStatus("missing_order", "rejected")).toEqual({ label: "Rejected", tone: "danger" });
    expect(supportSourceStatus("missing_order", "paid")).toEqual({ label: "Status unavailable", tone: "neutral" });
    expect(supportSourceStatus("withdrawal", "PAID")).toEqual({ label: "Paid", tone: "success" });
    expect(supportSourceStatus("withdrawal", "awaiting_payout_details")).toEqual({ label: "Payout details needed", tone: "pending" });
    expect(supportSourceStatus("withdrawal", null)).toEqual({ label: "Status unavailable", tone: "neutral" });
  });

  it("a completed withdrawal reads as the server's status answer does, in Thai too", () => {
    const completed = supportSourceStatus("withdrawal", "completed");
    expect(completed.tone).toBe("success");
    // The API's Thai status answer for the same record (support-auto-reply.ts) says "เสร็จสิ้น".
    // "Completed" alone is the referral-invite key, whose Thai means "count reached".
    expect(translateCopy(completed.label, "th")).toBe("เสร็จสิ้น");
    expect(translateCopy(completed.label, "vi")).not.toBe(completed.label);
  });

  it("maps only the failures a member can act on to a reason", () => {
    expect(supportFailureReason("MESSAGE_TOO_LONG")).toBe("Messages can be up to {count} characters.");
    expect(supportFailureReason("SERVER_ERROR")).toBeNull();
  });
});

describe("links in staff text (T10)", () => {
  it("links only https gogocash.co hosts and names the domain", () => {
    expect(supportTextLinks("See https://app.gogocash.co/wallet/support?src=x, thanks.")).toEqual([
      { url: "https://app.gogocash.co/wallet/support?src=x", domain: "app.gogocash.co", inAppPath: "/wallet/support?src=x" },
    ]);
    expect(supportTextLinks("Read https://gogocash.co/faq")).toEqual([
      { url: "https://gogocash.co/faq", domain: "gogocash.co", inAppPath: null },
    ]);
    for (const unsafe of [
      "http://app.gogocash.co/wallet",
      "https://gogocash.co.evil.com/x",
      "https://evilgogocash.co/x",
      "https://user:pw@app.gogocash.co/x",
      "https://app.gogocash.co:8443/x",
      "javascript:alert(1)",
      "https://example.com/?next=https://app.gogocash.co",
    ]) {
      expect(supportTextLinks(unsafe), unsafe).toEqual([]);
    }
    expect(supportTextLinks("https://evil.com")).toEqual([]);
    expect(supportTextLinks(undefined)).toEqual([]);
  });
});

describe("times and captions (Asia/Bangkok, never an ETA)", () => {
  it("formats clock times, day chips and record dates in Bangkok time", () => {
    expect(formatSupportTime(NOW, "en")).toBe("10:00");
    expect(supportDayLabel(NOW, NOW, "en")).toEqual({ kind: "today" });
    expect(supportDayLabel(NOW - DAY, NOW, "en")).toEqual({ kind: "yesterday" });
    expect(supportDayLabel(NOW - 3 * DAY, NOW, "en")).toEqual({ kind: "date", text: "24 Sept" });
    expect(formatSupportDate("2026-07-03T20:00:00.000Z", "en")).toBe("4 Jul 2026");
    expect(formatSupportDate(null, "en")).toBeNull();
  });

  it("shows configured hours only", () => {
    expect(supportHoursCaption(null)).toBeNull();
    expect(supportHoursCaption({ open_now: false, next_open_at: at(DAY), label: "Mon–Fri, 09:00–18:00 (GMT+7)" })).toEqual({
      openNow: false,
      label: "Mon–Fri, 09:00–18:00 (GMT+7)",
    });
  });

  it("captions picker rows from the record's own date (withdrawals add the time)", () => {
    expect(supportOptionCaption("missing_order", { occurredAt: "2026-09-27T03:00:00.000Z" }, "en")).toBe("27 Sept");
    expect(supportOptionCaption("withdrawal", { occurredAt: "2026-09-27T03:00:00.000Z" }, "en")).toBe("27 Sept · 10:00");
    expect(supportOptionCaption("withdrawal", { occurredAt: null }, "en")).toBeNull();
  });
});

describe("pickers read only what they show", () => {
  it("claims keep id, shop, date and status; rows without an ObjectId are dropped", () => {
    expect(
      parseClaimOptions({
        data: [
          { id: "6512A1B2C3D4E5F6A7B8C9D0", merchantName: "Shopee", orderId: "SECRET-1", orderAmount: 99, purchaseDate: "2026-09-20T00:00:00.000Z", status: "pending" },
          { id: "legacy-7", merchantName: "Old" },
        ],
      }),
    ).toEqual([{ id: "6512a1b2c3d4e5f6a7b8c9d0", title: "Shopee", occurredAt: "2026-09-20T00:00:00.000Z", status: "pending" }]);
    expect(parseClaimOptions({})).toBeNull();
  });

  it("withdrawals never carry account numbers, names or amounts", () => {
    const parsed = parseWithdrawalOptions({
      data: [
        { _id: "6512a1b2c3d4e5f6a7b8c9d1", status: "paid", createdAt: "2026-09-21T00:00:00.000Z", account_number: "123-4-56789", account_name: "Somchai", amount_net: 500 },
      ],
    });
    expect(parsed).toEqual([{ id: "6512a1b2c3d4e5f6a7b8c9d1", title: null, occurredAt: "2026-09-21T00:00:00.000Z", status: "paid" }]);
    expect(JSON.stringify(parsed)).not.toMatch(/123-4-56789|Somchai|500/);
  });
});

describe("privacy on device (plan §10.10)", () => {
  it("the support thread is never recorded by session replay", () => {
    for (const path of [
      "/wallet/support",
      "/wallet/support?src=line_rich_menu",
      "/wallet/support?context=missing_order:6512a1b2c3d4e5f6a7b8c9d0",
    ]) {
      expect(isSessionReplayAllowedPath(path), path).toBe(false);
    }
  });

  it("Back without history returns to the Messages segment", () => {
    expect(SUPPORT_THREAD_BACK_HREF).toBe("/wallet?tab=messages");
  });
});

describe("chat surfaces (plan §10.7 contrast)", () => {
  function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrast(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  }

  it.each([false, true])("isDark=%s: bubble text ≥ 7:1 and timestamps ≥ 4.5:1 on both bubbles", (isDark) => {
    const chat = chatSurfaces({ isDark });
    expect(contrast(chat.text, chat.outgoing)).toBeGreaterThanOrEqual(7);
    expect(contrast(chat.text, chat.incoming)).toBeGreaterThanOrEqual(7);
    expect(contrast(chat.timestamp, chat.outgoing)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(chat.timestamp, chat.incoming)).toBeGreaterThanOrEqual(4.5);
  });
});
