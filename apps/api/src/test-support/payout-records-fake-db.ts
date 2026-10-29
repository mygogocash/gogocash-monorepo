import { Types } from 'mongoose';

import { matchesMongoFilter } from './matches-mongo-filter';

type Row = Record<string, unknown>;

/** The indexes the S2a sync's apply step builds, as listIndexes returns them. */
const BUILT_INDEXES: Row[] = [
  { v: 2, key: { _id: 1 }, name: '_id_' },
  {
    v: 2,
    key: { origin_collection: 1, origin_id: 1 },
    name: 'uniq_payout_record_origin',
    unique: true,
  },
  {
    v: 2,
    key: { user_id: 1, record_type: 1, occurred_at: 1 },
    name: 'payout_record_user_type_time',
  },
];

function pick(row: Row, projection: unknown): Row {
  if (!projection) return { ...row };
  return Object.fromEntries(
    Object.keys(projection as Row)
      .filter((key) => key in row)
      .map((key) => [key, row[key]]),
  );
}

/**
 * #3114 S2b: an in-memory native database for the payout record dual-write.
 * `conversions` and `walletadjustments` are read-only (a write throws, as the
 * dual-write must never write them); `payout_records` upserts on equality
 * filters and applies $set and $setOnInsert as Mongo does. Every call is kept
 * with its options, so a test can check the session and the order of reads.
 */
export function fakePayoutRecordsDb(
  seed: {
    conversions?: Row[];
    walletadjustments?: Row[];
    records?: Row[];
    /** 'missing': listIndexes fails with NamespaceNotFound (code 26). */
    indexes?: Row[] | 'missing';
    /** Every payout_records write fails, as a lost connection would. */
    failWrites?: boolean;
  } = {},
) {
  const sources: Record<string, Row[]> = {
    conversions: seed.conversions ?? [],
    walletadjustments: seed.walletadjustments ?? [],
  };
  const records = seed.records ?? [];
  const calls: Array<{
    collection: string;
    method: string;
    filter?: Row;
    update?: Row;
    options?: Row;
  }> = [];
  const read = (name: string, rows: Row[], filter: Row, options: Row = {}) => {
    calls.push({ collection: name, method: 'find', filter, options });
    const found = rows.filter((row) => matchesMongoFilter(filter, row));
    const limit =
      typeof options.limit === 'number' ? options.limit : found.length;
    const page = found
      .slice(0, limit)
      .map((row) => pick(row, options.projection));
    return { toArray: async () => page };
  };
  const db = {
    collection(name: string) {
      if (name === 'payout_records') {
        return {
          find: (filter: Row, options?: Row) =>
            read(name, records, filter, options),
          updateOne: async (filter: Row, update: Row, options: Row = {}) => {
            calls.push({
              collection: name,
              method: 'updateOne',
              filter,
              update,
              options,
            });
            if (seed.failWrites) {
              throw Object.assign(
                new Error('write failed for 1234.56 THB member@example.com'),
                { name: 'MongoNetworkError' },
              );
            }
            const match = records.find((row) =>
              matchesMongoFilter(filter, row),
            );
            if (match) {
              if (update.$set) Object.assign(match, update.$set as Row);
              return {
                matchedCount: 1,
                modifiedCount: update.$set ? 1 : 0,
                upsertedCount: 0,
              };
            }
            if (!options.upsert) {
              return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
            }
            records.push({
              _id: new Types.ObjectId(),
              ...filter,
              ...(update.$set as Row | undefined),
              ...(update.$setOnInsert as Row | undefined),
            });
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
          },
          listIndexes: () => {
            calls.push({ collection: name, method: 'listIndexes' });
            if (seed.indexes === 'missing') {
              return {
                toArray: async () => {
                  throw Object.assign(new Error('ns does not exist'), {
                    code: 26,
                  });
                },
              };
            }
            const indexes = seed.indexes ?? BUILT_INDEXES;
            return { toArray: async () => indexes };
          },
        };
      }
      const rows = sources[name];
      if (!rows) throw new Error(`unexpected collection ${name}`);
      return {
        find: (filter: Row, options?: Row) => read(name, rows, filter, options),
        updateOne: async () => {
          throw new Error(`write to source: ${name}`);
        },
        listIndexes: () => {
          throw new Error(`listIndexes on source: ${name}`);
        },
      };
    },
  };
  return { db, records, calls };
}
