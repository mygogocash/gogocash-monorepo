/**
 * Test fixtures for page 12, in the shapes the API sends (`serializeThread`,
 * `serializeMessage` and the #4273 slice 1 keys from #5295). Times are
 * relative to `now`, so "waiting 3 h 12 m" reads the same in every zone.
 * Quick answers are `auto_reply` rows with their code, as
 * support-chat.service.ts writes them.
 */
import type {
  AdminV2InboxMessage,
  AdminV2InboxSnapshot,
  AdminV2InboxThread,
  AdminV2InboxThreadView,
} from "@gogocash/contracts";

const MINUTE = 60_000;
const HOUR = 3_600_000;

export const NATTAYA_ID = "66f2a0c4b18e3d5a7c9f1b20";
export const NATTAYA_USER = "66f2a0c4b18e3d5a7c9f1b24";
export const ARTHIT_ID = "66d7c1f0e3b2a49587c6d010";
export const MEW_ID = "66e91b07c2d4f8a1b3c5e7a0";
export const BOSS_ID = "66e91b07c2d4f8a1b3c5e700";

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function thread(
  now: number,
  over: Partial<AdminV2InboxThread> & Pick<AdminV2InboxThread, "id">,
): AdminV2InboxThread {
  return {
    channel: "in_app",
    channelUserId: over.gogocashUserId ?? over.id,
    gogocashUserId: null,
    linked: true,
    linkedHow: "app_session",
    status: "open",
    lastInboundAt: iso(now - HOUR),
    messagingWindowEndsAt: null,
    lastMessageAt: iso(now - HOUR),
    memberLastReadAt: null,
    staffLastReadAt: null,
    closedAt: null,
    resolvedVia: null,
    csat: null,
    supportBlockedUntil: null,
    memberName: { displayName: null, source: null },
    lastMessage: null,
    topic: null,
    unread: false,
    following: false,
    alertsMuted: false,
    block: null,
    ...over,
  };
}

/** The chats of board 1A, newest first. */
export function inboxThreads(now: number): AdminV2InboxThread[] {
  return [
    thread(now, {
      id: ARTHIT_ID,
      gogocashUserId: "66d7c1f0e3b2a49587c6d013",
      memberName: { displayName: "arthit.k", source: "username" },
      lastInboundAt: iso(now - 12 * MINUTE),
      lastMessageAt: iso(now - 12 * MINUTE),
      lastMessage: {
        direction: "inbound",
        kind: "text",
        preview: "I can’t change my phone number.",
        hasPhotos: false,
        at: iso(now - 12 * MINUTE),
      },
      topic: "account",
      unread: true,
    }),
    thread(now, {
      id: MEW_ID,
      channel: "line_oa",
      channelUserId: "U4af4980629f8e3c1b2d7e9a0c5f61b22",
      linked: false,
      linkedHow: null,
      lastInboundAt: iso(now - 52 * MINUTE),
      lastMessageAt: iso(now - 52 * MINUTE),
      lastMessage: {
        direction: "inbound",
        kind: "text",
        preview: "How do I link my LINE to my account?",
        hasPhotos: false,
        at: iso(now - 52 * MINUTE),
      },
      unread: true,
    }),
    thread(now, {
      id: NATTAYA_ID,
      gogocashUserId: NATTAYA_USER,
      memberName: { displayName: "nattaya.s", source: "username" },
      lastInboundAt: iso(now - (3 * HOUR + 12 * MINUTE)),
      lastMessageAt: iso(now - (3 * HOUR + 12 * MINUTE)),
      lastMessage: {
        direction: "inbound",
        kind: "text",
        preview: "Order 2410186XK3. The cashback is still not there.",
        hasPhotos: false,
        at: iso(now - (3 * HOUR + 12 * MINUTE)),
      },
      topic: "missing_cashback",
      staffLastReadAt: iso(now - 3 * HOUR),
    }),
    thread(now, {
      id: BOSS_ID,
      channel: "line_oa",
      channelUserId: "U77c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4",
      gogocashUserId: "66e91b07c2d4f8a1b3c5e702",
      linkedHow: "admin",
      memberName: { displayName: "boss.t", source: "username" },
      status: "waiting_customer",
      lastInboundAt: iso(now - 5 * HOUR),
      lastMessageAt: iso(now - 4 * HOUR),
      lastMessage: {
        direction: "outbound",
        kind: "text",
        preview: "Please send a photo of your order receipt.",
        hasPhotos: false,
        at: iso(now - 4 * HOUR),
      },
      staffLastReadAt: iso(now - 4 * HOUR),
    }),
  ];
}

