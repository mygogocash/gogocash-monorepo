/**
 * #3106 — report (and, only when told to, save) brand terms on purchases
 * stored before purchases carried them.
 *
 * Owner decision (2 Oct 2026): an order is paid on the brand terms in force
 * at its purchase time, cut to 2 decimals. New purchases are stamped at
 * ingest. Older ones keep the live Fee Structure and Max cap, uncut, so
 * nothing a member already has moves. There is no dated history of past
 * terms, so stamping them can only freeze TODAY's terms on them, and the cut
 * moves a line by less than one satang. Founder decision D4 (28 Oct 2026):
 * stamp them, after this dry run lists how many orders change and by how
 * much.
 *
 * DRY RUN BY DEFAULT. Without a flag it writes nothing and prints one JSON
 * summary: how many purchases a stamp would cover and skip (and why), how
 * many of them were first stored on or after 21 Oct 2026, and per currency
 * how many amounts the cut would move, by how much in total and the largest
 * change on one order, for every status and for approved purchases (with
 * legacy `paid`: the ones in Available) on their own, plus how many members'
 * Available orders move and the largest total change on one member (counts
 * only, no member id). It also prints the terms it would freeze and the
 * `apply_key` an apply needs.
 *
 * Today's terms depend on two variables the API reads, MAX_CAP_ENFORCE_FROM
 * and UPSIZE_MAX_CAP_ENFORCE_FROM. Set both exactly as they are on the
 * production API (leave one unset only when it is unset there), then check
 * `max_cap_enforce_from` and `upsize_max_cap_enforce_from` in the summary.
 * Otherwise the report, and an apply, would not match what members are paid.
 *
 *   --list      print one CSV row per purchase the stamp would change or
 *               skip, instead of the summary, and write nothing. The rows
 *               carry order ids (PDPA): redirect them to a protected file
 *               (umask 077) and never paste them into a ticket or chat.
 *   --apply --confirm=<apply_key>
 *               save the terms on the purchases the report counted.
 *               Write-once: a purchase that already has terms is never
 *               changed, and the stored payout, every withdrawal and every
 *               paid bonus are never touched. The key comes from a dry run
 *               against the same database with the same Fee Structure,
 *               global safety limit and Max cap start times; when any of
 *               them differs the apply refuses before it reads a purchase.
 *               MONGO_URI must name its database. Take a mongodump of
 *               `conversions` first.
 *   --dry-run   accepted; wins over --apply.
 *
 * Undo an apply: restore the mongodump, or unset `terms_fee_percent`,
 * `terms_max_cap` and `terms_snapshot_at` on the purchases whose
 * `terms_snapshot_at` equals the apply's `run_started_at` (a stamp at
 * ingest carries its own time). Those purchases then keep the live terms.
 *
 * Run (from apps/api, with MONGO_URI set):
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-purchase-terms-snapshot.ts
 *   (umask 077; node -r ./scripts/register-swc-runtime.cjs scripts/backfill-purchase-terms-snapshot.ts --list > purchase-terms-orders.csv)
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-purchase-terms-snapshot.ts --apply --confirm=<apply_key>
 *
 * Exit codes: 0 ok, 1 runtime error, 2 usage error or refused apply.
 */

import 'dotenv/config';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  loadOfferMaxCapIndex,
} from '../src/withdraw/conversion-offer-identity.util';
import {
  addPurchaseTermsBackfillReport,
  emptyPurchaseTermsBackfillReport,
  planPurchaseTermsBackfill,
  summarizePurchaseTermsMemberChanges,
  type BackfillRow,
  type PurchaseTermsBackfillListRow,
  type PurchaseTermsMemberChanges,
} from '../src/withdraw/purchase-terms-backfill';
import { upsizeMaxCapEnforceFromEnv } from '../src/withdraw/upsize-max-cap';
import { resolveMaxCapEnforceFrom } from '../src/withdraw/withdraw-conversion-cap';
import {
  describeMongoTarget,
  formatMinor,
  neutraliseCsvFormula,
  redactSecrets,
} from './read-only-audit-cli';

