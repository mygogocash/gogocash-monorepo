/**
 * Support inbox + in-app support chat contracts (plan 2026-09-27, §5.1).
 *
 * One source of truth for the support channel/status/kind vocabularies. The
 * API's Mongoose enums import these arrays, so adding a value here is the
 * expand step; nothing in this file may be removed or renamed once a row has
 * been written with it.
 *
 * Erasable TypeScript only (no enums/namespaces): the admin (Turbopack), the
 * customer app (Metro/Babel) and the API (SWC) all consume this source
 * directly.
 */

/**
 * Where a support thread lives. `line_oa` and `messenger` are provider
 * conversations reached through their webhooks; `in_app` is the native
 * GoGoCash chat, keyed by `channel_user_id = <GoGoCash user id>`.
 */
export const SUPPORT_CHANNELS = ["line_oa", "messenger", "in_app"] as const;
export type SupportChannel = (typeof SUPPORT_CHANNELS)[number];

/**
 * Internal thread status. `self_serve` is an `in_app` thread the member is
 * resolving with structured answers; it is not in the staff queue.
 */
export const SUPPORT_THREAD_STATUSES = [
  "open",
  "awaiting_draft",
  "draft_ready",
  "waiting_customer",
  "closed",
  "self_serve",
] as const;
export type SupportThreadStatus = (typeof SUPPORT_THREAD_STATUSES)[number];

/** Statuses that mean "a member is waiting on staff" (the Unanswered filter). */
export const SUPPORT_UNANSWERED_STATUSES = [
  "open",
  "awaiting_draft",
  "draft_ready",
] as const satisfies readonly SupportThreadStatus[];

/** How a thread was tied to a GoGoCash account. Stored as a plain string. */
export const SUPPORT_LINKED_HOW = ["admin", "id_line", "app_session"] as const;
export type SupportLinkedHow = (typeof SUPPORT_LINKED_HOW)[number];

/** Message shape. Absent on legacy rows means `text`. */
export const SUPPORT_MESSAGE_KINDS = [
  "text",
  "topic",
  "context",
  "self_serve_outcome",
  "system",
  "auto_reply",
  "csat_prompt",
] as const;
export type SupportMessageKind = (typeof SUPPORT_MESSAGE_KINDS)[number];

export const SUPPORT_TOPICS = [
  "missing_cashback",
  "withdrawal",
  "coupon",
  "account",
  "other",
] as const;
export type SupportTopic = (typeof SUPPORT_TOPICS)[number];

export const SUPPORT_CONTEXT_TYPES = ["missing_order", "withdrawal"] as const;
export type SupportContextType = (typeof SUPPORT_CONTEXT_TYPES)[number];

export const SUPPORT_SELF_SERVE_OUTCOMES = ["helped", "need_help"] as const;
export type SupportSelfServeOutcome =
  (typeof SUPPORT_SELF_SERVE_OUTCOMES)[number];

/**
 * How an outbound row was delivered. Drives the channel-usage cost ledger:
 * only `line_push` is a billable LINE message.
 */
export const SUPPORT_DELIVERY_KINDS = [
  "line_push",
  "line_reply",
  "messenger_send",
  "in_app",
] as const;
export type SupportDeliveryKind = (typeof SUPPORT_DELIVERY_KINDS)[number];

/**
 * Staff sends claim a row as `pending` before the provider call, then mark it
 * `sent` or `failed`. Absent on legacy rows means `sent`.
 */
export const SUPPORT_DELIVERY_STATES = ["pending", "sent", "failed"] as const;
export type SupportDeliveryState = (typeof SUPPORT_DELIVERY_STATES)[number];

export const SUPPORT_RESOLVED_VIA = ["staff", "self_serve"] as const;
export type SupportResolvedVia = (typeof SUPPORT_RESOLVED_VIA)[number];

export const SUPPORT_CSAT_SCORES = ["helpful", "not_helpful"] as const;
export type SupportCsatScore = (typeof SUPPORT_CSAT_SCORES)[number];

export const SUPPORT_CSAT_REASONS = [
  "not_solved",
  "too_slow",
  "unclear",
] as const;
export type SupportCsatReason = (typeof SUPPORT_CSAT_REASONS)[number];

/** What the member app shows for its own thread (never the internal status). */
export const MEMBER_THREAD_STATES = [
  "new",
  "self_serve",
  "with_team",
  "waiting_for_you",
  "closed",
] as const;
export type MemberThreadState = (typeof MEMBER_THREAD_STATES)[number];

/** Member text cap after NFC + control/bidi stripping. Longer is a 400. */
export const SUPPORT_CHAT_TEXT_MAX = 2000;
/** Staff reply cap (unchanged from the LINE/Messenger inbox). */
export const SUPPORT_STAFF_TEXT_MAX = 5000;
/** Largest page any support list or message endpoint returns. */
export const SUPPORT_CHAT_PAGE_MAX = 50;
/** Default page size when `limit` is omitted. */
export const SUPPORT_CHAT_PAGE_DEFAULT = 30;
/** Opaque cursor length cap (`base64url(ms + ":" + objectId)`). */
export const SUPPORT_CHAT_CURSOR_MAX = 64;

/**
 * Stable `code` values in `{ statusCode, code, message }` error bodies. Clients
 * map `code` to localized copy and never render `message`.
 */
export const SUPPORT_CHAT_ERROR_CODES = [
  // Member routes (/support/chat/*).
  "SUPPORT_CHAT_DISABLED",
  "SUPPORT_STORAGE_NOT_READY",
  "CURSOR_CONFLICT",
  "INVALID_CURSOR",
  "INVALID_LIMIT",
  "MESSAGE_EMPTY",
  "MESSAGE_TOO_LONG",
  "KIND_FIELDS_MISMATCH",
  "CONTEXT_NOT_FOUND",
  "IDEMPOTENCY_KEY_REUSED",
  "SUPPORT_CHAT_PAUSED",
  "RATE_LIMITED",
  "THREAD_NOT_CLOSED",
  "CSAT_ALREADY_SUBMITTED",
  "ATTACHMENTS_DISABLED",
  "UNSUPPORTED_IMAGE",
  "IMAGE_TOO_LARGE",
  "TOO_MANY_FILES",
  // Admin customer-inbox routes.
  "IN_APP_DISABLED",
  "THREAD_LINK_FORBIDDEN",
  "THREAD_ALREADY_LINKED",
] as const;
export type SupportChatErrorCode = (typeof SUPPORT_CHAT_ERROR_CODES)[number];

export type SupportChatAttachmentMeta = {
  id: string;
  width: number;
  height: number;
};

/**
 * One message as the member app reads it. Allowlisted: never carries staff
 * identity, provider ids, the channel user id, or attachment storage keys.
 */
export type SupportChatMemberMessage = {
  id: string;
  author: "me" | "support" | "system";
  kind: SupportMessageKind;
  body?: string;
  topic?: SupportTopic;
  context?: {
    type: SupportContextType;
    ref_id: string;
  };
  outcome?: SupportSelfServeOutcome;
  attachments?: SupportChatAttachmentMeta[];
  /** ISO-8601 UTC. */
  created_at: string;
  delivery: "sent" | "seen";
};

/** The member's own thread, as `GET /support/chat` returns it. */
export type SupportChatThreadSummary = {
  state: MemberThreadState;
  unread_count: number;
  /** ISO-8601 UTC, or null before the first message. */
  last_message_at: string | null;
};
