/**
 * #5723 email slice 2.4: the member record's Messages tab.
 *
 * `GET /admin/members/:userId/messages` lists what the API sent one member,
 * from the member delivery ledger (`notificationdeliveries`): each catalog
 * event on each channel (email, push, LINE, and the in-app Activity row),
 * newest first, paged. The ops-alert ledger (`opsalertdeliveries`), the other
 * email ledger, holds no member: its rows go to the ops mailbox, so it adds
 * nothing to a member's list.
 *
 * Super Admin only (`@Roles('superadmin')`), as the member emails on Campaigns
 * are (#4232, page 50 decision 2): a custom role is never admitted. The
 * member lookup is the activity read's (an id that is not 24 hex characters
 * is 400 "User not found", an unknown member 404 "User not found", a linked
 * MyCashback id reads its member, an unlinked one an empty page); a member
 * outside the admin's markets is 403 "This record is outside your assigned
 * markets." before any row is read. Every answered read writes one access-log
 * row, `ADMIN_V2_MEMBER_MESSAGES_READ_ACTION` (entity `user`, the member's id,
 * the page numbers). Not readable through the admin MCP.
 *
 * Nothing that reaches a member is sent: no address, phone, LINE id, device,
 * subject, words or amount (the in-app row's stored `vars` stay on the
 * server), and only the first `ADMIN_V2_MEMBER_MESSAGE_PROVIDER_ID_LENGTH`
 * characters of the email provider's message id.
 */

export function adminV2MemberMessagesPath(userId: string): string {
  return `/admin/members/${encodeURIComponent(userId)}/messages`;
}

export const ADMIN_V2_MEMBER_MESSAGES_READ_ACTION = "member.messages_viewed";
export const ADMIN_V2_MEMBER_MESSAGES_DEFAULT_LIMIT = 20;
export const ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT = 100;
export const ADMIN_V2_MEMBER_MESSAGES_MAX_PAGE = 1000;
/** How much of the provider's message id the read sends. */
export const ADMIN_V2_MEMBER_MESSAGE_PROVIDER_ID_LENGTH = 8;

/**
 * The ledger channels a member's row can be on. A ledger row on any other
 * channel (the promotional push daily-cap slots, `promo_push_cap`) is a
 * counter, not a message, and is never listed.
 */
export const ADMIN_V2_MEMBER_MESSAGE_CHANNELS = [
  "email",
  "push",
  "line",
  "in_app",
] as const;
export type AdminV2MemberMessageChannel =
  (typeof ADMIN_V2_MEMBER_MESSAGE_CHANNELS)[number];

/**
 * Our own send outcome, the ledger's `status`. `claimed` is the row taken
 * before the send with no answer recorded since: a send still running, one
 * that stopped, or an email the provider took whose `sent` write failed.
 * `failed` email rows carry `errorKind`. In-app rows are `sent` on insert.
 */
export const ADMIN_V2_MEMBER_MESSAGE_STATUSES = [
  "claimed",
  "sent",
  "failed",
] as const;
export type AdminV2MemberMessageStatus =
  (typeof ADMIN_V2_MEMBER_MESSAGE_STATUSES)[number];

/**
 * What the email provider reported after the send (#5724 slice 3.1), most
 * telling first: one email can be delivered and then complained about, so
 * the list names the first of these the row has a time for.
 */
export const ADMIN_V2_MEMBER_MESSAGE_OUTCOMES = [
  "complained",
  "bounced",
  "suppressed",
  "failed",
  "delivered",
  "delayed",
] as const;
export type AdminV2MemberMessageOutcome =
  (typeof ADMIN_V2_MEMBER_MESSAGE_OUTCOMES)[number];

/**
 * `channel` one of the channels above, `page` 1 to 1000 (default 1),
 * `limit` 1 to 100 (default 20). Any other key, or a value outside these, is
 * the validation pipe's 400 ("channel must be one of the following values:
 * email, push, line, in_app"; "limit must not be greater than 100"). The
 * query checks run before the member lookup.
 */
export interface AdminV2MemberMessagesQuery {
  channel?: AdminV2MemberMessageChannel;
  page?: number;
  limit?: number;
}

export interface AdminV2MemberMessage {
  /** The ledger row's id. */
  id: string;
  /** The catalog event key, as stored ("withdrawal.paid"). */
  event: string;
  /** The catalog's name for it ("Withdrawal paid"); null for a key the catalog no longer has. */
  eventLabel: string | null;
  channel: AdminV2MemberMessageChannel;
  status: AdminV2MemberMessageStatus;
  /**
   * Why a failed email was not sent, one plain word as the ledger stores it
   * (`rate_limited`, `network`, `rejected`, ...); null otherwise.
   */
  errorKind: string | null;
  /** The provider's report on a sent email; null until one arrives, and on every other channel. */
  outcome: AdminV2MemberMessageOutcome | null;
  /** When the row was written (ISO 8601, UTC): the list's order. */
  at: string;
  /** When it was sent (ISO 8601, UTC); null while not sent. */
  sentAt: string | null;
  /** The start of the provider's message id; null when there is none (every row but a sent email). */
  providerIdShort: string | null;
}

export interface AdminV2MemberMessagesResponse {
  data: AdminV2MemberMessage[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

/** The provider outcome times a ledger row can carry (`provider_outcome`). */
export type AdminV2MemberMessageOutcomeTimes = {
  readonly delivered_at?: unknown;
  readonly delivery_delayed_at?: unknown;
  readonly bounced_at?: unknown;
  readonly complained_at?: unknown;
  readonly failed_at?: unknown;
  readonly suppressed_at?: unknown;
};

const OUTCOME_FIELD: Readonly<
  Record<AdminV2MemberMessageOutcome, keyof AdminV2MemberMessageOutcomeTimes>
> = {
  complained: "complained_at",
  bounced: "bounced_at",
  suppressed: "suppressed_at",
  failed: "failed_at",
  delivered: "delivered_at",
  delayed: "delivery_delayed_at",
};

function isTime(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

/** The most telling provider outcome the row has a time for, or null. */
export function adminV2MemberMessageOutcome(
  times: AdminV2MemberMessageOutcomeTimes | null | undefined,
): AdminV2MemberMessageOutcome | null {
  if (!times || typeof times !== "object") return null;
  for (const outcome of ADMIN_V2_MEMBER_MESSAGE_OUTCOMES) {
    if (isTime(times[OUTCOME_FIELD[outcome]])) return outcome;
  }
  return null;
}

/** The first characters of a provider message id, or null when there is none. */
export function adminV2ShortProviderId(id: unknown): string | null {
  if (typeof id !== "string") return null;
  const trimmed = id.trim();
  return trimmed
    ? trimmed.slice(0, ADMIN_V2_MEMBER_MESSAGE_PROVIDER_ID_LENGTH)
    : null;
}

/** A stored status read as the contract's; anything else is the schema's default, `claimed`. */
export function adminV2MemberMessageStatus(
  value: unknown,
): AdminV2MemberMessageStatus {
  return (ADMIN_V2_MEMBER_MESSAGE_STATUSES as readonly unknown[]).includes(
    value,
  )
    ? (value as AdminV2MemberMessageStatus)
    : "claimed";
}
