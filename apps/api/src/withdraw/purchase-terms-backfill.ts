import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
} from 'src/common/conversion-status';

import type { OfferMaxCapIndex } from './conversion-offer-identity.util';
import { parseUserIdFromAffSub1 } from './conversion-user-id.util';
import { cutMoneyToMinor } from './cut-money';
import {
  buildPurchaseTermsSnapshot,
  resolvePurchaseTerms,
  type FeeSingletonLike,
  type PurchaseTermsSnapshot,
  type StoredPurchase,
} from './purchase-terms-snapshot';
import {
  cappedConversionNet,
  purchaseTermsNet,
} from './withdraw-conversion-cap';

/**
 * #3106 — what saving brand terms on purchases stored BEFORE #3106 would
 * change, for `scripts/backfill-purchase-terms-snapshot.ts`.
 *
 * New purchases are stamped at ingest. Older ones keep the live terms, uncut,
 * so nothing a member already has moves. Stamping them would freeze today's
 * terms on them (there is no dated history of past terms to pick from) and
 * cut each line to 2 decimals, which moves a line by less than one satang.
 * Founder decision D4 (28 Oct 2026): stamp them, after this dry run lists how
 * many orders change and by how much.
 *
 * "Today's terms" are the live Fee Structure and Max cap the wallet already
 * pays these purchases on, so the only change at the moment of stamping is
 * the cut. The lock is what changes afterwards: a later admin edit no longer
 * reaches them. The member rate is not saved here (it is display only and
 * would need one offers read per purchase).
 *
 * Amounts are compared and added in millionths of the currency unit, read
 * from the same float-guarded value the cut reads, so float noise (6.37 read
 * as 6.369999999999999) never counts as a change, a positive line can only
 * go down, and every total is the exact sum of its order lines.
 */

export type BackfillRow = StoredPurchase & {
  payout?: unknown;
  conversion_status?: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
};

/**
 * The run's running change per member on approved orders, in millionths,
 * keyed `currency + NUL + member id`. The script keeps one for the whole run,
 * because one member's orders can fall in several batches. Never printed:
 * only `summarizePurchaseTermsMemberChanges` leaves the process.
 */
export type PurchaseTermsMemberChanges = Map<string, number>;

const MICRO_PER_UNIT = 1_000_000;
const MICRO_PER_MINOR = 10_000;

/**
 * 21 Oct 2026 00:00 Bangkok. #3803 began saving terms on new purchases at
 * ingest that day, and D4 covers orders stored before it. The report counts
 * how many of the orders it would stamp were stored on or after it.
 */
const TERMS_AT_INGEST_FROM_MS = Date.parse('2026-10-20T17:00:00.000Z');

type CurrencyTotals = {
  /** Purchases that would be stamped. */
  orders: number;
  /** Of those, purchases whose amount the cut would move. */
  orders_changed: number;
  /** What those purchases pay today (live terms, uncut), summed (6 decimals). */
  current_total: number;
  /** What they would pay once stamped: cut lines summed (2 decimals). */
  after_total: number;
  /**
   * after_total - current_total (6 decimals). The cut lowers a positive line
   * and raises a negative one (cut toward zero), each by less than 1 satang.
   */
  change: number;
  /** The single biggest change on one order (6 decimals), 0 when none. */
  largest_order_change: number;
  /**
   * The same, for approved purchases only, including legacy `paid` and
   * padded or mixed-case spellings (`canonicalConversionStatus`): the
   * purchases Available pays today (before the #3107 paid-only cut-over).
   */
  approved_orders_changed: number;
  approved_change: number;
};

export type PurchaseTermsBackfillReport = {
  scanned: number;
  would_stamp: number;
  /** Of `would_stamp`, purchases first stored on or after 21 Oct 2026. */
  would_stamp_stored_from_2026_10_21: number;
  /** Purchases a stamp would skip, by reason (they keep the live terms). */
  skipped: Record<string, number>;
  by_currency: Record<string, CurrencyTotals>;
};

/**
 * One order the stamp would change (`kind: 'change'`) or skip
 * (`kind: 'skip'`), for the `--list` view. Stamped orders whose amount does
 * not move are counted in the report and not listed.
 */
export type PurchaseTermsBackfillListRow = {
  kind: 'change' | 'skip';
  _id: unknown;
  /** `canonicalConversionStatus`, or 'unknown' when blank. */
  status: string;
  currency: string;
  /** `createdAt` as an ISO string, or null when unreadable. */
  stored_at: string | null;
  /** Why the stamp skips this order; null on a change. */
  reason: string | null;
  /** Today's amount in millionths, cut toward zero; null on a skip. */
  current_micro: number | null;
  /** The stamped amount in satang (or cents); null on a skip. */
  after_minor: number | null;
  /** after - current in millionths; null on a skip. */
  change_micro: number | null;
};

