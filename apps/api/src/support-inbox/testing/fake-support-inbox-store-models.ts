import mongoose, { Types, type Model } from 'mongoose';

import {
  SupportMessageSchema,
  type SupportMessageDocument,
} from '../schemas/support-message.schema';
import {
  SupportThreadSchema,
  type SupportThreadDocument,
} from '../schemas/support-thread.schema';

/**
 * In-memory chat and message models for `MongoSupportInboxStoreAdapter`
 * (#6468 Part 9b), so the store contract runs in CI, where no MongoDB runs.
 * They answer the calls the adapter sends, as MongoDB and Mongoose do for
 * the values the contract stores:
 *
 * - a filter reads equality (a `null` also matches a row that lacks the
 *   field, an ObjectId equals only an equal ObjectId, a Date only an equal
 *   Date, and text never equals an ObjectId), `$or`, `$in` and an anchored
 *   `$regex` on text; any other operator is refused, never matched as
 *   nothing;
 * - a read that is not `lean` hydrates the stored row through an unconnected
 *   Mongoose model with the real schema, so its defaults and casts are the
 *   stored document's; a `lean` read answers the row as stored;
 * - `$set`, `$max` (a row that lacks the field, or holds null or a value
 *   that is not a Date, takes the new Date) and, on an upsert's insert,
 *   `$setOnInsert`, the filter's equality fields and the schema defaults;
 * - `create` builds the row through the schema (defaults, a new `_id`) and
 *   throws code 11000 when a message of that channel (a missing channel is
 *   null) and provider message id is stored, as the unique index does;
 * - a hydrated chat's `save()` validates the whole document, then writes
 *   only its modified paths, and throws when the chat is gone.
 *
 * Mongoose's `createdAt`, `updatedAt` and `__v` are not written; the
 * contract compares rows without them. Neither model has a `collection`,
 * so the index bootstrap answers "not ready" here.
 */

type Row = Record<string, unknown>;

const offline = new mongoose.Mongoose();
const ThreadShape = offline.model<SupportThreadDocument>(
  'SupportThreadStandIn',
  SupportThreadSchema.clone(),
);
const MessageShape = offline.model<SupportMessageDocument>(
  'SupportMessageStandIn',
  SupportMessageSchema.clone(),
);

function isObjectId(value: unknown): value is Types.ObjectId {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

function clone(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (isObjectId(value)) return new Types.ObjectId(value.toHexString());
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [key, clone(inner)]),
    );
  }
  return value;
}

function same(actual: unknown, expected: unknown): boolean {
  if (expected === null) return actual === null || actual === undefined;
  if (isObjectId(expected)) {
    return (
      isObjectId(actual) && actual.toHexString() === expected.toHexString()
    );
  }
  if (expected instanceof Date) {
    return actual instanceof Date && actual.getTime() === expected.getTime();
  }
  return actual === expected;
}

