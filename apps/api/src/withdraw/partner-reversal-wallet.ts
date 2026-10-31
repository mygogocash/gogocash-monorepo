import {
  isConversionRejectionReasonType,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';

import { cutMoney2 } from './cut-money';

/**
 * #3107 D3-B follow-up 1: the member's view of the partner-reversal lines
 * (`walletadjustments` rows written by `applyPartnerReversal`). Read only:
 * nothing here writes, re-prices or changes a status. The lines are already in
 * the balance through `signedWalletAdjustment`; this lets the wallet show each
 * one as its own row and say how much is still owed when a take-back is bigger
 * than the balance. While PARTNER_REVERSAL_LINE_ENABLED has never been set, no
 * member has such a line, and both answers are unchanged.
 */

type PartnerReversalKind = 'take_back' | 'restore';

/** One line as the member wallet reads it; allowlisted fields only. */
type MemberPartnerReversalLine = {
  _id: string;
  kind: PartnerReversalKind;
  /** As stored (already cut to 2 decimals by the writer); the kind gives the sign. */
  amount: number;
  currency: 'THB' | 'USD';
  brand: string;
  /** A take-back only, when the stored type is one this API knows (#3131). */
  reason_type?: ConversionRejectionReasonType;
  /** The order's partner conversion id, "" when absent. */
  conversion_id: string;
  /**
   * 18B (#4812): `referral_bonus` on the inviter's referral bonus taken back or
   * given back. Such a line names no shop: `brand` is the label "Referral
   * bonus" (what an older app prints), it carries no reason type, and
   * `conversion_id` is the friend's purchase.
   */
  subject?: 'referral_bonus';
  /** When the line was written, ISO; null when unreadable. */
  createdAt: string | null;
};

type Doc = Record<string, unknown>;

function asDoc(value: unknown): Doc | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Doc)
    : null;
}

/**
 * The kind of a line the writer could have made: a take-back is a debit and a
 * restore a credit. An admin credit or debit, a compensation, or a row whose
 * type and kind disagree is null.
 */
function partnerReversalKindOf(
  adjustment: unknown,
): PartnerReversalKind | null {
  const row = asDoc(adjustment);
  const line = asDoc(row?.partner_reversal);
  if (!row || !line) return null;
  if (line.kind === 'take_back' && row.type === 'debit') return 'take_back';
  if (line.kind === 'restore' && row.type === 'credit') return 'restore';
  return null;
}

function isoOf(value: unknown): string | null {
  const time =
    value instanceof Date
      ? value.getTime()
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value).getTime()
        : Number.NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** Each take-back and restore line as a member wallet row, in stored order. */
export function memberPartnerReversalLines(
  adjustments: ReadonlyArray<unknown>,
): MemberPartnerReversalLine[] {
  const rows: MemberPartnerReversalLine[] = [];
  for (const adjustment of adjustments) {
    const kind = partnerReversalKindOf(adjustment);
    if (!kind) continue;
    const row = adjustment as Doc;
    const line = row.partner_reversal as Doc;
    const amount = row.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      continue;
    }
    // The schema default is USD, as `signedWalletAdjustment` reads it.
    const rawCurrency = String(row.currency || 'USD')
      .trim()
      .toUpperCase();
    const currency =
      rawCurrency === 'THB' || rawCurrency === 'USD' ? rawCurrency : null;
    if (currency === null) continue;
    const brand = typeof line.brand === 'string' ? line.brand.trim() : '';
    const reasonType = line.reason_type;
    const referralBonus = line.subject === 'referral_bonus';
    rows.push({
      _id: String(row._id),
      kind,
      amount,
      currency,
      brand: referralBonus ? 'Referral bonus' : brand || 'Partner',
      ...(!referralBonus &&
      kind === 'take_back' &&
      isConversionRejectionReasonType(reasonType)
        ? { reason_type: reasonType }
        : {}),
      conversion_id:
        typeof line.conversion_id === 'string' ? line.conversion_id.trim() : '',
      ...(referralBonus ? { subject: 'referral_bonus' as const } : {}),
      createdAt: isoOf(row.createdAt),
    });
  }
  return rows;
}

/**
 * How much of the open take-backs the balance could not cover, in THB, cut to
 * 2 decimals (never rounded): the smaller of the shortfall below 0 and the
 * take-backs not yet restored. 0 when the balance is not below 0 or no
 * take-back is open, so an admin debit alone never shows as owed.
 *
 * `balanceThb` is checkWithdraw's balance before its clamp at 0
 * (`netTotalThb`). `adjustmentThb` is index-aligned with `adjustments`: each
 * line signed and in THB, as checkWithdraw converts them (`adjustmentInTHB`).
 */
export function partnerReversalStillOwedThb(
  balanceThb: number,
  adjustments: ReadonlyArray<unknown>,
  adjustmentThb: ReadonlyArray<number>,
): number {
  const shortfall = -balanceThb;
  if (!(shortfall > 0)) return 0;
  let openThb = 0;
  adjustments.forEach((adjustment, index) => {
    if (!partnerReversalKindOf(adjustment)) return;
    const signed = adjustmentThb[index];
    if (typeof signed === 'number' && Number.isFinite(signed)) {
      openThb -= signed;
    }
  });
  if (!(openThb > 0)) return 0;
  return cutMoney2(Math.min(shortfall, openThb));
}
