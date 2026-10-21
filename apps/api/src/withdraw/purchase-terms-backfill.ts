import type { OfferMaxCapIndex } from './conversion-offer-identity.util';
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
 * cut each line to 2 decimals, which can only lower a line, by less than one
 * satang. Whether to do that is the founder's call; this works out, without
 * writing anything, how many purchases and how much money it would move.
 *
 * "Today's terms" are the live Fee Structure and Max cap the wallet already
 * pays these purchases on, so the only change at the moment of stamping is
 * the cut. The lock is what changes afterwards: a later admin edit no longer
 * reaches them. The member rate is not saved here (it is display only and
 * would need one offers read per purchase).
 */

export type BackfillRow = StoredPurchase & {
  payout?: unknown;
  conversion_status?: unknown;
};

type CurrencyTotals = {
  /** Purchases that would be stamped. */
  orders: number;
  /** Of those, purchases whose amount the cut would lower. */
  orders_changed: number;
  /** What those purchases pay today (live terms, uncut), summed. */
  current_total: number;
  /** What they would pay once stamped (cut per line), summed. */
  after_total: number;
  /** after_total - current_total: never positive. */
  change: number;
  /** The same, for approved purchases only — the ones in Available. */
  approved_orders_changed: number;
  approved_change: number;
};

export type PurchaseTermsBackfillReport = {
  scanned: number;
  would_stamp: number;
  /** Purchases a stamp would skip, by reason (they keep the live terms). */
  skipped: Record<string, number>;
  by_currency: Record<string, CurrencyTotals>;
};

export type PurchaseTermsBackfillPlan = {
  report: PurchaseTermsBackfillReport;
  /** What `--apply` would write, row by row (write-once guarded). */
  writes: { _id: unknown; snapshot: PurchaseTermsSnapshot }[];
};

function approved(status: unknown): boolean {
  return (
    String(status ?? '')
      .trim()
      .toLowerCase() === 'approved'
  );
}

/** Six decimals: the change is fractions of a satang per line. */
function tidy(value: number): number {
  return Number(value.toFixed(6));
}

/**
 * Pure: the caller reads the rows (purchases without `terms_fee_percent`),
 * the Fee Structure singleton and the batch's offers index once.
 */
export function planPurchaseTermsBackfill(
  rows: readonly BackfillRow[],
  context: {
    fee: FeeSingletonLike;
    offerMaxCaps: OfferMaxCapIndex;
    cutoff: Date;
    now: Date;
  },
): PurchaseTermsBackfillPlan {
  const report: PurchaseTermsBackfillReport = {
    scanned: rows.length,
    would_stamp: 0,
    skipped: {},
    by_currency: {},
  };
  const writes: PurchaseTermsBackfillPlan['writes'] = [];

  for (const row of rows) {
    if (row.terms_fee_percent !== undefined) {
      report.skipped.already_stamped =
        (report.skipped.already_stamped ?? 0) + 1;
      continue;
    }
    const resolved = resolvePurchaseTerms(row, context);
    if (resolved.reason !== null) {
      report.skipped[resolved.reason] =
        (report.skipped[resolved.reason] ?? 0) + 1;
      continue;
    }
    const payout = Number(row.payout ?? 0);
    // Today's amount, exactly as the withdrawal gate works it out (the
    // resolved cap is already `effectiveMaxCap`), and the amount once stamped.
    const current = cappedConversionNet(
      payout,
      resolved.terms.feeSystemPercent,
      resolved.terms.maxCap,
    );
    const after = purchaseTermsNet(payout, resolved.terms);
    const changed = after !== current;

    const currency = String(row.currency ?? 'USD');
    const totals = (report.by_currency[currency] ??= {
      orders: 0,
      orders_changed: 0,
      current_total: 0,
      after_total: 0,
      change: 0,
      approved_orders_changed: 0,
      approved_change: 0,
    });
    totals.orders += 1;
    totals.current_total += current;
    totals.after_total += after;
    totals.change += after - current;
    if (changed) {
      totals.orders_changed += 1;
      if (approved(row.conversion_status)) {
        totals.approved_orders_changed += 1;
        totals.approved_change += after - current;
      }
    }
    report.would_stamp += 1;
    writes.push({
      _id: row._id,
      snapshot: buildPurchaseTermsSnapshot({
        feeSystemPercent: resolved.terms.feeSystemPercent,
        maxCap: resolved.terms.maxCap,
        now: context.now,
      }),
    });
  }

  for (const totals of Object.values(report.by_currency)) {
    totals.current_total = tidy(totals.current_total);
    totals.after_total = tidy(totals.after_total);
    totals.change = tidy(totals.change);
    totals.approved_change = tidy(totals.approved_change);
  }
  return { report, writes };
}

/** An empty report, to add batch reports into. */
export function emptyPurchaseTermsBackfillReport(): PurchaseTermsBackfillReport {
  return { scanned: 0, would_stamp: 0, skipped: {}, by_currency: {} };
}

/** Add one batch's report into a running total (the script reads in batches). */
export function addPurchaseTermsBackfillReport(
  total: PurchaseTermsBackfillReport,
  part: PurchaseTermsBackfillReport,
): PurchaseTermsBackfillReport {
  total.scanned += part.scanned;
  total.would_stamp += part.would_stamp;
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
    into.current_total = tidy(into.current_total + add.current_total);
    into.after_total = tidy(into.after_total + add.after_total);
    into.change = tidy(into.change + add.change);
    into.approved_orders_changed += add.approved_orders_changed;
    into.approved_change = tidy(into.approved_change + add.approved_change);
  }
  return total;
}
