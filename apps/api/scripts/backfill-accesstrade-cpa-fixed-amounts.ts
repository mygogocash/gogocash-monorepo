/**
 * #5541 (founder, 4 Nov 2026, batch 4 item 16): store the CPA_FIXED reward
 * of a THB AccessTrade campaign as a THB amount on rows already stored.
 *
 * Why. AccessTrade sends a fixed reward with no currency (`{ type:
 * 'CPA_FIXED', reward: 50 }`) and the mapper stored it as sent (`{
 * CPA_FIXED: '50' }`). Since #5498 the member-rate limit never reads a value
 * without `%` on an AccessTrade row as a percent, so that value gave no
 * ceiling at all and a member cash plan on the programme was checked by
 * hand. The mapper now stores it as `THB 50.00`
 * (`accesstradeStoredReward` in src/accesstrade/accesstrade.mappers.ts), and
 * once deployed every sync and refresh that maps an AccessTrade campaign
 * (the monthly and daily catalogue runs, an admin-started sync, the
 * per-programme refresh) rewrites the rows it reaches, with no dry run. This
 * script gives the other stored rows the same value with the same rule, so
 * a programme the feed no longer lists is checked too. Its dry run counts
 * only rows still unchanged: after any sync it undercounts, so for a count
 * before anything changes run it right after the promote, before the next
 * sync.
 *
 * What it changes, and nothing else: the CPA_FIXED values of `commissions`
 * on `source: 'accesstrade'` rows whose `currency` is THB, where the value is
 * a plain number above 0. CPC, CPA_SALES and every other reward type, any
 * other currency, a row with no currency, and a value in any other form stay
 * as they are, and are counted. Member rates, cash plans, payouts and the
 * `currency` field are never written.
 *
 * It reads the stored `currency`; the sync reads the feed's. A row an admin
 * set to THB whose feed sends no currency is rewritten here and set back to
 * the bare value by the next sync: back to a check by hand, never a looser
 * limit.
 *
 * Run in the api container over `railway ssh`, on preview first. The dry run
 * is the DEFAULT, writes nothing and prints counts only:
 *
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/backfill-accesstrade-cpa-fixed-amounts.ts
 *
 * Apply is the founder's go, after his dry run:
 *
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/backfill-accesstrade-cpa-fixed-amounts.ts --apply --confirm-target=<hosts>/<database>
 *
 * Each write is one guarded `updateOne` that lands only while the row still
 * has the source, currency and partner rows it was read with, so a row a sync
 * or an admin changed since the read is left alone and counted. A second run
 * finds nothing to change. The apply run prints one APPLIED line per write
 * that landed, with the programme id and its partner rows before and after
 * (partner terms only, never member data).
 *
 * Undo: for the APPLIED lines only, `$set` `commissions` back to the
 * `before` value with the guard `{ _id, source: 'accesstrade', commissions:
 * <after> }`. A campaign still in the feed is rewritten by the next sync
 * from whatever code is then deployed.
 */
import 'dotenv/config';
import { MongoClient, type ObjectId } from 'mongodb';

import {
  accesstradeCommissionsWithFixedAmounts,
  isAccesstradeThbCampaign,
} from '../src/accesstrade/accesstrade.mappers';
import { parsePartnerRate } from '../src/offer/member-rate-rule';
import { describeMongoTarget, redactSecrets } from './read-only-audit-cli';

const NAME = 'backfill-accesstrade-cpa-fixed-amounts';

/** Stored AccessTrade programmes with at least one CPA_FIXED partner row. */
export const CPA_FIXED_BACKFILL_FILTER = {
  source: 'accesstrade',
  'commissions.CPA_FIXED': { $exists: true },
} as const;

export const CPA_FIXED_BACKFILL_PROJECTION = {
  _id: 1,
  offer_id: 1,
  currency: 1,
  commissions: 1,
  'product_type.pay_in': 1,
  'upsize_product_types.pay_in': 1,
} as const;

export type CpaFixedRow = {
  _id: ObjectId | string;
  offer_id?: unknown;
  currency?: unknown;
  commissions?: unknown;
  product_type?: unknown;
  upsize_product_types?: unknown;
};

export type CpaFixedSkipReason =
  'no_currency' | 'not_thb' | 'already_amount' | 'not_a_plain_amount';

export type CpaFixedDecision =
  | {
      kind: 'rewrite';
      row: CpaFixedRow;
      commissions: unknown[];
      values: number;
    }
  | { kind: 'skip'; row: CpaFixedRow; why: CpaFixedSkipReason };

export type CpaFixedBackfillOffers = {
  find(
    filter: Record<string, unknown>,
    options: { projection: Record<string, 1> },
  ): { toArray(): Promise<CpaFixedRow[]> };
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount: number }>;
};

