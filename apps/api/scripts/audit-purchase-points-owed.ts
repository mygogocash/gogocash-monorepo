/**
 * READ-ONLY list of the approved purchases still owed their GGQ points (#3100).
 *
 * The nightly purchase payout (`TasksService.handleCron`) grants a member's
 * purchase points, their inviter's referral bonus and the confirmation notice.
 * Its repair only reports (`PURCHASE_PAYOUT_REPAIR=dry`) and only looks back
 * `PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS` from approval. Purchases approved before
 * that window are never stamped or paid. This script counts the owed purchases on
 * both sides of the window, and for each one says whether the nightly writer would
 * pay it, and how many points, or why it would refuse. It pays nothing, stamps
 * nothing and has no write path.
 *
 * WHAT IT COUNTS
 *   - inside the nightly window: rows, payable rows, distinct members, points due,
 *     USD rows that need a rate, payable rows already stamped ready, refusals by
 *     reason, and `nightly_log_count`, which is the figure the nightly "would
 *     become payable" log line prints;
 *   - outside the nightly window: the same counts, the approvals before the cutoff,
 *     after now, or with no readable date, and payable rows by Bangkok purchase month.
 *
 * THE RETIRED JOB'S LEDGER: a purchase with a matching `points` row (an add of a
 * purchase, same conversion and member) is refused as `legacy_point_exists`, not
 * counted as owed. The ledger is read one page at a time. The nightly log count
 * does not read it, so that count is an upper bound.
 *
 * PDPA: by default only counts leave this process. With `--list` it also prints
 * one CSV row per purchase (conversion id and the last 6 characters of the member
 * id). Redirect it to a protected file and do not paste it into tickets or chat.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:purchase-points-owed -w gogocash-api
 *   npm run audit:purchase-points-owed -w gogocash-api -- --json
 *   (umask 077; npm run audit:purchase-points-owed -w gogocash-api -- --list > owed.csv)
 */