const TAG = '[backfill-purchase-terms-snapshot]';
/** Rows planned per offers read. */
const BATCH_SIZE = 1000;

const USAGE =
  'Usage: node -r ./scripts/register-swc-runtime.cjs scripts/backfill-purchase-terms-snapshot.ts [--list | --apply --confirm=<apply_key>] [--dry-run]';

const REPORT_NOTE =
  'Amounts are per currency. after_total is the sum of the cut lines (2 decimals). current_total, change, largest_order_change and largest_member_change are to 6 decimals, because a stamp moves an order by less than 1 satang. approved_members counts members whose approved orders (Available) move.';

const CSV_HEADER =
  'kind,order_id,status,currency,stored_at,reason,current,after,change';

const PROJECTION = {
  _id: 1,
  payout: 1,
  currency: 1,
  original_currency: 1,
  conversion_status: 1,
  createdAt: 1,
  user_id: 1,
  aff_sub1: 1,
  offer_name: 1,
  quest_synthetic_reward: 1,
  catalog_currency: 1,
  catalog_policy_version: 1,
  terms_fee_percent: 1,
  ...Object.fromEntries(
    CONVERSION_CAP_IDENTITY_FIELDS.map((field) => [field, 1 as const]),
  ),
};

class PurchaseTermsBackfillUsageError extends Error {
  override name = 'PurchaseTermsBackfillUsageError';
}

export type PurchaseTermsBackfillArgs = {
  apply: boolean;
  list: boolean;
  confirm: string | null;
};

/**
 * `--apply`, `--dry-run` (wins over `--apply`), `--list` and
 * `--confirm=<apply_key>`. Anything else is refused, so a mistyped flag never
 * runs.
 */
export function parsePurchaseTermsBackfillArgs(
  argv: readonly string[],
): PurchaseTermsBackfillArgs {
  let applyFlag = false;
  let dryRun = false;
  let list = false;
  let confirm: string | null = null;
  for (const arg of argv) {
    if (arg === '--apply') applyFlag = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--list') list = true;
    else if (arg.startsWith('--confirm=') && arg.length > '--confirm='.length) {
      confirm = arg.slice('--confirm='.length);
    } else {
      throw new PurchaseTermsBackfillUsageError(`Unknown argument: ${arg}`);
    }
  }
  const apply = applyFlag && !dryRun;
  if (apply && list) {
    throw new PurchaseTermsBackfillUsageError(
      '--list writes nothing; run --apply without --list.',
    );
  }
  if (apply && confirm === null) {
    throw new PurchaseTermsBackfillUsageError(
      '--apply needs --confirm=<apply_key> from a dry run of the same database and terms.',
    );
  }
  return { apply, list, confirm };
}

/** What a stamp freezes, besides the rows: the database and the live terms. */
export type PurchaseTermsBackfillInputs = {
  /** `hosts/database` of MONGO_URI, never its credentials; null if unreadable. */
  target: string | null;
  fee_system_percent: unknown;
  fee_max_cap: unknown;
  max_cap_enforce_from: string;
  /** null when the upsize Max cap is off. */
  upsize_max_cap_enforce_from: string | null;
};

/**
 * 12 hex characters naming the database and the terms a dry run used. An
 * apply recomputes it and refuses unless `--confirm` repeats it, so it only
 * ever writes what a dry run of the same inputs reported.
 */
export function purchaseTermsApplyKey(
  inputs: PurchaseTermsBackfillInputs,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        inputs.target,
        inputs.fee_system_percent ?? null,
        inputs.fee_max_cap ?? null,
        inputs.max_cap_enforce_from,
        inputs.upsize_max_cap_enforce_from,
      ]),
    )
    .digest('hex')
    .slice(0, 12);
}

