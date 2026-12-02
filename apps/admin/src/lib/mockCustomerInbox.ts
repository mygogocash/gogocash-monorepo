/**
 * Mock Customer Inbox (LINE OA, Messenger and in-app) for local mock mode.
 *
 * Mirrors the S4 staff serializers and the `paged=1` contract of
 * `apps/api/src/support-inbox` closely enough to exercise every panel state:
 * channel/status filters, keyset-style paging, message kinds, idempotent
 * staff sends (`client_request_id`), close and mark-read. State is
 * module-level and in-memory, like the other mock stores. Real behaviour must
 * still be verified against `NEXT_PUBLIC_API_URL` (see `gogocash-admin`).
 */
import {
  ADMIN_V2_SUPPORT_AI_NO_CUSTOMER_MESSAGE,
  type AdminV2SupportAiDraft,
  type AdminV2SupportAiDraftResult,
  type AdminV2SupportAiDraftView,
} from "@gogocash/contracts";

import { latestCustomerMessageId } from "@/lib/supportAiDraftModel";
import type {
  CustomerInboxMessage,
  CustomerInboxThread,
  CustomerInboxThreadDetail,
} from "@/lib/customerInboxTypes";

type MockResult = { status: number; body: unknown };

const ok = (body: unknown): MockResult => ({ status: 200, body });
const err = (status: number, body: unknown): MockResult => ({ status, body });

const PAGE_DEFAULT = 30;
const PAGE_MAX = 50;
const UNANSWERED = new Set(["open", "awaiting_draft", "draft_ready"]);

const IN_APP_THREAD_ID = "66f6a1b2c3d4e5f6a7b8c9d0";
const IN_APP_MEMBER_ID = "66f6a1b2c3d4e5f6a7b8c9d1";

function seedThreads(): CustomerInboxThread[] {
  return [
    {
      id: IN_APP_THREAD_ID,
      channel: "in_app",
      channelUserId: IN_APP_MEMBER_ID,
      gogocashUserId: IN_APP_MEMBER_ID,
      linked: true,
      linkedHow: "app_session",
      status: "open",
      lastInboundAt: "2026-09-27T03:10:00.000Z",
      messagingWindowEndsAt: null,
      lastMessageAt: "2026-09-27T03:10:05.000Z",
      memberLastReadAt: "2026-09-27T03:10:05.000Z",
      staffLastReadAt: null,
      closedAt: null,
      resolvedVia: null,
      csat: null,
      supportBlockedUntil: null,
    },
    {
      id: "507f1f77bcf86cd7994390aa",
      channel: "line_oa",
      channelUserId: "Umockline",
      gogocashUserId: null,
      linked: false,
      linkedHow: null,
      status: "open",
      lastInboundAt: "2026-08-28T00:00:00.000Z",
      messagingWindowEndsAt: null,
      lastMessageAt: "2026-08-28T00:00:00.000Z",
      staffLastReadAt: null,
    },
    {
      id: "66f6a1b2c3d4e5f6a7b8c9d2",
      channel: "messenger",
      channelUserId: "mock-psid-1001",
      gogocashUserId: "66f6a1b2c3d4e5f6a7b8c9d3",
      linked: true,
      linkedHow: "admin",
      status: "waiting_customer",
      lastInboundAt: "2026-09-20T08:00:00.000Z",
      messagingWindowEndsAt: "2026-09-21T08:00:00.000Z",
      lastMessageAt: "2026-09-20T08:05:00.000Z",
      staffLastReadAt: "2026-09-20T08:05:00.000Z",
    },
    {
      id: "66f6a1b2c3d4e5f6a7b8c9d4",
      channel: "in_app",
      channelUserId: "66f6a1b2c3d4e5f6a7b8c9d5",
      gogocashUserId: "66f6a1b2c3d4e5f6a7b8c9d5",
      linked: true,
      linkedHow: "app_session",
      status: "self_serve",
      lastInboundAt: "2026-09-26T11:00:00.000Z",
      messagingWindowEndsAt: null,
      lastMessageAt: "2026-09-26T11:00:02.000Z",
      staffLastReadAt: null,
    },
    {
      id: "66f6a1b2c3d4e5f6a7b8c9d6",
      channel: "messenger",
      channelUserId: "mock-psid-1002",
      gogocashUserId: null,
      linked: false,
      linkedHow: null,
      status: "open",
      lastInboundAt: "2026-09-10T10:00:00.000Z",
      messagingWindowEndsAt: "2026-09-11T10:00:00.000Z",
      lastMessageAt: "2026-09-10T10:00:00.000Z",
      staffLastReadAt: null,
    },
  ];
}