import { Types } from 'mongoose';
import {
  PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
  planPurchasePayoutStamp,
  purchaseAwardWindow,
  purchasePointsUnpaidFilter,
} from '../src/point/purchase-payout-repair';
import {
  classifyOwedPurchase,
  legacyPointLedgerKey,
  legacyPointLookupOf,
  type LegacyPointLookup,
  type OwedPurchaseVerdict,
} from '../src/point/purchase-points-owed';
import {
  conversionApprovedAt,
  readStoredDate,
} from '../src/point/referral-bonus-launch';
import {
  maskAuditId,
  neutraliseCsvFormula,
  parseReadOnlyAuditArgs,
  ReadOnlyAuditUsageError,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Bangkok is UTC+7 all year (no daylight saving). */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Refusals that are expected and harmless: a paid row, a reward row, a quarantined row. */
const EXPECTED_REFUSALS = new Set(['paid', 'not_a_purchase', 'quarantined']);

/** Only the fields the classifier, the date split and the list read. */
const PROJECTION: Record<string, 1> = {
  _id: 1,
  conversion_id: 1,
  provider_conversion_id: 1,
  source: 1,
  provider_account: 1,
  network_account: 1,
  user_id: 1,
  aff_sub1: 1,
  currency: 1,
  sale_amount: 1,
  payout: 1,
  add_point: 1,
  conversion_status: 1,
  offer_name: 1,
  offer_id: 1,
  quest_synthetic_reward: 1,
  lifecycle_occurred_at: 1,
  datetime_conversion: 1,
  legacy_point_reconciliation_status: 1,
  legacy_point_reconciliation_version: 1,
  legacy_point_payout_key: 1,
  legacy_point_amount: 1,
};

export type OwedBucketSummary = {
  rows: number;
  payable: number;
  members: number;
  points_due: number;
  usd_rows_without_rate: number;
  stamped_ready: number;
  refused: Record<string, number>;
};

export type PurchasePointsOwedSummary = {
  now: string;
  window_days: number;
  cutoff: string;
  thb_per_usd: number | null;
  inside: OwedBucketSummary & { nightly_log_count: number };
  outside: OwedBucketSummary & {
    older_than_window: number;
    future_dated: number;
    unreadable_date: number;
    by_purchase_month: Record<string, { rows: number; points_due: number }>;
  };
};

export type OwedListRow = {
  bucket: 'inside' | 'outside';
  verdict: string;
  conversion_id: string;
  source: string;
  member: string;
  shop: string;
  approved_at: string;
  purchase_date: string;
  currency: string;
  sale_amount: string;
  points_due: string;
  stamped_ready: string;
};

/** Mutable tallies for one bucket. The member set is kept out of the summary. */
type BucketTally = {
  rows: number;
  payable: number;
  members: Set<string>;
  points_due: number;
  usd_rows_without_rate: number;
  stamped_ready: number;
  refused: Record<string, number>;
};

type OutsideTally = BucketTally & {
  older_than_window: number;
  future_dated: number;
  unreadable_date: number;
  months: Map<string, { rows: number; points_due: number }>;
};

function emptyTally(): BucketTally {
  return {
    rows: 0,
    payable: 0,
    members: new Set(),
    points_due: 0,
    usd_rows_without_rate: 0,
    stamped_ready: 0,
    refused: {},
  };
}

function tally(
  bucket: BucketTally,
  row: Record<string, unknown>,
  verdict: OwedPurchaseVerdict,
): void {
  bucket.rows += 1;
  if ('reason' in verdict) {
    bucket.refused[verdict.reason] = (bucket.refused[verdict.reason] ?? 0) + 1;
    return;
  }
  bucket.payable += 1;
  bucket.members.add(verdict.memberUserId);
  if (verdict.pointsDue === null) bucket.usd_rows_without_rate += 1;
  else bucket.points_due += verdict.pointsDue;
  if (row.legacy_point_reconciliation_status === 'ready') {
    bucket.stamped_ready += 1;
  }
}

function printableBucket(bucket: BucketTally): OwedBucketSummary {
  return {
    rows: bucket.rows,
    payable: bucket.payable,
    members: bucket.members.size,
    points_due: bucket.points_due,
    usd_rows_without_rate: bucket.usd_rows_without_rate,
    stamped_ready: bucket.stamped_ready,
    refused: Object.fromEntries(
      Object.entries(bucket.refused).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}

/** Whether the nightly repair would log this row as "would become payable". */
function nightlyLogWouldStamp(
  row: Record<string, unknown>,
  now: Date,
): boolean {
  if (row.legacy_point_reconciliation_status === 'ready') return false;
  try {
    return planPurchasePayoutStamp(row, now).ok;
  } catch {
    // The repair stops on a row it cannot key; the audit counts it as not stampable.
    return false;
  }
}

/** Where a row's approval date falls against the nightly window. */
function approvalSide(
  row: Record<string, unknown>,
  cutoff: Date,
  now: Date,
): 'older_than_window' | 'future_dated' | 'unreadable_date' {
  const approved = conversionApprovedAt(row);
  if (approved && approved.getTime() < cutoff.getTime())
    return 'older_than_window';
  if (approved && approved.getTime() >= now.getTime()) return 'future_dated';
  return 'unreadable_date';
}

/** The Bangkok calendar month of the purchase date, `YYYY-MM`, or `unknown`. */
function bangkokPurchaseMonth(row: Record<string, unknown>): string {
  const purchased = readStoredDate(row.datetime_conversion);
  if (!purchased) return 'unknown';
  const shifted = new Date(purchased.getTime() + BANGKOK_OFFSET_MS);
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${month}`;
}

function shopOf(row: Record<string, unknown>): string {
  const name = String(row.offer_name ?? '').trim();
  if (name) return name;
  const offerId = row.offer_id;
  if (offerId !== undefined && offerId !== null && String(offerId) !== '') {
    return `offer:${String(offerId)}`;
  }
  return 'unknown';
}

function listRowOf(
  bucket: 'inside' | 'outside',
  row: Record<string, unknown>,
  verdict: OwedPurchaseVerdict,
): OwedListRow {
  const approved = conversionApprovedAt(row);
  const purchased = readStoredDate(row.datetime_conversion);
  const payable = 'memberUserId' in verdict ? verdict : null;
  const refusal = 'reason' in verdict ? verdict.reason : '';
  return {
    bucket,
    verdict: payable ? 'payable' : refusal,
    conversion_id: String(row.conversion_id ?? ''),
    source: String(row.source ?? ''),
    member: payable ? maskAuditId(payable.memberUserId) : '',
    shop: shopOf(row),
    approved_at: approved ? approved.toISOString() : '',
    purchase_date: purchased ? purchased.toISOString() : '',
    currency: String(row.currency || 'THB').toUpperCase(),
    sale_amount: String(row.sale_amount ?? ''),
    points_due: payable
      ? payable.pointsDue === null
        ? 'needs rate'
        : String(payable.pointsDue)
      : '',
    stamped_ready:
      row.legacy_point_reconciliation_status === 'ready' ? 'true' : 'false',
  };
}

/** Purchases read per ledger lookup: one `$in` query per page, never one per purchase. */
const LEDGER_PAGE_SIZE = 200;

/**
 * The stored forms a conversion id may take. A numeric id is tried as a number
 * and as text, so a ledger row typed either way is still found.
 */
function conversionIdForms(value: unknown): unknown[] {
  const text = String(value);
  const forms: unknown[] = [value, text];
  const asNumber = Number(text);
  if (Number.isSafeInteger(asNumber) && String(asNumber) === text) {
    forms.push(asNumber);
  }
  return forms;
}

/**
 * The retired job's ledger rows for one page of purchases, as keys. One query for
 * the page. `user_id` is the indexed prefix (`point_user_type_v1`), which keeps the
 * query bounded. The rows are checked again here on the fields the old writer set,
 * so a looser match from the database cannot mark a purchase as paid.
 */
async function legacyPointKeysFor(
  db: ReadOnlyAuditDb,
  page: readonly Record<string, unknown>[],
): Promise<Set<string>> {
  const keys = new Set<string>();
  const lookups = page
    .map((row) => legacyPointLookupOf(row))
    .filter((lookup): lookup is LegacyPointLookup => lookup !== null);
  if (lookups.length === 0) return keys;

  const conversionIds = [
    ...new Set(
      lookups.flatMap((lookup) => conversionIdForms(lookup.conversionId)),
    ),
  ];
  const memberIds = [
    ...new Set(lookups.map((lookup) => lookup.memberUserId)),
  ].map((id) => new Types.ObjectId(id));
  const cursor = db.collection('points').find(
    {
      user_id: { $in: memberIds },
      type: 'add',
      action: 'purchase',
      conversion_id: { $in: conversionIds },
    },
    { _id: 0, user_id: 1, conversion_id: 1, type: 1, action: 1 },
  );
  for await (const point of cursor) {
    if (point.type !== 'add' || point.action !== 'purchase') continue;
    const key = legacyPointLedgerKey(point.conversion_id, String(point.user_id));
    if (key !== null) keys.add(key);
  }
  return keys;
}

/**
 * Runs both reads and tallies them. `now` anchors the window exactly as the
 * nightly job's `purchaseAwardWindow` does, so the two cannot disagree.
 */
export async function runPurchasePointsOwedAudit(
  db: ReadOnlyAuditDb,
  options: { now: Date; thbPerUsd?: number; keepList?: boolean },
): Promise<{ summary: PurchasePointsOwedSummary; list: OwedListRow[] }> {
  const { now, thbPerUsd } = options;
  const keepList = options.keepList === true;
  const windowDays = PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS;
  const cutoff = new Date(now.getTime() - windowDays * DAY_MS);

  const insideTally = emptyTally();
  const outside: OutsideTally = {
    ...emptyTally(),
    older_than_window: 0,
    future_dated: 0,
    unreadable_date: 0,
    months: new Map(),
  };
  let nightlyLogCount = 0;
  const list: OwedListRow[] = [];

  /** Classifies one page of purchases against the ledger read for that page. */
  const tallyPage = async (
    page: Record<string, unknown>[],
    bucket: 'inside' | 'outside',
  ) => {
    const legacyPointKeys = await legacyPointKeysFor(db, page);
    for (const row of page) {
      const verdict = classifyOwedPurchase(row, { thbPerUsd, legacyPointKeys });
      if (bucket === 'inside') {
        tally(insideTally, row, verdict);
        if (nightlyLogWouldStamp(row, now)) nightlyLogCount += 1;
      } else {
        tally(outside, row, verdict);
        outside[approvalSide(row, cutoff, now)] += 1;
        if (verdict.payable) {
          const month = bangkokPurchaseMonth(row);
          const entry = outside.months.get(month) ?? { rows: 0, points_due: 0 };
          entry.rows += 1;
          if (verdict.pointsDue !== null) entry.points_due += verdict.pointsDue;
          outside.months.set(month, entry);
        }
      }
      if (keepList) list.push(listRowOf(bucket, row, verdict));
    }
  };

  const scan = async (
    filter: Record<string, unknown>,
    bucket: 'inside' | 'outside',
  ) => {
    const cursor = db.collection('conversions').find(filter, PROJECTION);
    let page: Record<string, unknown>[] = [];
    for await (const row of cursor) {
      page.push(row);
      if (page.length === LEDGER_PAGE_SIZE) {
        await tallyPage(page, bucket);
        page = [];
      }
    }
    if (page.length > 0) await tallyPage(page, bucket);
  };

  const windowClause = () => purchaseAwardWindow({ now, windowDays });
  await scan(
    { $and: [purchasePointsUnpaidFilter(), windowClause()] },
    'inside',
  );
  await scan(
    { $and: [purchasePointsUnpaidFilter(), { $nor: [windowClause()] }] },
    'outside',
  );

  const summary: PurchasePointsOwedSummary = {
    now: now.toISOString(),
    window_days: windowDays,
    cutoff: cutoff.toISOString(),
    thb_per_usd: thbPerUsd ?? null,
    inside: {
      ...printableBucket(insideTally),
      nightly_log_count: nightlyLogCount,
    },
    outside: {
      ...printableBucket(outside),
      older_than_window: outside.older_than_window,
      future_dated: outside.future_dated,
      unreadable_date: outside.unreadable_date,
      by_purchase_month: Object.fromEntries(
        [...outside.months.entries()].sort(([a], [b]) => a.localeCompare(b)),
      ),
    },
  };
  return { summary, list };
}

/** Refuses a value the audit cannot price, before any connection is opened. */
export function validatePointsOwedArgs(
  parsed: ReturnType<typeof parseReadOnlyAuditArgs>,
): void {
  for (const raw of parsed.values['thb-per-usd'] ?? []) {
    const rate = Number(raw);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new ReadOnlyAuditUsageError(
        `--thb-per-usd must be a number above 0, got ${raw}`,
      );
    }
  }
}

export function formatPurchasePointsOwedReport(
  summary: PurchasePointsOwedSummary,
): string {
  const refusedText = (refused: Record<string, number>) =>
    Object.entries(refused)
      .map(([reason, count]) => `${reason}=${count}`)
      .join(' ') || 'none';
  const bucketLines = (bucket: OwedBucketSummary) => [
    `  Owed purchases: ${bucket.rows} (payable ${bucket.payable}, members ${bucket.members})`,
    `  Points due: ${bucket.points_due}. USD rows that need a rate: ${bucket.usd_rows_without_rate}`,
    `  Refused: ${refusedText(bucket.refused)}`,
  ];

  const inside = summary.inside;
  const outside = summary.outside;
  const lines = [
    'audit-purchase-points-owed (#3100): READ-ONLY. Nothing is paid, stamped or written.',
    `Run at ${summary.now}. Nightly window: approved from ${summary.cutoff} up to the run time (${summary.window_days} days).`,
    summary.thb_per_usd === null
      ? 'Rate: none given, so USD rows are counted but not priced. Use --thb-per-usd to price them.'
      : `Rate: ${summary.thb_per_usd} THB per USD.`,
    '',
    'Inside the nightly window (what the job can reach):',
    ...bucketLines(inside),
    `  Would become payable in tonight's log line: ${inside.nightly_log_count}`,
    `  Stamped ready but still unpaid: ${inside.stamped_ready}. The award pays these even in report mode, so a figure above 0 two days running means the award loop is failing.`,
    '',
    'Outside the nightly window (approved before the cutoff, after the run time, or with no readable approval date):',
    ...bucketLines(outside),
    `  Approved before the cutoff: ${outside.older_than_window}`,
    `  Approved after the run time: ${outside.future_dated}`,
    `  No readable approval date: ${outside.unreadable_date}`,
    '  Payable purchases by Bangkok purchase month:',
    ...Object.entries(outside.by_purchase_month).map(
      ([month, entry]) =>
        `    ${month}: rows ${entry.rows}, points ${entry.points_due}`,
    ),
    '',
    'The counts are conservative: a no_member row without a user_id: prefix is never selected by the award scan.',
  ];

  const innerRefusals = Object.entries(inside.refused)
    .filter(([reason]) => !EXPECTED_REFUSALS.has(reason))
    .reduce((sum, [, count]) => sum + count, 0);
  if (innerRefusals > 0) {
    lines.push(
      '',
      `Do not set PURCHASE_PAYOUT_REPAIR=apply yet: ${innerRefusals} purchase(s) inside the nightly window cannot be paid as stored, and on today's code one of them can stop the rest of that night's payouts. See docs/runbooks/3100-purchase-points-owed.md.`,
    );
  }
  return lines.join('\n');
}

export function formatPurchasePointsOwedJson(
  summary: PurchasePointsOwedSummary,
): string {
  return JSON.stringify(
    { audit: 'purchase-points-owed', issue: 3100, read_only: true, ...summary },
    null,
    2,
  );
}

const CSV_HEADER = [
  'bucket',
  'verdict',
  'conversion_id',
  'source',
  'member',
  'shop',
  'approved_at',
  'purchase_date',
  'currency',
  'sale_amount',
  'points_due',
  'stamped_ready',
];

/** Quotes a cell that holds a comma, a quote or a line break. */
function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function formatPurchasePointsOwedCsv(
  list: readonly OwedListRow[],
): string {
  const rows = list.map((row) =>
    [
      row.bucket,
      row.verdict,
      row.conversion_id,
      row.source,
      row.member,
      row.shop,
      row.approved_at,
      row.purchase_date,
      row.currency,
      row.sale_amount,
      row.points_due,
      row.stamped_ready,
    ]
      .map((cell) => csvCell(neutraliseCsvFormula(cell)))
      .join(','),
  );
  return [CSV_HEADER.join(','), ...rows].join('\n');
}

const USAGE = `Usage: npm run audit:purchase-points-owed -w gogocash-api -- [--json] [--list] [--thb-per-usd=<n>] [--dry-run]

Read-only (#3100). Lists the approved purchases still owed their GGQ points, on
both sides of the nightly job's 90-day window, and says whether the nightly writer
would pay each one as stored, and why it would refuse. Nothing is paid, stamped or
written.

--thb-per-usd=<n> prices USD purchases the way the nightly job will (THB per USD).
Without it USD rows are counted, not priced.

--list prints one CSV row per purchase (conversion id, last 6 of the member id):
redirect it to a protected file (umask 077), never paste it.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error, 2 usage.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-purchase-points-owed',
    argv: process.argv.slice(2),
    usage: USAGE,
    valueOptions: ['thb-per-usd'],
    booleanOptions: ['list'],
    validate: validatePointsOwedArgs,
    run: async (db, parsed) => {
      const rates = parsed.values['thb-per-usd'] ?? [];
      const thbPerUsd = rates.length
        ? Number(rates[rates.length - 1])
        : undefined;
      const keepList = parsed.flags.has('list');
      const { summary, list } = await runPurchasePointsOwedAudit(db, {
        now: new Date(),
        thbPerUsd,
        keepList,
      });
      if (keepList) {
        console.error(
          'audit-purchase-points-owed: --list prints conversion ids and masked member ids (PDPA). Keep it in a protected file (umask 077).',
        );
        return formatPurchasePointsOwedCsv(list);
      }
      return parsed.json
        ? formatPurchasePointsOwedJson(summary)
        : formatPurchasePointsOwedReport(summary);
    },
  });
}
