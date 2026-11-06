import { foldPaidToApproved } from 'src/common/conversion-status';
import { stripCredentialFields } from 'src/common/strip-credential-fields';
import { systemFlag } from 'src/common/transaction-flag-source';
import { LEGACY_KEEP_STAMP_FIELDS } from './hold-keep-record';
import { MAX_CONVERSION_AMOUNT } from './postback-attribution';

export type InvolvePostbackQuery = Record<string, string | undefined>;

const INVOLVE_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;

/**
 * Sanity ceiling on a single conversion's money fields (THB-major units).
 * Nothing legitimate in this catalogue approaches it; a value beyond it means
 * corrupt feed data or a forged postback, so the row is flagged for review
 * rather than silently trusted. Sign is NOT constrained — affiliate networks
 * send negative payouts for corrections and chargebacks.
 */
const OUT_OF_RANGE_AMOUNT_REASON = 'amount_out_of_range';

function isAmountOutOfRange(value: number): boolean {
  return Math.abs(value) > MAX_CONVERSION_AMOUNT;
}

/** Express query values may be string | string[]; keep only scalar strings. */
export function sanitizePostbackQuery(
  raw: Record<string, unknown>,
): InvolvePostbackQuery {
  const out: InvolvePostbackQuery = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') {
      out[key] = value;
      continue;
    }
    if (Array.isArray(value) && typeof value[0] === 'string') {
      out[key] = value[0];
    }
  }
  return out;
}

/**
 * Write-path normalizer: defaults a missing status to `pending` (a postback
 * that omits it is a fresh, unvalidated conversion) and folds Involve's `paid`
 * into the single canonical approved state via the shared rule.
 */
export function normalizeConversionStatus(status: string | undefined): string {
  return foldPaidToApproved((status ?? 'pending').trim().toLowerCase());
}

export function firstQueryValue(
  query: InvolvePostbackQuery,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = query[key];
    if (typeof value === 'string' && value !== '') {
      return value;
    }
  }
  return undefined;
}

function parseInteger(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

function parseFloatAmount(value: string | undefined): number {
  if (!value) {
    return 0;
  }
  const parsed = Number.parseFloat(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function parseConversionDatetime(value: string | undefined): Date {
  if (typeof value !== 'string' || !value.trim()) {
    return new Date();
  }

  const match = INVOLVE_DATETIME.exec(value.trim());
  if (!match) {
    return new Date();
  }

  const [, year, month, day, hour, minute, second] = match;
  const parsed = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function safeDecodeOfferName(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value.replace(/\+/g, ' ');
  }
}

/**
 * The query as it is kept in `raw`: no credentials, and none of the Keep
 * stamp's keys (#5218), which a Keep made before #5218 left in `raw` and which
 * still count as kept (hold-keep-record.ts), so a partner cannot plant one.
 */
function withoutCredentials(query: InvolvePostbackQuery): InvolvePostbackQuery {
  const out = stripCredentialFields(query);
  for (const key of LEGACY_KEEP_STAMP_FIELDS) delete out[key];
  return out;
}

export function mapPostbackQueryToConversion(
  query: InvolvePostbackQuery,
  merchantId: number,
) {
  const conversionId = parseInteger(firstQueryValue(query, 'conversion_id'));
  const offerId = parseInteger(firstQueryValue(query, 'offer_id'));
  if (conversionId === null || offerId === null) {
    return null;
  }

  const offerNameRaw = firstQueryValue(query, 'offer_name') ?? '';
  const offerName = safeDecodeOfferName(offerNameRaw);

  const saleAmount = parseFloatAmount(
    firstQueryValue(query, 'sale_amount', 'sale_amount_local'),
  );
  const payout = parseFloatAmount(
    firstQueryValue(query, 'payout', 'payout_local'),
  );

  const payload: Record<string, unknown> = {
    conversion_id: conversionId,
    offer_id: offerId,
    offer_name: offerName || `Offer ${offerId}`,
    merchant_id: merchantId,
    aff_sub1: firstQueryValue(query, 'aff_sub', 'aff_sub1'),
    aff_sub2: firstQueryValue(query, 'aff_sub2'),
    aff_sub3: firstQueryValue(query, 'aff_sub3'),
    aff_sub4: firstQueryValue(query, 'aff_sub4'),
    aff_sub5: firstQueryValue(query, 'aff_sub5'),
    adv_sub1: firstQueryValue(query, 'adv_sub', 'adv_sub1'),
    adv_sub2: firstQueryValue(query, 'adv_sub2'),
    adv_sub3: firstQueryValue(query, 'adv_sub3'),
    adv_sub4: firstQueryValue(query, 'adv_sub4'),
    adv_sub5: firstQueryValue(query, 'adv_sub5'),
    conversion_status: normalizeConversionStatus(
      firstQueryValue(query, 'status', 'conversion_status'),
    ),
    datetime_conversion: parseConversionDatetime(
      firstQueryValue(query, 'datetime_conversion'),
    ),
    currency:
      firstQueryValue(query, 'currency', 'conversion_currency') ?? 'THB',
    sale_amount: saleAmount,
    payout: payout,
    raw: { ...withoutCredentials(query), source: 'involve_postback' },
  };

  // #5305: each is the system's own flag (`systemFlag`), so the Transactions
  // row says so and an admin's Remove flag can be refused for it.
  if (isAmountOutOfRange(saleAmount) || isAmountOutOfRange(payout)) {
    Object.assign(payload, systemFlag(OUT_OF_RANGE_AMOUNT_REASON));
  }

  if (merchantId === 0) {
    Object.assign(payload, systemFlag('missing_merchant_id'));
  }

  return payload;
}
