import {
  GOGOPASS_BILLING_MONEY_EVENT_TYPES,
  GOGOPASS_BILLING_PERIOD_TYPES,
  type GoGoPassBillingEventRow,
  type GoGoPassBillingEventType,
  type GoGoPassBillingPeriodType,
} from './gogopass-billing-ledger.contract';
import {
  normalizeCurrencyCode,
  toMinorUnits,
} from './gogopass-billing-ledger.money';

/**
 * Pure mapping from an already HMAC-verified RevenueCat webhook payload to a
 * billing ledger row. It copies an explicit allowlist of billing fields and
 * nothing else: subscriber attributes, storefront country, USD price and
 * take-home share never reach the row. It never throws; anything it cannot
 * read is `ignored` so a shadow write can never fail a webhook.
 */

export type ParsedRevenueCatBillingEvent =
  | {
      appUserIds: string[];
      kind: 'record';
      row: GoGoPassBillingEventRow;
    }
  | { kind: 'ignored'; reason: 'malformed' | 'unsupported_event_type' };

type UnknownRecord = Record<string, unknown>;

const MAX_APP_USER_IDS = 20;

const EVENT_TYPE_BY_PROVIDER_TYPE: Readonly<
  Record<string, GoGoPassBillingEventType>
> = {
  BILLING_ISSUE: 'billing_issue',
  EXPIRATION: 'expiration',
  INITIAL_PURCHASE: 'initial',
  PRODUCT_CHANGE: 'product_change',
  REFUND_REVERSED: 'refund_reversed',
  RENEWAL: 'renewal',
  TRANSFER: 'transfer',
  UNCANCELLATION: 'uncancel',
};

function record(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function bounded(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

function millisecondDate(value: unknown): Date | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return undefined;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function lowerToken(value: unknown, maxLength: number): string | undefined {
  const raw = bounded(value, maxLength)?.toLowerCase();
  return raw && /^[a-z0-9_]+$/.test(raw) ? raw : undefined;
}

function periodType(value: unknown): GoGoPassBillingPeriodType | undefined {
  const raw = lowerToken(value, 32);
  return (GOGOPASS_BILLING_PERIOD_TYPES as readonly string[]).includes(
    raw ?? '',
  )
    ? (raw as GoGoPassBillingPeriodType)
    : undefined;
}

function environment(value: unknown): 'production' | 'sandbox' | undefined {
  const raw = lowerToken(value, 32);
  return raw === 'production' || raw === 'sandbox' ? raw : undefined;
}

function eventType(
  providerType: string,
  event: UnknownRecord,
): GoGoPassBillingEventType | undefined {
  if (providerType === 'CANCELLATION') {
    const price = event.price_in_purchased_currency;
    const refunded =
      event.cancel_reason === 'CUSTOMER_SUPPORT' ||
      (typeof price === 'number' && Number.isFinite(price) && price < 0);
    return refunded ? 'refund' : 'cancel';
  }
  return EVENT_TYPE_BY_PROVIDER_TYPE[providerType];
}

/**
 * The ledger amount for one event (see GOGOPASS_BILLING_MONEY_EVENT_TYPES):
 * 0 for an event that moves no money, whatever price RevenueCat repeats on
 * it; otherwise the exact reported amount, signed by what the event does
 * (refund negative, reversal positive), or null when it cannot be read
 * exactly.
 */
function ledgerPriceMinor(
  type: GoGoPassBillingEventType,
  price: unknown,
  currency: string | null,
): number | null {
  if (!GOGOPASS_BILLING_MONEY_EVENT_TYPES.includes(type)) return 0;
  if (!currency || typeof price !== 'number') return null;
  const minor = toMinorUnits(price, currency);
  if (minor === null || minor === 0) return minor;
  if (type === 'refund') return -Math.abs(minor);
  if (type === 'refund_reversed') return Math.abs(minor);
  return minor;
}

function appUserIds(event: UnknownRecord): string[] {
  const candidates = [
    event.app_user_id,
    event.original_app_user_id,
    ...(Array.isArray(event.aliases) ? event.aliases : []),
    ...(Array.isArray(event.transferred_to) ? event.transferred_to : []),
  ];
  const ids: string[] = [];
  for (const candidate of candidates) {
    const id = bounded(candidate, 255);
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= MAX_APP_USER_IDS) break;
  }
  return ids;
}

export function parseRevenueCatBillingEvent(
  payload: unknown,
  receivedAt: Date,
): ParsedRevenueCatBillingEvent {
  const event = record(record(payload)?.event);
  const eventId = bounded(event?.id, 255);
  const providerType = bounded(event?.type, 128);
  if (!event || !eventId || !providerType) {
    return { kind: 'ignored', reason: 'malformed' };
  }
  const type = eventType(providerType, event);
  if (!type) return { kind: 'ignored', reason: 'unsupported_event_type' };

  const currency = normalizeCurrencyCode(event.currency);
  const priceMinor = ledgerPriceMinor(
    type,
    event.price_in_purchased_currency,
    currency,
  );
  const reason =
    lowerToken(event.cancel_reason, 64) ??
    lowerToken(event.expiration_reason, 64);

  const row: GoGoPassBillingEventRow = {
    event_id: eventId,
    event_type: type,
    observed_at: millisecondDate(event.event_timestamp_ms) ?? receivedAt,
    provider: 'revenuecat',
    provider_event_type: providerType,
    received_at: receivedAt,
    store: lowerToken(event.store, 32) ?? 'unknown',
    store_transaction_id:
      bounded(event.transaction_id, 255) ?? `event:${eventId}`,
    verification: 'reported',
  };
  const optional: Partial<GoGoPassBillingEventRow> = {
    app_user_id: bounded(event.app_user_id, 255),
    currency: currency ?? undefined,
    environment: environment(event.environment),
    expires_at: millisecondDate(event.expiration_at_ms),
    is_family_share:
      typeof event.is_family_share === 'boolean'
        ? event.is_family_share
        : undefined,
    new_product_id: bounded(event.new_product_id, 255),
    original_transaction_id: bounded(event.original_transaction_id, 255),
    period_type: periodType(event.period_type),
    price_minor: priceMinor ?? undefined,
    product_id: bounded(event.product_id, 255),
    purchased_at: millisecondDate(event.purchased_at_ms),
    reason,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) {
      (row as Record<string, unknown>)[key] = value;
    }
  }
  return { appUserIds: appUserIds(event), kind: 'record', row };
}
