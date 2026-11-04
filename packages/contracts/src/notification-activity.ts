/**
 * The member-facing Activity list: this member's own money and account events.
 *
 * Activity is NOT a feed. It is a second reading of the notification delivery
 * ledger the API already writes — the same eleven catalog events, the same copy,
 * scoped to one member and shown only to them. There is no social surface, no
 * other member's name, and no event that is not already a notification.
 *
 * Why a contract module rather than two hand-written interfaces: the API renders
 * the row copy (so it cannot drift from the email and push the member also got),
 * and the app renders the row. The destination a row opens is therefore decided
 * once, HERE, by a total function over the event keys — a mapping split across
 * the two apps would drift the first time a catalog event was added.
 */

import type { UserLocale } from "./user-locale.ts";

/**
 * The eleven events a member can see. Deliberately a copy of the API's
 * `NOTIFICATION_EVENT_KEYS` rather than an import: `packages/contracts` must not
 * depend on `apps/api`. `notification-activity.contract-parity.spec.ts` asserts
 * the two lists are identical in membership and order, so the duplication cannot
 * rot silently.
 */
export const NOTIFICATION_ACTIVITY_EVENT_KEYS = [
  "cashback.tracked",
  "cashback.confirmed",
  "withdrawal.requested",
  "withdrawal.approved",
  "withdrawal.paid",
  "withdrawal.rejected",
  "withdrawal.returned",
  "withdrawal.payout_details_requested",
  "withdrawal.payout_details_reminder",
  "withdrawal.payout_details_expired",
  "quest.points_earned",
  "referral.friend_joined",
  "referral.bonus_credited",
  "referral.bonus_taken_back",
  "referral.bonus_restored",
  "security.email_changed",
  "security.new_sign_in",
] as const;

export type NotificationActivityEventKey =
  (typeof NOTIFICATION_ACTIVITY_EVENT_KEYS)[number];

/**
 * The ledger `channel` that backs this list.
 *
 * It is a channel in the ledger's sense (one claimed row per occurrence, fenced
 * by the same idempotency key) but NOT a transport: nothing is sent, so there is
 * no provider, no cost, and no opt-in. That distinction is what lets an in-app
 * row exist for a member who has turned every outbound channel off — which is
 * the whole point of the screen.
 *
 * Not added to the API's `NotificationChannel` union on purpose: that union is
 * what a catalog entry's `channels[]` lists, and `channels[]` means "we may send
 * this event by these transports". Widening it would make the push gate ask a
 * question about a channel that never sends.
 */
export const NOTIFICATION_ACTIVITY_CHANNEL = "in_app" as const;

export const NOTIFICATION_ACTIVITY_CATEGORIES = [
  "money",
  "rewards",
  "security",
] as const;

export type NotificationActivityCategory =
  (typeof NOTIFICATION_ACTIVITY_CATEGORIES)[number];

/**
 * Every destination an Activity row can open. A closed union of RELATIVE app
 * paths — never an absolute URL, and never a value taken from stored data. The
 * app still re-checks it before navigating, but a closed set means there is
 * nothing to check: a row cannot carry a destination that is not one of these.
 */
export const NOTIFICATION_ACTIVITY_PATHS = [
  "/wallet",
  "/referral",
  "/language",
] as const;

export type NotificationActivityPath =
  (typeof NOTIFICATION_ACTIVITY_PATHS)[number];

/**
 * Where tapping a row goes. Total over the eleven keys — a `Record`, not a
 * lookup with a fallback, so adding a twelfth catalog event is a compile error
 * here rather than a row that silently opens the wallet.
 *
 * `/language` is Account Settings. The route is named for the screen's original
 * single job; `app/language.tsx` renders `CustomerAccountSettingsScreen`, which
 * owns the email / LINE / push block a security row is asking the member to
 * check. There is no `/settings` route.
 */
const ACTIVITY_PATH_BY_EVENT: Record<
  NotificationActivityEventKey,
  NotificationActivityPath
> = {
  // The money states of one cashback conversion, and the balance they moved.
  "cashback.tracked": "/wallet",
  "cashback.confirmed": "/wallet",
  "withdrawal.requested": "/wallet",
  "withdrawal.approved": "/wallet",
  "withdrawal.paid": "/wallet",
  "withdrawal.rejected": "/wallet",
  // #3113: the wallet row is where the member fixes the payout method.
  "withdrawal.returned": "/wallet",
  // #3473: the wallet row is where the member updates the bank details.
  "withdrawal.payout_details_requested": "/wallet",
  "withdrawal.payout_details_reminder": "/wallet",
  "withdrawal.payout_details_expired": "/wallet",
  // Points land in the same balance the wallet shows.
  "quest.points_earned": "/wallet",
  // The invite list carries both the join and what it paid.
  "referral.friend_joined": "/referral",
  "referral.bonus_credited": "/referral",
  // 18B (#4812): a Referral bonus taken back or given back moved the inviter's
  // balance, so the row and the push open the wallet.
  "referral.bonus_taken_back": "/wallet",
  "referral.bonus_restored": "/wallet",
  // Account Settings: where a member acts on "that was not me".
  "security.email_changed": "/language",
  "security.new_sign_in": "/language",
};

export function resolveNotificationActivityPath(
  eventKey: NotificationActivityEventKey,
): NotificationActivityPath {
  return ACTIVITY_PATH_BY_EVENT[eventKey];
}

export function isNotificationActivityEventKey(
  value: string,
): value is NotificationActivityEventKey {
  return (NOTIFICATION_ACTIVITY_EVENT_KEYS as readonly string[]).includes(value);
}

export interface NotificationActivityItem {
  /** The ledger row id. Opaque to the app — a React key, nothing more. */
  readonly id: string;
  readonly eventKey: NotificationActivityEventKey;
  readonly category: NotificationActivityCategory;
  /**
   * The rendered headline, ALREADY in the member's language.
   *
   * Rendered by the API from the same copy catalog that writes the email and the
   * push, so the three can never disagree. The app must print it verbatim and
   * must not pass it through its own translator: the app's lookup is keyed by
   * English text, so a server sentence that happens to collide with a catalog
   * entry would render that entry's translation instead — fluent, confident, and
   * about something else.
   */
  readonly title: string;
  /** The rendered body, already localized. Same verbatim rule as `title`. */
  readonly body: string;
  /**
   * The locale the copy ACTUALLY rendered in. An untranslated event falls back
   * to English, so this is not always the locale that was requested.
   */
  readonly locale: UserLocale;
  /** When the event happened. ISO-8601, UTC. */
  readonly occurredAt: string;
  readonly path: NotificationActivityPath;
}

export interface NotificationActivityListResponse {
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly totalPages: number;
  readonly data: readonly NotificationActivityItem[];
}
