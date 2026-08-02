/**
 * Typed catalog of user-facing notification events.
 *
 * Dependency-free on purpose: the catalog is the product contract (which
 * occurrences a member can be emailed about, and what that email says), so it
 * is unit-testable without Nest, Mongo, or a mail transport. Wiring a trigger
 * is a separate concern — an entry existing here does NOT mean a hook point
 * fires it yet (see the PR body for the wired/not-wired split).
 */

/** Delivery channels. Only `email` has a transport today. */
export type NotificationChannel = 'email' | 'line';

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
  'quest.points_earned',
  'referral.bonus_credited',
  'security.email_changed',
  'security.new_sign_in',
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
  readonly subject: (vars: NotificationEventVars) => string;
  /** Plain-text body lines; the HTML body is derived from these. */
  readonly lines: (vars: NotificationEventVars) => readonly string[];
}

const EMAIL_ONLY: readonly NotificationChannel[] = ['email'];

/** Money string helper: "25.00 USDT", or a safe placeholder when absent. */
function money(vars: NotificationEventVars): string {
  const amount = vars.amount?.trim();
  const currency = vars.currency?.trim();
  if (!amount) return 'your balance';
  return currency ? `${amount} ${currency}` : amount;
}

function referenceLine(vars: NotificationEventVars): readonly string[] {
  const reference = vars.reference?.trim();
  return reference ? [`Reference: ${reference}`] : [];
}

const SIGN_OFF = [
  '',
  'You are receiving this because email notifications are switched on for your GoGoCash account.',
  'You can turn them off any time in Account Settings.',
];

const definitions: Record<NotificationEventKey, NotificationEventDefinition> = {
  'cashback.tracked': {
    key: 'cashback.tracked',
    category: 'money',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Cashback tracked',
    subject: (vars) => `We tracked ${money(vars)} cashback`,
    lines: (vars) => [
      `Your purchase at ${vars.merchant?.trim() || 'a partner store'} was tracked.`,
      `Pending cashback: ${money(vars)}.`,
      'It becomes withdrawable once the store confirms the order.',
      ...referenceLine(vars),
    ],
  },
  'cashback.confirmed': {
    key: 'cashback.confirmed',
    category: 'money',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Cashback confirmed',
    subject: (vars) => `${money(vars)} cashback is confirmed`,
    lines: (vars) => [
      `Good news — ${money(vars)} cashback from ${vars.merchant?.trim() || 'a partner store'} is confirmed.`,
      'It is now part of your withdrawable balance.',
      ...referenceLine(vars),
    ],
  },
  'withdrawal.requested': {
    key: 'withdrawal.requested',
    category: 'money',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Withdrawal requested',
    subject: (vars) => `We received your ${money(vars)} withdrawal request`,
    lines: (vars) => [
      `Your withdrawal request for ${money(vars)} is in the queue.`,
      `Payout method: ${vars.method?.trim() || 'the method on your account'}.`,
      'We will email you again when it is approved and when it is paid.',
      ...referenceLine(vars),
    ],
  },
  'withdrawal.approved': {
    key: 'withdrawal.approved',
    category: 'money',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Withdrawal approved',
    subject: (vars) => `Your ${money(vars)} withdrawal is approved`,
    lines: (vars) => [
      `Your withdrawal of ${money(vars)} has been approved.`,
      'The payout is on its way — we will confirm once it has settled.',
      ...referenceLine(vars),
    ],
  },
  'withdrawal.paid': {
    key: 'withdrawal.paid',
    category: 'money',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Withdrawal paid',
    subject: (vars) => `${money(vars)} has been paid out`,
    lines: (vars) => [
      `We have sent ${money(vars)} to your payout destination.`,
      `Method: ${vars.method?.trim() || 'the method on your account'}.`,
      ...referenceLine(vars),
    ],
  },
  'withdrawal.rejected': {
    key: 'withdrawal.rejected',
    category: 'money',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Withdrawal rejected',
    subject: (vars) => `Your ${money(vars)} withdrawal could not be completed`,
    lines: (vars) => [
      `Your withdrawal of ${money(vars)} was not completed.`,
      `Reason: ${vars.reason?.trim() || 'the payout could not be verified'}.`,
      'Your balance has not been reduced. You can request the withdrawal again.',
      ...referenceLine(vars),
    ],
  },
  'quest.points_earned': {
    key: 'quest.points_earned',
    category: 'rewards',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Quest points earned',
    subject: (vars) => `You earned ${vars.points?.trim() || 'new'} points`,
    lines: (vars) => [
      `${vars.questName?.trim() || 'A quest'} is complete.`,
      `Points added: ${vars.points?.trim() || 'see your balance'}.`,
      ...referenceLine(vars),
    ],
  },
  'referral.bonus_credited': {
    key: 'referral.bonus_credited',
    category: 'rewards',
    channels: EMAIL_ONLY,
    alwaysSend: false,
    label: 'Referral bonus credited',
    subject: (vars) =>
      `Your referral earned you ${vars.points?.trim() || 'a bonus'} points`,
    lines: (vars) => [
      'A friend you referred just earned cashback, so we credited your referral bonus.',
      `Bonus points: ${vars.points?.trim() || 'see your balance'}.`,
      ...referenceLine(vars),
    ],
  },
  'security.email_changed': {
    key: 'security.email_changed',
    category: 'security',
    channels: EMAIL_ONLY,
    alwaysSend: true,
    label: 'Account email changed',
    subject: () => 'Your GoGoCash account email was changed',
    lines: (vars) => [
      'This address is now the verified email on your GoGoCash account.',
      vars.occurredAt?.trim() ? `When: ${vars.occurredAt.trim()}` : '',
      'If you did not make this change, contact support immediately — someone else may have access to your account.',
    ],
  },
  'security.new_sign_in': {
    key: 'security.new_sign_in',
    category: 'security',
    channels: EMAIL_ONLY,
    alwaysSend: true,
    label: 'New sign-in',
    subject: () => 'New sign-in to your GoGoCash account',
    lines: (vars) => [
      'Your account was signed in to.',
      vars.detail?.trim() ? `Details: ${vars.detail.trim()}` : '',
      vars.occurredAt?.trim() ? `When: ${vars.occurredAt.trim()}` : '',
      'If this was not you, change your sign-in method and contact support.',
    ],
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

export function renderNotificationEvent(
  key: NotificationEventKey,
  vars: NotificationEventVars,
): RenderedNotification {
  const definition = definitions[key];
  const subject = definition.subject(vars);
  const bodyLines = definition.lines(vars).filter((line) => line.length > 0);
  const text = [...bodyLines, ...SIGN_OFF].join('\n');
  // HTML is no longer built here: the email layer renders `lines` through the
  // branded React template, which escapes interpolated values on render. `text`
  // (the plain-text fallback, including the sign-off) is preserved byte-for-byte.
  return { subject, text, lines: bodyLines };
}
