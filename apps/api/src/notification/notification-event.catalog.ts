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
 * Outbound delivery channels. `email` and `push` have transports; `line`
 * remains declared-but-not-delivering.
 *
 * `channels` is the list of transports an event MAY use. Email is sent only
 * for events that list it. Push is listed on the transactional triggers
 * already firing in production plus the GoGoPass trial reminder; listing it is
 * still not authority to send. The member preference, server kill switch,
 * device registry, and fail-closed internal/market rollout gate all have to
 * agree. The in-app Activity row is not a transport and is not listed here.
 */
export type NotificationChannel = 'email' | 'line' | 'push';

/**
 * Grouping used for copy tone and for the always-send rule. `security` events
 * confirm a change to the credentials that protect the money, so they are not
 * marketing and are not silenced by the per-user opt-out.
 */
export type NotificationCategory = 'money' | 'rewards' | 'security';

export const NOTIFICATION_EVENT_KEYS = [
  'cashback.tracked',
  'cashback.confirmed',
  'withdrawal.requested',
  'withdrawal.approved',
  'withdrawal.paid',
  'withdrawal.rejected',
  'withdrawal.returned',
  'quest.points_earned',
  'referral.friend_joined',
  'referral.bonus_credited',
  'security.email_changed',
  'security.new_sign_in',
  'gogopass.trial_ending',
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
  readonly occurredAt?: string;
  readonly detail?: string;
  /**
   * ISO-8601 UTC instant a GoGoPass free trial ends. The one var that is not
   * pre-formatted: the copy formats it per locale on the Bangkok clock, because
   * the Activity row re-renders it in whatever language the member reads later.
   */
  readonly endsAt?: string;
  /**
   * Who bills the subscription, as the closed `GoGoPassStore` kind
   * (`app_store` | `play_store` | `web`). The copy maps it to the place the
   * member cancels; an unknown value gets a generic instruction.
   */
  readonly store?: string;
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
  /** Human label used in the admin/PR catalogue and in log lines. */
  readonly label: string;
}

const EMAIL_ONLY: readonly NotificationChannel[] = ['email'];
const EMAIL_AND_PUSH: readonly NotificationChannel[] = ['email', 'push'];
const PUSH_ONLY: readonly NotificationChannel[] = ['push'];

const definitions: Record<NotificationEventKey, NotificationEventDefinition> = {
  'cashback.tracked': {
    key: 'cashback.tracked',
    category: 'money',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Cashback tracked',
  },
  'cashback.confirmed': {
    key: 'cashback.confirmed',
    category: 'money',
    channels: EMAIL_AND_PUSH,
    alwaysSend: false,
    label: 'Cashback confirmed',
  },
  'withdrawal.requested': {
    key: 'withdrawal.requested',
    category: 'money',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Withdrawal requested',
  },
  'withdrawal.approved': {
    key: 'withdrawal.approved',
    category: 'money',
    channels: EMAIL_AND_PUSH,
    alwaysSend: false,
    label: 'Withdrawal approved',
  },
  'withdrawal.paid': {
    key: 'withdrawal.paid',
    category: 'money',
    channels: EMAIL_AND_PUSH,
    alwaysSend: false,
    label: 'Withdrawal paid',
  },
  'withdrawal.rejected': {
    key: 'withdrawal.rejected',
    category: 'money',
    channels: EMAIL_AND_PUSH,
    alwaysSend: false,
    label: 'Withdrawal rejected',
  },
  // #3113: the bank sent a confirmed transfer back. Full refund (founder
  // decision 2026-10-03); the member has to fix the payout method.
  'withdrawal.returned': {
    key: 'withdrawal.returned',
    category: 'money',
    channels: EMAIL_AND_PUSH,
    alwaysSend: false,
    label: 'Withdrawal returned by the bank',
  },
  'quest.points_earned': {
    key: 'quest.points_earned',
    category: 'rewards',
    channels: EMAIL_AND_PUSH,
    alwaysSend: false,
    label: 'Quest points earned',
  },
  'referral.friend_joined': {
    key: 'referral.friend_joined',
    category: 'rewards',
    channels: EMAIL_AND_PUSH,
    alwaysSend: false,
    label: 'Invited friend joined',
  },
  'referral.bonus_credited': {
    key: 'referral.bonus_credited',
    category: 'rewards',
    channels: EMAIL_AND_PUSH,
    alwaysSend: false,
    label: 'Referral bonus credited',
  },
  'security.email_changed': {
    key: 'security.email_changed',
    category: 'security',
    channels: EMAIL_ONLY,
    alwaysSend: true,
    label: 'Account email changed',
  },
  'security.new_sign_in': {
    key: 'security.new_sign_in',
    category: 'security',
    channels: EMAIL_ONLY,
    alwaysSend: true,
    label: 'New sign-in',
  },
  // Brief slice C2: push plus the in-app Activity row, 3 days before a free
  // trial turns into a paid subscription. `money` because it is about an
  // upcoming charge. Not always-send: a member who turned push off still gets
  // the in-app row, which is written whatever their preferences say.
  'gogopass.trial_ending': {
    key: 'gogopass.trial_ending',
    category: 'money',
    channels: PUSH_ONLY,
    alwaysSend: false,
    label: 'GoGoPass free trial ending',
  },
};

export const NOTIFICATION_EVENT_CATALOG: Readonly<
  Record<NotificationEventKey, NotificationEventDefinition>
> = definitions;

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
