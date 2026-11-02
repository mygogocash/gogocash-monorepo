import { ConflictException, Logger } from '@nestjs/common';

import {
  classifyMemberRates,
  type MemberRateFinding,
  type MemberRateOfferRow,
  parsePartnerRate,
  resolveMemberRateFeePercent,
} from './member-rate-rule';

/**
 * #4939 (D10, from #3112): refuse an admin save that raises a member rate
 * above the partner limit, once the rate audit (#3129) is clean.
 *
 * The limit is the one server rule (`member-rate-rule.ts`): partner x (1 -
 * Fee Structure fee), cut to 2 decimals. The refusal takes its limits from
 * the classifier the audit and the brand page read, so the three cannot
 * disagree on what is above the limit.
 *
 * - Only a value this save RAISES above the limit is refused. Lowering a rate
 *   that is still above the limit, or sending a stored value back unchanged,
 *   saves (and is still flagged). A renamed row is a new row.
 * - Never refused: Create Brand rows (`source: "manual"`), values with no
 *   partner rate to compare with (`not_checkable`, which includes both paste
 *   attaches), and Xtra shop findings.
 * - Behind MEMBER_RATE_CEILING_REFUSE_ENABLED, read on every request and fail
 *   closed: only the literal `1` refuses and only the literal `dry-run` logs
 *   what it would refuse. Anything else keeps today's flag-only save.
 */

/** Error code the admin reads when a save is refused above the limit. */
export const MEMBER_RATE_ABOVE_PARTNER = 'MEMBER_RATE_ABOVE_PARTNER';

const MEMBER_RATE_CEILING_REFUSE_ENV = 'MEMBER_RATE_CEILING_REFUSE_ENABLED';

export type MemberRateRefuseMode = 'off' | 'dry-run' | 'refuse';

/**
 * Fail-closed. Only the literal `1` refuses. Only the literal `dry-run`
 * reports without refusing. Unset, `0`, `true` and any other value are off.
 */
export function memberRateRefuseMode(
  raw: string | undefined = process.env[MEMBER_RATE_CEILING_REFUSE_ENV],
): MemberRateRefuseMode {
  if (raw === '1') return 'refuse';
  if (raw === 'dry-run') return 'dry-run';
  return 'off';
}

/** One value the save raises above the limit. */
export type MemberRateRefusal = {
  /** `commission_store`, `product_type:<name>`, `upsize_special_commission` or `upsize_product_type:<name>`. */
  field: string;
  /** The value as saved, e.g. `4.9%` or `USD 6.38`. */
  member: string;
  /** The limit, e.g. `2.94%` or `USD 6.37`. */
  ceiling: string;
};

export type MemberRateRefusals = {
  fee_percent: number;
  /** The headline was raised as a percent while the partner pays fixed amounts. */
  fixed_amounts: boolean;
  refusals: MemberRateRefusal[];
};

/** One member value; `unit` is `%` or a currency, so units never compare. */
type MemberValue = { field: string; unit: string; value: number };

/**
 * Every positive member value on a row, read the way `classifyMemberRates`
 * reads it (the headline, product rows by name, the upsize headline and
 * upsize rows; a cash row by its currency; headings skipped), as exact
 * numbers, so a raise of any size is seen. Xtra shops are not member values
 * an admin save writes, so they are never read here.
 */
function memberValues(
  row: MemberRateOfferRow | null | undefined,
): MemberValue[] {
  if (!row) return [];
  const values: MemberValue[] = [];
  const percent = (field: string, raw: unknown) => {
    const rate = parsePartnerRate(raw);
    if (rate?.kind === 'percent' && rate.value > 0) {
      values.push({ field, unit: '%', value: rate.value });
    }
  };
  const rows = (prefix: string, list: unknown) => {
    for (const raw of Array.isArray(list) ? list : []) {
      if (!raw || typeof raw !== 'object') continue;
      const product = raw as Record<string, unknown>;
      if (product.is_tagline === true) continue;
      const name = String(product.name ?? '').trim() || '(unnamed)';
      const field = `${prefix}:${name}`;
      if (product.pay_in === 'cash') {
        const amount = Number(product.amount);
        const currency = String(product.currency ?? '')
          .trim()
          .toUpperCase();
        if (Number.isFinite(amount) && amount > 0 && currency) {
          values.push({ field, unit: currency, value: amount });
        }
        continue;
      }
      // The app reads `commission_info`, then the feed key `minimum` (#516).
      const info = parsePartnerRate(product.commission_info);
      percent(field, info?.kind === 'percent' ? info.value : product.minimum);
    }
  };
  percent('commission_store', row.commission_store);
  rows('product_type', row.product_type);
  percent('upsize_special_commission', row.upsize_special_commission);
  rows('upsize_product_type', row.upsize_product_types);
  return values;
}

/** A value as the admin typed it: `4.9%`, `2.944%`, `USD 6.38`. */
function valueText(unit: string, value: number): string {
  if (unit === '%') return `${value}%`;
  const cents = Number(value.toFixed(2));
  return `${unit} ${cents === value ? value.toFixed(2) : String(value)}`;
}

/**
 * The values this save raises above the limit. Pure.
 *
 * `after` is the row as the save leaves it: the stored row with the values
 * the save sends. The limits and the status come from `classifyMemberRates`,
 * the classifier the audit and the brand page read. A value above its limit
 * counts as raised unless the stored row held the same field, in the same
 * unit, at that value or higher; each stored value answers for one value
 * only, so two rows with one name are paired one to one.
 */
