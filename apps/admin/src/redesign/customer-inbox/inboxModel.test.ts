import {
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
  type AdminV2InboxMessage,
  type AdminV2InboxThread,
} from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The admin proxy's own 503 (`upstreamMisconfiguredResponse`). */
const PROXY_UNAVAILABLE =
  "This service is temporarily unavailable. Please try again later, or contact an administrator if it continues.";

import {
  canBlockChannel,
  chatName,
  durationWords,
  headerFacts,
  isSearchProblem,
  isSearchTimeout,
  isUnlinked,
  lastConversionWords,
  listFilters,
  messageLine,
  messageTime,
  notesReady,
  parseView,
  pausedUntil,
  photosReady,
  previewWords,
  replyProblem,
  requestIdFor,
  rowTime,
  searchToSend,
  viewHref,
  writeOutcome,
} from "./inboxModel";
import { isRefusal } from "../ui/refusal";

const NOW = Date.parse("2026-10-26T05:00:00.000Z"); // 12:00 in Bangkok
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function thread(over: Partial<AdminV2InboxThread> = {}): AdminV2InboxThread {
  return {
    id: "66f2a0c4b18e3d5a7c9f1b20",
    channel: "in_app",
    channelUserId: "66f2a0c4b18e3d5a7c9f1b24",
    gogocashUserId: "66f2a0c4b18e3d5a7c9f1b24",
    linked: true,
    linkedHow: "app_session",
    status: "open",
    lastInboundAt: new Date(NOW - (3 * HOUR + 12 * MINUTE)).toISOString(),
    messagingWindowEndsAt: null,
    lastMessageAt: new Date(NOW - (3 * HOUR + 12 * MINUTE)).toISOString(),
    memberLastReadAt: null,
    staffLastReadAt: null,
    closedAt: null,
    resolvedVia: null,
    csat: null,
    supportBlockedUntil: null,
    memberName: { displayName: "nattaya.s", source: "username" },
    lastMessage: null,
    topic: "missing_cashback",
    unread: false,
    following: false,
    alertsMuted: false,
    block: null,
    ...over,
  };
}

