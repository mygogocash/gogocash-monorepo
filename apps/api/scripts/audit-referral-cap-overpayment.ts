/**
 * READ-ONLY count of inviter bonuses already overpaid at capped partner shops
 * (#2847).
 *
 * WHY THIS EXISTS: the inviter earns a share (15% by default) of what the
 * wallet actually pays their friend. At a partner shop (Involve and the other
 * networks) the wallet caps the friend at the shop's live Max cap, but the
 * bonus engine worked the friend's amount out against the global safety limit,
 * because only manual clicks carry a cap snapshot. Example: 2,000 raw, 30% fee
 * -> 1,400, shop cap 50. The friend receives 50, the inviter was owed 7.50 and
 * was paid 210. The owner asked for the damage to be counted before the fix
 * ships. This answers exactly that; it does not decide what to do about it
 * (claw back or write off is a founder decision).
 *
 * WHAT IT COUNTS: every `referralpayouts` audit row whose source purchase is
 * a partner-shop purchase (not a manual click) made on or after the Max cap
 * enforcement cutoff, at a shop whose live `offer.max_cap` is a number, where
 * the bonus paid exceeds the row's own rate (15% unless an operator changed
 * it) of the friend's CAPPED amount. The capped amount is the net the payout
 * recorded (`source_net_cashback`, fee already taken) capped at the shop's Max
 * cap, through the same `conversionConfiguredMaxCap` + `effectiveMaxCap` rule
 * the fixed engine and the wallet use (SEC-9 included: an undated purchase is
 * judged by when it was first stored), so a later fee change cannot pose as an
 * overpayment. The owed bonus uses the engine's own rounding
 * (`calculateReferralBonusPoints`). Overpayment = paid - owed, summed per
 * currency in minor units (2 dp, the precision bonuses are paid at).
 *
 * MAX CAP 0 (#2837 / D1): before the fix a shop Max cap of 0 capped the friend
 * at 0, so the whole bonus counted as overpaid on its own line
 * (`overpaid_zero_cap`). Since the fix a shop cap of 0 is Off: the friend's net
 * carries the global limit, so these rows are no shop cap here and are not
 * overpaid. `overpaid_zero_cap` is no longer reached; it stays in the summary
 * so its shape is stable.
 *
 * Rows paid before 2026-09-10 carry no `source_net_cashback`: that rule paid a
 * share of the raw payout, not of what the friend received. They are counted
 * on their own line (`raw_basis_at_capped_shop`) and never folded into the
 * overpayment, because they were paid under a different rule.
 *
 * READ-ONLY BY CONSTRUCTION: the runner only receives the shared read-only
 * facade (`read-only-audit-cli.ts`), which exposes projected reads and nothing
 * else; reads prefer a secondary, and any write-looking or unknown flag is
 * refused before a connection is opened. There is no apply mode; `--dry-run`
 * is accepted and changes nothing, because a dry run is the only run.
 *
 * PDPA: only counts and sums leave this process. No member id, conversion id
 * or offer id is printed. A failed query is reported by error code only,
 * because server error text can quote values.
 *
 * Usage (production: a READ-ONLY user, before promoting the #2847 fix):
 *   MONGO_URI='<read-only uri>' npm run audit:referral-cap-overpayment
 *   npm run audit:referral-cap-overpayment -- --json
 */

import 'dotenv/config';

import {
  conversionConfiguredMaxCap,
  isManualCatalogConversion,
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
} from '../src/withdraw/conversion-offer-identity.util';
import {
  effectiveMaxCap,
  isConfiguredMaxCap,
  resolveMaxCapEnforceFrom,
} from '../src/withdraw/withdraw-conversion-cap';
import {
  calculateReferralBonusPoints,
  REFERRAL_BONUS_DEFAULT_PERCENT,
} from '../src/point/referral-bonus';
import {
  formatMinor,
  runReadOnlyAuditCli,
  type ReadOnlyCollection,
} from './read-only-audit-cli';

// ---------------------------------------------------------------------------
// Aggregation (pure; unit-tested)
// ---------------------------------------------------------------------------

/** The `referralpayouts` fields this audit reads. */
export type ReferralPayoutAuditRow = {
  source_conversion_id?: unknown;
  source_payout_key?: unknown;
  source_net_cashback?: unknown;
  percent?: unknown;
  bonus_amount?: unknown;
};

