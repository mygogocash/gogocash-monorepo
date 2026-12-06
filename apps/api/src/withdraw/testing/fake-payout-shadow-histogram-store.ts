import { mongo } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

type Row = Record<string, unknown>;

export const BROKEN_SHADOW_STORE_CODE = 2;

/** MongoDB's IndexOptionsConflict: the key is indexed with other options. */
export const INDEX_OPTIONS_CONFLICT = 85;

/** An index as the stand-in keeps it, with MongoDB's option names. */
export type StandInIndex = {
  key: Record<string, number>;
  expireAfterSeconds?: number;
};

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function refused(): Error {
  return Object.assign(new Error('fixture shadow store refused'), {
    code: BROKEN_SHADOW_STORE_CODE,
  });
}

function sameIndex(a: StandInIndex, b: StandInIndex): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * An in-memory stand-in for the connection the histogram adapter takes:
 * `connection.collection(name)` answers one collection that reads a filter
 * with `mongoFilterMatches`, applies `$inc`, `$set` and `$setOnInsert` to
 * top-level fields, upserts by the filter's `_id`, and keeps the indexes it
 * is asked to build (building one that is there again is a no-op; the same
 * key with other options is refused, as MongoDB refuses it). Any other
 * operator throws. The broken stand-in refuses every write and index with
 * code 2.
 */
export function fakePayoutShadowHistogramStore(broken = false) {
  const rows: Row[] = [];
  const indexes: StandInIndex[] = [];
  const names: string[] = [];

  const collection = {
    async updateOne(filter: Row, update: Row, options?: Row) {
      if (broken) throw refused();
      let row = rows.find((candidate) => mongoFilterMatches(candidate, filter));
      const inserted = !row;
      if (!row) {
        if (!options?.upsert) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        if (filter._id === undefined) {
          throw new Error('stand-in upserts by _id only');
        }
        row = { _id: filter._id };
        rows.push(row);
      }
      for (const [operator, fields] of Object.entries(update)) {
        for (const [path, value] of Object.entries(fields as Row)) {
          if (path.includes('.')) {
            throw new Error(`stand-in does not write the path ${path}`);
          }
          if (operator === '$inc') {
            row[path] = (Number(row[path]) || 0) + Number(value);
          } else if (operator === '$set') {
            row[path] = value;
          } else if (operator === '$setOnInsert') {
            if (inserted) row[path] = value;
          } else {
            throw new Error(`stand-in does not apply ${operator}`);
          }
        }
      }
      return { acknowledged: true, matchedCount: inserted ? 0 : 1 };
    },
    async createIndex(
      key: Record<string, number>,
      options: { expireAfterSeconds?: number } = {},
    ) {
      if (broken) throw refused();
      const index: StandInIndex = {
        key: { ...key },
        ...(options.expireAfterSeconds === undefined
          ? {}
          : { expireAfterSeconds: options.expireAfterSeconds }),
      };
      const sameKey = indexes.find(
        (existing) => JSON.stringify(existing.key) === JSON.stringify(key),
      );
      if (sameKey && !sameIndex(sameKey, index)) {
        throw Object.assign(new Error('index exists with other options'), {
          code: INDEX_OPTIONS_CONFLICT,
        });
      }
      if (!sameKey) indexes.push(index);
      return Object.keys(key)
        .map((field) => `${field}_${key[field]}`)
        .join('_');
    },
  };

  return {
    connection: {
      collection(name: string) {
        names.push(name);
        return collection;
      },
    },
    /** Every collection name the adapter asked for, in order. */
    names,
    reset() {
      rows.length = 0;
      indexes.length = 0;
      names.length = 0;
    },
    store(seed: Row[]) {
      rows.push(...seed.map(copy));
    },
    stored(): Row[] {
      return rows
        .map(copy)
        .sort((a, b) => String(a._id).localeCompare(String(b._id)));
    },
    indexes(): StandInIndex[] {
      return indexes.map((index) => ({ ...index, key: { ...index.key } }));
    },
  };
}
