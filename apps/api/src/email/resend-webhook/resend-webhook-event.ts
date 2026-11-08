/**
 * Reads one verified Resend webhook event (#5724 slice 3.1).
 *
 * Only the six email outcomes are tracked. Everything else Resend can send
 * (`email.sent`, opens, clicks, contacts, domains) is acknowledged and
 * dropped, so subscribing to more events in Resend later stores nothing new.
 *
 * Only these fields are read: `type`, `created_at`, `data.email_id`,
 * `data.tags.event`, `data.tags.category`, `data.bounce.type`,
 * `data.bounce.subType`, `data.failed.reason` and `data.suppressed.type`. The
 * sender, subject, bounce message and SMTP diagnostic code are never touched.
 *
 * #5724 slice 3.2: on a bounce or a complaint only, the single recipient in
 * `data.to` is turned into its one-way fingerprint here and the address
 * itself goes no further, so no address can reach a ledger, the inbox or a
 * log. The fingerprint is compared with the member's current address before
 * that address is marked undeliverable.
 */

import { emailAddressFingerprint } from '../email-undeliverable';

export const RESEND_OUTCOME_FIELDS = {
  'email.delivered': 'delivered_at',
  'email.delivery_delayed': 'delivery_delayed_at',
  'email.bounced': 'bounced_at',
  'email.complained': 'complained_at',
  'email.failed': 'failed_at',
  'email.suppressed': 'suppressed_at',
} as const;

export type ResendTrackedEventType = keyof typeof RESEND_OUTCOME_FIELDS;

export type ResendDeliveryEvent = {
  type: ResendTrackedEventType;
  /** Resend's `email_id`: the id `emails.send` returned, or null if absent. */
  emailId: string | null;
  /** The event's own time; the receipt time when it does not parse. */
  occurredAt: Date;
  /**
   * #5862 W-3: true when `occurredAt` is the event's own `created_at`, false
   * when it is the receipt time. Only an event's own time can say how long
   * ago it happened.
   */
  occurredAtFromEvent: boolean;
  bounceType?: string;
  bounceSubType?: string;
  failedReason?: string;
  suppressedType?: string;
  /** The `event` and `category` tags every send now carries. */
  tagEvent?: string;
  tagCategory?: string;
  /**
   * #5724 slice 3.2: the fingerprint of the one recipient of a bounced or
   * complained email (`emailAddressFingerprint`); absent on other events and
   * when there is not exactly one readable recipient. Never stored.
   */
  recipientFingerprint?: string;
};

export type ParsedResendWebhook =
  | { kind: 'unreadable' }
  | { kind: 'ignored' }
  | { kind: 'tracked'; event: ResendDeliveryEvent };

/** Resend's email ids are UUIDs; anything else cannot match a ledger row. */
const EMAIL_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * A provider type or reason kept on the ledger: a short plain word. No `@`,
 * `<`, `;` or quote can pass, so an address or an SMTP line never does.
 */
const PLAIN_WORD = /^[A-Za-z0-9 _.:-]{1,64}$/;

/** The characters `EmailService` writes into a tag value. */
const TAG_VALUE = /^[A-Za-z0-9_-]{1,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function matching(value: unknown, pattern: RegExp): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return pattern.test(trimmed) ? trimmed : undefined;
}

function isTracked(type: string): type is ResendTrackedEventType {
  return Object.prototype.hasOwnProperty.call(RESEND_OUTCOME_FIELDS, type);
}

/**
 * The fingerprint of the one recipient (a bare address or `Name <address>`),
 * or undefined when `to` does not hold exactly one string. The address is not
 * kept: only its fingerprint leaves this function.
 */
function recipientFingerprintOf(to: unknown): string | undefined {
  const list: unknown[] =
    typeof to === 'string' ? [to] : Array.isArray(to) ? to : [];
  if (list.length !== 1 || typeof list[0] !== 'string') return undefined;
  const angled = /<([^<>]*)>\s*$/.exec(list[0]);
  return emailAddressFingerprint(angled ? angled[1] : list[0]) ?? undefined;
}

export function parseResendWebhook(
  payload: unknown,
  receivedAt: Date,
): ParsedResendWebhook {
  if (!isRecord(payload) || typeof payload.type !== 'string') {
    return { kind: 'unreadable' };
  }
  const type = payload.type;
  if (!isTracked(type)) return { kind: 'ignored' };

  const data = isRecord(payload.data) ? payload.data : {};
  const tags = isRecord(data.tags) ? data.tags : {};
  // Each detail is read only on its own event type.
  const detail = (
    field: string,
    onType: ResendTrackedEventType,
  ): Record<string, unknown> => {
    const value = data[field];
    return type === onType && isRecord(value) ? value : {};
  };
  const bounce = detail('bounce', 'email.bounced');
  const failed = detail('failed', 'email.failed');
  const suppressed = detail('suppressed', 'email.suppressed');
  const at =
    typeof payload.created_at === 'string'
      ? Date.parse(payload.created_at)
      : Number.NaN;

  const event: ResendDeliveryEvent = {
    type,
    emailId: matching(data.email_id, EMAIL_ID) ?? null,
    occurredAt: Number.isFinite(at) ? new Date(at) : receivedAt,
    occurredAtFromEvent: Number.isFinite(at),
  };
  const optional: Array<[keyof ResendDeliveryEvent, string | undefined]> = [
    ['bounceType', matching(bounce.type, PLAIN_WORD)],
    ['bounceSubType', matching(bounce.subType, PLAIN_WORD)],
    ['failedReason', matching(failed.reason, PLAIN_WORD)],
    ['suppressedType', matching(suppressed.type, PLAIN_WORD)],
    ['tagEvent', matching(tags.event, TAG_VALUE)],
    ['tagCategory', matching(tags.category, TAG_VALUE)],
    [
      'recipientFingerprint',
      type === 'email.bounced' || type === 'email.complained'
        ? recipientFingerprintOf(data.to)
        : undefined,
    ],
  ];
  for (const [key, value] of optional) {
    if (value !== undefined) (event as Record<string, unknown>)[key] = value;
  }
  return { kind: 'tracked', event };
}