/** The source purchase's fields this audit reads. */
export type SourceConversionAuditRow = ConversionCapIdentity & {
  conversion_id?: unknown;
  legacy_point_payout_key?: unknown;
  currency?: unknown;
  datetime_conversion?: unknown;
  createdAt?: unknown;
};

export type CurrencyOverpayment = {
  count: number;
  paid_minor: number;
  owed_minor: number;
  overpaid_minor: number;
};

export type ReferralCapOverpaymentSummary = {
  payouts_scanned: number;
  /** No purchase with that id, or its payout key does not match. */
  source_missing: number;
  /** Manual clicks carried their cap snapshot and were paid correctly. */
  manual_source: number;
  /** Purchases before the cutoff are never capped, so nothing was over. */
  before_cutoff: number;
  /** The shop has no numeric Max cap: the safety limit applied, correctly. */
  no_shop_cap: number;
  /** Paid under the pre-2026-09-10 raw-payout rule; reported, not summed. */
  raw_basis_at_capped_shop: Record<
    string,
    { count: number; paid_minor: number }
  >;
  /** A bonus or amount that is not a finite, non-negative number. */
  unvalued: number;
  /** Capped partner purchases whose bonus was at or under the owed amount. */
  not_overpaid: number;
  /** Shops with a positive Max cap. */
  overpaid: Record<string, CurrencyOverpayment>;
  /**
   * Shops with a Max cap of 0 or below, before #2837 / D1. Not reached since
   * the fix: an Off cap is no shop cap. Kept so the summary shape is stable.
   */
  overpaid_zero_cap: Record<string, CurrencyOverpayment>;
};

const toMinor = (amount: number) => Math.round(amount * 100);

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

type StoredTime = Date | string | number | null | undefined;

function asStoredTime(value: unknown): StoredTime {
  return value instanceof Date ||
    typeof value === 'string' ||
    typeof value === 'number'
    ? value
    : undefined;
}

export function emptyReferralCapOverpaymentSummary(): ReferralCapOverpaymentSummary {
  return {
    payouts_scanned: 0,
    source_missing: 0,
    manual_source: 0,
    before_cutoff: 0,
    no_shop_cap: 0,
    raw_basis_at_capped_shop: {},
    unvalued: 0,
    not_overpaid: 0,
    overpaid: {},
    overpaid_zero_cap: {},
  };
}

/**
 * Fold one batch of audit rows into the summary. `conversionsById` holds the
 * batch's source purchases keyed by `String(conversion_id)`; `offerMaxCaps` is
 * the batch's one offers read. Mutates and returns `summary`.
 */