export type PurchaseTermsBackfillPlan = {
  report: PurchaseTermsBackfillReport;
  /** What `--apply` would write, row by row (write-once guarded). */
  writes: { _id: unknown; snapshot: PurchaseTermsSnapshot }[];
  /** Every order the stamp would change or skip, in row order. */
  list: PurchaseTermsBackfillListRow[];
};

/**
 * An amount in millionths of its currency unit, cut toward zero. It reads the
 * same float-guarded satang value `cutMoneyToMinor` cuts (`toFixed(6)` on the
 * amount x 100), so the stamped amount of a positive line is never above it.
 */
function amountToMicro(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const guardedMinor = Number((value * 100).toFixed(6));
  const micro = Math.trunc(Number((guardedMinor * MICRO_PER_MINOR).toFixed(2)));
  return micro === 0 ? 0 : micro;
}

function fromMicro(micro: number): number {
  return micro === 0 ? 0 : micro / MICRO_PER_UNIT;
}

/** Two report amounts (6 decimals at most) added exactly. */
function addAmounts(a: number, b: number): number {
  return fromMicro(
    Math.round(a * MICRO_PER_UNIT) + Math.round(b * MICRO_PER_UNIT),
  );
}

function largerChange(a: number, b: number): number {
  return Math.abs(b) > Math.abs(a) ? b : a;
}

/** The member a row pays: `user_id`, else the id in `aff_sub1`; null if none. */
function memberKeyOf(row: BackfillRow): string | null {
  const direct =
    row.user_id === undefined || row.user_id === null
      ? ''
      : String(row.user_id).trim();
  const fromAffSub1 = parseUserIdFromAffSub1(
    typeof row.aff_sub1 === 'string' ? row.aff_sub1 : undefined,
  );
  const member = direct || fromAffSub1 || '';
  return member === '' ? null : member.toLowerCase();
}

function storedAtMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return new Date(value).getTime();
  if (typeof value === 'string' && value.trim() !== '') {
    return new Date(value).getTime();
  }
  return Number.NaN;
}

function emptyCurrencyTotals(): CurrencyTotals {
  return {
    orders: 0,
    orders_changed: 0,
    current_total: 0,
    after_total: 0,
    change: 0,
    largest_order_change: 0,
    approved_orders_changed: 0,
    approved_change: 0,
  };
}

/**
 * Pure apart from `memberChanges`: the caller reads the rows (purchases
 * without `terms_fee_percent`), the Fee Structure singleton and the batch's
 * offers index once. When given, `memberChanges` gains each approved order's
 * change under its member.
 */
export function planPurchaseTermsBackfill(
  rows: readonly BackfillRow[],
  context: {
    fee: FeeSingletonLike;
    offerMaxCaps: OfferMaxCapIndex;
    cutoff: Date;
    now: Date;
  },
  memberChanges?: PurchaseTermsMemberChanges,
): PurchaseTermsBackfillPlan {
  const report: PurchaseTermsBackfillReport = {
    scanned: rows.length,
    would_stamp: 0,
    would_stamp_stored_from_2026_10_21: 0,
    skipped: {},
    by_currency: {},
  };
  const writes: PurchaseTermsBackfillPlan['writes'] = [];
  const list: PurchaseTermsBackfillListRow[] = [];
  // Exact sums per currency, in millionths; turned into the report at the end.
  const sums = new Map<
    string,
    { current: number; after: number; approved: number; largest: number }
  >();

  for (const row of rows) {
    const canonical = canonicalConversionStatus(row.conversion_status);
    const isApproved = canonical === CANONICAL_APPROVED_CONVERSION_STATUS;
    const status = canonical || 'unknown';
    const currency = String(row.currency ?? 'USD');
    const storedMs = storedAtMs(row.createdAt);
    const storedAt = Number.isFinite(storedMs)
      ? new Date(storedMs).toISOString()
      : null;
    const skip = (reason: string): void => {
      report.skipped[reason] = (report.skipped[reason] ?? 0) + 1;
      list.push({
        kind: 'skip',
        _id: row._id,
        status,
        currency,
        stored_at: storedAt,
        reason,
        current_micro: null,
        after_minor: null,
        change_micro: null,
      });
    };

    if (row.terms_fee_percent !== undefined) {
      skip('already_stamped');
      continue;
    }
    const resolved = resolvePurchaseTerms(row, context);
    if (resolved.reason !== null) {
      skip(resolved.reason);
      continue;
    }
    const payout = Number(row.payout ?? 0);
    // Today's amount, exactly as the withdrawal gate works it out (the
    // resolved cap is already `effectiveMaxCap`), and the amount once stamped.
    const currentMicro = amountToMicro(
      cappedConversionNet(
        payout,
        resolved.terms.feeSystemPercent,
        resolved.terms.maxCap,
      ),
    );
    const afterMinor = cutMoneyToMinor(
      purchaseTermsNet(payout, resolved.terms),
    );
    const changeMicro = afterMinor * MICRO_PER_MINOR - currentMicro;

    report.by_currency[currency] ??= emptyCurrencyTotals();
    const totals = report.by_currency[currency];
    let sum = sums.get(currency);
    if (!sum) {
      sum = { current: 0, after: 0, approved: 0, largest: 0 };
      sums.set(currency, sum);
    }
    totals.orders += 1;
    sum.current += currentMicro;
    sum.after += afterMinor * MICRO_PER_MINOR;
    if (changeMicro !== 0) {
      totals.orders_changed += 1;
      sum.largest = largerChange(sum.largest, changeMicro);
      if (isApproved) {
        totals.approved_orders_changed += 1;
        sum.approved += changeMicro;
        const member = memberChanges ? memberKeyOf(row) : null;
        if (member !== null) {
          const key = `${currency}\u0000${member}`;
          memberChanges.set(key, (memberChanges.get(key) ?? 0) + changeMicro);
        }
      }
      list.push({
        kind: 'change',
        _id: row._id,
        status,
        currency,
        stored_at: storedAt,
        reason: null,
        current_micro: currentMicro,
        after_minor: afterMinor,
        change_micro: changeMicro,
      });
    }
    report.would_stamp += 1;
    if (Number.isFinite(storedMs) && storedMs >= TERMS_AT_INGEST_FROM_MS) {
      report.would_stamp_stored_from_2026_10_21 += 1;
    }
    writes.push({
      _id: row._id,
      snapshot: buildPurchaseTermsSnapshot({
        feeSystemPercent: resolved.terms.feeSystemPercent,
        maxCap: resolved.terms.maxCap,
        now: context.now,
      }),
    });
  }

  for (const [currency, sum] of sums) {
    const totals = report.by_currency[currency];
    totals.current_total = fromMicro(sum.current);
    totals.after_total = fromMicro(sum.after);
    totals.change = fromMicro(sum.after - sum.current);
    totals.largest_order_change = fromMicro(sum.largest);
    totals.approved_change = fromMicro(sum.approved);
  }
  return { report, writes, list };
}

