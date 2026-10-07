/**
 * READ-ONLY count of the back-pay the Max cap 0 = Off fix releases (#2844).
 *
 * WHY THIS EXISTS: before #2837 a shop Max cap of 0 capped every purchase at
 * 0, so customers were shown the full rate and paid nothing. The fix
 * (#2850) reads a cap of 0 or below as "Off" at query time: every purchase
 * since the Max cap cutoff (26 Jul 2026 23:02:40 Bangkok) at such a shop is
 * capped at the global safety limit (`feerates.max_cap`) instead, and that
 * money becomes withdrawable the moment the release lands. Nothing in the
 * database is rewritten, so the amount is only knowable by counting. This
 * counts it. It does not pay anything and has no write path.
 *
 * WHAT IT COUNTS, per currency, in integer minor units (2 dp):
 *   - offers with a numeric `max_cap` of 0 or below (listed);
 *   - partner purchases on those offers, plus manual-link purchases whose
 *     click-time `catalog_max_cap` snapshot is 0 or below, on or after the
 *     cutoff (the engine's own `effectiveMaxCap` rule decides), excluding
 *     quest and referral payouts (fee-exempt, never capped);
 *   - per purchase: old = what the pre-fix wallet paid (the configured cap,
 *     so 0 for a 0 cap and a negative number for a negative cap), new = the
 *     fixed rule (`effectiveMaxCap` -> safety limit), extra = new - old.
 *     Amounts use the wallet's formula (fee first, then the cap) in exact
 *     integer arithmetic: payout and caps in minor units, the fee in basis
 *     points, one half-up rounding per amount, integer sums. The wallet itself
 *     computes in floats, so a single row can differ from what it displays by
 *     at most 0.01;
 *   - split by status (#3107): paid = Confirmed / withdrawable now;
 *     approved or pending = pending later; anything else (rejected,
 *     reversed ...) = counted, never summed;
 *   - referral: purchases whose inviter bonus was settled `zero_bonus` and
 *     whose friend net is now above 0 - the rows the daily referral debt note
 *     will start showing as owed (`rounded_away`). Valued like the engine's
 *     `bonusOwedSatang` (net x percent, one rounding) in exact integer
 *     arithmetic, at the pinned rate, else the live rate. Not paid
 *     automatically; the owner decides.
 *
 * PDPA: by default only counts, sums and offer ids leave this process. With
 * `--list` it also prints one CSV row per purchase (conversion id, member id)
 * so the owner can spot-check wallets; redirect it to a protected file and do
 * not paste it into tickets or chat.
 *
 * Usage (production: a READ-ONLY user, BEFORE promoting #2850):
 *   MONGO_URI='<read-only uri>' npm run audit:max-cap-zero-backpay
 *   npm run audit:max-cap-zero-backpay -- --json
 *   (umask 077; npm run audit:max-cap-zero-backpay -- --list > backpay.csv)
 */

import 'dotenv/config';