export function accumulateReferralCapOverpayment(
  summary: ReferralCapOverpaymentSummary,
  input: {
    payouts: readonly ReferralPayoutAuditRow[];
    conversionsById: ReadonlyMap<string, SourceConversionAuditRow>;
    offerMaxCaps: OfferMaxCapIndex;
    cutoff: Date;
  },
): ReferralCapOverpaymentSummary {
  for (const payout of input.payouts) {
    summary.payouts_scanned += 1;
    const source = input.conversionsById.get(
      String(payout.source_conversion_id),
    );
    if (
      !source ||
      (typeof payout.source_payout_key === 'string' &&
        typeof source.legacy_point_payout_key === 'string' &&
        payout.source_payout_key !== source.legacy_point_payout_key)
    ) {
      summary.source_missing += 1;
      continue;
    }
    if (isManualCatalogConversion(source)) {
      summary.manual_source += 1;
      continue;
    }
    const datetimeConversion = asStoredTime(source.datetime_conversion);
    const firstStoredAt = asStoredTime(source.createdAt);
    // The engine's cutoff rule on its own (SEC-9 included): with no cap
    // anywhere, only a grandfathered purchase comes back uncapped.
    const grandfathered =
      effectiveMaxCap({
        datetimeConversion,
        firstStoredAt,
        cutoff: input.cutoff,
        offerMaxCap: null,
        feeMaxCap: 0,
      }) === Number.POSITIVE_INFINITY;
    if (grandfathered) {
      summary.before_cutoff += 1;
      continue;
    }
    // The shop's live cap through the engine's own rule. An infinite global
    // limit stands in for "the safety limit already applied": it is already
    // inside `source_net_cashback`. Since #2837 / D1 an Off cap (at or below 0)
    // is that global limit, so it is no shop cap here, not a cap of 0.
    const configured = conversionConfiguredMaxCap(source, input.offerMaxCaps);
    const cap = effectiveMaxCap({
      datetimeConversion,
      firstStoredAt,
      cutoff: input.cutoff,
      offerMaxCap: isConfiguredMaxCap(configured) ? configured : null,
      feeMaxCap: Number.POSITIVE_INFINITY,
    });
    if (cap === Number.POSITIVE_INFINITY) {
      summary.no_shop_cap += 1;
      continue;
    }
    const currency = String(source.currency ?? 'THB').toUpperCase();
    const paid = finiteNonNegative(payout.bonus_amount);
    if (paid === null) {
      summary.unvalued += 1;
      continue;
    }
    if (
      payout.source_net_cashback === undefined ||
      payout.source_net_cashback === null
    ) {
      const bucket = (summary.raw_basis_at_capped_shop[currency] ??= {
        count: 0,
        paid_minor: 0,
      });
      bucket.count += 1;
      bucket.paid_minor += toMinor(paid);
      continue;
    }
    const net = finiteNonNegative(payout.source_net_cashback);
    if (net === null) {
      summary.unvalued += 1;
      continue;
    }
    const percent =
      typeof payout.percent === 'number' && Number.isFinite(payout.percent)
        ? payout.percent
        : REFERRAL_BONUS_DEFAULT_PERCENT;
    // `cap` is a shop cap above 0 here (an Off cap is no shop cap, above), so
    // the friend's net is capped at it.
    const owed = calculateReferralBonusPoints(
      Math.max(0, Math.min(net, cap)),
      percent,
    );
    const overMinor = toMinor(paid) - toMinor(owed);
    if (overMinor <= 0) {
      summary.not_overpaid += 1;
      continue;
    }
    // Not reached since #2837 / D1: an Off cap is no shop cap above, so `cap` is
    // above 0 here. Kept so the summary shape stays stable.
    const buckets = cap > 0 ? summary.overpaid : summary.overpaid_zero_cap;
    const bucket = (buckets[currency] ??= {
      count: 0,
      paid_minor: 0,
      owed_minor: 0,
      overpaid_minor: 0,
    });
    bucket.count += 1;
    bucket.paid_minor += toMinor(paid);
    bucket.owed_minor += toMinor(owed);
    bucket.overpaid_minor += overMinor;
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Read-only runner
// ---------------------------------------------------------------------------

/** The only surface the runner needs: projected reads, nothing else. */
export type ReferralCapAuditDb = {
  collection: (name: string) => Pick<ReadOnlyCollection, 'find'>;
};

export const REFERRAL_CAP_AUDIT_COLLECTIONS = {
  referralPayouts: 'referralpayouts',
  conversions: 'conversions',
  offers: 'offers',
} as const;

const BATCH_SIZE = 500;

export async function runReferralCapOverpaymentAudit(
  db: ReferralCapAuditDb,
  options: {
    cutoff: Date;
    /** Override only to point at fixture collections (the e2e spec). */
    collections?: Record<keyof typeof REFERRAL_CAP_AUDIT_COLLECTIONS, string>;
  },
): Promise<ReferralCapOverpaymentSummary> {
  const names = options.collections ?? REFERRAL_CAP_AUDIT_COLLECTIONS;
  const conversions = db.collection(names.conversions);
  const offers = db.collection(names.offers);
  const summary = emptyReferralCapOverpaymentSummary();

  const flush = async (payouts: ReferralPayoutAuditRow[]) => {
    const ids = [
      ...new Set(
        payouts
          .map((row) => row.source_conversion_id)
          .filter((id) => id !== undefined && id !== null),
      ),
    ];
    const sources = ids.length
      ? await conversions
          .find(
            { conversion_id: { $in: ids } },
            {
              conversion_id: 1,
              legacy_point_payout_key: 1,
              currency: 1,
              datetime_conversion: 1,
              createdAt: 1,
              offer_id: 1,
              source: 1,
              catalog_offer_id: 1,
              catalog_offer_source: 1,
              attribution_source: 1,
              catalog_max_cap: 1,
              // #2845: the upsize decision saved at ingest wins over the
              // live offer, exactly as in the payout paths.
              upsize_window_matched: 1,
              upsize_max_cap_snapshot: 1,
            },
          )
          .toArray()
      : [];
    const offerMaxCaps = await loadOfferMaxCapIndex(
      {
        find: (filter, projection) => ({
          lean: () => offers.find(filter, projection).toArray(),
        }),
      },
      sources,
    );
    accumulateReferralCapOverpayment(summary, {
      payouts,
      conversionsById: new Map(
        sources.map((row) => [String(row.conversion_id), row]),
      ),
      offerMaxCaps,
      cutoff: options.cutoff,
    });
  };

  let batch: ReferralPayoutAuditRow[] = [];
  for await (const row of db.collection(names.referralPayouts).find(
    {},
    {
      source_conversion_id: 1,
      source_payout_key: 1,
      source_net_cashback: 1,
      percent: 1,
      bonus_amount: 1,
    },
  )) {
    batch.push(row);
    if (batch.length >= BATCH_SIZE) {
      await flush(batch);
      batch = [];
    }
  }
  if (batch.length) await flush(batch);
  return summary;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export function formatReferralCapReport(
  summary: ReferralCapOverpaymentSummary,
): string {
  const lines = [
    'Referral bonus overpayment at capped partner shops (#2847) — read-only',
    `  payouts scanned: ${summary.payouts_scanned}`,
    `  skipped: ${summary.manual_source} manual, ` +
      `${summary.before_cutoff} before cutoff, ` +
      `${summary.no_shop_cap} shop without a Max cap, ` +
      `${summary.source_missing} source missing, ${summary.unvalued} unvalued`,
    `  capped partner purchases paid correctly: ${summary.not_overpaid}`,
  ];
  const amounts = (bucket: CurrencyOverpayment) =>
    `${bucket.count} bonus(es), paid ${formatMinor(bucket.paid_minor)}, ` +
    `owed ${formatMinor(bucket.owed_minor)}, ` +
    `overpaid ${formatMinor(bucket.overpaid_minor)}`;
  const overpaid = Object.entries(summary.overpaid);
  if (overpaid.length === 0) lines.push('  OVERPAID (shop cap above 0): none');
  for (const [currency, bucket] of overpaid) {
    lines.push(`  OVERPAID (shop cap above 0) ${currency}: ${amounts(bucket)}`);
  }
  const zeroCap = Object.entries(summary.overpaid_zero_cap);
  if (zeroCap.length === 0) lines.push('  OVERPAID (shop cap 0): none');
  for (const [currency, bucket] of zeroCap) {
    lines.push(
      `  OVERPAID (shop cap 0) ${currency}: ${amounts(bucket)}` +
        " — overpaid under main's rule; not overpaid if #2844 makes 0 mean Off",
    );
  }
  for (const [currency, bucket] of Object.entries(
    summary.raw_basis_at_capped_shop,
  )) {
    lines.push(
      `  raw-payout rule (before 2026-09-10) at capped shops ${currency}: ` +
        `${bucket.count} bonus(es), paid ${formatMinor(bucket.paid_minor)}` +
        ' — a different rule, not counted above',
    );
  }
  return lines.join('\n');
}

const USAGE = `Usage: npm run audit:referral-cap-overpayment -- [--json] [--dry-run]

Read-only (#2847). Counts inviter bonuses already paid on partner-shop
purchases at shops with a Max cap where the bonus exceeds the row's rate of the
friend's capped amount, and sums the overpayment per currency. Shops with a
Max cap of 0 are summed on their own line (see #2844). Nothing is paid,
clawed back or written.

Requires MONGO_URI (use a read-only user). MAX_CAP_ENFORCE_FROM overrides the
cutoff exactly as the API does. Exit codes: 0 ok, 1 runtime error, 2 usage.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-referral-cap-overpayment',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) => {
      const cutoff = resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM);
      const summary = await runReferralCapOverpaymentAudit(db, { cutoff });
      return parsed.json
        ? JSON.stringify(
            {
              audit: 'referral-cap-overpayment',
              issue: 2847,
              cutoff: cutoff.toISOString(),
              minor_unit_decimals: 2,
              ...summary,
            },
            null,
            2,
          )
        : formatReferralCapReport(summary);
    },
  });
}