/** An empty report, to add batch reports into. */
export function emptyPurchaseTermsBackfillReport(): PurchaseTermsBackfillReport {
  return {
    scanned: 0,
    would_stamp: 0,
    would_stamp_stored_from_2026_10_21: 0,
    skipped: {},
    by_currency: {},
  };
}

/** Add one batch's report into a running total (the script reads in batches). */
export function addPurchaseTermsBackfillReport(
  total: PurchaseTermsBackfillReport,
  part: PurchaseTermsBackfillReport,
): PurchaseTermsBackfillReport {
  total.scanned += part.scanned;
  total.would_stamp += part.would_stamp;
  total.would_stamp_stored_from_2026_10_21 +=
    part.would_stamp_stored_from_2026_10_21;
  for (const [reason, count] of Object.entries(part.skipped)) {
    total.skipped[reason] = (total.skipped[reason] ?? 0) + count;
  }
  for (const [currency, add] of Object.entries(part.by_currency)) {
    const into = total.by_currency[currency];
    if (!into) {
      total.by_currency[currency] = { ...add };
      continue;
    }
    into.orders += add.orders;
    into.orders_changed += add.orders_changed;
    into.current_total = addAmounts(into.current_total, add.current_total);
    into.after_total = addAmounts(into.after_total, add.after_total);
    into.change = addAmounts(into.change, add.change);
    into.largest_order_change = largerChange(
      into.largest_order_change,
      add.largest_order_change,
    );
    into.approved_orders_changed += add.approved_orders_changed;
    into.approved_change = addAmounts(
      into.approved_change,
      add.approved_change,
    );
  }
  return total;
}

/**
 * Per currency: how many members' approved orders (the ones in Available)
 * the stamp moves, and the biggest total change on one member (6 decimals).
 * Counts only: no member id leaves the process.
 */
export function summarizePurchaseTermsMemberChanges(
  memberChanges: ReadonlyMap<string, number>,
): Record<string, { members_changed: number; largest_member_change: number }> {
  const largest = new Map<string, number>();
  const summary: Record<
    string,
    { members_changed: number; largest_member_change: number }
  > = {};
  for (const [key, micro] of memberChanges) {
    if (micro === 0) continue;
    const currency = key.slice(0, key.indexOf('\u0000'));
    summary[currency] ??= { members_changed: 0, largest_member_change: 0 };
    summary[currency].members_changed += 1;
    largest.set(currency, largerChange(largest.get(currency) ?? 0, micro));
  }
  for (const [currency, micro] of largest) {
    summary[currency].largest_member_change = fromMicro(micro);
  }
  return summary;
}
