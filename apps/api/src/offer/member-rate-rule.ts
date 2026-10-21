import { ConflictException } from '@nestjs/common';

import { cutMoney2 } from '@gogocash/contracts';

/**
 * #3112 S4 / #3129: the one server member-rate rule.
 *
 * Owner decision (2 Oct 2026): "One server member-rate rule: partner rate x
 * 70%, cut; a programme cannot go live without it; flag any admin rate above
 * partner x 70%."
 *
 * - THE RULE. A member rate is at most partner x (1 - system fee), cut to 2
 *   decimals and never rounded (#3106, the shared `cutMoney2`). The system fee
 *   is Fee Structure's `system` percent, the same number payouts take
 *   (`withdraw.service.ts`, `cappedConversionNet`) and the admin auto-fill
 *   uses (`applyPlatformFee`); 30 is the fallback, so the default share is the
 *   owner's 70%.
 * - GOING LIVE. Approving, switching on or attaching a programme so that
 *   customers can see it needs a member rate on the row
 *   (`assertMemberRateForGoLive`, 409 `MEMBER_RATE_MISSING`). Without one the
 *   app's shop page falls back to the partner's full rate.
 * - FLAG, NOT BLOCK. A member rate above the ceiling is saved as the admin
 *   typed it, flagged in the admin activity log and shown on the brand page.
 *   Nothing here changes a stored rate or a payout.
 *
 * Everything in this file is pure. The read-only audit
 * (`scripts/audit-member-rate-over-partner.ts`) imports the classifier from
 * here, so the audit, the brand page and the save flag cannot disagree.
 */

/** Fee Structure's `system` percent when no fee row is configured. */
export const DEFAULT_SYSTEM_FEE_PERCENT = 30;

/** Fee Structure's `system` percent, or the 30% fallback when unusable. */
export function resolveMemberRateFeePercent(system: unknown): number {
  const fee =
    typeof system === 'string' && system.trim() !== ''
      ? Number(system)
      : system;
  return typeof fee === 'number' &&
    Number.isFinite(fee) &&
    fee >= 0 &&
    fee < 100
    ? fee
    : DEFAULT_SYSTEM_FEE_PERCENT;
}

export type PartnerRate =
  | { kind: 'percent'; value: number }
  | { kind: 'amount'; currency: string; value: number };

export type MemberRateOfferRow = {
  source?: unknown;
  offer_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  commission_store?: unknown;
  commissions?: unknown;
  product_type?: unknown;
};

export type MemberRateStatus =
  'ok' | 'over_ceiling' | 'fixed_amount_shown_as_percent' | 'not_checkable';

export type MemberRateFinding = {
  /** `commission_store` or `product_type:<row name>`. */
  field: string;
  member: string;
  /** Null when there is no partner rate to compare with. */
  ceiling: string | null;
  fix: string;
};

export type MemberRateResult = {
  source: string;
  offer_id: number;
  name: string;
  status: MemberRateStatus;
  percent_ceiling: number | null;
  amount_ceilings: Record<string, number>;
  findings: MemberRateFinding[];
};

const AMOUNT = /^([A-Z]{3})\s*([\d,]+(?:\.\d+)?)$/;
const PERCENT_OR_RANGE =
  /^(\d+(?:\.\d+)?)\s*%?(?:\s*[-–]\s*(\d+(?:\.\d+)?)\s*%?)?$/;

/** One partner value as a percent (a range reads as its top) or an amount. */
export function parsePartnerRate(value: unknown): PartnerRate | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0
      ? { kind: 'percent', value }
      : null;
  }
  if (typeof value !== 'string') return null;
  const text = value.trim().toUpperCase();
  if (!text) return null;
  const amount = AMOUNT.exec(text);
  if (amount) {
    const parsed = Number(amount[2].replace(/,/g, ''));
    return Number.isFinite(parsed)
      ? { kind: 'amount', currency: amount[1], value: parsed }
      : null;
  }
  const percent = PERCENT_OR_RANGE.exec(text);
  if (percent && (text.includes('%') || !percent[2])) {
    const top = Math.max(Number(percent[1]), Number(percent[2] ?? percent[1]));
    return Number.isFinite(top) ? { kind: 'percent', value: top } : null;
  }
  return null;
}