/** Throws before any write unless this apply repeats its dry run's key. */
export function assertPurchaseTermsApplyAllowed(
  args: PurchaseTermsBackfillArgs,
  target: { hosts: string[]; database: string | null } | null,
  applyKey: string,
): void {
  if (!args.apply) return;
  if (!target || !target.database) {
    throw new PurchaseTermsBackfillUsageError(
      '--apply needs MONGO_URI to name its database; an implicit default database is not safe.',
    );
  }
  if (args.confirm !== applyKey) {
    throw new PurchaseTermsBackfillUsageError(
      '--confirm does not match this database and these terms. Run the dry run again against the same database, read its summary, and pass its apply_key.',
    );
  }
}

/** Millionths (an integer) -> a 6-decimal string, exact. */
function formatMicro(micro: number): string {
  const sign = micro < 0 ? '-' : '';
  const abs = Math.abs(micro);
  return `${sign}${Math.floor(abs / 1_000_000)}.${String(abs % 1_000_000).padStart(6, '0')}`;
}

/** A text cell: a formula trigger gets a leading quote, then CSV quoting. */
function csvText(value: string): string {
  const cell = neutraliseCsvFormula(value);
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** The `--list` rows as CSV lines, with the header line first when asked. */
export function formatPurchaseTermsBackfillCsv(
  rows: readonly PurchaseTermsBackfillListRow[],
  withHeader: boolean,
): string {
  const lines = rows.map((row) =>
    [
      row.kind,
      csvText(String(row._id ?? '')),
      csvText(row.status),
      csvText(row.currency),
      row.stored_at ?? '',
      row.reason ?? '',
      row.current_micro === null ? '' : formatMicro(row.current_micro),
      row.after_minor === null ? '' : formatMinor(row.after_minor),
      row.change_micro === null ? '' : formatMicro(row.change_micro),
    ].join(','),
  );
  return (withHeader ? [CSV_HEADER, ...lines] : lines).join('\n');
}

/** The collections a backfill reads and writes. A Mongo `Collection` fits each. */
export type PurchaseTermsBackfillCollections = {
  conversions: {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, unknown>; batchSize: number },
    ): AsyncIterable<Record<string, unknown>>;
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ modifiedCount: number }>;
    estimatedDocumentCount(): Promise<number>;
  };
  offers: {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): { toArray(): Promise<unknown[]> };
  };
  feerates: {
    findOne(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): Promise<unknown>;
  };
};

/**
 * The whole run, from the Fee Structure read to the final line. `main` only
 * connects, passes the database in and disconnects, so every guard here runs
 * under test. Writes go out only through `collections.conversions.updateOne`.
 */
