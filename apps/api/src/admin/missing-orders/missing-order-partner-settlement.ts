/**
 * #3502 — what the partner's conversion says about a missing-order claim.
 *
 * Ingest folds the partner's settled words (`paid`, AccessTrade `success`,
 * Optimise `validated`) into the canonical status `approved`
 * (`foldPaidToApproved`). The claim panel still has to tell "the partner
 * approved, GoGoCash has not been paid" from "the partner paid". This reads
 * the partner's own word when a row still has it: the stored status, or
 * `raw.partner_payment_status` / `raw.status` / `raw.conversion_status`.
 * A folded `approved` with no word left is `approved` and `paymentKnown`
 * false, so Paid is not claimed.
 *
 * Cashback is the member net the wallet pays (`purchaseTermsNet` when the
 * row has saved terms, otherwise `cappedConversionNet`). An order locked at
 * Confirmed (#3106) shows `locked_cashback`. Nothing here writes a conversion
 * or a balance.
 */
import type { MissingOrderPartnerSettlement } from '@gogocash/contracts';
import {
  isConfirmedConversion,
  resolvePaidOnlyWithdrawFrom,
} from 'src/common/confirmed-conversion';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { lockedCashbackOf } from 'src/withdraw/cashback-lock';
import { isFeeExemptConversion } from 'src/withdraw/synthetic-payout-conversion';
import {
  cappedConversionNet,
  effectiveMaxCap,
  purchaseTermsNet,
  storedPurchaseTerms,
  storedTermsCapIsOff,
} from 'src/withdraw/withdraw-conversion-cap';
import {
  resolveConversionUpsizeMaxCap,
  type UpsizeMaxCapFields,
} from 'src/withdraw/upsize-max-cap';

/** Network words ingest folds into `approved` because the partner settled. */
const PARTNER_PAID_WORDS = new Set(['paid', 'success', 'validated']);

const PAYMENT_RANK = {
  paid: 3,
  approved: 2,
  pending: 1,
  rejected: 0,
} as const;

export type LiveCashbackTerms = {
  feeSystemPercent: number;
  feeMaxCap: number;
  cutoff: Date;
  upsizeEnforceFrom: Date | null;
};

export type CashbackOffer = UpsizeMaxCapFields & { max_cap?: number | null };

export type SettlementPricing = {
  /** Null when Fee Structure could not be read. Saved terms still price. */
  live: LiveCashbackTerms | null;
  offerFor: (row: Record<string, unknown>) => CashbackOffer | null;
};

type PaymentRead = {
  payment: MissingOrderPartnerSettlement['payment'];
  paymentKnown: boolean;
};

function trimmedLower(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function rawPartnerWord(raw: unknown): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
  const record = raw as Record<string, unknown>;
  for (const key of [
    'partner_payment_status',
    'status',
    'conversion_status',
  ] as const) {
    const word = trimmedLower(record[key]);
    if (word) return word;
  }
  return '';
}

function paymentOfWord(word: string): PaymentRead['payment'] {
  if (PARTNER_PAID_WORDS.has(word)) return 'paid';
  const folded = canonicalConversionStatus(word);
  if (folded === 'approved') return 'approved';
  if (
    folded === 'rejected' ||
    folded === 'reversed' ||
    folded === 'cancelled' ||
    folded === 'declined'
  ) {
    return 'rejected';
  }
  return 'pending';
}