function seedMessages(): Record<string, CustomerInboxMessage[]> {
  return {
    [IN_APP_THREAD_ID]: [
      {
        id: "66f6a1b2c3d4e5f6a7b8ca01",
        direction: "inbound",
        body: "Missing cashback",
        createdAt: "2026-09-27T03:08:00.000Z",
        sentByAdminId: null,
        kind: "topic",
        topic: "missing_cashback",
      },
      {
        id: "66f6a1b2c3d4e5f6a7b8ca02",
        direction: "inbound",
        body: "[record]",
        createdAt: "2026-09-27T03:08:30.000Z",
        sentByAdminId: null,
        kind: "context",
        context: {
          type: "missing_order",
          refId: "66f6a1b2c3d4e5f6a7b8cb01",
          snapshot: {
            shop_name: "Mock Shop TH",
            source_status: "pending",
            amount_minor: 14900,
            currency: "THB",
            occurred_at: "2026-09-20T00:00:00.000Z",
          },
        },
      },
      {
        id: "66f6a1b2c3d4e5f6a7b8ca03",
        direction: "inbound",
        body: "ยังไม่ได้ cashback ค่ะ <b>not bold</b> https://example.com/not-a-link",
        createdAt: "2026-09-27T03:10:00.000Z",
        sentByAdminId: null,
        kind: "text",
      },
      {
        id: "66f6a1b2c3d4e5f6a7b8ca04",
        direction: "outbound",
        body: "Thanks — your message is with our team.",
        createdAt: "2026-09-27T03:10:05.000Z",
        sentByAdminId: null,
        kind: "auto_reply",
        systemCode: "ack",
        deliveryKind: "in_app",
        deliveryState: "sent",
      },
    ],
    "507f1f77bcf86cd7994390aa": [
      {
        id: "507f1f77bcf86cd7994390bb",
        direction: "inbound",
        body: "Shop Now ไม่ขึ้นเงิน",
        createdAt: "2026-08-28T00:00:00.000Z",
        sentByAdminId: null,
      },
    ],
    "66f6a1b2c3d4e5f6a7b8c9d2": [
      {
        id: "66f6a1b2c3d4e5f6a7b8ca11",
        direction: "inbound",
        body: "How do I withdraw?",
        createdAt: "2026-09-20T08:00:00.000Z",
        sentByAdminId: null,
        kind: "text",
      },
      {
        id: "66f6a1b2c3d4e5f6a7b8ca12",
        direction: "outbound",
        body: "Open Wallet, then Withdraw.",
        createdAt: "2026-09-20T08:05:00.000Z",
        sentByAdminId: "mock-admin",
        kind: "text",
        deliveryKind: "messenger_send",
        deliveryState: "sent",
      },
    ],
    "66f6a1b2c3d4e5f6a7b8c9d4": [
      {
        id: "66f6a1b2c3d4e5f6a7b8ca21",
        direction: "inbound",
        body: "Coupon",
        createdAt: "2026-09-26T11:00:00.000Z",
        sentByAdminId: null,
        kind: "topic",
        topic: "coupon",
      },
      {
        id: "66f6a1b2c3d4e5f6a7b8ca22",
        direction: "inbound",
        body: "helped",
        createdAt: "2026-09-26T11:00:02.000Z",
        sentByAdminId: null,
        kind: "self_serve_outcome",
        outcome: "helped",
      },
    ],
    "66f6a1b2c3d4e5f6a7b8c9d6": [
      {
        id: "66f6a1b2c3d4e5f6a7b8ca31",
        direction: "inbound",
        body: "Is my cashback coming?",
        createdAt: "2026-09-10T10:00:00.000Z",
        sentByAdminId: null,
        kind: "text",
      },
    ],
  };
}

let threads = seedThreads();
let messages = seedMessages();
/** `client_request_id` claims: key → { threadId, body, messageId }. */
const claims = new Map<
  string,
  { threadId: string; body: string; messageId: string }
>();
let sequence = 0;

/** Test-only (#4380): the seeded chats and messages again, with no claims. */
export function __resetMockCustomerInboxForTest(): void {
  threads = seedThreads();
  messages = seedMessages();
  claims.clear();
  aiDrafts.clear();
  sequence = 0;
}

function snapshotFor(thread: CustomerInboxThread) {
  return thread.linked
    ? {
        linked: true,
        country: "TH",
        lastConversion: null,
        openMissingOrders: 1,
      }
    : {
        linked: false,
        country: null,
        lastConversion: null,
        openMissingOrders: 0,
      };
}

