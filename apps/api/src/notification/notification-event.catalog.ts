/**
 * Typed catalog of user-facing notification events.
 *
 * Dependency-free on purpose: the catalog is the product contract (which
 * occurrences a member can be emailed about, and what that email says), so it
 * is unit-testable without Nest, Mongo, or a mail transport. Wiring a trigger
 * is a separate concern — an entry existing here does NOT mean a hook point
 * fires it yet (see the PR body for the wired/not-wired split).
 */

// Copy lives in the locale catalog, which imports only TYPES from this file, so
// the dependency is one-way at runtime and there is no import cycle.
import { renderNotificationCopy } from './notification-copy.catalog';

/**
 * Delivery channels.
 *
 * Push is listed only on the transactional triggers already firing in
 * production; listing it is still not authority to send. The member
 * preference, server kill switch, device registry, and fail-closed
 * internal/market rollout gate all have to agree.
 *
 * `line` is listed on every event, because every event here is transactional
 * (the member's own money, rewards and account security) and LINE may carry
 * exactly those. Listing it is not authority to send either: `LINE_NOTIFY_ENABLED`
 * (off by default), the Messaging API token, a linked `User.id_line` and the
 * member's `line_enabled` opt-in all have to agree. Promotional and campaign
 * messages never reach LINE; they are not catalog events.
 */
export type NotificationChannel = 'email' | 'line' | 'push';

/**
 * Grouping used for copy tone and for the always-send rule. `security` events
 * confirm a change to the credentials that protect the money, so they are not
 * marketing and are not silenced by the per-user opt-out. `welcome` (#5726
 * slice 5.6) is the one email that is none of the three: it confirms the
 * verified address and carries no money, reward or alert.
 */
export type NotificationCategory = 'money' | 'rewards' | 'security' | 'welcome';

export const NOTIFICATION_EVENT_KEYS = [
  'cashback.tracked',
  'cashback.confirmed',
  'withdrawal.requested',
  'withdrawal.approved',
  'withdrawal.paid',
  'withdrawal.rejected',
  'withdrawal.returned',
  // #3473: the deadline for an open payout-details request, its day-12
  // reminder, and its expiry.
  'withdrawal.payout_details_requested',
  'withdrawal.payout_details_reminder',
  'withdrawal.payout_details_expired',
  'quest.points_earned',
  'referral.friend_joined',
  'referral.bonus_credited',
  // 18B (#4812): a paid Referral bonus taken back, and given back.
  'referral.bonus_taken_back',
  'referral.bonus_restored',
  'security.email_changed',
  'security.new_sign_in',
  // #5726 slice 5.6: one welcome per account, after the email is verified.
  'account.welcome',
] as const;

export type NotificationEventKey = (typeof NOTIFICATION_EVENT_KEYS)[number];

/**
 * Template variables. Every field is a pre-formatted string so rendering never
 * has to guess a locale, a currency symbol, or a rounding rule — the caller
 * that owns the money formatting owns the string.
 */
export interface NotificationEventVars {
  readonly amount?: string;
  readonly currency?: string;
  readonly merchant?: string;
  readonly method?: string;
  /** Short public handle for the occurrence (withdrawal id, conversion id). */
  readonly reference?: string;
  readonly points?: string;
  readonly questName?: string;
  readonly reason?: string;
  /**
   * `security.*` only: when it happened, as an ISO-8601 instant (#5722). Like
   * `dueAt`, an exception to "pre-formatted": each locale's copy shows it on
   * the Bangkok clock in its own date format, so senders never write a time
   * text or a zone label of their own.
   */
  readonly occurredAt?: string;
  readonly detail?: string;
  /**
   * `referral.friend_joined` only, and never printed: which sentence the
   * inviter is sent (#3101). Exactly `'cash'` promises the inviter a cash
   * share of this friend's cashback; the sender writes it only for a friend
   * stamped `referral_bonus_eligible: true` at sign-up while payouts are not
   * on hold. Absent or anything else sends the version that announces the
   * friend and promises nothing, so a missing value can never promise money.
   */
  readonly inviterReward?: string;
  /**
   * `withdrawal.payout_details_requested` and `withdrawal.payout_details_reminder`
   * only: the last ISO-8601 instant the
   * member can still answer on, which is the payout-details deadline less 1 ms
   * (#3473 M1), so the day it falls on is the stated day. The one exception to
   * "pre-formatted": each locale's copy formats it as a day on the Bangkok
   * calendar, in that locale's member date format, so the stored value is the
   * same for every reader.
   */
  readonly dueAt?: string;
  /**
   * `cashback.tracked` only, and never printed: which sentence says when the
   * cashback becomes withdrawable (#3107 paid-only). Exactly `'partner_paid'`
   * says it moves to the withdrawable balance once the store has paid
   * GoGoCash; the sender writes it only while `PAID_ONLY_WITHDRAW_FROM` is set
   * and `waitsForPartnerPayment` holds. Absent sends today's sentence, which
   * says it moves once the store confirms the order.
   */
  readonly withdrawableWhen?: 'partner_paid';
}