export type CpaFixedBackfillReport = {
  apply: boolean;
  /** AccessTrade rows with a CPA_FIXED partner row. */
  scanned: number;
  /** Rows whose CPA_FIXED value becomes a THB amount. */
  would_rewrite: number;
  /** CPA_FIXED values that become a THB amount. */
  values: number;
  /** Of `would_rewrite`, rows with a member cash plan the limit now checks. */
  with_member_cash_plan: number;
  written: number;
  /** Rewrites a sync or an admin raced: the row changed since the read. */
  changed_since_read: number;
  skipped: Record<CpaFixedSkipReason, number>;
  /** `not_thb` rows by their currency, upper case. */
  other_currencies: Record<string, number>;
};

const CONFIRM_TARGET_FLAG = '--confirm-target=';

export function parseCpaFixedBackfillArgs(argv: readonly string[]): {
  apply: boolean;
  confirmTarget: string | null;
} {
  // `--dry-run` beats `--apply`: a contradictory command must not write.
  const apply = argv.includes('--apply') && !argv.includes('--dry-run');
  const flag = argv.find((arg) => arg.startsWith(CONFIRM_TARGET_FLAG));
  return {
    apply,
    confirmTarget:
      flag === undefined ? null : flag.slice(CONFIRM_TARGET_FLAG.length),
  };
}

/** `hosts/database` of a Mongo URI, never its credentials; null when unreadable. */
function targetLabel(uri: string): string | null {
  const target = describeMongoTarget(uri);
  if (!target) return null;
  return `${target.hosts.join(',')}/${target.database ?? '(default database)'}`;
}

/** The apply guard: an explicit database, named back exactly. */
export function assertCpaFixedApplyTarget(
  uri: string,
  confirmTarget: string | null,
): string {
  const target = describeMongoTarget(uri);
  if (!target) {
    throw new Error('MONGO_URI could not be read safely; refusing to apply.');
  }
  if (!target.database) {
    throw new Error(
      'Apply requires MONGO_URI to name its database explicitly.',
    );
  }
  const label = `${target.hosts.join(',')}/${target.database}`;
  if (confirmTarget !== label) {
    throw new Error(`Apply requires --confirm-target=${label}.`);
  }
  return label;
}

function cpaFixedValues(commissions: unknown): unknown[] {
  if (!Array.isArray(commissions)) return [];
  const values: unknown[] = [];
  for (const entry of commissions) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(row, 'CPA_FIXED')) {
      values.push(row.CPA_FIXED);
    }
  }
  return values;
}

function hasCashPlan(rows: unknown): boolean {
  return (
    Array.isArray(rows) &&
    rows.some(
      (row) =>
        Boolean(row) &&
        typeof row === 'object' &&
        (row as Record<string, unknown>).pay_in === 'cash',
    )
  );
}

function currencyText(currency: unknown): string {
  return typeof currency === 'string' ? currency.trim().toUpperCase() : '';
}

/** What the backfill does with one stored row, by the mapper's own rule. Pure. */
export function planCpaFixedRow(row: CpaFixedRow): CpaFixedDecision {
  const next = accesstradeCommissionsWithFixedAmounts(
    row.commissions,
    row.currency,
  );
  if (next.changed > 0) {
    return {
      kind: 'rewrite',
      row,
      commissions: next.commissions,
      values: next.changed,
    };
  }
  if (!currencyText(row.currency)) {
    return { kind: 'skip', row, why: 'no_currency' };
  }
  if (!isAccesstradeThbCampaign(row.currency)) {
    return { kind: 'skip', row, why: 'not_thb' };
  }
  const values = cpaFixedValues(row.commissions);
  const allAmounts =
    values.length > 0 &&
    values.every((value) => parsePartnerRate(value)?.kind === 'amount');
  return {
    kind: 'skip',
    row,
    why: allAmounts ? 'already_amount' : 'not_a_plain_amount',
  };
}

/** The guarded write for one rewrite: lands only on the row as it was read. */
export function cpaFixedUpdate(
  decision: Extract<CpaFixedDecision, { kind: 'rewrite' }>,
): { filter: Record<string, unknown>; update: Record<string, unknown> } {
  const { row } = decision;
  return {
    filter: {
      _id: row._id,
      source: 'accesstrade',
      currency: row.currency,
      commissions: row.commissions,
    },
    update: { $set: { commissions: decision.commissions } },
  };
}