/** The partner's payment word for one conversion. */
export function partnerPaymentOf(row: Record<string, unknown>): PaymentRead {
  const stored = trimmedLower(row.conversion_status);
  const raw = rawPartnerWord(row.raw);
  const word = raw || stored;
  const payment = paymentOfWord(word);
  if (payment === 'paid' || PARTNER_PAID_WORDS.has(stored)) {
    return { payment: 'paid', paymentKnown: true };
  }
  // Folded `approved` with nothing beside it may have been `paid` at ingest.
  const paymentKnown = raw !== '' || stored !== 'approved';
  return { payment, paymentKnown };
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isManualConversion(row: Record<string, unknown>): boolean {
  return (
    row.catalog_offer_source === 'manual' ||
    row.attribution_source === 'shop_detail_manual'
  );
}

/**
 * The member net of one conversion, in major units. Null when it cannot be
 * priced without guessing: no payout, a manual row with no click-time cap,
 * or no saved terms and no Fee Structure.
 */
export function memberCashbackOf(
  row: Record<string, unknown>,
  pricing: SettlementPricing,
): number | null {
  // #3106: an order locked at Confirmed shows the locked cashback, whatever
  // the partner's amount says now. Minted payouts are never locked.
  const locked = isFeeExemptConversion(row) ? null : lockedCashbackOf(row);
  if (locked !== null) return locked;
  const payout = finiteNumber(row.payout);
  if (payout === null) return null;
  if (isFeeExemptConversion(row)) return payout;
  const live = pricing.live;
  // #2837 / D1: a saved cap of 0 or below is Off and pays the live global
  // limit. Without Fee Structure that limit is unknown, so it cannot be priced.
  if (!live && storedTermsCapIsOff(row)) return null;
  const terms = storedPurchaseTerms(
    row,
    live?.feeMaxCap ?? Number.POSITIVE_INFINITY,
  );
  if (terms) return purchaseTermsNet(payout, terms);
  if (!live) return null;
  if (isManualConversion(row)) {
    const snap = finiteNumber(row.catalog_max_cap);
    if (snap === null) return null;
    return cappedConversionNet(
      payout,
      live.feeSystemPercent,
      effectiveMaxCap({
        datetimeConversion: row.datetime_conversion as never,
        firstStoredAt: row.createdAt as never,
        cutoff: live.cutoff,
        offerMaxCap: snap,
        feeMaxCap: live.feeMaxCap,
      }),
    );
  }
  const offer = pricing.offerFor(row);
  const upsize = resolveConversionUpsizeMaxCap({
    conversion: row as never,
    offer,
    enforceFrom: live.upsizeEnforceFrom,
  });
  const offerMaxCap =
    upsize ??
    (offer && finiteNumber(offer.max_cap) !== null
      ? finiteNumber(offer.max_cap)
      : undefined);
  return cappedConversionNet(
    payout,
    live.feeSystemPercent,
    effectiveMaxCap({
      datetimeConversion: row.datetime_conversion as never,
      firstStoredAt: row.createdAt as never,
      cutoff: live.cutoff,
      offerMaxCap,
      feeMaxCap: live.feeMaxCap,
    }),
  );
}

/** The wallet would count this line: Confirmed by the gate's rule, and not held. */
export function conversionWithdrawable(row: Record<string, unknown>): boolean {
  if (row.flagged === true || row.ingest_fx_pending === true) return false;
  // #3107 D3: the withdraw gate's rule, so the claim view and the wallet agree.
  return isConfirmedConversion(row, resolvePaidOnlyWithdrawFrom());
}

function isoOrNull(value: unknown): string | null {
  if (value == null || value === '') return null;
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function updatedAtOf(row: Record<string, unknown>): string | null {
  return isoOrNull(row.lifecycle_occurred_at) ?? isoOrNull(row.updatedAt);
}

/**
 * One order can be several lines. Paid wins over approved, then pending,
 * then rejected — the same priority as `combinedTrackedOrderStatus`, with
 * the partner's paid word above approved.
 */
export function settleConversions(
  rows: readonly Record<string, unknown>[],
  pricing: SettlementPricing,
): MissingOrderPartnerSettlement | null {
  if (rows.length === 0) return null;
  const parts = rows.map((row) => ({
    row,
    payment: partnerPaymentOf(row),
    cashback: memberCashbackOf(row, pricing),
    updatedAt: updatedAtOf(row),
  }));
  let best = parts[0];
  for (const part of parts.slice(1)) {
    if (
      PAYMENT_RANK[part.payment.payment] > PAYMENT_RANK[best.payment.payment]
    ) {
      best = part;
    }
  }
  const ties = parts.filter(
    (part) => part.payment.payment === best.payment.payment,
  );
  const paymentKnown = ties.every((part) => part.payment.paymentKnown);
  const payment = best.payment.payment;
  const currencies = [
    ...new Set(
      parts
        .map((part) =>
          typeof part.row.currency === 'string' ? part.row.currency : '',
        )
        .filter(Boolean),
    ),
  ];
  const cashbacks = parts.map((part) => part.cashback);
  const updated = parts
    .map((part) => part.updatedAt)
    .filter((value): value is string => value !== null)
    .sort();
  return {
    payment,
    paymentKnown,
    partnerPaid: payment === 'paid' && paymentKnown,
    conversionIds: [
      ...new Set(
        parts
          .map((part) => String(part.row.conversion_id ?? '').trim())
          .filter(Boolean),
      ),
    ].sort(),
    updatedAt: updated.length > 0 ? updated[updated.length - 1] : null,
    cashback: cashbacks.every((value) => value !== null)
      ? cashbacks.reduce((sum, value) => sum + (value ?? 0), 0)
      : null,
    currency: currencies.length === 1 ? currencies[0] : null,
    withdrawable: parts.every((part) => conversionWithdrawable(part.row)),
  };
}

export function isPartnerPaid(
  settlement: MissingOrderPartnerSettlement | null | undefined,
): boolean {
  return settlement?.partnerPaid === true;
}
