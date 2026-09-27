// Customer inbox wire types, kept apart from lib/api.ts so the mock
// fixtures (lib/mockCustomerInbox.ts) can use them without an import cycle
// through lib/mockApiCore.ts. lib/api.ts re-exports them unchanged.
import type {
  SupportChannel,
  SupportContextType,
  SupportCsatReason,
  SupportCsatScore,
  SupportDeliveryKind,
  SupportDeliveryState,
  SupportMessageKind,
  SupportResolvedVia,
  SupportSelfServeOutcome,
  SupportThreadStatus,
  SupportTopic,
} from "@gogocash/contracts";

/**
 * Customer inbox (LINE OA, Messenger and in-app chat). Mirrors the staff
 * serializers in `apps/api/src/support-inbox/support-inbox.service.ts`; the
 * vocabularies come from `@gogocash/contracts` (plan 2026-09-27 §5.1, §5.5).
 * Fields added by S4 are optional so a pre-S4 API still type-checks here.
 */
export type CustomerInboxThread = {
  id: string;
  channel: SupportChannel;
  /** LINE/Messenger provider id; for `in_app` it is the GoGoCash user id. */
  channelUserId: string;
  gogocashUserId: string | null;
  linked: boolean;
  linkedHow: string | null;
  status: SupportThreadStatus;
  lastInboundAt: string;
  messagingWindowEndsAt: string | null;
  lastMessageAt?: string | null;
  memberLastReadAt?: string | null;
  staffLastReadAt?: string | null;
  closedAt?: string | null;
  resolvedVia?: SupportResolvedVia | null;
  csat?: {
    score: SupportCsatScore;
    reason: SupportCsatReason | null;
    at: string;
  } | null;
  supportBlockedUntil?: string | null;
};

export type CustomerInboxSnapshot = {
  linked: boolean;
  country: string | null;
  lastConversion: { status: string; at: string | null } | null;
  openMissingOrders: number;
};

/** Source record copied when the member attached it. Money is minor units. */
export type CustomerInboxContextSnapshot = {
  shop_name: string | null;
  source_status: string | null;
  amount_minor: number | null;
  currency: string | null;
  occurred_at: string | null;
};

export type CustomerInboxMessage = {
  id: string;
  direction: "inbound" | "outbound";
  body: string;
  createdAt: string;
  sentByAdminId: string | null;
  /** Absent on a pre-S4 API: read as `text`. */
  kind?: SupportMessageKind;
  systemCode?: string | null;
  topic?: SupportTopic | null;
  context?: {
    type: SupportContextType;
    refId: string;
    snapshot: CustomerInboxContextSnapshot | null;
  } | null;
  outcome?: SupportSelfServeOutcome | null;
  attachmentIds?: string[];
  deliveryKind?: SupportDeliveryKind | null;
  /** Absent means `sent` (legacy rows). */
  deliveryState?: SupportDeliveryState;
};

export type CustomerInboxThreadDetail = {
  thread: CustomerInboxThread;
  messages: CustomerInboxMessage[];
  snapshot: CustomerInboxSnapshot;
  /** `paged=1` only: cursor for the next older page, or null at the start. */
  next_before?: string | null;
};

/** `GET /admin/customer-inbox?paged=1` filters (all optional). */
export type CustomerInboxListQuery = {
  channel?: SupportChannel;
  status?: SupportThreadStatus;
  unanswered?: boolean;
  cursor?: string;
  limit?: number;
};

export type CustomerInboxThreadPage = {
  items: CustomerInboxThread[];
  next_cursor: string | null;
};

/** Staff send result. `duplicate` means the idempotency key already had a claim. */
export type CustomerInboxSendResult = {
  ok: true;
  messageId?: string;
  deliveryState?: SupportDeliveryState;
  duplicate?: boolean;
};