function parseLimit(raw: string | null): number | null {
  if (raw === null || raw === "") return PAGE_DEFAULT;
  const value = /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(value) && value >= 1 && value <= PAGE_MAX
    ? value
    : null;
}

/** Opaque to the client; the real API uses base64url(ms:objectId). */
function parseOffset(raw: string | null): number | null {
  if (!raw) return 0;
  const match = /^o(\d{1,6})$/.exec(raw);
  return match ? Number(match[1]) : null;
}

const invalidCursor = () =>
  err(400, {
    statusCode: 400,
    code: "INVALID_CURSOR",
    message: "The page cursor is invalid.",
  });
const invalidLimit = () =>
  err(400, {
    statusCode: 400,
    code: "INVALID_LIMIT",
    message: `limit must be an integer from 1 to ${PAGE_MAX}.`,
  });
const notFound = () => err(404, { message: "Support thread not found." });

/** Support AI stage 3: each chat's newest mock draft, by thread id. */
const aiDrafts = new Map<string, AdminV2SupportAiDraft>();

/**
 * `GET` and `POST /admin/customer-inbox/:threadId/ai-draft`, as the API
 * answers them with drafts switched on: the newest typed customer message
 * gets a canned draft once, and asking again for it returns the same draft
 * (`duplicate: true`). A chat with no customer text is 409
 * `SUPPORT_AI_NO_CUSTOMER_MESSAGE`; an unknown chat 404. The mock writes
 * no Platform activity row.
 */
export function mockCustomerInboxAiDraft(
  threadId: string,
  method: "GET" | "POST",
): MockResult {
  const thread = threads.find((row) => row.id === threadId);
  if (!thread) return notFound();
  const stored = aiDrafts.get(threadId) ?? null;
  if (method === "GET") {
    const view: AdminV2SupportAiDraftView = { enabled: true, draft: stored };
    return ok(view);
  }
  const messageId = latestCustomerMessageId(messages[threadId] ?? []);
  if (!messageId) {
    return err(409, {
      statusCode: 409,
      code: ADMIN_V2_SUPPORT_AI_NO_CUSTOMER_MESSAGE,
      message: "This chat has no customer message to answer yet.",
    });
  }
  if (stored?.messageId === messageId) {
    const again: AdminV2SupportAiDraftResult = {
      enabled: true,
      draft: stored,
      duplicate: true,
    };
    return ok(again);
  }
  const draft: AdminV2SupportAiDraft = {
    messageId,
    kind: "draft",
    decision: "reply",
    bubbles: [
      "สวัสดีค่ะ ขอบคุณที่ติดต่อ GoGoCash นะคะ",
      "การถอนเงินจะเข้าบัญชีภายใน 3–5 วันทำการค่ะ",
    ],
    sticker: false,
    handoffReason: null,
    handoffPriority: null,
    summaryForStaff: null,
    recheck: ["withdraw-time"],
    confidence: "medium",
    lookupsUsed: ["get_current_facts"],
    createdAt: new Date().toISOString(),
  };
  aiDrafts.set(threadId, draft);
  const result: AdminV2SupportAiDraftResult = {
    enabled: true,
    draft,
    duplicate: false,
  };
  return ok(result);
}

function sortAt(thread: CustomerInboxThread): number {
  return Date.parse(thread.lastMessageAt ?? thread.lastInboundAt) || 0;
}

export function mockCustomerInboxList(
  searchParams: URLSearchParams,
): MockResult {
  if (searchParams.get("paged") !== "1") {
    // Legacy array response (no filters), kept until the API drops it.
    return ok([...threads].sort((a, b) => sortAt(b) - sortAt(a)));
  }
  const limit = parseLimit(searchParams.get("limit"));
  if (limit === null) return invalidLimit();
  const offset = parseOffset(searchParams.get("cursor"));
  if (offset === null) return invalidCursor();
  const channel = searchParams.get("channel");
  const status = searchParams.get("status");
  const unanswered = searchParams.get("unanswered") === "1";
  const rows = threads
    .filter((row) => !channel || row.channel === channel)
    .filter((row) => !status || row.status === status)
    .filter((row) => !unanswered || UNANSWERED.has(row.status))
    .sort((a, b) => sortAt(b) - sortAt(a));
  const page = rows.slice(offset, offset + limit);
  return ok({
    items: page,
    next_cursor: offset + limit < rows.length ? `o${offset + limit}` : null,
  });
}