/**
 * The member ceiling for one partner rate: partner x (1 - fee/100), cut to 2
 * decimals with the shared money rule, so 4.2 gives 2.94 and 1.05 gives 0.73
 * (never 0.74). An unusable fee counts as the 30% fallback.
 */
export function memberCeiling(partner: number, feePercent: number): number {
  const fee = resolveMemberRateFeePercent(feePercent);
  return cutMoney2(partner * (1 - fee / 100));
}

function partnerRates(commissions: unknown): PartnerRate[] {
  if (!Array.isArray(commissions)) return [];
  const rates: PartnerRate[] = [];
  for (const entry of commissions) {
    const values =
      entry && typeof entry === 'object'
        ? Object.values(entry as Record<string, unknown>)
        : [entry];
    for (const value of values) {
      const rate = parsePartnerRate(value);
      if (rate) rates.push(rate);
    }
  }
  return rates;
}

function percentText(value: number): string {
  return `${Number(value.toFixed(2))}%`;
}

function amountText(currency: string, value: number): string {
  return `${currency} ${value.toFixed(2)}`;
}

function memberPercent(value: unknown): number | null {
  const rate = parsePartnerRate(value);
  return rate?.kind === 'percent' ? rate.value : null;
}

/** Classify one offer's member rates against its partner rates. Pure. */
export function classifyMemberRates(
  row: MemberRateOfferRow,
  feePercent: number,
): MemberRateResult {
  const rates = partnerRates(row.commissions);
  const percents = rates.filter((r) => r.kind === 'percent');
  const amounts = rates.filter(
    (r): r is Extract<PartnerRate, { kind: 'amount' }> => r.kind === 'amount',
  );
  const percent_ceiling = percents.length
    ? memberCeiling(Math.max(...percents.map((r) => r.value)), feePercent)
    : null;
  const amount_ceilings: Record<string, number> = {};
  for (const rate of amounts) {
    const ceiling = memberCeiling(rate.value, feePercent);
    amount_ceilings[rate.currency] = Math.max(
      amount_ceilings[rate.currency] ?? 0,
      ceiling,
    );
  }

  const findings: MemberRateFinding[] = [];
  let unchecked = false;
  let headlineLooksLikeAmount = false;

  const checkPercent = (field: string, value: number) => {
    if (value <= 0) return;
    if (percent_ceiling === null) {
      unchecked = true;
      findings.push({
        field,
        member: percentText(value),
        ceiling: null,
        fix: 'No partner percent to compare with: check the partner terms by hand.',
      });
      return;
    }
    if (value > percent_ceiling) {
      findings.push({
        field,
        member: percentText(value),
        ceiling: percentText(percent_ceiling),
        fix: `Set ${field} to at most ${percentText(percent_ceiling)}.`,
      });
      if (field === 'commission_store' && amounts.length > 0) {
        headlineLooksLikeAmount = true;
      }
    }
  };

  const store = memberPercent(row.commission_store);
  if (store !== null) checkPercent('commission_store', store);

  const productRows = Array.isArray(row.product_type) ? row.product_type : [];
  for (const raw of productRows) {
    if (!raw || typeof raw !== 'object') continue;
    const product = raw as Record<string, unknown>;
    // A tagline is a heading with no rate; the app never shows it as one.
    if (product.is_tagline === true) continue;
    const name = String(product.name ?? '').trim() || '(unnamed)';
    const field = `product_type:${name}`;
    if (product.pay_in === 'cash') {
      const amount = Number(product.amount);
      const currency = String(product.currency ?? '')
        .trim()
        .toUpperCase();
      if (!Number.isFinite(amount) || amount <= 0 || !currency) continue;
      const ceiling = amount_ceilings[currency];
      if (ceiling === undefined) {
        unchecked = true;
        findings.push({
          field,
          member: amountText(currency, amount),
          ceiling: null,
          fix: `The partner pays no ${currency} amount: check the partner terms by hand.`,
        });
      } else if (amount > ceiling) {
        findings.push({
          field,
          member: amountText(currency, amount),
          ceiling: amountText(currency, ceiling),
          fix: `Enter the member amount: at most ${amountText(currency, ceiling)}.`,
        });
      }
      continue;
    }
    // The app reads `commission_info`, then the feed key `minimum` (#516).
    const percent =
      memberPercent(product.commission_info) ?? memberPercent(product.minimum);
    if (percent !== null) checkPercent(field, percent);
  }

  const over = findings.some((finding) => finding.ceiling !== null);
  const status: MemberRateStatus = headlineLooksLikeAmount
    ? 'fixed_amount_shown_as_percent'
    : over
      ? 'over_ceiling'
      : unchecked
        ? 'not_checkable'
        : 'ok';

  return {
    source:
      row.source === undefined || row.source === null
        ? 'involve'
        : String(row.source),
    offer_id: Number(row.offer_id),
    name: String(row.offer_name_display || row.offer_name || ''),
    status,
    percent_ceiling,
    amount_ceilings,
    findings,
  };
}

