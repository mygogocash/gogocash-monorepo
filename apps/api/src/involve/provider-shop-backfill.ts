/**
 * #2835 — give stored Involve Shopee TH orders Shopee's shop from their
 * stored `adv_sub5` (see `involve-shopee-shop.ts`).
 *
 * Ingest copies the shop onto every order it writes from this release on, and
 * the daily pull's re-reads stamp the Pending orders it touches. This fills
 * the rest: every stored Shopee TH row since January 2026 already carries the
 * shop in `adv_sub5`, so nothing is re-read from Involve.
 *
 * Writes nothing unless `apply` is set. Each write sets the three shop fields
 * only, guarded on the shop id being absent or null, so it never changes or
 * clears a shop already stored and never reads or writes a status, an amount
 * or a payout. Writes run with Mongoose timestamps off, so `updatedAt` never
 * moves: the #3110 re-read windows read it, and a settled order stays as it
 * was. Writes go in unordered batches of 500. Idempotent: a finished run
 * selects nothing new on the next pass. The report holds counts only.
 */
import {
  INVOLVE_SHOPEE_TH_FILTER,
  providerShopFieldsOf,
  type ProviderShopFields,
} from './involve-shopee-shop';

const BATCH_SIZE = 500;

export type ProviderShopBackfillOptions = { apply: boolean };

export function parseProviderShopBackfillOptions(
  argv: readonly string[],
): ProviderShopBackfillOptions {
  // `--dry-run` beats `--apply`: a contradictory command must not write.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

const CONFIRM_TARGET_FLAG = '--confirm-target=';

type ProviderShopMongoTarget = { hosts: string; database: string | null };

/** The hosts and database a MongoDB URI names, with its credentials removed. */
function mongoTargetOf(uri: string): ProviderShopMongoTarget {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

/**
 * The `hosts/database` label a run reads. An apply throws unless the URI names
 * its database and `--confirm-target` repeats the label exactly. A dry run
 * needs no confirmation; it labels a URI that names no database `test`, the
 * database the driver would read.
 */
export function assertProviderShopApplyTarget(
  uri: string,
  argv: readonly string[],
): string {
  const target = mongoTargetOf(uri);
  const label = `${target.hosts}/${target.database ?? 'test'}`;
  if (!parseProviderShopBackfillOptions(argv).apply) return label;
  if (!target.database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
    );
  }
  const flag = argv.find((arg) => arg.startsWith(CONFIRM_TARGET_FLAG));
  if (flag === undefined || flag.slice(CONFIRM_TARGET_FLAG.length) !== label) {
    throw new Error(`Apply requires --confirm-target=${label}.`);
  }
  return label;
}

type ProviderShopBackfillRow = {
  _id: unknown;
  source?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  adv_sub5?: unknown;
};

export type ProviderShopWrite = {
  updateOne: {
    filter: Record<string, unknown>;
    update: { $set: ProviderShopFields };
  };
};

export type ProviderShopBackfillStore = {
  streamCandidates(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ): AsyncIterable<ProviderShopBackfillRow>;
  applyBatch(
    operations: ProviderShopWrite[],
  ): Promise<{ modifiedCount?: number }>;
};

export type ProviderShopBackfillConversionModel = {
  find(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ): { lean(): { cursor(): AsyncIterable<ProviderShopBackfillRow> } };
  bulkWrite(
    operations: ProviderShopWrite[],
    options: { ordered: false; timestamps: false },
  ): Promise<{ modifiedCount?: number }>;
};

export type ProviderShopBackfillReport = {
  mode: 'apply' | 'dry_run';
  scanned: number;
  /** Rows filled (apply) or that would be filled (dry run). */
  filled: number;
  /** Of the readable rows, how many Shopee reported same-shop / different-shop. */
  same_shop: number;
  different_shop: number;
  /** Rows left alone: not Shopee TH, or `adv_sub5` not in the three-part shape. */
  unreadable: number;
  /** Apply only: rows that gained a shop between the read and the write. */
  skipped_changed: number;
  /** Apply only: rows in a batch that failed to write. A re-run retries them. */
  errors: number;
};

export async function runProviderShopBackfill(
  deps: { store: ProviderShopBackfillStore },
  options: ProviderShopBackfillOptions,
): Promise<ProviderShopBackfillReport> {
  const report: ProviderShopBackfillReport = {
    mode: options.apply ? 'apply' : 'dry_run',
    scanned: 0,
    filled: 0,
    same_shop: 0,
    different_shop: 0,
    unreadable: 0,
    skipped_changed: 0,
    errors: 0,
  };
  let batch: ProviderShopWrite[] = [];
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const operations = batch;
    batch = [];
    try {
      const result = await deps.store.applyBatch(operations);
      const modified = result?.modifiedCount ?? 0;
      report.filled += modified;
      report.skipped_changed += operations.length - modified;
    } catch {
      report.errors += operations.length;
    }
  };

  const cursor = deps.store.streamCandidates(
    {
      ...INVOLVE_SHOPEE_TH_FILTER,
      // `null` matches a missing field too.
      provider_shop_id: null,
      adv_sub5: { $type: 'string', $ne: '' },
    },
    { _id: 1, source: 1, offer_id: 1, merchant_id: 1, adv_sub5: 1 },
  );

  for await (const row of cursor) {
    report.scanned += 1;
    const fields = providerShopFieldsOf(row as Record<string, unknown>);
    if (!fields) {
      report.unreadable += 1;
      continue;
    }
    if (fields.provider_same_shop === true) report.same_shop += 1;
    if (fields.provider_same_shop === false) report.different_shop += 1;
    if (!options.apply) {
      report.filled += 1;
      continue;
    }
    batch.push({
      updateOne: {
        filter: { _id: row._id, provider_shop_id: null },
        update: { $set: fields },
      },
    });
    if (batch.length >= BATCH_SIZE) await flush();
  }
  await flush();
  return report;
}