export function mockCustomerInboxThread(
  threadId: string,
  searchParams: URLSearchParams,
): MockResult {
  const thread = threads.find((row) => row.id === threadId);
  if (!thread) return notFound();
  const all = messages[threadId] ?? [];
  if (searchParams.get("paged") !== "1") {
    return ok({ thread, messages: all, snapshot: snapshotFor(thread) });
  }
  const limit = parseLimit(searchParams.get("limit"));
  if (limit === null) return invalidLimit();
  // `before` counts messages already shown from the newest end.
  const skipped = parseOffset(searchParams.get("before"));
  if (skipped === null) return invalidCursor();
  const end = Math.max(0, all.length - skipped);
  const start = Math.max(0, end - limit);
  const detail: CustomerInboxThreadDetail = {
    thread,
    messages: all.slice(start, end),
    snapshot: snapshotFor(thread),
    next_before: start > 0 ? `o${all.length - start}` : null,
  };
  return ok(detail);
}

function stringField(body: unknown, key: string): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function touch(
  thread: CustomerInboxThread,
  patch: Partial<CustomerInboxThread>,
) {
  threads = threads.map((row) =>
    row.id === thread.id ? { ...row, ...patch } : row,
  );
}

export type MockCustomerInboxWriteOptions = {
  /** #4273 call 2B: a linked Messenger chat's late reply is recorded here. */
  lateMessengerRoute?: boolean;
};

export function mockCustomerInboxWrite(
  path: string[],
  body: unknown,
  options: MockCustomerInboxWriteOptions = {},
): MockResult | null {
  const [, , threadId, verb] = path;
  if (path.length !== 4 || !threadId) return null;
  const thread = threads.find((row) => row.id === threadId);
  if (!thread) return notFound();
  const now = new Date().toISOString();

  if (verb === "link") {
    if (thread.channel === "in_app") {
      return err(409, {
        statusCode: 409,
        code: "THREAD_LINK_FORBIDDEN",
        message: "In-app threads cannot be linked by hand.",
      });
    }
    if (thread.linked) {
      return err(409, {
        statusCode: 409,
        code: "THREAD_ALREADY_LINKED",
        message: "This thread is already linked to a member.",
      });
    }
    const userId = stringField(body, "userId")?.trim() ?? "";
    if (!/^[0-9a-f]{24}$/i.test(userId)) {
      return err(400, { message: "userId is invalid." });
    }
    touch(thread, { linked: true, linkedHow: "admin", gogocashUserId: userId });
    return mockCustomerInboxThread(threadId, new URLSearchParams());
  }

  if (verb === "send") {
    const text = stringField(body, "body")?.trim() ?? "";
    if (!text) return err(400, { message: "Reply body is required." });
    if (text.length > 5000) {
      return err(400, {
        message: ["body must be shorter than or equal to 5000 characters"],
      });
    }
    const windowClosed =
      thread.channel === "messenger" &&
      Date.now() >= Date.parse(thread.lastInboundAt) + 24 * 60 * 60 * 1000;
    if (windowClosed && !options.lateMessengerRoute) {
      return err(403, { message: "Messenger 24-hour window has closed." });
    }
    const requestId = stringField(body, "client_request_id");
    const claimKey = requestId ? `${threadId}:${requestId}` : null;
    const existing = claimKey ? claims.get(claimKey) : undefined;
    if (existing) {
      if (existing.body !== text) {
        return err(409, {
          statusCode: 409,
          code: "IDEMPOTENCY_KEY_REUSED",
          message: "This request key was already used for a different reply.",
        });
      }
      return ok({
        ok: true,
        messageId: existing.messageId,
        deliveryState: "sent",
        duplicate: true,
      });
    }
    sequence += 1;
    const messageId = `mock-out-${sequence}`;
    messages = {
      ...messages,
      [threadId]: [
        ...(messages[threadId] ?? []),
        {
          id: messageId,
          direction: "outbound",
          body: text,
          createdAt: now,
          sentByAdminId: "mock-admin",
          kind: "text",
          deliveryKind:
            thread.channel === "line_oa"
              ? "line_push"
              : thread.channel === "messenger" && !windowClosed
                ? "messenger_send"
                : "in_app",
          deliveryState: "sent",
        },
      ],
    };
    if (claimKey) claims.set(claimKey, { threadId, body: text, messageId });
    touch(thread, { status: "waiting_customer", lastMessageAt: now });
    return ok({ ok: true, messageId, deliveryState: "sent", duplicate: false });
  }

  if (verb === "close") {
    if (thread.status !== "closed") {
      touch(thread, { status: "closed", closedAt: now, resolvedVia: "staff" });
    }
    return ok({ ok: true });
  }

  if (verb === "read") {
    touch(thread, { staffLastReadAt: now });
    return { status: 204, body: null };
  }

  return null;
}