import { canonicalConversionStatus } from '../src/common/conversion-status';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from '../src/point/referral-bonus';
import {
  conversionConfiguredMaxCap,
  isManualCatalogConversion,
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
} from '../src/withdraw/conversion-offer-identity.util';
import { isFeeExemptConversion } from '../src/withdraw/synthetic-payout-conversion';
import {
  effectiveMaxCap,
  resolveMaxCapEnforceFrom,
} from '../src/withdraw/withdraw-conversion-cap';
import {
  formatMinor,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type BackpayConversionRow = ConversionCapIdentity & {
  conversion_id?: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
  currency?: unknown;
  payout?: unknown;
  conversion_status?: unknown;
  datetime_conversion?: unknown;
  offer_name?: unknown;
  quest_synthetic_reward?: unknown;
  referral_bonus_dispatch_status?: unknown;
  referral_bonus_dispatch_outcome?: unknown;
  referral_bonus_dispatch_percent?: unknown;
};

export type FeeRow = {
  system?: unknown;
  max_cap?: unknown;
  referral_bonus_percent?: unknown;
};

type Bucket = { count: number; payout_minor: number; extra_minor: number };
export type BackpayBucketName =
  'withdrawable_now' | 'pending_later' | 'not_payable';

export type BackpayListRow = {
  conversion_id: string;
  member: string;
  currency: string;
  status: string;
  bucket: BackpayBucketName;
  datetime_conversion: string;
  offer: string;
  configured_cap: number;
  payout_minor: number;
  old_minor: number;
  new_minor: number;
  extra_minor: number;
  referral_owed_minor: number;
};

export type MaxCapZeroBackpaySummary = {
  scanned: number;
  skipped: {
    not_zero_cap: number;
    before_cutoff: number;
    fee_exempt: number;
    unvalued: number;
  };
  manual_rows: number;
  negative_cap_rows: number;
  members: number;
  backpay: Record<string, Record<BackpayBucketName, Bucket>>;
  referral_owed: Record<string, { count: number; owed_minor: number }>;
  warnings: string[];
  list: BackpayListRow[];
  /** Internal: distinct member keys (not printed). */
  memberKeys: Set<string>;
};

export function emptyMaxCapZeroBackpaySummary(): MaxCapZeroBackpaySummary {
  return {
    scanned: 0,
    skipped: { not_zero_cap: 0, before_cutoff: 0, fee_exempt: 0, unvalued: 0 },
    manual_rows: 0,
    negative_cap_rows: 0,
    members: 0,
    backpay: {},
    referral_owed: {},
    warnings: [],
    list: [],
    memberKeys: new Set(),
  };
}

const emptyBucket = (): Bucket => ({
  count: 0,
  payout_minor: 0,
  extra_minor: 0,
});

function bucketOf(status: string): BackpayBucketName {
  // #3107 Confirmed = partner paid only; approved-not-paid stays pending.
  if (status === 'paid') return 'withdrawable_now';
  if (status === 'approved' || status === 'pending') return 'pending_later';
  return 'not_payable';
}

function finiteNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Step 2 of #2844: the safety limit is what "Off" caps at. Missing means the
 * wallet treats it as no limit at all; 0 or below means Off still pays 0.
 */
export function warnOnSafetyLimit(
  summary: MaxCapZeroBackpaySummary,
  fee: FeeRow,
): void {
  if (summary.warnings.some((w) => w.includes('feerates.max_cap'))) return;
  const limit = finiteNumber(fee.max_cap);
  if (limit === null) {
    summary.warnings.push(
      `feerates.max_cap is ${String(fee.max_cap)}: Off would be uncapped. Confirm the production safety limit before release.`,
    );
  } else if (limit <= 0) {
    summary.warnings.push(
      `feerates.max_cap is ${limit}: Off would still cap at that value, so the fix pays nothing extra until it is set above 0.`,
    );
  }
}

/** Round a non-negative-or-negative rational `num / den` half away from zero. */
function roundHalfUpDiv(num: number, den: number): number {
  const sign = num < 0 ? -1 : 1;
  const abs = Math.abs(num);
  const q = Math.floor(abs / den);
  return sign * (abs - q * den >= den - (abs - q * den) ? q + 1 : q);
}

/** Major units with at most 2 dp (partner payouts, caps) -> exact minor units. */
function majorToMinorExact(value: number): number {
  return Math.round(value * 100);
}

/**
 * The wallet's `cappedConversionNet` (net = payout - payout x fee%, then
 * min with the cap) in exact integers: minor units and fee basis points.
 * `capMinor` of Infinity means uncapped.
 */
function exactCappedNetMinor(
  payoutMinor: number,
  feeBasisPoints: number,
  capMinor: number,
): number {
  const net = roundHalfUpDiv(payoutMinor * (10_000 - feeBasisPoints), 10_000);
  return Number.isFinite(capMinor) ? Math.min(net, capMinor) : net;
}

/** `bonusOwedSatang` in exact integers: net<=0 owes 0, percent clamped. */
function exactBonusOwedMinor(netMinor: number, percent: number): number {
  if (netMinor <= 0) return 0;
  const bp = Math.round(Math.min(100, Math.max(0, percent)) * 100);
  return roundHalfUpDiv(netMinor * bp, 10_000);
}

/** Fold one batch of candidate purchases into the summary. Mutates it. */
export function accumulateMaxCapZeroBackpay(
  summary: MaxCapZeroBackpaySummary,
  input: {
    conversions: readonly BackpayConversionRow[];
    offerMaxCaps: OfferMaxCapIndex;
    cutoff: Date;
    fee: FeeRow;
    livePercent: number;
    keepList: boolean;
  },
): MaxCapZeroBackpaySummary {
  const system = finiteNumber(input.fee.system) ?? 0;
  const safetyLimit = finiteNumber(input.fee.max_cap);
  warnOnSafetyLimit(summary, input.fee);
  const feeMaxCap = safetyLimit ?? Number.POSITIVE_INFINITY;

  for (const row of input.conversions) {
    summary.scanned += 1;
    if (isFeeExemptConversion(row)) {
      summary.skipped.fee_exempt += 1;
      continue;
    }
    const configured = conversionConfiguredMaxCap(row, input.offerMaxCaps);
    if (configured === null || configured > 0) {
      summary.skipped.not_zero_cap += 1;
      continue;
    }
    const when = row.datetime_conversion as Date | string | undefined;
    const grandfathered =
      effectiveMaxCap({
        datetimeConversion: when,
        cutoff: input.cutoff,
        offerMaxCap: null,
        feeMaxCap: 0,
      }) === Number.POSITIVE_INFINITY;
    if (grandfathered) {
      summary.skipped.before_cutoff += 1;
      continue;
    }
    const payout = finiteNumber(row.payout);
    if (payout === null) {
      summary.skipped.unvalued += 1;
      continue;
    }
    if (isManualCatalogConversion(row)) summary.manual_rows += 1;
    if (configured < 0) summary.negative_cap_rows += 1;

    const newCap = effectiveMaxCap({
      datetimeConversion: when,
      cutoff: input.cutoff,
      offerMaxCap: configured,
      feeMaxCap,
    });
    const payoutMinor = majorToMinorExact(payout);
    const feeBp = Math.round(system * 100);
    const oldMinor = exactCappedNetMinor(
      payoutMinor,
      feeBp,
      majorToMinorExact(configured),
    );
    const newMinor = exactCappedNetMinor(
      payoutMinor,
      feeBp,
      Number.isFinite(newCap) ? majorToMinorExact(newCap) : Infinity,
    );
    const status = canonicalConversionStatus(row.conversion_status);
    const bucketName = bucketOf(status);
    const currency = String(row.currency || 'THB').toUpperCase();
    const buckets = (summary.backpay[currency] ??= {
      withdrawable_now: emptyBucket(),
      pending_later: emptyBucket(),
      not_payable: emptyBucket(),
    });
    const bucket = buckets[bucketName];
    const extraMinor = bucketName === 'not_payable' ? 0 : newMinor - oldMinor;
    bucket.count += 1;
    bucket.payout_minor += payoutMinor;
    bucket.extra_minor += extraMinor;

    let referralOwedMinor = 0;
    if (
      bucketName !== 'not_payable' &&
      row.referral_bonus_dispatch_status === 'settled' &&
      row.referral_bonus_dispatch_outcome === 'zero_bonus' &&
      newMinor > 0
    ) {
      const percent =
        finiteNumber(row.referral_bonus_dispatch_percent) ?? input.livePercent;
      referralOwedMinor = exactBonusOwedMinor(newMinor, percent);
      const owed = (summary.referral_owed[currency] ??= {
        count: 0,
        owed_minor: 0,
      });
      owed.count += 1;
      owed.owed_minor += referralOwedMinor;
    }

    const member = String(row.user_id ?? row.aff_sub1 ?? '');
    if (bucketName !== 'not_payable' && member) summary.memberKeys.add(member);
    summary.members = summary.memberKeys.size;

    if (input.keepList) {
      summary.list.push({
        conversion_id: String(row.conversion_id ?? ''),
        member,
        currency,
        status,
        bucket: bucketName,
        datetime_conversion:
          when instanceof Date ? when.toISOString() : String(when ?? ''),
        offer: `${String(row.catalog_offer_source ?? row.source ?? 'involve')}:${String(row.catalog_offer_id ?? row.offer_id ?? '')}`,
        configured_cap: configured,
        payout_minor: payoutMinor,
        old_minor: oldMinor,
        new_minor: newMinor,
        extra_minor: extraMinor,
        referral_owed_minor: referralOwedMinor,
      });
    }
  }
  return summary;
}

export type ZeroCapOffer = {
  source: string;
  offer_id: number;
  name: string;
  max_cap: number;
};

export function formatMaxCapZeroBackpayReport(
  summary: MaxCapZeroBackpaySummary,
  context: { fee: FeeRow; zeroCapOffers: ZeroCapOffer[]; cutoff: Date },
): string {
  const lines = [
    'Max cap 0 = Off back-pay (#2844) - read-only, nothing is paid',
    `  cutoff: ${context.cutoff.toISOString()}`,
    `  feerates.max_cap (safety limit): ${String(context.fee.max_cap)}; feerates.system: ${String(context.fee.system)}%`,
    `  offers with max_cap <= 0: ${context.zeroCapOffers.length}`,
    ...context.zeroCapOffers.map(
      (o) => `    ${o.source}:${o.offer_id} ${o.name} (max_cap ${o.max_cap})`,
    ),
    `  purchases scanned: ${summary.scanned}; skipped: ${summary.skipped.not_zero_cap} not a 0-cap purchase, ${summary.skipped.before_cutoff} before cutoff, ${summary.skipped.fee_exempt} quest/referral payouts, ${summary.skipped.unvalued} unvalued`,
    `  manual-link purchases (catalog_max_cap <= 0): ${summary.manual_rows}; negative-cap purchases: ${summary.negative_cap_rows}`,
    `  members receiving back-pay: ${summary.members}`,
  ];
  const currencies = Object.keys(summary.backpay).sort();
  if (currencies.length === 0) lines.push('  BACK-PAY: none');
  for (const currency of currencies) {
    const b = summary.backpay[currency];
    lines.push(
      `  ${currency} withdrawable now: ${b.withdrawable_now.count} purchase(s), extra ${formatMinor(b.withdrawable_now.extra_minor)}`,
      `  ${currency} pending (payable once approved): ${b.pending_later.count} purchase(s), extra ${formatMinor(b.pending_later.extra_minor)}`,
      `  ${currency} not payable (rejected etc., not summed): ${b.not_payable.count} purchase(s)`,
      `  ${currency} TOTAL extra: ${formatMinor(b.withdrawable_now.extra_minor + b.pending_later.extra_minor)}`,
    );
  }
  const owed = Object.entries(summary.referral_owed);
  if (owed.length === 0) lines.push('  referral zero_bonus -> owed: none');
  for (const [currency, o] of owed) {
    lines.push(
      `  referral zero_bonus -> owed ${currency}: ${o.count} bonus(es), ${formatMinor(o.owed_minor)} (not paid automatically; owner decides)`,
    );
  }
  for (const warning of summary.warnings) lines.push(`  WARNING: ${warning}`);
  return lines.join('\n');
}

const CSV_HEADER =
  'conversion_id,member,currency,status,bucket,datetime_conversion,offer,configured_cap,payout,old,new,extra,referral_owed';

const csvCell = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

export function formatBackpayCsv(list: readonly BackpayListRow[]): string {
  return [
    CSV_HEADER,
    ...list.map((r) =>
      [
        r.conversion_id,
        r.member,
        r.currency,
        r.status,
        r.bucket,
        r.datetime_conversion,
        r.offer,
        String(r.configured_cap),
        formatMinor(r.payout_minor),
        formatMinor(r.old_minor),
        formatMinor(r.new_minor),
        formatMinor(r.extra_minor),
        formatMinor(r.referral_owed_minor),
      ]
        .map(csvCell)
        .join(','),
    ),
  ].join('\n');
}

const CONVERSION_PROJECTION = {
  conversion_id: 1,
  user_id: 1,
  aff_sub1: 1,
  currency: 1,
  payout: 1,
  conversion_status: 1,
  datetime_conversion: 1,
  offer_name: 1,
  quest_synthetic_reward: 1,
  offer_id: 1,
  source: 1,
  catalog_offer_id: 1,
  catalog_offer_source: 1,
  attribution_source: 1,
  catalog_max_cap: 1,
  referral_bonus_dispatch_status: 1,
  referral_bonus_dispatch_outcome: 1,
  referral_bonus_dispatch_percent: 1,
} as const;

const BATCH_SIZE = 500;

export async function runMaxCapZeroBackpayAudit(
  db: ReadOnlyAuditDb,
  options: { cutoff: Date; keepList: boolean },
): Promise<{
  summary: MaxCapZeroBackpaySummary;
  zeroCapOffers: ZeroCapOffer[];
  fee: FeeRow;
}> {
  const [fee = {}] = (await db
    .collection('feerates')
    .find(
      {},
      { system: 1, max_cap: 1, referral_bonus_percent: 1 },
      { limit: 1 },
    )
    .toArray()) as FeeRow[];
  const livePercent =
    finiteNumber(fee.referral_bonus_percent) ?? REFERRAL_BONUS_DEFAULT_PERCENT;
  const offers = db.collection('offers');
  const zeroCapRows = await offers
    .find(
      { max_cap: { $type: 'number', $lte: 0 } },
      {
        source: 1,
        offer_id: 1,
        offer_name: 1,
        offer_name_display: 1,
        max_cap: 1,
      },
    )
    .toArray();
  const zeroCapOffers: ZeroCapOffer[] = zeroCapRows.map((o) => ({
    source: String(o.source ?? 'involve'),
    offer_id: Number(o.offer_id),
    name: String(o.offer_name_display || o.offer_name || ''),
    max_cap: Number(o.max_cap),
  }));
  const ids = [
    ...new Set(
      zeroCapOffers.map((o) => o.offer_id).filter((id) => Number.isFinite(id)),
    ),
  ];

  const summary = emptyMaxCapZeroBackpaySummary();
  warnOnSafetyLimit(summary, fee);
  const flush = async (batch: BackpayConversionRow[]) => {
    const offerMaxCaps = await loadOfferMaxCapIndex(
      {
        find: (filter, projection) => ({
          lean: () => offers.find(filter, projection).toArray(),
        }),
      },
      batch,
    );
    accumulateMaxCapZeroBackpay(summary, {
      conversions: batch,
      offerMaxCaps,
      cutoff: options.cutoff,
      fee,
      livePercent,
      keepList: options.keepList,
    });
  };

  // No date filter in the query: `datetime_conversion` is stored as a Date
  // on most rows and a string on some, and `effectiveMaxCap` owns the cutoff
  // rule for both. The offer/snapshot filter keeps the scan small.
  const filter = {
    $or: [
      ...(ids.length
        ? [{ offer_id: { $in: ids } }, { catalog_offer_id: { $in: ids } }]
        : []),
      { catalog_offer_source: 'manual', catalog_max_cap: { $lte: 0 } },
      {
        attribution_source: 'shop_detail_manual',
        catalog_max_cap: { $lte: 0 },
      },
    ],
  };
  let batch: BackpayConversionRow[] = [];
  for await (const row of db
    .collection('conversions')
    .find(filter, CONVERSION_PROJECTION)) {
    batch.push(row);
    if (batch.length >= BATCH_SIZE) {
      await flush(batch);
      batch = [];
    }
  }
  if (batch.length) await flush(batch);
  return { summary, zeroCapOffers, fee };
}

const USAGE = `Usage: npm run audit:max-cap-zero-backpay -- [--json] [--list] [--dry-run]

Read-only (#2844). Counts the cashback that becomes withdrawable when a shop
Max cap of 0 is read as Off (#2837 / #2850): offers with max_cap <= 0,
purchases since the cutoff on them (and manual links with a 0 snapshot), the
extra amount per currency split into withdrawable now / pending, and the
referral zero_bonus rows that turn into owed. Nothing is paid or written.

--list prints one CSV row per purchase, including member ids (PDPA):
redirect it to a protected file (umask 077) and never paste it into tickets.

Requires MONGO_URI (use a read-only user). MAX_CAP_ENFORCE_FROM overrides the
cutoff exactly as the API does. Exit codes: 0 ok, 1 runtime error, 2 usage.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-max-cap-zero-backpay',
    argv: process.argv.slice(2),
    usage: USAGE,
    booleanOptions: ['list'],
    run: async (db, parsed) => {
      const cutoff = resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM);
      const keepList = parsed.flags.has('list');
      const { summary, zeroCapOffers, fee } = await runMaxCapZeroBackpayAudit(
        db,
        { cutoff, keepList },
      );
      if (keepList) {
        console.error(
          'audit-max-cap-zero-backpay: --list output contains member ids (PDPA). Keep it in a protected file.',
        );
        return formatBackpayCsv(summary.list);
      }
      const { memberKeys: _memberKeys, list: _list, ...printable } = summary;
      return parsed.json
        ? JSON.stringify(
            {
              audit: 'max-cap-zero-backpay',
              issue: 2844,
              cutoff: cutoff.toISOString(),
              minor_unit_decimals: 2,
              fee: { system: fee.system, max_cap: fee.max_cap },
              zero_cap_offers: zeroCapOffers,
              ...printable,
            },
            null,
            2,
          )
        : formatMaxCapZeroBackpayReport(summary, {
            fee,
            zeroCapOffers,
            cutoff,
          });
    },
  });
}
