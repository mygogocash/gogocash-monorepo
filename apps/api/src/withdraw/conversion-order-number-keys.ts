import mongoose from 'mongoose';
import {
  ORDER_NUMBER_KEY_FIELDS,
  orderNumberKeysOf,
} from 'src/admin/rewards/compensation-order';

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
  order_number_keys: mongoose.trusted({ $exists: false }),
} as const;

export type OrderNumberKeysBackfillRow = { _id: unknown } & Record<
  string,
  unknown
>;

export type OrderNumberKeysBackfillConversionModel = {
  find(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ): { lean(): { cursor(): AsyncIterable<OrderNumberKeysBackfillRow> } };
  updateOne(
    filter: Record<string, unknown>,
    update: { $set: { order_number_keys: string[] } },
    options?: { timestamps?: boolean },
  ): Promise<{ modifiedCount?: number }>;
};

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
  deps: { conversionModel: OrderNumberKeysBackfillConversionModel },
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
  const projection: Record<string, 1> = { _id: 1 };
  for (const field of ORDER_NUMBER_KEY_FIELDS) projection[field] = 1;
  const count = (keys: string[]) => {
    if (keys.length > 0) report.keyed += 1;
    else report.keyed_empty += 1;
  };

  const cursor = deps.conversionModel
    .find(ORDER_NUMBER_KEYS_BACKFILL_FILTER, projection)
    .lean()
    .cursor();
  for await (const row of cursor) {
    report.scanned += 1;
    const keys = orderNumberKeysOf(row);
    if (!options.apply) {
      count(keys);
      continue;
    }
    try {
      // timestamps: false: a key is bookkeeping, so updatedAt keeps the row's
      // last real change (the schema sets timestamps on every update).
      const result = await deps.conversionModel.updateOne(
        {
          _id: row._id,
          order_number_keys: mongoose.trusted({ $exists: false }),
        },
        { $set: { order_number_keys: keys } },
        { timestamps: false },
      );
      if (result.modifiedCount === 1) count(keys);
      else report.skipped_changed += 1;
    } catch {
      // Counted, and the CLI exits non-zero when any write failed.
      report.errors += 1;
    }
  }
  return report;
}