/** True when a classification found a member rate above its partner ceiling. */
export function isMemberRateAbovePartner(result: MemberRateResult): boolean {
  return (
    result.status === 'over_ceiling' ||
    result.status === 'fixed_amount_shown_as_percent'
  );
}

/**
 * Whether a programme has a member rate customers can be shown.
 *
 * - A headline rate (`commission_store`) above 0. The admin's Cashback save
 *   always writes it, as the highest row when product rows drive it, and the
 *   app's shop page reads it first; without it that page shows the partner's
 *   own rate.
 * - Or, for a programme that pays fixed amounts only, a cash product row with
 *   an amount above 0 and its currency (there is no percent headline).
 *
 * A partner rate (`commissions`) is never a member rate, and a percent row
 * alone is not enough while the headline is 0, because the shop page then
 * falls back to the partner's rate.
 */
export function hasMemberRate(row: {
  commission_store?: unknown;
  product_type?: unknown;
}): boolean {
  const store = memberPercent(row.commission_store);
  if (store !== null && store > 0) return true;
  const rows = Array.isArray(row.product_type) ? row.product_type : [];
  return rows.some((raw) => {
    if (!raw || typeof raw !== 'object') return false;
    const product = raw as Record<string, unknown>;
    if (product.is_tagline === true || product.pay_in !== 'cash') return false;
    const amount = Number(product.amount);
    const currency = String(product.currency ?? '').trim();
    return Number.isFinite(amount) && amount > 0 && currency.length > 0;
  });
}

/** Error code the admin reads when a go-live write has no member rate. */
export const MEMBER_RATE_MISSING = 'MEMBER_RATE_MISSING';

/**
 * Refuses a write that would put a programme live (approve, switch on, attach
 * to a brand) while it has no member rate. Callers pass the row as it will be
 * after the write: stored values merged with the values sent in the request.
 */
export function assertMemberRateForGoLive(row: {
  commission_store?: unknown;
  product_type?: unknown;
}): void {
  if (hasMemberRate(row)) return;
  throw new ConflictException({
    statusCode: 409,
    code: MEMBER_RATE_MISSING,
    message:
      "Set the member rate (Cashback) before this programme goes live. Without it customers see the partner's full rate.",
  });
}

/** What the brand page and the save flag read for one programme. */
export type MemberRateCheck = {
  fee_percent: number;
  /** Partner share members get, in percent: 100 - fee (70 by default). */
  member_share_percent: number;
  has_member_rate: boolean;
  above_partner: boolean;
  status: MemberRateStatus;
  percent_ceiling: number | null;
  amount_ceilings: Record<string, number>;
  findings: MemberRateFinding[];
};

/** The member-rate check for one row, as the admin reads it. Pure. */
export function memberRateCheck(
  row: MemberRateOfferRow,
  feePercent: number,
): MemberRateCheck {
  const fee = resolveMemberRateFeePercent(feePercent);
  const result = classifyMemberRates(row, fee);
  return {
    fee_percent: fee,
    member_share_percent: 100 - fee,
    has_member_rate: hasMemberRate(row),
    above_partner: isMemberRateAbovePartner(result),
    status: result.status,
    percent_ceiling: result.percent_ceiling,
    amount_ceilings: result.amount_ceilings,
    findings: result.findings,
  };
}
