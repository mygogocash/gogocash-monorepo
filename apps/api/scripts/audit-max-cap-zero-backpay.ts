/**
 * READ-ONLY count of the back-pay the "Max cap 0 = Off" fix (#2837) releases (#2844).
 *
 * THE FIX IS ON MAIN (#2837 / D1). A shop Max cap of 0 or below is Off: the
 * global safety limit applies. Before the fix, a shop Max cap of 0 capped every
 * purchase since the Max cap cutoff (26 Jul 2026 23:02:40 Bangkok) at 0, so
 * customers were shown the full rate and paid nothing. The founder approved the
 * back-pay this releases (#2844, 26 Oct 2026). This script measures that
 * release against the old rule. It does not pay anything, it changes nothing,
 * and it has no write path.
 *
 * WHAT IT COUNTS, per currency, in integer minor units (2 dp):
 *   - offers with a numeric `max_cap` of 0 or below (listed);
 *   - partner purchases on those offers, plus manual-link purchases whose
 *     click-time `catalog_max_cap` snapshot is 0 or below, on or after the
 *     cutoff (`effectiveMaxCap` decides, SEC-9 included), excluding
 *     quest and referral payouts (fee-exempt, never capped);
 *   - per purchase: old = what the wallet paid before the fix (the configured
 *     cap, so 0 for a 0 cap and a negative number for a negative cap); new =
 *     what the wallet pays now (the cap read as Off, so the global safety limit
 *     `feerates.max_cap`); extra = new - old. The cap is chosen the way the
 *     wallet chooses it (`buildConversionMaxCapExpression`: a manual row's
 *     snapshot, otherwise the joined offer's `max_cap`). Amounts use the
 *     wallet's formula (fee first, then the cap) in exact integer arithmetic:
 *     payout and caps in minor units, the fee in basis points, one half-up
 *     rounding per amount, integer sums. The wallet computes in floats, so a
 *     single row can differ from what it displays by at most 0.01;
 *   - split by status: approved/paid = withdrawable at once, pending = later,
 *     anything else (rejected, reversed ...) = counted, never summed;
 *   - referral: purchases whose inviter bonus was settled `zero_bonus` and
 *     whose friend net would be above 0 under the fix, valued like
 *     `bonusOwedSatang` (net x percent, one rounding) at the pinned rate, else
 *     the live rate, plus how many of them the daily referral debt note already
 *     shows as owed today. Not paid automatically; the owner decides.
 *
 * PDPA: by default only counts, sums and offer ids leave this process. With
 * `--list` it also prints one CSV row per purchase (partner conversion id and
 * the last 6 characters of the member id) for the owner's spot check. Redirect
 * it to a protected file and do not paste it into tickets or chat.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:max-cap-zero-backpay
 *   npm run audit:max-cap-zero-backpay -- --json
 *   (umask 077; npm run audit:max-cap-zero-backpay -- --list > backpay.csv)
 */

import 'dotenv/config';

import { canonicalConversionStatus } from '../src/common/conversion-status';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from '../src/point/referral-bonus';
import {
  bonusDebtRowFrom,
  classifyBonusDebt,
} from '../src/point/referral-bonus-watch';
import { isFeeExemptConversion } from '../src/withdraw/synthetic-payout-conversion';
import {
  effectiveMaxCap,
  resolveMaxCapEnforceFrom,
} from '../src/withdraw/withdraw-conversion-cap';
import {
  formatMinor,
  maskAuditId,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

/** Said in every output, so nobody reads the totals as paid by this script. */
export const FIX_ON_MAIN_NOTICE =
  'The Max cap 0 = Off fix (#2837) is on main. These are the amounts it releases compared with the old rule, under which a cap of 0 paid nothing. This script pays nothing.';

export type BackpayConversionRow = {
  conversion_id?: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
  currency?: unknown;
  payout?: unknown;
  conversion_status?: unknown;
  datetime_conversion?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  offer_name?: unknown;
  quest_synthetic_reward?: unknown;
  offer_id?: unknown;
  source?: unknown;
  catalog_offer_id?: unknown;
  catalog_offer_source?: unknown;
  attribution_source?: unknown;
  catalog_max_cap?: unknown;
  referral_bonus_dispatch_status?: unknown;
  referral_bonus_dispatch_outcome?: unknown;
  referral_bonus_dispatch_percent?: unknown;
  referral_bonus_dispatch_next_attempt_at?: unknown;
};

export type FeeRow = {
  system?: unknown;
  max_cap?: unknown;
  referral_bonus_percent?: unknown;
};

/** Live `max_cap` per joined offer, keyed by `source\0offer_id`. */
export type OfferMaxCapIndex = ReadonlyMap<string, { max_cap?: unknown }>;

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
  referral_owed: Record<
    string,
    { count: number; owed_minor: number; already_in_debt_note: number }
  >;
  warnings: string[];
  list: BackpayListRow[];
  /** Internal: distinct member keys (never printed). */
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
  if (status === 'approved') return 'withdrawable_now';
  if (status === 'pending') return 'pending_later';
  return 'not_payable';
}

function finiteNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

type StoredTime = Date | string | number | null | undefined;
function asStoredTime(value: unknown): StoredTime {
  if (
    value instanceof Date ||
    typeof value === 'string' ||
    typeof value === 'number'
  ) {
    return value;
  }
  return value === null ? null : undefined;
}

/**
 * #2844 step 2: the safety limit is what "Off" would cap at. Missing means the
 * wallet treats it as no limit at all; 0 or below means Off would still pay 0.
 */
export function warnOnSafetyLimit(
  summary: MaxCapZeroBackpaySummary,
  fee: FeeRow,
): void {
  if (summary.warnings.some((w) => w.includes('feerates.max_cap'))) return;
  const limit = finiteNumber(fee.max_cap);
  if (limit === null) {
    summary.warnings.push(
      `feerates.max_cap is ${String(fee.max_cap)}: no readable safety limit, so Off pays nothing (fail closed) until it is set above 0.`,
    );
  } else if (limit <= 0) {
    summary.warnings.push(
      `feerates.max_cap is ${limit}: Off would still cap at that value, so the fix would pay nothing extra until it is set above 0.`,
    );
  }
}

/** Round the rational `num / den` (den > 0) half away from zero. */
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
 * The wallet's `cappedConversionNet` (net = payout - payout x fee%, then min
 * with the cap) in exact integers: minor units and fee basis points. A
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

/** `bonusOwedSatang` in exact integers: net <= 0 owes 0, percent clamped. */
function exactBonusOwedMinor(netMinor: number, percent: number): number {
  if (netMinor <= 0) return 0;
  const bp = Math.round(Math.min(100, Math.max(0, percent)) * 100);
  return roundHalfUpDiv(netMinor * bp, 10_000);
}

/** The manual-row test `buildConversionMaxCapExpression` opens with. */
export function isManualCatalogConversion(row: BackpayConversionRow): boolean {
  return (
    row.catalog_offer_source === 'manual' ||
    row.attribution_source === 'shop_detail_manual'
  );
}

/**
 * The offer a conversion joins, keyed the way the wallet's `$lookup` matches
 * it (`buildConversionOfferLookupVariables`): the offer's
 * `$ifNull: ['$source', 'involve']` and its `offer_id`. `$eq` inside `$expr`
 * is type-strict, so only a numeric offer id can join.
 */
function offerJoinKey(source: unknown, offerId: unknown): string | null {
  if (typeof offerId !== 'number' || !Number.isFinite(offerId)) return null;
  return `${String(source)}\u0000${offerId}`;
}

function conversionJoinKey(row: BackpayConversionRow): string | null {
  return offerJoinKey(
    row.catalog_offer_source ?? row.source ?? 'involve',
    row.catalog_offer_id ?? row.offer_id,
  );
}

/**
 * The cap the wallet configures for this purchase, as stored: a manual row's
 * click-time snapshot, otherwise the joined offer's numeric `max_cap`. Null
 * when there is no numeric cap (the wallet then uses the safety limit, so the
 * purchase is not a 0-cap one).
 */
export function conversionConfiguredMaxCap(
  row: BackpayConversionRow,
  offerMaxCaps: OfferMaxCapIndex,
): number | null {
  if (isManualCatalogConversion(row)) {
    return typeof row.catalog_max_cap === 'number' ? row.catalog_max_cap : null;
  }
  const join = conversionJoinKey(row);
  const raw = join === null ? undefined : offerMaxCaps.get(join)?.max_cap;
  return typeof raw === 'number' ? raw : null;
}

