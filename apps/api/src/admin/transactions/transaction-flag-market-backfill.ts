import mongoose, { Types } from 'mongoose';

import {
  HQ_ACCESS,
  activityGeoMetadata,
  marketCodesOf,
} from '../scope/admin-geo-scope';

/**
 * #5305: `backfill:transaction-flag-market` gives each `transaction.flag`
 * event written before the flag route stamped `metadata.market` the market of
 * the row it names. `GET /admin/activity` shows a country admin only events
 * stamped with one of their markets, so until then a TH-only or VN-only admin
 * sees none of those flag events.
 *
 * The market is the one the route now stamps on a new event, worked out the
 * same way (`activityGeoMetadata(marketCodesOf(row))`). A row with no market
 * gets none, so its event stays visible to head office only, as a new one
 * would; a row that is gone is left as it is.
 *
 * Writes nothing unless `apply` is set. Each write is one `$set` of
 * `metadata.market`, guarded on it still being absent, so an event stamped
 * between the read and the write is skipped. It never changes anything else
 * on an event and never writes a conversion or a withdrawal. Idempotent: a
 * finished run selects only the events it cannot stamp.
 */
export type TransactionFlagMarketBackfillOptions = { apply: boolean };

export function parseTransactionFlagMarketBackfillOptions(
  argv: readonly string[],
): TransactionFlagMarketBackfillOptions {
  // `--dry-run` beats `--apply`: a contradictory command must not write.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

/** The flag events on a transaction that name no market yet. */
export const TRANSACTION_FLAG_MARKET_BACKFILL_FILTER = {
  action: 'transaction.flag',
  entity_type: mongoose.trusted({ $in: ['conversion', 'withdrawal'] }),
  'metadata.market': mongoose.trusted({ $exists: false }),
} as const;

type FlagEvent = {
  _id: unknown;
  entity_type?: unknown;
  entity_id?: unknown;
};

type MarketRow = { market?: unknown } | null;

type RowModel = {
  findById(
    id: Types.ObjectId,
    projection: Record<string, 1>,
  ): { lean(): { exec(): Promise<MarketRow> } };
};

export type TransactionFlagMarketBackfillDeps = {
  activityModel: {
    find(
      filter: Record<string, unknown>,
      projection: Record<string, 1>,
    ): { lean(): { cursor(): AsyncIterable<FlagEvent> } };
    updateOne(
      filter: Record<string, unknown>,
      update: { $set: { 'metadata.market': string | string[] } },
    ): Promise<{ modifiedCount?: number }>;
  };
  conversionModel: RowModel;
  withdrawModel: RowModel;
};

export type TransactionFlagMarketBackfillReport = {
  mode: 'apply' | 'dry_run';
  scanned: number;
  /** Events stamped (apply) or that would be stamped (dry run). */
  stamped: number;
  /** Events whose row has no market: left for head office only. */
  no_market: number;
  /** Events whose row is not stored, or whose id is not one. */
  row_missing: number;
  /** Apply only: events stamped between the read and the write. */
  skipped_changed: number;
  errors: number;
};

export async function runTransactionFlagMarketBackfill(
  deps: TransactionFlagMarketBackfillDeps,
  options: TransactionFlagMarketBackfillOptions,
): Promise<TransactionFlagMarketBackfillReport> {
  const report: TransactionFlagMarketBackfillReport = {
    mode: options.apply ? 'apply' : 'dry_run',
    scanned: 0,
    stamped: 0,
    no_market: 0,
    row_missing: 0,
    skipped_changed: 0,
    errors: 0,
  };
  // Each row read once: a row flagged and then unflagged has two events.
  const rows = new Map<string, MarketRow>();
  const rowOf = async (event: FlagEvent): Promise<MarketRow> => {
    const rowId = String(event.entity_id ?? '');
    // The route writes the row's 24-hex id; anything else names no row.
    if (!/^[0-9a-f]{24}$/i.test(rowId)) return null;
    const model =
      event.entity_type === 'withdrawal'
        ? deps.withdrawModel
        : deps.conversionModel;
    const key = `${String(event.entity_type)}:${rowId.toLowerCase()}`;
    if (!rows.has(key)) {
      rows.set(
        key,
        await model
          .findById(new Types.ObjectId(rowId), { market: 1 })
          .lean()
          .exec(),
      );
    }
    return rows.get(key) ?? null;
  };

  const cursor = deps.activityModel
    .find(TRANSACTION_FLAG_MARKET_BACKFILL_FILTER, {
      _id: 1,
      entity_type: 1,
      entity_id: 1,
    })
    .lean()
    .cursor();
  for await (const event of cursor) {
    report.scanned += 1;
    try {
      const row = await rowOf(event);
      if (!row) {
        report.row_missing += 1;
        continue;
      }
      const { market } = activityGeoMetadata(
        marketCodesOf(row as { market?: unknown }),
        HQ_ACCESS,
      ) as { market?: string | string[] };
      if (market === undefined) {
        report.no_market += 1;
        continue;
      }
      if (!options.apply) {
        report.stamped += 1;
        continue;
      }
      const result = await deps.activityModel.updateOne(
        {
          _id: event._id,
          'metadata.market': mongoose.trusted({ $exists: false }),
        },
        { $set: { 'metadata.market': market } },
      );
      if (result.modifiedCount === 1) report.stamped += 1;
      else report.skipped_changed += 1;
    } catch {
      // Counted, and the CLI exits non-zero when any read or write failed.
      report.errors += 1;
    }
  }
  return report;
}
