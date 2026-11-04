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
  // 409 on a send whose thread was erased mid-write; the row is removed, so
  // a retry with the same `client_message_id` is safe.
  "SUPPORT_THREAD_GONE",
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
  // S14 staff mute (`POST /admin/customer-inbox/:threadId/mute`).
  "THREAD_MUTE_FORBIDDEN",
  "INVALID_MUTE_UNTIL",
  // #4273 v2 block (`POST|DELETE /admin/customer-inbox/:threadId/block`):
  // in-app chats only.
  "THREAD_BLOCK_FORBIDDEN",
] as const;
export type SupportChatErrorCode = (typeof SUPPORT_CHAT_ERROR_CODES)[number];

/** The message kinds a member may send (`POST /support/chat/messages`). */
export const SUPPORT_CHAT_MEMBER_SEND_KINDS = [
  "text",
  "topic",
  "context",
  "self_serve_outcome",
] as const satisfies readonly SupportMessageKind[];
export type SupportChatMemberSendKind =
  (typeof SUPPORT_CHAT_MEMBER_SEND_KINDS)[number];

/**
 * What a server-written (`auto_reply` / `system`) message is. The app keys UI
 * on it: `status_answer` and `coupon_help` are followed by the "That answers
 * it" / "I still need help" chips; `closed` is a centred system line.
 */
export const SUPPORT_CHAT_SYSTEM_CODES = [
  "ack",
  "status_answer",
  "coupon_help",
  "closed",
] as const;
export type SupportChatSystemCode = (typeof SUPPORT_CHAT_SYSTEM_CODES)[number];

export type SupportChatAttachmentMeta = {
  id: string;
  width: number;
  height: number;
};

/**
 * The member's own claim or withdrawal, copied when it was attached. Money is
 * exactly as the source stores it and never recomputed; `amount_minor` is
 * null when the source does not store integer minor units.
 */
export type SupportChatContextSnapshot = {
  shop_name: string | null;
  /** The source record's own status value (e.g. `pending`, `paid`). */
  source_status: string | null;
  amount_minor: number | null;
  currency: string | null;
  /** ISO-8601 UTC. */
  occurred_at: string | null;
};

/**
 * One message as the member app reads it. Allowlisted: never carries staff
 * identity, provider ids, the channel user id, or attachment storage keys.
 */
export type SupportChatMemberMessage = {
  id: string;
  author: "me" | "support" | "system";
  kind: SupportMessageKind;
  /**
   * Member text, staff text, or server copy rendered in the reader's locale.
   * Absent on the member's own structured messages (topic, context, outcome).
   */
  body?: string;
  /** Server-written messages only. */
  system_code?: SupportChatSystemCode;
  topic?: SupportTopic;
  context?: {
    type: SupportContextType;
    ref_id: string;
    snapshot?: SupportChatContextSnapshot | null;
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

/**
 * Support hours, present only when `SUPPORT_HOURS_JSON` is configured. Never
 * an ETA: `next_open_at` is when the configured window next opens (null while
 * it is open), not when a reply will arrive.
 */
export type SupportChatHours = {
  open_now: boolean;
  /** ISO-8601 UTC, or null while open. */
  next_open_at: string | null;
  /** The configured window in the reader's locale, e.g. `Mon–Fri, 09:00–18:00 (GMT+7)`. */
  label: string;
};

/** `GET /support/chat`. Never creates a thread. */
export type SupportChatHome = {
  thread: SupportChatThreadSummary | null;
  topics: SupportTopic[];
  support_hours: SupportChatHours | null;
  attachments_enabled: boolean;
};

/** `GET /support/chat/messages`: oldest-first page plus opaque cursors. */
export type SupportChatMessagesPage = {
  items: SupportChatMemberMessage[];
  /** Pass as `before` for the next older page; null when there is none. */
  next_before: string | null;
  /**
   * Pass as `after` to poll for newer messages; null before the first one.
   * An `after` page also repeats the messages from the 2 seconds just behind
   * the cursor (a write can become visible after a newer one was read), so
   * clients merge pages by message `id`.
   */
  latest: string | null;
};

/** `POST /support/chat/messages` (201 first write, 200 identical replay). */
export type SupportChatSendResult = {
  message: SupportChatMemberMessage;
  thread: SupportChatThreadSummary;
};