export interface RenderedNotification {
  readonly subject: string;
  readonly text: string;
  /**
   * Filtered body lines (empty lines removed). The branded HTML body is rendered
   * from these by the email layer (src/email BrandedEmailRenderer), where React
   * escapes every interpolated value.
   */
  readonly lines: readonly string[];
}

export interface NotificationEventDefinition {
  readonly key: NotificationEventKey;
  readonly category: NotificationCategory;
  readonly channels: readonly NotificationChannel[];
  /** True = delivered even when the member has opted out of notifications. */
  readonly alwaysSend: boolean;
  /**
   * False = no row on the member's Activity screen. Absent means true: every
   * event but the welcome (#5726 slice 5.6) has one. The Activity contract
   * (`packages/contracts` `NOTIFICATION_ACTIVITY_EVENT_KEYS`) lists exactly the
   * events that do, and `notification-activity.contract-parity.spec.ts` holds
   * the two together, so an event cannot leave the screen by accident.
   */
  readonly inApp?: boolean;
  /** Human label used in the admin/PR catalogue and in log lines. */
  readonly label: string;
}

const EMAIL_ONLY: readonly NotificationChannel[] = ['email'];
const EMAIL_AND_LINE: readonly NotificationChannel[] = ['email', 'line'];
const EMAIL_PUSH_AND_LINE: readonly NotificationChannel[] = [
  'email',
  'push',
  'line',
];

const definitions: Record<NotificationEventKey, NotificationEventDefinition> = {
  'cashback.tracked': {
    key: 'cashback.tracked',
    category: 'money',
    channels: EMAIL_AND_LINE,
    alwaysSend: false,
    label: 'Cashback tracked',
  },
  'cashback.confirmed': {
    key: 'cashback.confirmed',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Cashback confirmed',
  },
  'withdrawal.requested': {
    key: 'withdrawal.requested',
    category: 'money',
    channels: EMAIL_AND_LINE,
    alwaysSend: false,
    label: 'Withdrawal requested',
  },
  'withdrawal.approved': {
    key: 'withdrawal.approved',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Withdrawal approved',
  },
  'withdrawal.paid': {
    key: 'withdrawal.paid',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Withdrawal paid',
  },
  'withdrawal.rejected': {
    key: 'withdrawal.rejected',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Withdrawal rejected',
  },
  // #3113: the bank sent a confirmed transfer back. Full refund (founder
  // decision 2026-10-03); the member has to fix the payout method.
  'withdrawal.returned': {
    key: 'withdrawal.returned',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Withdrawal returned by the bank',
  },
  // #3473: the member has to act on the deadline notice, and the expiry notice
  // says the money is back. Both are sent whatever the marketing preference is
  // (`alwaysSend`), and both go out on the channels a rejection uses.
  'withdrawal.payout_details_requested': {
    key: 'withdrawal.payout_details_requested',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: true,
    label: 'Payout details needed',
  },
  // #3473: one reminder from day 12, sent like the deadline notice it repeats.
  'withdrawal.payout_details_reminder': {
    key: 'withdrawal.payout_details_reminder',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: true,
    label: 'Payout details reminder',
  },
  'withdrawal.payout_details_expired': {
    key: 'withdrawal.payout_details_expired',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: true,
    label: 'Withdrawal ended without payout details',
  },
  'quest.points_earned': {
    key: 'quest.points_earned',
    category: 'rewards',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Quest points earned',
  },
  'referral.friend_joined': {
    key: 'referral.friend_joined',
    category: 'rewards',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Invited friend joined',
  },
  'referral.bonus_credited': {
    key: 'referral.bonus_credited',
    category: 'rewards',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Referral bonus credited',
  },
  // 18B (#4812): the inviter's own balance moved, so both are money events sent
  // like a returned transfer, and both respect the member's opt-out.
  'referral.bonus_taken_back': {
    key: 'referral.bonus_taken_back',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Referral bonus taken back',
  },
  'referral.bonus_restored': {
    key: 'referral.bonus_restored',
    category: 'money',
    channels: EMAIL_PUSH_AND_LINE,
    alwaysSend: false,
    label: 'Referral bonus given back',
  },
  'security.email_changed': {
    key: 'security.email_changed',
    category: 'security',
    channels: EMAIL_AND_LINE,
    alwaysSend: true,
    label: 'Account email changed',
  },
  'security.new_sign_in': {
    key: 'security.new_sign_in',
    category: 'security',
    channels: EMAIL_AND_LINE,
    alwaysSend: true,
    label: 'New sign-in',
  },
  // #5726 slice 5.6: one welcome per account, after the email is verified, with
  // nothing promotional in it. Email only: it is not a money, reward or alert
  // message, so push and LINE never carry it, and it has no Activity row (that
  // would need a new Activity category in the contract and the app).
  // `alwaysSend` because a new member has no preference row and
  // `email_enabled` is off by default: under the opt-in it would reach almost
  // nobody. The founder confirms this when switching it on.
  'account.welcome': {
    key: 'account.welcome',
    category: 'welcome',
    channels: EMAIL_ONLY,
    alwaysSend: true,
    label: 'Welcome',
    inApp: false,
  },
};

