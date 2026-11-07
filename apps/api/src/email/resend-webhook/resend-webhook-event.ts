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
 * recipient list, sender, subject, bounce message and SMTP diagnostic code
 * are never touched, so no address can reach a ledger, the inbox or a log.
 */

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
  bounceType?: string;
  bounceSubType?: string;
  failedReason?: string;
  suppressedType?: string;
  /** The `event` and `category` tags every send now carries. */
  tagEvent?: string;
  tagCategory?: string;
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
  };
  const optional: Array<[keyof ResendDeliveryEvent, string | undefined]> = [
    ['bounceType', matching(bounce.type, PLAIN_WORD)],
    ['bounceSubType', matching(bounce.subType, PLAIN_WORD)],
    ['failedReason', matching(failed.reason, PLAIN_WORD)],
    ['suppressedType', matching(suppressed.type, PLAIN_WORD)],
    ['tagEvent', matching(tags.event, TAG_VALUE)],
    ['tagCategory', matching(tags.category, TAG_VALUE)],
  ];
  for (const [key, value] of optional) {
    if (value !== undefined) (event as Record<string, unknown>)[key] = value;
  }
  return { kind: 'tracked', event };
}