function message(over: Partial<AdminV2InboxMessage>): AdminV2InboxMessage {
  return {
    id: "m1",
    direction: "inbound",
    body: "",
    createdAt: new Date(NOW - HOUR).toISOString(),
    sentByAdminId: null,
    kind: "text",
    systemCode: null,
    systemVars: null,
    topic: null,
    context: null,
    outcome: null,
    attachmentIds: [],
    senderDisplayName: null,
    deliveryKind: null,
    deliveryState: "sent",
    attachments: [],
    ...over,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("views and filters", () => {
  it("Waiting asks for the members waiting on the team (unanswered=1)", () => {
    expect(listFilters("waiting", "")).toEqual({ unanswered: "1" });
  });

  it("each channel view asks for its channel", () => {
    expect(listFilters("in_app", "")).toEqual({ channel: "in_app" });
    expect(listFilters("line", "")).toEqual({ channel: "line_oa" });
    expect(listFilters("messenger", "")).toEqual({ channel: "messenger" });
    expect(listFilters("all", "")).toEqual({});
  });

  it("sends search only when there are words (the API refuses a blank one)", () => {
    expect(listFilters("all", "")).not.toHaveProperty("search");
    expect(listFilters("waiting", "arthit")).toEqual({
      unanswered: "1",
      search: "arthit",
    });
  });

  it("an unknown view is All, and All has no query", () => {
    expect(parseView("closed")).toBe("all");
    expect(parseView(null)).toBe("all");
    expect(viewHref("all")).toBe("/customer-inbox");
    expect(viewHref("line")).toBe("/customer-inbox?view=line");
  });

  it("a search over 100 characters is not sent, with the API's words", () => {
    expect(searchToSend("  mew  ")).toEqual({ search: "mew", problem: null });
    expect(searchToSend("x".repeat(101))).toEqual({
      search: "",
      problem: ADMIN_V2_INBOX_SEARCH_MESSAGE,
    });
    expect(searchToSend("x".repeat(100)).problem).toBeNull();
  });
});

describe("names (D3)", () => {
  it("is the username, then the User ID, then the channel", () => {
    expect(chatName(thread())).toBe("nattaya.s");
    expect(
      chatName(thread({ memberName: { displayName: null, source: null } })),
    ).toBe("66f2a0c4b18e3d5a7c9f1b24");
    expect(
      chatName(
        thread({
          channel: "line_oa",
          linked: false,
          gogocashUserId: null,
          memberName: { displayName: null, source: null },
        }),
      ),
    ).toBe("LINE chat");
  });

  it("a chat flagged not linked reads as its channel, even with a User ID (r3 L4)", () => {
    expect(
      chatName(
        thread({
          channel: "line_oa",
          linked: false,
          memberName: { displayName: null, source: null },
        }),
      ),
    ).toBe("LINE chat");
  });

  it("a linked LINE member with no username is named by the User ID, never the LINE ID (r4 L5)", () => {
    expect(
      chatName(
        thread({
          channel: "line_oa",
          channelUserId: "U77c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4",
          gogocashUserId: "66e91b07c2d4f8a1b3c5e702",
          memberName: { displayName: null, source: null },
        }),
      ),
    ).toBe("66e91b07c2d4f8a1b3c5e702");
  });

  it("tolerates a row with no memberName (a server before #3667)", () => {
    const row = thread();
    delete (row as Partial<AdminV2InboxThread>).memberName;
    expect(chatName(row)).toBe("66f2a0c4b18e3d5a7c9f1b24");
  });
});

describe("time", () => {
  it("writes durations the boards' way", () => {
    expect(durationWords(3 * HOUR + 12 * MINUTE)).toBe("3 h 12 m");
    expect(durationWords(4 * HOUR + 5 * MINUTE)).toBe("4 h 05 m");
    expect(durationWords(52 * MINUTE)).toBe("52 m");
    expect(durationWords(30_000)).toBe("less than 1 m");
    expect(durationWords(50 * HOUR)).toBe("2 d 2 h");
  });

  it("in Waiting a row shows how long the member has waited", () => {
    expect(rowTime(thread(), "waiting", NOW)).toBe("3 h 12 m");
  });

  it("elsewhere a row from an earlier Bangkok day shows Yesterday or the date", () => {
    // Read in Bangkok; other zones are below ("time outside Bangkok").
    vi.stubEnv("TZ", "Asia/Bangkok");
    const yesterday = thread({
      lastMessage: null,
      lastMessageAt: "2026-10-25T05:00:00.000Z",
    });
    expect(rowTime(yesterday, "all", NOW)).toBe("Yesterday");
    const older = thread({
      lastMessage: null,
      lastMessageAt: "2026-10-20T05:00:00.000Z",
    });
    expect(rowTime(older, "all", NOW)).toBe("20/10/2026");
  });

  it("the wait runs from the member's last message, not the chat's last one", () => {
    // An auto-reply moved the chat on 5 minutes ago; the member still waits.
    const replied = thread({
      lastInboundAt: new Date(NOW - (3 * HOUR + 12 * MINUTE)).toISOString(),
      lastMessageAt: new Date(NOW - 5 * MINUTE).toISOString(),
    });
    expect(rowTime(replied, "waiting", NOW)).toBe("3 h 12 m");
    expect(headerFacts(replied, NOW).waiting).toBe("waiting 3 h 12 m");
  });

  it("the header says waiting in its own part, and how long ago otherwise", () => {
    expect(headerFacts(thread(), NOW)).toEqual({
      facts: ["In-app", "Missing cashback"],
      waiting: "waiting 3 h 12 m",
    });
    expect(
      headerFacts(
        thread({
          status: "waiting_customer",
          topic: "account",
          lastMessageAt: new Date(NOW - 12 * MINUTE).toISOString(),
        }),
        NOW,
      ),
    ).toEqual({ facts: ["In-app", "Account", "12 m ago"], waiting: null });
  });

  it("the header names an unlinked chat and muted alerts", () => {
    const facts = headerFacts(
      thread({
        channel: "line_oa",
        linked: false,
        gogocashUserId: null,
        topic: null,
        alertsMuted: true,
      }),
      NOW,
    ).facts;
    expect(facts).toEqual(["LINE", "not linked to a member", "alerts muted"]);
  });

  it("a chat is unlinked without a member id, even when flagged linked", () => {
    expect(isUnlinked(thread())).toBe(false);
    expect(isUnlinked(thread({ linked: false }))).toBe(true);
    expect(isUnlinked(thread({ linked: true, gogocashUserId: null }))).toBe(
      true,
    );
  });

  it("a pause set on the classic page counts until it ends (r1 L8)", () => {
    const until = new Date(NOW + HOUR).toISOString();
    expect(pausedUntil(thread({ supportBlockedUntil: until }), NOW)).toBe(
      until,
    );
    expect(
      pausedUntil(
        thread({ supportBlockedUntil: new Date(NOW - HOUR).toISOString() }),
        NOW,
      ),
    ).toBeNull();
    expect(
      pausedUntil(thread({ supportBlockedUntil: "not a date" }), NOW),
    ).toBeNull();
    expect(pausedUntil(thread(), NOW)).toBeNull();
  });
});

describe("the row's preview", () => {
  const last = {
    direction: "inbound" as const,
    kind: "text" as const,
    preview: "Order 2410186XK3.",
    hasPhotos: false,
    at: new Date(NOW).toISOString(),
  };

  it("the team's words start You:, a member's do not", () => {
    expect(previewWords(thread({ lastMessage: last }))).toBe(
      "Order 2410186XK3.",
    );
    expect(
      previewWords(thread({ lastMessage: { ...last, direction: "outbound" } })),
    ).toBe("You: Order 2410186XK3.");
  });

  it("a photo with no words reads Photo; an auto-reply is not You", () => {
    expect(
      previewWords(
        thread({ lastMessage: { ...last, preview: "", hasPhotos: true } }),
      ),
    ).toBe("Photo");
    expect(
      previewWords(
        thread({
          lastMessage: {
            ...last,
            direction: "outbound",
            kind: "auto_reply",
            preview: "Thanks",
          },
        }),
      ),
    ).toBe("Auto-reply: Thanks");
  });
});

describe("messages", () => {
  it("a quick answer the member clicked is a plain line (auto_reply with its code)", () => {
    for (const systemCode of ["status_answer", "coupon_help"]) {
      const line = messageLine(
        message({ direction: "outbound", kind: "auto_reply", systemCode }),
        "arthit.k",
      );
      expect(line).toMatchObject({
        kind: "line",
        text: "Clicked quick answer",
      });
    }
  });

  it("the hours auto-reply stays a bubble named Auto-reply", () => {
    const line = messageLine(
      message({
        direction: "outbound",
        kind: "auto_reply",
        systemCode: "ack",
        body: "Thanks, Nattaya.",
      }),
      "nattaya.s",
    );
    expect(line).toMatchObject({
      kind: "bubble",
      side: "team",
      who: "Auto-reply",
    });
  });

  it("topic and self-serve steps are plain lines", () => {
    expect(
      messageLine(
        message({ kind: "topic", topic: "account", body: "Account" }),
        "x",
      ),
    ).toMatchObject({ kind: "line", text: "Topic picked: Account" });
    expect(
      messageLine(
        message({ kind: "self_serve_outcome", outcome: "need_help" }),
        "x",
      ),
    ).toMatchObject({ kind: "line", text: "Quick answers did not help" });
  });

  it("a chat that closed before chats stopped closing is a plain Chat closed line", () => {
    expect(
      messageLine(
        message({
          kind: "system",
          direction: "outbound",
          systemCode: "closed",
          body: "",
        }),
        "x",
      ),
    ).toMatchObject({ kind: "line", text: "Chat closed" });
  });

  it("an attached claim names who attached it, the shop and the status", () => {
    const line = messageLine(
      message({
        kind: "context",
        context: {
          type: "missing_order",
          refId: "r1",
          snapshot: {
            shop_name: "Shopee TH",
            source_status: "submitted",
            amount_minor: null,
            currency: "THB",
          },
        },
      }),
      "nattaya.s",
    );
    expect(line).toEqual({
      kind: "record",
      id: "m1",
      at: new Date(NOW - HOUR).toISOString(),
      who: "nattaya.s attached a claim",
      title: "Missing-order claim",
      detail: "Shopee TH · Submitted",
    });
  });

  it("a team reply that failed is failed; pending is sending", () => {
    expect(
      messageLine(
        message({ direction: "outbound", deliveryState: "failed", body: "Hi" }),
        "x",
      ),
    ).toMatchObject({ delivery: "failed", who: "GoGoCash Support" });
    expect(
      messageLine(
        message({ direction: "outbound", deliveryState: "pending" }),
        "x",
      ),
    ).toMatchObject({ delivery: "sending" });
  });

  it("tolerates a message with no attachments key (the API before photos)", () => {
    const raw = message({ attachmentIds: ["att_1"] });
    delete (raw as Partial<AdminV2InboxMessage>).attachments;
    expect(messageLine(raw, "x")).toMatchObject({
      photos: [],
      photoIds: ["att_1"],
    });
  });
});

describe("the reply box", () => {
  it("allows up to 5000 characters", () => {
    expect(replyProblem("x".repeat(5000))).toBeNull();
    expect(replyProblem("x".repeat(5001))).toBe("Up to 5000 characters.");
  });

  it("keeps the key for the same words and makes a new one when they change", () => {
    const make = vi.fn(() => "new-key");
    const last = { text: "Hi Nattaya", requestId: "first-key" };
    expect(requestIdFor("Hi Nattaya ", last, make)).toBe("first-key");
    expect(make).not.toHaveBeenCalled();
    expect(requestIdFor("Hi Nattaya, sorry", last, make)).toBe("new-key");
    expect(requestIdFor("Hi", null, make)).toBe("new-key");
  });
});

/**
 * Today and Yesterday are Bangkok days and the clock is the viewer's (review
 * r2, L4). NOW is 12:00 on 26/10 in Bangkok, 05:00 on 26/10 in UTC and 22:00
 * on 25/10 in Los Angeles.
 */
describe("time outside Bangkok", () => {
  // 00:30 on 26/10 in Bangkok; 17:30 on 25/10 in UTC; 10:30 on 25/10 in LA.
  const pastMidnight = "2026-10-25T17:30:00.000Z";
  // 23:30 on 25/10 in Bangkok; 16:30 on 25/10 in UTC; 09:30 on 25/10 in LA.
  const lateEvening = "2026-10-25T16:30:00.000Z";
  const at = (iso: string) =>
    thread({ lastMessage: null, lastMessageAt: iso, lastInboundAt: iso });

  it("in Bangkok, today is a bare time and yesterday is Yesterday", () => {
    vi.stubEnv("TZ", "Asia/Bangkok");
    expect(messageTime(pastMidnight, NOW)).toBe("00:30");
    expect(rowTime(at(pastMidnight), "all", NOW)).toBe("00:30");
    expect(rowTime(at(lateEvening), "all", NOW)).toBe("Yesterday");
    expect(messageTime(lateEvening, NOW)).toBe("25/10/2026 · 23:30");
  });

  it("in UTC, a bare time is only ever today here too", () => {
    vi.stubEnv("TZ", "UTC");
    // Today in Bangkok, yesterday here: the full date and time, never "17:30".
    expect(messageTime(pastMidnight, NOW)).toBe("25/10/2026 · 17:30");
    expect(rowTime(at(pastMidnight), "all", NOW)).toBe("25/10/2026 · 17:30");
    // Yesterday in both.
    expect(rowTime(at(lateEvening), "all", NOW)).toBe("Yesterday");
    // Today in both.
    expect(messageTime("2026-10-26T04:00:00.000Z", NOW)).toBe("04:00");
  });

  it("in Los Angeles, a moment from today here never reads as Yesterday", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    expect(rowTime(at(pastMidnight), "all", NOW)).toBe("10:30");
    expect(rowTime(at(lateEvening), "all", NOW)).toBe("25/10/2026 · 09:30");
    expect(messageTime(lateEvening, NOW)).toBe("25/10/2026 · 09:30");
    // An older day shows its date where both zones name the same one...
    expect(rowTime(at("2026-10-20T10:00:00.000Z"), "all", NOW)).toBe(
      "20/10/2026",
    );
    // ...and its date and time where they do not (20/10 in Bangkok).
    expect(rowTime(at("2026-10-20T05:00:00.000Z"), "all", NOW)).toBe(
      "19/10/2026 · 22:00",
    );
  });
});

describe("outcomes", () => {
  it("a 4xx is the server's answer, in its words", () => {
    expect(
      writeOutcome({ status: 409, data: { message: "Only in-app chats." } }),
    ).toEqual({ kind: "refused", words: "Only in-app chats." });
  });

  it("a 5xx or a timeout may have saved", () => {
    // A 500 is the server failing, not its answer (r3 L4).
    expect(writeOutcome({ status: 500, data: {} }).kind).toBe("unknown");
    expect(writeOutcome({ status: 502, data: {} }).kind).toBe("unknown");
    expect(writeOutcome(new Error("Request timed out")).kind).toBe("unknown");
  });

  it("only a 403 is a refusal; only a searched 503 with the cap's words is a search timeout", () => {
    const cap = {
      status: 503,
      data: { statusCode: 503, message: ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE },
    };
    expect(isRefusal({ status: 403 })).toBe(true);
    expect(isRefusal({ status: 404 })).toBe(false);
    expect(isSearchTimeout(cap, "mew")).toBe(true);
    expect(isSearchTimeout(cap, "")).toBe(false);
    expect(isSearchTimeout({ ...cap, status: 500 }, "mew")).toBe(false);
    // The admin proxy's own 503 and an edge's are faults, not the search's
    // answer (r4 L1).
    expect(
      isSearchTimeout(
        { status: 503, data: { message: PROXY_UNAVAILABLE } },
        "mew",
      ),
    ).toBe(false);
    expect(isSearchTimeout({ status: 503, data: "<html>" }, "mew")).toBe(false);
    expect(isSearchTimeout({ status: 503 }, "mew")).toBe(false);
  });

  it("a search's own problem is its 400 or its time cap; a 500, a 403 or another 503 is not", () => {
    const cap = {
      status: 503,
      data: { message: ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE },
    };
    expect(isSearchProblem({ status: 400 }, "mew")).toBe(true);
    expect(isSearchProblem(cap, "mew")).toBe(true);
    expect(isSearchProblem({ status: 500 }, "mew")).toBe(false);
    expect(isSearchProblem({ status: 403 }, "mew")).toBe(false);
    expect(
      isSearchProblem(
        { status: 503, data: { message: PROXY_UNAVAILABLE } },
        "mew",
      ),
    ).toBe(false);
    expect(isSearchProblem(new Error("Network Error"), "mew")).toBe(false);
    expect(isSearchProblem({ status: 400 }, "")).toBe(false);
    expect(isSearchProblem(cap, "")).toBe(false);
  });
});

describe("the member card", () => {
  it("writes the last conversion as status and day", () => {
    expect(
      lastConversionWords({
        linked: true,
        country: "TH",
        lastConversion: { status: "approved", at: "2026-10-20T05:00:00.000Z" },
        openMissingOrders: 1,
      }),
    ).toBe("Approved · 20/10/2026");
    // 23:30 UTC on the 19th is the 20th in Bangkok, whatever the viewer's zone.
    expect(
      lastConversionWords({
        linked: true,
        country: "TH",
        lastConversion: { status: "pending", at: "2026-10-19T23:30:00.000Z" },
        openMissingOrders: 0,
      }),
    ).toBe("Pending · 20/10/2026");
    expect(lastConversionWords(null)).toBeNull();
  });

  it("only in-app chats can be blocked", () => {
    expect(canBlockChannel(thread())).toBe(true);
    expect(canBlockChannel(thread({ channel: "line_oa" }))).toBe(false);
    expect(canBlockChannel(thread({ channel: "messenger" }))).toBe(false);
  });
});

describe("server gates", () => {
  it("notes are asked for on the real API; photos stay on the mock until their slice lands", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    expect(notesReady()).toBe(true);
    expect(photosReady()).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    expect(notesReady()).toBe(true);
    expect(photosReady()).toBe(false);
  });
});