/** Live `max_cap` of every partner offer a batch joins, in one read. */
export async function loadOfferMaxCapIndex(
  offers: ReturnType<ReadOnlyAuditDb['collection']>,
  rows: readonly BackpayConversionRow[],
): Promise<OfferMaxCapIndex> {
  const ids = new Set<number>();
  for (const row of rows) {
    if (isManualCatalogConversion(row)) continue;
    const offerId = row.catalog_offer_id ?? row.offer_id;
    if (typeof offerId === 'number' && Number.isFinite(offerId)) {
      ids.add(offerId);
    }
  }
  const index = new Map<string, { max_cap?: unknown }>();
  if (ids.size === 0) return index;
  const found = await offers
    .find(
      { offer_id: { $in: [...ids] } },
      { offer_id: 1, source: 1, max_cap: 1 },
    )
    .toArray();
  for (const offer of found) {
    const k = offerJoinKey(offer.source ?? 'involve', offer.offer_id);
    // First match wins, like the wallet's `{ $limit: 1 }`.
    if (k !== null && !index.has(k)) index.set(k, { max_cap: offer.max_cap });
  }
  return index;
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
    now?: Date;
  },
): MaxCapZeroBackpaySummary {
  const system = finiteNumber(input.fee.system) ?? 0;
  const safetyLimit = finiteNumber(input.fee.max_cap);
  warnOnSafetyLimit(summary, input.fee);
  const feeMaxCap = safetyLimit ?? Number.POSITIVE_INFINITY;
  const now = input.now ?? new Date();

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
    const when = asStoredTime(row.datetime_conversion);
    const firstStoredAt = asStoredTime(row.createdAt);
    const capFor = (offerMaxCap: number | null) =>
      effectiveMaxCap({
        datetimeConversion: when,
        firstStoredAt,
        cutoff: input.cutoff,
        offerMaxCap,
        feeMaxCap,
      });
    // Before the cutoff no cap applies under either rule (SEC-9 decides). This is
    // the grandfather rule on its own, so a 0-cap purchase after the cutoff is
    // never taken for a pre-cutoff one when the safety limit is not readable.
    const grandfathered =
      effectiveMaxCap({
        datetimeConversion: when,
        firstStoredAt,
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

    // The old rule (before #2837): the configured cap, so a cap of 0 paid
    // nothing. The fix: a configured cap at or below 0 is Off and pays offCapOf
    // (the safety limit, or 0 when it is not readable). Every row counted here
    // has such a cap, so capFor(configured) is the amount the fix pays.
    const oldCap = configured;
    const newCap = capFor(configured);
    const toMinorCap = (cap: number) =>
      Number.isFinite(cap) ? majorToMinorExact(cap) : Infinity;
    const payoutMinor = majorToMinorExact(payout);
    const feeBp = Math.round(system * 100);
    const oldMinor = exactCappedNetMinor(
      payoutMinor,
      feeBp,
      toMinorCap(oldCap),
    );
    const newMinor = exactCappedNetMinor(
      payoutMinor,
      feeBp,
      toMinorCap(newCap),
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
        already_in_debt_note: 0,
      });
      owed.count += 1;
      owed.owed_minor += referralOwedMinor;
      // Whether the daily debt note already shows it as owed today. Since
      // #2847 the note values a purchase with the wallet's own cap (a manual
      // row's snapshot, a partner row's live offer cap). Since #2837 an Off cap
      // is the global limit, so a 0-cap purchase is owed there too. The count
      // comes from the note's own rule, not a guess.
      const debt = classifyBonusDebt(
        bonusDebtRowFrom(
          input.fee,
          {
            payout,
            offer_id: row.offer_id,
            source: row.source,
            catalog_offer_id: row.catalog_offer_id,
            catalog_offer_source: row.catalog_offer_source,
            attribution_source: row.attribution_source,
            catalog_max_cap: row.catalog_max_cap,
            datetime_conversion: when as Date | string | null | undefined,
            createdAt: firstStoredAt as Date | string | null | undefined,
            referral_bonus_dispatch_status: 'settled',
            referral_bonus_dispatch_outcome: 'zero_bonus',
          },
          // Same join key and value shape as the debt note's own index
          // (`conversion-offer-identity.util` `OfferMaxCapIndex`).
          input.offerMaxCaps,
        ),
        now,
      );
      if (debt.verdict === 'owed') owed.already_in_debt_note += 1;
    }

    const member = String(row.user_id ?? row.aff_sub1 ?? '');
    if (bucketName !== 'not_payable' && member) summary.memberKeys.add(member);
    summary.members = summary.memberKeys.size;

    if (input.keepList) {
      summary.list.push({
        conversion_id: String(row.conversion_id ?? ''),
        member: maskAuditId(member),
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
    'Max cap 0 = Off back-pay (#2844) - read-only count, nothing is paid',
    `  ${FIX_ON_MAIN_NOTICE}`,
    `  cutoff: ${context.cutoff.toISOString()}`,
    `  feerates.max_cap (safety limit Off would use): ${String(context.fee.max_cap)}; feerates.system: ${String(context.fee.system)}%`,
    `  offers with max_cap <= 0: ${context.zeroCapOffers.length}`,
    ...context.zeroCapOffers.map(
      (o) => `    ${o.source}:${o.offer_id} ${o.name} (max_cap ${o.max_cap})`,
    ),
    `  purchases scanned: ${summary.scanned}; skipped: ${summary.skipped.not_zero_cap} not a 0-cap purchase,` +
      ` ${summary.skipped.before_cutoff} before cutoff, ${summary.skipped.fee_exempt} quest/referral payouts,` +
      ` ${summary.skipped.unvalued} unvalued`,
    `  manual-link purchases (catalog_max_cap <= 0): ${summary.manual_rows}; negative-cap purchases: ${summary.negative_cap_rows}`,
    `  members who would receive back-pay: ${summary.members}`,
  ];
  const currencies = Object.keys(summary.backpay).sort();
  if (currencies.length === 0) lines.push('  BACK-PAY: none');
  for (const currency of currencies) {
    const b = summary.backpay[currency];
    lines.push(
      `  ${currency} withdrawable at once: ${b.withdrawable_now.count} purchase(s), extra ${formatMinor(b.withdrawable_now.extra_minor)}`,
      `  ${currency} pending (payable once approved): ${b.pending_later.count} purchase(s), extra ${formatMinor(b.pending_later.extra_minor)}`,
      `  ${currency} not payable (rejected etc., not summed): ${b.not_payable.count} purchase(s)`,
      `  ${currency} TOTAL extra: ${formatMinor(b.withdrawable_now.extra_minor + b.pending_later.extra_minor)}`,
    );
  }
  const owed = Object.entries(summary.referral_owed).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  if (owed.length === 0) lines.push('  referral zero_bonus -> owed: none');
  for (const [currency, o] of owed) {
    lines.push(
      `  referral zero_bonus -> owed ${currency}: ${o.count} bonus(es), ${formatMinor(o.owed_minor)};` +
        ` ${o.already_in_debt_note} already shown as owed in the daily debt note (not paid automatically; owner decides)`,
    );
  }
  for (const warning of summary.warnings) lines.push(`  WARNING: ${warning}`);
  return lines.join('\n');
}

const CSV_HEADER =
  'conversion_id,member_last6,currency,status,bucket,datetime_conversion,offer,configured_cap,payout,old,new,extra,referral_owed';

const csvCell = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

export function formatBackpayCsv(list: readonly BackpayListRow[]): string {
  return [
    `# ${FIX_ON_MAIN_NOTICE}`,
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
  createdAt: 1,
  updatedAt: 1,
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
  referral_bonus_dispatch_next_attempt_at: 1,
} as const;

const BATCH_SIZE = 500;

export async function runMaxCapZeroBackpayAudit(
  db: ReadOnlyAuditDb,
  options: { cutoff: Date; keepList: boolean; now?: Date },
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
    accumulateMaxCapZeroBackpay(summary, {
      conversions: batch,
      offerMaxCaps: await loadOfferMaxCapIndex(offers, batch),
      cutoff: options.cutoff,
      fee,
      livePercent,
      keepList: options.keepList,
      now: options.now,
    });
  };

  // No date filter in the query: `datetime_conversion` is a Date on most rows
  // and a string on some, and `effectiveMaxCap` owns the cutoff rule for both.
  // The offer/snapshot filter keeps the scan small.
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

Read-only (#2844). ${FIX_ON_MAIN_NOTICE}

Counts the cashback the Max cap 0 = Off fix (#2837) releases against the old
rule: offers with max_cap <= 0, purchases since the cutoff on them (and manual
links with a 0 snapshot), the extra amount per currency split into withdrawable
at once / pending, and the referral zero_bonus rows that would turn owed. Nothing
is paid or written.

--list prints one CSV row per purchase (partner conversion id, last 6 of the
member id): redirect it to a protected file (umask 077), never paste it.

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
          'audit-max-cap-zero-backpay: --list output carries conversion ids and masked member ids (PDPA). Keep it in a protected file.',
        );
        return formatBackpayCsv(summary.list);
      }
      const { memberKeys: _memberKeys, list: _list, ...printable } = summary;
      return parsed.json
        ? JSON.stringify(
            {
              audit: 'max-cap-zero-backpay',
              issue: 2844,
              fix_on_main: true,
              notice: FIX_ON_MAIN_NOTICE,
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
