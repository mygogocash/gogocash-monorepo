import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

type Row = Record<string, unknown> & { _id: Types.ObjectId };
type Filter = Record<string, unknown>;
type Update = { $set?: Filter; $setOnInsert?: Filter };
type Options = { upsert?: boolean; returnDocument?: 'before' | 'after' };

const UPDATE_OPERATORS = ['$set', '$setOnInsert'];
const UPDATE_OPTIONS = ['upsert', 'returnDocument'];

function duplicateKey(): Error {
  return Object.assign(new Error('E11000 duplicate key error'), {
    name: 'MongoServerError',
    code: 11000,
  });
}

/**
 * #6399 Part 11: an in-memory stand-in for the three single-use auth models
 * (`SiweNonce`, `MobileAuthHandoff`, `TelegramAuthReplay`), so the shipped
 * adapters run their shared contracts in CI. It answers only the calls those
 * adapters send: `create`, `findOneAndDelete`, and `findOneAndUpdate` with
 * `$set` / `$setOnInsert`, `upsert` and `returnDocument`. Any other update
 * operator or option throws instead of being dropped, and every filter is
 * read with `mongoFilterMatches`, so a dropped or widened predicate changes
 * what a call finds, as on MongoDB. It never casts: an id matches only an
 * equal ObjectId and a time bound only a stored `Date`.
 *
 * Each field named in `uniqueKeys` is unique, as the store's indexes make it,
 * and a repeat is refused with MongoDB's duplicate-key error. `create` stamps
 * `createdAt` and `updatedAt`, as the schemas' timestamps do. Every call
 * finishes its write before it yields, as one MongoDB write is atomic for its
 * row, and a found row is answered as a document (`toObject()`).
 */
export class FakeOneTimeStoreModel {
  /** Set to make every call fail, as a store that refuses it. */
  fail: Error | null = null;

  constructor(
    private readonly uniqueKeys: readonly string[],
    readonly rows: Row[] = [],
  ) {}

  private insert(doc: Filter): Row {
    for (const key of this.uniqueKeys) {
      if (
        doc[key] !== undefined &&
        this.rows.some((row) => mongoFilterMatches(row, { [key]: doc[key] }))
      ) {
        throw duplicateKey();
      }
    }
    const row: Row = { _id: new Types.ObjectId(), ...doc };
    this.rows.push(row);
    return row;
  }

  create(doc: Filter): Promise<{ toObject(): Row }> {
    return (async () => {
      if (this.fail) throw this.fail;
      const now = new Date();
      const row = this.insert({ ...doc, createdAt: now, updatedAt: now });
      const copy = { ...row };
      return { toObject: () => copy };
    })();
  }

  findOneAndDelete(
    filter: Filter,
    options?: unknown,
  ): Promise<{ toObject(): Row } | null> {
    return (async () => {
      if (this.fail) throw this.fail;
      if (options !== undefined) {
        throw new Error('FakeOneTimeStoreModel does not handle delete options');
      }
      const index = this.rows.findIndex((row) =>
        mongoFilterMatches(row, filter),
      );
      if (index < 0) return null;
      const [removed] = this.rows.splice(index, 1);
      return { toObject: () => ({ ...removed }) };
    })();
  }

  findOneAndUpdate(
    filter: Filter,
    update: Update,
    options: Options = {},
  ): Promise<{ toObject(): Row } | null> {
    return (async () => {
      if (this.fail) throw this.fail;
      const operator = Object.keys(update).find(
        (key) => !UPDATE_OPERATORS.includes(key),
      );
      if (operator) {
        throw new Error(
          `FakeOneTimeStoreModel does not handle the operator ${operator}`,
        );
      }
      const option = Object.keys(options).find(
        (key) => !UPDATE_OPTIONS.includes(key),
      );
      if (option) {
        throw new Error(
          `FakeOneTimeStoreModel does not handle the option ${option}`,
        );
      }
      const row = this.rows.find((stored) =>
        mongoFilterMatches(stored, filter),
      );
      if (row) {
        const before = { ...row };
        Object.assign(row, update.$set ?? {});
        const answered =
          options.returnDocument === 'after' ? { ...row } : before;
        return { toObject: () => answered };
      }
      if (!options.upsert) return null;
      const equalities = Object.fromEntries(
        Object.entries(filter).filter(
          ([key, value]) =>
            !key.startsWith('$') &&
            !(value !== null && typeof value === 'object'),
        ),
      );
      const inserted = this.insert({
        ...equalities,
        ...(update.$setOnInsert ?? {}),
        ...(update.$set ?? {}),
      });
      if (options.returnDocument !== 'after') return null;
      const answered = { ...inserted };
      return { toObject: () => answered };
    })();
  }
}