export const NOTIFICATION_EVENT_CATALOG: Readonly<
  Record<NotificationEventKey, NotificationEventDefinition>
> = definitions;

/**
 * #5723: whether code in the API sends each event today. The admin's
 * Transactional emails page reads `false` as "Not sent yet", so an event with
 * words but no sender is never shown as if members got it.
 * `notification-event-wiring.spec.ts` checks every value against the source:
 * wire an unsent event, or remove the last sender of a sent one, and change
 * this map in the same commit.
 */
export const NOTIFICATION_EVENT_SENT_BY_CODE: Readonly<
  Record<NotificationEventKey, boolean>
> = {
  'cashback.tracked': true,
  // #4158 removed the sender; #3107 sends it again once the partner has paid.
  'cashback.confirmed': false,
  'withdrawal.requested': true,
  'withdrawal.approved': true,
  'withdrawal.paid': true,
  'withdrawal.rejected': true,
  'withdrawal.returned': true,
  'withdrawal.payout_details_requested': true,
  'withdrawal.payout_details_reminder': true,
  'withdrawal.payout_details_expired': true,
  'quest.points_earned': true,
  'referral.friend_joined': true,
  'referral.bonus_credited': true,
  'referral.bonus_taken_back': true,
  'referral.bonus_restored': true,
  'security.email_changed': true,
  'security.new_sign_in': true,
  'account.welcome': true,
};

export function isNotificationEventKey(
  value: string,
): value is NotificationEventKey {
  return Object.prototype.hasOwnProperty.call(definitions, value);
}

/**
 * Render an event's copy. Thin wrapper over the locale catalog, kept so callers
 * that only need email-shaped output do not have to know about push payloads.
 *
 * `locale` is anything a caller has to hand (a stored `User.locale`, a device
 * tag, `undefined`); it is normalised downstream and degrades to English.
 * Omitting it renders English, which is what every pre-locale caller expects.
 *
 * HTML is not built here: the email layer renders `lines` through the branded
 * React template, which escapes interpolated values on render. `text` is the
 * plain-text fallback and includes the localized sign-off.
 */
export function renderNotificationEvent(
  key: NotificationEventKey,
  vars: NotificationEventVars,
  locale?: string | null,
): RenderedNotification {
  const { subject, text, lines } = renderNotificationCopy(key, vars, locale);
  return { subject, text, lines };
}
