import mongoose, { Types } from 'mongoose';

/**
 * #6402 Part 18b: an in-memory stand-in for the two models
 * `MongoAdminScopeAdapter` holds (the admin regions and the admin accounts),
 * so the scope port's contract runs on the real adapter in CI, where the
 * real-MongoDB spec skips.
 *
 * It answers the calls the adapter makes, the way the models and MongoDB do:
 * - a filter is field equality only, with no casts; a field the row lacks
 *   matches nothing but `null`;
 * - `slug` is unique: a stored row or an upsert of a slug already stored
 *   fails with MongoDB's duplicate-key error (11000);
 * - `updateOne` takes `$set` and `$setOnInsert`; with `upsert` and no match it
 *   adds a row of the filter's fields and both, stamped `createdAt` and
 *   `updatedAt`; a matched row takes only `$set`, and `updatedAt`, as the
 *   schema's timestamps do;
 * - `findById` casts the id as Mongoose does: an ObjectId's 24 hex digits, or
 *   the store's `CastError` before anything is read;
 * - a lean read answers plain copies of the stored rows; a read that is not
 *   lean answers documents (with `toObject`), as Mongoose does;
 * - an account read leaves the password hash out, as the schema's
 *   `select: false` does, unless it is selected with `+password`;
 * - `sort` takes one field, ascending or descending; rows otherwise keep
 *   their stored order.
 * A filter or update operator or a write option that the adapter never sends
 * is refused with an error, so a mutant that sends one fails here for that
 * reason; the real-MongoDB spec is the judge of such a mutant.
 */
type Row = Record<string, unknown>;

export const BROKEN_ADMIN_SCOPE_STORE_MESSAGE =
  'the in-memory admin scope store is down';

function clone(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value !== null && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) out[key] = clone(inner);
    return out;
  }
  return value;
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return String(a) === String(b);
  }
  return a === b;
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key.startsWith('$')) {
      throw new Error(`the in-memory admin scope store has no ${key}`);
    }
    if (
      wanted !== null &&
      typeof wanted === 'object' &&
      !(wanted instanceof Types.ObjectId)
    ) {
      throw new Error('the in-memory admin scope store takes equality only');
    }
    const has = Object.prototype.hasOwnProperty.call(row, key);
    if (wanted === null || wanted === undefined) {
      return !has || row[key] === null || row[key] === undefined;
    }
    return has && same(row[key], wanted);
  });
}

function duplicateKey(field: string): Error {
  return Object.assign(
    new Error(`E11000 duplicate key error collection: ${field}`),
    { code: 11000 },
  );
}

/** A Mongoose-like query over a list of rows, answered at `exec`. */
class FakeQuery {
  private sortSpec: Row | null = null;
  private isLean = false;
  private withPassword = false;

  constructor(
    private readonly read: () => Row[],
    private readonly single: boolean,
    private readonly cast: () => void = () => undefined,
  ) {}

  sort(spec: Row): this {
    const keys = Object.keys(spec);
    if (keys.length !== 1) {
      throw new Error('the in-memory admin scope store sorts on one field');
    }
    this.sortSpec = spec;
    return this;
  }

  lean(): this {
    this.isLean = true;
    return this;
  }

  select(spec: string): this {
    if (spec === '+password') this.withPassword = true;
    else if (spec !== '-password') {
      throw new Error(`the in-memory admin scope store has no select ${spec}`);
    }
    return this;
  }

  exec(): Promise<unknown> {
    try {
      this.cast();
    } catch (error) {
      return Promise.reject(error);
    }
    let rows = this.read().map((row) => clone(row) as Row);
    if (this.sortSpec) {
      const [[field, direction]] = Object.entries(this.sortSpec);
      const sign = direction === -1 ? -1 : 1;
      rows = [...rows].sort(
        (a, b) => sign * String(a[field]).localeCompare(String(b[field])),
      );
    }
    if (!this.withPassword) {
      rows = rows.map(({ password: _password, ...rest }) => rest);
    }
    const shaped = this.isLean
      ? rows
      : rows.map((row) => ({ ...row, toObject: () => clone(row) }));
    return Promise.resolve(this.single ? (shaped[0] ?? null) : shaped);
  }
}

export function fakeAdminScopeStore() {
  const regions: Row[] = [];
  const accounts: Row[] = [];

  const regionModel = {
    find(filter: Row = {}) {
      return new FakeQuery(
        () => regions.filter((row) => matches(row, filter)),
        false,
      );
    },
    updateOne(filter: Row, update: Row, options: Row = {}) {
      return {
        exec: async () => {
          for (const key of Object.keys(update)) {
            if (key !== '$set' && key !== '$setOnInsert') {
              throw new Error(`the in-memory admin scope store has no ${key}`);
            }
          }
          for (const key of Object.keys(options)) {
            if (key !== 'upsert') {
              throw new Error(
                `the in-memory admin scope store has no option ${key}`,
              );
            }
          }
          const now = new Date();
          const set = (update.$set ?? {}) as Row;
          const row = regions.find((stored) => matches(stored, filter));
          if (row) {
            Object.assign(row, clone(set), { updatedAt: now });
            return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
          }
          if (!options.upsert) {
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
          }
          const added: Row = {
            _id: new Types.ObjectId(),
            ...(clone(filter) as Row),
            ...(clone(update.$setOnInsert ?? {}) as Row),
            ...(clone(set) as Row),
            createdAt: now,
            updatedAt: now,
          };
          if (regions.some((stored) => stored.slug === added.slug)) {
            throw duplicateKey('admin_regions slug');
          }
          regions.push(added);
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        },
      };
    },
  };

  const userAdminModel = {
    findById(id: unknown) {
      let wanted: Types.ObjectId | null = null;
      return new FakeQuery(
        () => accounts.filter((row) => same(row._id, wanted)),
        true,
        () => {
          if (id instanceof Types.ObjectId) {
            wanted = id;
            return;
          }
          if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) {
            wanted = new Types.ObjectId(id);
            return;
          }
          throw new mongoose.Error.CastError('ObjectId', id, '_id');
        },
      );
    },
    findOne(filter: Row = {}) {
      return new FakeQuery(
        () => accounts.filter((row) => matches(row, filter)),
        true,
      );
    },
  };

  return {
    regionModel,
    userAdminModel,
    clear(): void {
      regions.length = 0;
      accounts.length = 0;
    },
    insertRegions(rows: Row[]): void {
      for (const row of rows) {
        if (regions.some((stored) => stored.slug === row.slug)) {
          throw duplicateKey('admin_regions slug');
        }
        regions.push(clone(row) as Row);
      }
    },
    insertAccounts(rows: Row[]): void {
      for (const row of rows) accounts.push(clone(row) as Row);
    },
    storedRegions(): Row[] {
      return regions.map((row) => clone(row) as Row);
    },
  };
}

/** Two models whose every read and write fails, as a store that is down. */
export function brokenAdminScopeModels() {
  const down = () =>
    Promise.reject(new Error(BROKEN_ADMIN_SCOPE_STORE_MESSAGE));
  const query = () => ({
    sort: () => query(),
    lean: () => query(),
    select: () => query(),
    exec: down,
  });
  return {
    regionModel: { find: query, updateOne: () => ({ exec: down }) },
    userAdminModel: { findById: query, findOne: query },
  };
}