export function message(
  over: Partial<AdminV2InboxMessage> & Pick<AdminV2InboxMessage, "id">,
): AdminV2InboxMessage {
  return {
    direction: "inbound",
    body: "",
    createdAt: new Date(0).toISOString(),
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

const LINKED: AdminV2InboxSnapshot = {
  linked: true,
  country: "TH",
  lastConversion: { status: "approved", at: "2026-10-20T05:00:00.000Z" },
  openMissingOrders: 1,
};

/** Each chat as `GET /admin/customer-inbox/:threadId?paged=1` answers it. */
export function inboxThreadViews(
  now: number,
): Record<string, AdminV2InboxThreadView> {
  const rows = new Map(inboxThreads(now).map((row) => [row.id, row]));
  const at = (ago: number) => iso(now - ago);
  return {
    [NATTAYA_ID]: {
      thread: rows.get(NATTAYA_ID)!,
      snapshot: LINKED,
      next_before: null,
      messages: [
        message({
          id: "m-n1",
          kind: "context",
          body: "[record]",
          createdAt: at(3 * HOUR + 15 * MINUTE),
          context: {
            type: "missing_order",
            refId: "66f2a0c4b18e3d5a7c9f1c01",
            snapshot: {
              shop_name: "Shopee TH",
              source_status: "submitted",
              amount_minor: null,
              currency: "THB",
              occurred_at: "2026-10-18T05:00:00.000Z",
            },
          },
        }),
        message({
          id: "m-n2",
          kind: "self_serve_outcome",
          body: "need_help",
          outcome: "need_help",
          createdAt: at(3 * HOUR + 14 * MINUTE),
        }),
        message({
          id: "m-n3",
          body: "Hi, I bought from Shopee on 18/10 and the cashback is still not there.",
          createdAt: at(3 * HOUR + 13 * MINUTE),
        }),
        message({
          id: "m-n4",
          direction: "outbound",
          kind: "auto_reply",
          systemCode: "ack",
          body: "Thanks, Nattaya. Our team answers Monday to Friday, 09:00 to 18:00.",
          createdAt: at(3 * HOUR + 13 * MINUTE),
          deliveryKind: "in_app",
        }),
        message({
          id: "m-n5",
          body: "Order 2410186XK3. The cashback is still not there.",
          createdAt: at(3 * HOUR + 12 * MINUTE),
          attachmentIds: ["att_receipt_1"],
          attachments: [
            {
              id: "att_receipt_1",
              width: 1080,
              height: 1920,
              contentType: "image/jpeg",
            },
          ],
        }),
      ],
    },
    [ARTHIT_ID]: {
      thread: rows.get(ARTHIT_ID)!,
      snapshot: {
        ...LINKED,
        openMissingOrders: 0,
        lastConversion: { status: "approved", at: "2026-10-12T05:00:00.000Z" },
      },
      next_before: null,
      messages: [
        message({
          id: "m-a1",
          kind: "topic",
          topic: "account",
          body: "Account",
          createdAt: at(14 * MINUTE),
        }),
        message({
          id: "m-a2",
          direction: "outbound",
          kind: "auto_reply",
          systemCode: "status_answer",
          body: "Claim for Shopee on 18/10/2026: Pending.",
          createdAt: at(13 * MINUTE),
        }),
        message({
          id: "m-a3",
          direction: "outbound",
          kind: "auto_reply",
          systemCode: "coupon_help",
          body: "Coupons apply at checkout.",
          createdAt: at(13 * MINUTE),
        }),
        message({
          id: "m-a4",
          body: "I can’t change my phone number.",
          createdAt: at(12 * MINUTE),
        }),
      ],
    },
    [MEW_ID]: {
      thread: rows.get(MEW_ID)!,
      snapshot: {
        linked: false,
        country: null,
        lastConversion: null,
        openMissingOrders: 0,
      },
      next_before: null,
      messages: [
        message({ id: "m-m1", body: "Hi", createdAt: at(53 * MINUTE) }),
        message({
          id: "m-m2",
          body: "How do I link my LINE to my account?",
          createdAt: at(52 * MINUTE),
        }),
      ],
    },
    [BOSS_ID]: {
      thread: rows.get(BOSS_ID)!,
      snapshot: {
        ...LINKED,
        openMissingOrders: 0,
        lastConversion: { status: "pending", at: "2026-10-22T05:00:00.000Z" },
      },
      next_before: null,
      messages: [
        message({
          id: "m-b1",
          body: "I want my money back",
          createdAt: at(5 * HOUR),
        }),
        message({
          id: "m-b2",
          direction: "outbound",
          body: "Please send a photo of your order receipt.",
          createdAt: at(4 * HOUR),
          sentByAdminId: "a3",
          senderDisplayName: "ploy.k",
          deliveryKind: "line_push",
        }),
      ],
    },
  };
}