export async function runPurchaseTermsBackfill(input: {
  collections: PurchaseTermsBackfillCollections;
  args: PurchaseTermsBackfillArgs;
  /** `hosts` and `database` of MONGO_URI; null when it cannot be read safely. */
  target: { hosts: string[]; database: string | null } | null;
  cutoff: Date;
  upsizeFrom: Date | null;
  /** The run's start: purchases stored after it are stamped at ingest. */
  now: Date;
  out: (line: string) => void;
  err: (line: string) => void;
}): Promise<void> {
  const { collections, args, target, cutoff, upsizeFrom, now, out, err } =
    input;
  const targetLabel = target
    ? `${target.hosts.join(',')}/${target.database ?? ''}`
    : null;
  const fee = (await collections.feerates.findOne(
    {},
    { projection: { system: 1, max_cap: 1 } },
  )) as {
    system?: unknown;
    max_cap?: unknown;
  } | null;
  const applyKey = purchaseTermsApplyKey({
    target: targetLabel,
    fee_system_percent: fee?.system ?? null,
    fee_max_cap: fee?.max_cap ?? null,
    max_cap_enforce_from: cutoff.toISOString(),
    upsize_max_cap_enforce_from: upsizeFrom ? upsizeFrom.toISOString() : null,
  });
  assertPurchaseTermsApplyAllowed(args, target, applyKey);

  if (args.list) {
    err(
      `${TAG} --list output carries order ids (PDPA). Keep it in a protected file; never paste it into a ticket or chat.`,
    );
    out(formatPurchaseTermsBackfillCsv([], true));
  }

  const offerReader = {
    find: (filter: Record<string, unknown>, projection: Record<string, 1>) => ({
      lean: () => collections.offers.find(filter, { projection }).toArray(),
    }),
  };

  const report = emptyPurchaseTermsBackfillReport();
  // One member's orders can fall in several batches, so this spans the run.
  const memberChanges: PurchaseTermsMemberChanges = new Map();
  let modified = 0;
  let planned = 0;
  const cursor = collections.conversions.find(
    {
      terms_fee_percent: { $exists: false },
      // Stored before this run; a row with no createdAt is older still.
      $or: [{ createdAt: { $lt: now } }, { createdAt: { $exists: false } }],
    },
    { projection: PROJECTION, batchSize: BATCH_SIZE },
  );
  let batch: BackfillRow[] = [];
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const offerMaxCaps = await loadOfferMaxCapIndex(offerReader, batch);
    const plan = planPurchaseTermsBackfill(
      batch,
      { fee, offerMaxCaps, cutoff, now },
      memberChanges,
    );
    addPurchaseTermsBackfillReport(report, plan.report);
    planned += plan.writes.length;
    if (args.list && plan.list.length > 0) {
      out(formatPurchaseTermsBackfillCsv(plan.list, false));
    }
    if (args.apply) {
      for (const write of plan.writes) {
        const result = await collections.conversions.updateOne(
          { _id: write._id as never, terms_fee_percent: { $exists: false } },
          { $set: write.snapshot },
        );
        modified += result.modifiedCount;
      }
    }
    batch = [];
  };
  for await (const row of cursor) {
    batch.push(row as unknown as BackfillRow);
    if (batch.length >= BATCH_SIZE) await flush();
  }
  await flush();

  if (args.list) {
    err(`${TAG} DRY RUN: nothing written.`);
    return;
  }

  // The denominator, so "0 to stamp" cannot read as a clean result when the
  // query simply reached an empty database.
  const conversionsTotal =
    await collections.conversions.estimatedDocumentCount();

  out(
    JSON.stringify({
      mode: args.apply ? 'apply' : 'dry_run',
      run_started_at: now.toISOString(),
      target: targetLabel,
      conversions_total_estimate: conversionsTotal,
      fee_system_percent: fee?.system ?? null,
      fee_max_cap: fee?.max_cap ?? null,
      max_cap_enforce_from: cutoff.toISOString(),
      upsize_max_cap_enforce_from: upsizeFrom ? upsizeFrom.toISOString() : null,
      apply_key: applyKey,
      note: REPORT_NOTE,
      ...report,
      approved_members: summarizePurchaseTermsMemberChanges(memberChanges),
    }),
  );

  if (args.apply) {
    out(JSON.stringify({ applied: 'purchase_terms', planned, modified }));
  } else {
    out(`${TAG} DRY RUN: nothing written.`);
  }
}

async function main(): Promise<void> {
  const args = parsePurchaseTermsBackfillArgs(process.argv.slice(2));
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error(`${TAG} MONGO_URI is not set. Aborting.`);
    process.exitCode = 1;
    return;
  }
  const target = describeMongoTarget(mongoUri);
  // Purchases stored after this moment are stamped at ingest.
  const runStartedAt = new Date();
  const cutoff = resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM);
  const upsizeFrom = upsizeMaxCapEnforceFromEnv();

  await mongoose.connect(mongoUri);
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error('No database handle after connect.');
    await runPurchaseTermsBackfill({
      collections: {
        conversions: db.collection('conversions'),
        offers: db.collection('offers'),
        feerates: db.collection('feerates'),
      },
      args,
      target,
      cutoff,
      upsizeFrom,
      now: runStartedAt,
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    });
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    if (error instanceof PurchaseTermsBackfillUsageError) {
      console.error(`${TAG} ${error.message}\n${USAGE}`);
      process.exitCode = 2;
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `${TAG} failed:`,
      redactSecrets(message, process.env.MONGO_URI ?? ''),
    );
    process.exitCode = 1;
  });
}