function isOperators(value: unknown): value is Row {
  if (typeof value !== 'object' || value === null) return false;
  if (isObjectId(value) || value instanceof Date) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function fits(actual: unknown, expected: unknown): boolean {
  if (!isOperators(expected)) return same(actual, expected);
  return Object.entries(expected).every(([operator, argument]) => {
    switch (operator) {
      case '$in':
        return (argument as unknown[]).some((item) => same(actual, item));
      case '$regex': {
        const source = String(argument);
        if (!source.startsWith('^')) {
          throw new Error('the stand-in reads only an anchored $regex');
        }
        return typeof actual === 'string' && new RegExp(source).test(actual);
      }
      default:
        throw new Error(`the stand-in does not read ${operator}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') {
      return (expected as Row[]).some((branch) => matches(row, branch));
    }
    if (key.startsWith('$')) {
      throw new Error(`the stand-in does not read ${key}`);
    }
    return fits(row[key], expected);
  });
}

/** MongoDB's order for the values the contract sorts: missing first. */
function compare(left: unknown, right: unknown): number {
  const missing = (value: unknown) => value === undefined || value === null;
  if (missing(left) || missing(right)) {
    return Number(!missing(left)) - Number(!missing(right));
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (isObjectId(left) && isObjectId(right)) {
    const a = left.toHexString();
    const b = right.toHexString();
    return a < b ? -1 : a > b ? 1 : 0;
  }
  throw new Error('the stand-in sorts only dates and ids');
}

function applyUpdate(row: Row, update: Row): boolean {
  let changed = false;
  for (const [operator, fields] of Object.entries(update)) {
    if (operator === '$setOnInsert') continue;
    for (const [key, value] of Object.entries(fields as Row)) {
      if (operator === '$set') {
        if (!same(row[key], value) || !(key in row)) changed = true;
        row[key] = clone(value);
      } else if (operator === '$max') {
        const current = row[key];
        if (
          !(current instanceof Date) ||
          (value instanceof Date && value.getTime() > current.getTime())
        ) {
          row[key] = clone(value);
          changed = true;
        }
      } else {
        throw new Error(`the stand-in does not write ${operator}`);
      }
    }
  }
  return changed;
}

class StandInQuery<T> implements PromiseLike<T> {
  private isLean = false;
  private projection: Row | null = null;
  private order: Row | null = null;

  constructor(private readonly run: (query: StandInQuery<T>) => T) {}

  lean(): this {
    this.isLean = true;
    return this;
  }

  select(projection: Row): this {
    this.projection = projection;
    return this;
  }

  sort(order: Row): this {
    this.order = order;
    return this;
  }

  get readsLean(): boolean {
    return this.isLean;
  }

  shape(rows: Row[]): Row[] {
    let out = rows;
    if (this.order) {
      const keys = Object.entries(this.order);
      out = [...out].sort((a, b) => {
        for (const [key, direction] of keys) {
          const delta = compare(a[key], b[key]) * Number(direction);
          if (delta !== 0) return delta;
        }
        return 0;
      });
    }
    if (this.projection) {
      const keep = Object.keys(this.projection);
      out = out.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => keep.includes(key)),
        ),
      );
    }
    return out;
  }

  then<A = T, B = never>(
    onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => this.run(this))
      .then(onFulfilled, onRejected);
  }
}

export type StandInStore = {
  threads: Row[];
  messages: Row[];
};

/** A failure any method of a failing stand-in answers. */
function standInStoreDown(): Error {
  return Object.assign(new Error('stand-in store is down'), { code: 6 });
}

function hydrateThread(rows: Row[], row: Row): SupportThreadDocument {
  const doc = ThreadShape.hydrate(clone(row) as Row);
  Object.defineProperty(doc, 'save', {
    value: async () => {
      await doc.validate();
      const stored = rows.find((candidate) => same(candidate._id, doc._id));
      if (!stored) {
        throw new Error(`No document found for _id ${String(doc._id)}`);
      }
      for (const path of doc.modifiedPaths()) {
        stored[path] = clone(doc.get(path));
      }
      return doc;
    },
  });
  return doc;
}

/** The chat model the adapter takes, over `store.threads`. */
export function standInThreadModel(
  store: StandInStore,
): Model<SupportThreadDocument> {
  const rows = store.threads;
  const first = (filter: Row) => rows.find((row) => matches(row, filter));
  const model = {
    findById: (id: string) =>
      new StandInQuery((query) => {
        const row = first({ _id: new Types.ObjectId(id) });
        if (!row) return null;
        return query.readsLean ? clone(row) : hydrateThread(rows, row);
      }),
    findOne: (filter: Row) =>
      new StandInQuery((query) => {
        const row = first(filter);
        if (!row) return null;
        return query.readsLean ? clone(row) : hydrateThread(rows, row);
      }),
    find: (filter: Row) =>
      new StandInQuery((query) => {
        if (!query.readsLean) throw new Error('the stand-in reads lean finds');
        return query.shape(
          rows.filter((row) => matches(row, filter)).map(clone) as Row[],
        );
      }),
    deleteMany: (filter: Row) =>
      new StandInQuery(() => {
        let deletedCount = 0;
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          if (matches(rows[index], filter)) {
            rows.splice(index, 1);
            deletedCount += 1;
          }
        }
        return { deletedCount };
      }),
    updateOne: (filter: Row, update: Row) =>
      new StandInQuery(() => {
        const row = first(filter);
        if (!row) return { matchedCount: 0, modifiedCount: 0 };
        return {
          matchedCount: 1,
          modifiedCount: applyUpdate(row, update) ? 1 : 0,
        };
      }),
    findOneAndUpdate: (
      filter: Row,
      update: Row,
      options: { upsert?: boolean; returnDocument?: string },
    ) =>
      new StandInQuery(() => {
        if (options.returnDocument !== 'after') {
          throw new Error('the stand-in answers only the row after');
        }
        let row = first(filter);
        if (row) {
          applyUpdate(row, update);
        } else {
          if (!options.upsert) return null;
          const seed: Row = {};
          for (const [key, value] of Object.entries(filter)) {
            if (!key.startsWith('$') && !isOperators(value)) seed[key] = value;
          }
          Object.assign(seed, clone(update.$setOnInsert ?? {}));
          applyUpdate(seed, update);
          row = new ThreadShape(seed).toObject({
            depopulate: true,
          }) as unknown as Row;
          delete row.__v;
          rows.push(row);
        }
        return hydrateThread(rows, row);
      }),
  };
  return model as unknown as Model<SupportThreadDocument>;
}

/** The message model the adapter takes, over `store.messages`. */
export function standInMessageModel(
  store: StandInStore,
): Model<SupportMessageDocument> {
  const rows = store.messages;
  const first = (filter: Row) => rows.find((row) => matches(row, filter));
  const model = {
    findOne: (filter: Row) =>
      new StandInQuery((query) => {
        const row = first(filter);
        if (!row) return null;
        return query.readsLean
          ? clone(row)
          : MessageShape.hydrate(clone(row) as Row);
      }),
    find: (filter: Row) =>
      new StandInQuery((query) => {
        if (!query.readsLean) throw new Error('the stand-in reads lean finds');
        return query.shape(
          rows.filter((row) => matches(row, filter)).map(clone) as Row[],
        );
      }),
    deleteMany: (filter: Row) =>
      new StandInQuery(() => {
        let deletedCount = 0;
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          if (matches(rows[index], filter)) {
            rows.splice(index, 1);
            deletedCount += 1;
          }
        }
        return { deletedCount };
      }),
    updateOne: (filter: Row, update: Row) =>
      new StandInQuery(() => {
        const row = first(filter);
        if (!row) return { matchedCount: 0, modifiedCount: 0 };
        return {
          matchedCount: 1,
          modifiedCount: applyUpdate(row, update) ? 1 : 0,
        };
      }),
    create: async (input: Row) => {
      await Promise.resolve();
      const doc = new MessageShape(input);
      await doc.validate();
      const row = doc.toObject({ depopulate: true }) as unknown as Row;
      delete row.__v;
      const taken = rows.some(
        (stored) =>
          same(stored.channel, row.channel ?? null) &&
          stored.provider_message_id === row.provider_message_id,
      );
      if (taken) {
        throw Object.assign(new Error('E11000 duplicate key error'), {
          code: 11000,
        });
      }
      rows.push(row);
      return MessageShape.hydrate(clone(row) as Row);
    },
  };
  return model as unknown as Model<SupportMessageDocument>;
}

/** A model whose every call fails, as a store that is down. */
export function standInFailingModel<T>(): Model<T> {
  const fail = () =>
    new StandInQuery(() => {
      throw standInStoreDown();
    });
  return new Proxy(
    {},
    {
      get: (_target, property) =>
        property === 'create'
          ? () => Promise.reject(standInStoreDown())
          : property === 'collection'
            ? undefined
            : fail,
    },
  ) as unknown as Model<T>;
}
