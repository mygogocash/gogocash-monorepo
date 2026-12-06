import { orderNumberKeysOf } from 'src/admin/rewards/compensation-order';

import type { ConversionOrderNumberKeysPort } from './conversion-order-number-keys.port';

/**
 * #3132: the order-number keys of a partner row once a write lands. Mongo
 * `$set` changes only the fields a write carries, so the keys come from the
 * stored row's order fields overlaid by the write's defined values. The key
 * builder is the one the compensation hold and claim-attach share, so the
 * search finds exactly the rows the hold would match.
 */
export function orderNumberKeysAfterWrite(
  stored: Record<string, unknown> | null | undefined,
  write: Record<string, unknown>,
): string[] {
  const merged: Record<string, unknown> = { ...(stored ?? {}) };
  for (const [field, value] of Object.entries(write)) {
    if (value !== undefined) merged[field] = value;
  }
  return orderNumberKeysOf(merged);
}

/**
 * #3132: `backfill:conversion-order-number-keys` gives rows stored before the
 * ingest keyed them their `order_number_keys`. A later ingest write keys a row
 * as it lands; a row no write touches again keeps no key until this backfill
 * runs.
 *
 * Writes nothing unless `apply` is set. Each write is one `$set` of
 * `order_number_keys`, guarded on the field still being absent, so a row the
 * ingest keyed after the read is skipped. It runs with `timestamps: false`, so
 * `updatedAt` keeps the row's last real change. It never reads or writes a
 * status, an amount or a payout. Idempotent: a finished run selects nothing.
 * It reads and writes only through `ConversionOrderNumberKeysPort` (#6405
 * Part 34c); the CLI builds the MongoDB adapter over its Conversion model.
 */
export type OrderNumberKeysBackfillOptions = { apply: boolean };

export function parseOrderNumberKeysBackfillOptions(
  argv: readonly string[],
): OrderNumberKeysBackfillOptions {
  // `--dry-run` beats `--apply`: a contradictory command must not write.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

/** The rows no write has keyed yet. */
export const ORDER_NUMBER_KEYS_BACKFILL_FILTER = {
  order_number_keys: { $exists: false },
} as const;

export type OrderNumberKeysBackfillRow = { _id: unknown } & Record<
  string,
  unknown
>;

export type OrderNumberKeysBackfillReport = {
  mode: 'apply' | 'dry_run';
  scanned: number;
  /** Rows keyed (apply) or that would be keyed (dry run) with at least one key. */
  keyed: number;
  /** Rows that name no order number: given an empty list. */
  keyed_empty: number;
  /** Apply only: rows the ingest keyed between the read and the write. */
  skipped_changed: number;
  errors: number;
};

export async function runOrderNumberKeysBackfill(
  deps: { port: ConversionOrderNumberKeysPort },
  options: OrderNumberKeysBackfillOptions,
): Promise<OrderNumberKeysBackfillReport> {
  const report: OrderNumberKeysBackfillReport = {
    mode: options.apply ? 'apply' : 'dry_run',
    scanned: 0,
    keyed: 0,
    keyed_empty: 0,
    skipped_changed: 0,
    errors: 0,
  };
  const count = (keys: string[]) => {
    if (keys.length > 0) report.keyed += 1;
    else report.keyed_empty += 1;
  };

  // A failure of the read itself is not a row's: it ends the run.
  const rows = deps.port.unkeyedRows();
  for await (const row of rows) {
    report.scanned += 1;
    const keys = orderNumberKeysOf(row);
    if (!options.apply) {
      count(keys);
      continue;
    }
    try {
      // Guarded on the field still being absent, with timestamps off: false
      // when the ingest keyed the row after the read.
      if (await deps.port.keyOnce(row._id, keys)) count(keys);
      else report.skipped_changed += 1;
    } catch {
      // Counted, and the CLI exits non-zero when any write failed.
      report.errors += 1;
    }
  }
  return report;
}