export function memberRateRefusals(
  before: MemberRateOfferRow | null | undefined,
  after: MemberRateOfferRow,
  feePercent: number,
): MemberRateRefusals {
  const fee = resolveMemberRateFeePercent(feePercent);
  const none: MemberRateRefusals = {
    fee_percent: fee,
    fixed_amounts: false,
    refusals: [],
  };
  if (after.source === 'manual') return none;
  const result = classifyMemberRates({ ...after, xtra_shops: undefined }, fee);
  const limitOf = (unit: string): number | undefined =>
    unit === '%'
      ? (result.percent_ceiling ?? undefined)
      : result.amount_ceilings[unit];
  // No limit (no partner rate in that unit) is `not_checkable`: never refused.
  const above = memberValues(after).filter((entry) => {
    const limit = limitOf(entry.unit);
    return limit !== undefined && entry.value > limit;
  });
  if (above.length === 0) return none;

  const stored = new Map<string, number[]>();
  for (const entry of memberValues(before)) {
    const key = `${entry.field}|${entry.unit}`;
    stored.set(key, [...(stored.get(key) ?? []), entry.value]);
  }
  // Highest first, each matched to the lowest stored value at or above it.
  const raised = new Set<MemberValue>();
  for (const entry of [...above].sort((a, b) => b.value - a.value)) {
    const candidates = stored.get(`${entry.field}|${entry.unit}`) ?? [];
    let match = -1;
    candidates.forEach((value, index) => {
      if (
        value >= entry.value &&
        (match === -1 || value < candidates[match]!)
      ) {
        match = index;
      }
    });
    if (match === -1) raised.add(entry);
    else candidates.splice(match, 1);
  }

  const refusals = above
    .filter((entry) => raised.has(entry))
    .map((entry) => ({
      field: entry.field,
      member: valueText(entry.unit, entry.value),
      ceiling: valueText(entry.unit, limitOf(entry.unit)!),
    }));
  return {
    fee_percent: fee,
    fixed_amounts:
      result.status === 'fixed_amount_shown_as_percent' &&
      refusals.some((refusal) => refusal.field === 'commission_store'),
    refusals,
  };
}

/**
 * #5176: whether the brand page may say "New saves above it are refused." on
 * this row. True only where `memberRateRefusals` can refuse: the switch at
 * `1`, a row that is not a Create Brand row (`manual`), and a value an admin
 * saves above its limit. Xtra shop findings and values with no partner rate
 * to compare with are never refused, so they never make it true. Pure.
 */
export function refusesAboveLimit(
  mode: MemberRateRefuseMode,
  row: { source?: unknown },
  findings: readonly MemberRateFinding[],
): boolean {
  return (
    mode === 'refuse' &&
    row.source !== 'manual' &&
    findings.some(
      (finding) =>
        finding.ceiling !== null && !finding.field.startsWith('xtra:'),
    )
  );
}

/** The admin's name for a field: the box the admin typed into. */
function fieldLabel(field: string): string {
  if (field === 'commission_store') return 'Cashback';
  if (field === 'upsize_special_commission') return 'Upsize';
  if (field.startsWith('product_type:')) {
    return field.slice('product_type:'.length);
  }
  if (field.startsWith('upsize_product_type:')) {
    return `Upsize ${field.slice('upsize_product_type:'.length)}`;
  }
  return field;
}

/** The plain message the admin shows. The numbers ride in the message. */
export function memberRateRefusalMessage(result: MemberRateRefusals): string {
  const limit = `above what the partner pays after our ${result.fee_percent}% fee`;
  const [only] = result.refusals;
  const text =
    result.refusals.length === 1 && only
      ? `${fieldLabel(only.field)} ${only.member} is ${limit}. Set it to at most ${only.ceiling}.`
      : `These rates are ${limit}: ${result.refusals
          .map(
            (refusal) =>
              `${fieldLabel(refusal.field)} ${refusal.member} (at most ${refusal.ceiling})`,
          )
          .join('; ')}.`;
  return result.fixed_amounts
    ? `${text} The partner pays fixed amounts: enter the member amount per plan.`
    : text;
}

export type MemberRateSavePath =
  'update-offer' | 'integration-patch' | 'bulk-commit';

const logger = new Logger('MemberRateRefusal');

/**
 * Applies the switch to one admin save, before anything is written. At `1`
 * a raised value throws 409 `MEMBER_RATE_ABOVE_PARTNER`. At `dry-run` it logs
 * `member_rate_refuse_dry_run` (offer id, path and field names only) and
 * returns true, so the caller's flag entry can say `would_refuse`. Off it
 * checks nothing and returns false.
 */
export function enforceMemberRateCeiling(input: {
  mode: MemberRateRefuseMode;
  before: MemberRateOfferRow | null | undefined;
  after: MemberRateOfferRow;
  feePercent: number;
  offerId: string;
  path: MemberRateSavePath;
}): boolean {
  if (input.mode === 'off') return false;
  const result = memberRateRefusals(
    input.before,
    input.after,
    input.feePercent,
  );
  if (result.refusals.length === 0) return false;
  if (input.mode === 'dry-run') {
    // Field names carry admin-typed row names: one line, no line breaks.
    const fields = result.refusals
      .map((refusal) => refusal.field.replace(/\s+/g, ' '))
      .join(',');
    logger.log(
      `member_rate_refuse_dry_run offer=${input.offerId} path=${input.path} fields=${fields}`,
    );
    return true;
  }
  throw new ConflictException({
    statusCode: 409,
    code: MEMBER_RATE_ABOVE_PARTNER,
    message: memberRateRefusalMessage(result),
  });
}