export async function runCpaFixedBackfill(input: {
  offers: CpaFixedBackfillOffers;
  apply: boolean;
  log: (line: string) => void;
}): Promise<CpaFixedBackfillReport> {
  const { offers, apply, log } = input;
  const report: CpaFixedBackfillReport = {
    apply,
    scanned: 0,
    would_rewrite: 0,
    values: 0,
    with_member_cash_plan: 0,
    written: 0,
    changed_since_read: 0,
    skipped: {
      no_currency: 0,
      not_thb: 0,
      already_amount: 0,
      not_a_plain_amount: 0,
    },
    other_currencies: {},
  };
  const rows = await offers
    .find(
      { ...CPA_FIXED_BACKFILL_FILTER },
      { projection: { ...CPA_FIXED_BACKFILL_PROJECTION } },
    )
    .toArray();

  for (const row of rows) {
    report.scanned += 1;
    const decision = planCpaFixedRow(row);
    if (decision.kind === 'skip') {
      report.skipped[decision.why] += 1;
      if (decision.why === 'not_thb') {
        const currency = currencyText(row.currency);
        report.other_currencies[currency] =
          (report.other_currencies[currency] ?? 0) + 1;
      }
      continue;
    }
    report.would_rewrite += 1;
    report.values += decision.values;
    if (
      hasCashPlan(row.product_type) ||
      hasCashPlan(row.upsize_product_types)
    ) {
      report.with_member_cash_plan += 1;
    }
    if (!apply) continue;
    // One write at a time. The guard makes a write a no-op when the row
    // changed since the read.
    const { filter, update } = cpaFixedUpdate(decision);
    const result = await offers.updateOne(filter, update);
    if (result.modifiedCount !== 1) {
      report.changed_since_read += 1;
      continue;
    }
    report.written += 1;
    log(
      `APPLIED _id=${String(row._id)} offer_id=${String(row.offer_id ?? '-')} before=${JSON.stringify(row.commissions)} after=${JSON.stringify(decision.commissions)}`,
    );
  }

  const skipped = report.skipped;
  log(
    `scanned=${report.scanned} ${apply ? 'rewrite' : 'would_rewrite'}=${report.would_rewrite} values=${report.values} with_member_cash_plan=${report.with_member_cash_plan}` +
      (apply
        ? ` written=${report.written} changed_since_read=${report.changed_since_read}`
        : ''),
  );
  log(
    `skipped no_currency=${skipped.no_currency} not_thb=${skipped.not_thb} already_amount=${skipped.already_amount} not_a_plain_amount=${skipped.not_a_plain_amount}`,
  );
  const currencies = Object.keys(report.other_currencies).sort();
  if (currencies.length > 0) {
    log(
      `not_thb by currency: ${currencies
        .map(
          (currency) =>
            `${currency || '(blank)'}=${report.other_currencies[currency]}`,
        )
        .join(' ')}`,
    );
  }
  return report;
}

export type CpaFixedBackfillConnection = {
  offers: CpaFixedBackfillOffers;
  databaseName: string;
  close(): Promise<void>;
};

/**
 * The command, with the connection passed in so a test can run it without a
 * database. An apply that does not name its target exactly is refused
 * before anything connects.
 */
export async function runCpaFixedBackfillCli(input: {
  argv: readonly string[];
  uri: string | undefined;
  connect: (uri: string) => Promise<CpaFixedBackfillConnection>;
  log: (line: string) => void;
}): Promise<CpaFixedBackfillReport> {
  const { uri, log } = input;
  if (!uri) throw new Error('MONGO_URI is not set. Aborting.');
  const { apply, confirmTarget } = parseCpaFixedBackfillArgs(input.argv);
  log(`target: ${targetLabel(uri) ?? 'unreadable MONGO_URI'}`);
  if (apply) assertCpaFixedApplyTarget(uri, confirmTarget);
  log(`mode: ${apply ? 'apply' : 'dry run (writes nothing)'}`);

  const connection = await input.connect(uri);
  try {
    const database = describeMongoTarget(uri)?.database;
    if (database && connection.databaseName !== database) {
      throw new Error('Connected database does not match MONGO_URI.');
    }
    const report = await runCpaFixedBackfill({
      offers: connection.offers,
      apply,
      log,
    });
    if (!apply) {
      log('dry run complete: nothing was written.');
      if (report.would_rewrite > 0) {
        log('to apply: rerun with --apply --confirm-target=<the target above>');
      }
    }
    return report;
  } finally {
    await connection.close();
  }
}

async function connectMongo(uri: string): Promise<CpaFixedBackfillConnection> {
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();
  return {
    offers: db.collection('offers') as unknown as CpaFixedBackfillOffers,
    databaseName: db.databaseName,
    close: () => client.close(),
  };
}

if (require.main === module) {
  const uri = process.env.MONGO_URI;
  runCpaFixedBackfillCli({
    argv: process.argv.slice(2),
    uri,
    connect: connectMongo,
    log: (line) => console.log(`[${NAME}] ${line}`),
  }).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${NAME}] ${redactSecrets(message, uri ?? '')}`);
    process.exitCode = 1;
  });
}
