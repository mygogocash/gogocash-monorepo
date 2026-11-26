import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import {
  SHOP_LINK_KEY_INDEX,
  SHOP_LINK_XTRA_SHOP_INDEX,
} from '../schemas/shop-link.schema';
import { SHOP_LINK_REQUIRED_INDEXES } from '../shop-link-index.migration';

/**
 * In-memory stand-ins for what `MongoShopLinksAdapter` and
 * `MongoTransactionAdapter` hold (#6402 Part 30): the `ShopLink`, `Offer`,
 * `Conversion` and `InvolveShop` models over four stores, and a connection
 * whose sessions run transactions. The shop-links port's contract runs on them
 * in CI; the real MongoDB specs skip there.
 *
 * Each model answers exactly the calls the adapter sends, and a call, an
 * option, a chain step, an update operator or a pipeline stage outside that
 * list throws, so an adapter that adds one fails instead of being ignored:
 *
 * - shop links: `collection.indexes()`; `find(filter[, projection])`, then
 *   `sort`, `skip`, `limit`, `lean`; `countDocuments(filter)`;
 *   `findById(id)`, then `lean`; `create(doc)`, answering a document whose
 *   `toObject()` is the stored row; `findOneAndUpdate(filter, { $set },
 *   { returnDocument })`, then `lean`; `bulkWrite(ops, { ordered, session })`
 *   of `insertOne` and `updateOne`;
 * - programmes: `find(filter, projection)`, then `lean`; `findById(id)`, then
 *   `select`, `lean`;
 * - conversions: `aggregate(pipeline, { maxTimeMS })` of `$match` and
 *   `$group` stages (awaited as it is);
 * - the feed: `find(filter, projection)`, then `lean`.
 *
 * Within those calls it answers what MongoDB would, so a changed argument is
 * a wrong answer, not a refusal: any filter `mongoFilterMatches` reads (and
 * `$ne` of a list, which compares whole lists and each element, as MongoDB
 * does), a sort over booleans, numbers, strings, dates and ids, an inclusion
 * projection (with `_id` kept), `skip` and `limit`. Values compare as MongoDB
 * compares them: an ObjectId equals only an equal ObjectId and nothing is
 * cast, except where Mongoose casts: 24 hexadecimal characters given for
 * `_id` or `offer_id` are read as that ObjectId. A read without `lean`
 * answers documents, not plain rows. A write acts on the first matching row
 * in the order rows were stored, fills the schema's defaults and stamps
 * `createdAt` and `updatedAt`, as the schema's timestamps do. A unique fence
 * refuses a write only once it is built (`buildFences`), as an index does.
 * An aggregation's groups come in the order their first row was stored.
 *
 * A session's transaction keeps its writes apart until it commits; a callback
 * that throws leaves the stores as they were. A write without the session
 * lands at once and stays. Every call is kept in `calls`, with its arguments
 * and each chain step.
 */

type Row = Record<string, unknown>;
type StoreName = 'shopLinks' | 'offers' | 'conversions' | 'feed';
type Stores = Record<StoreName, Row[]>;
type Fence = 'link-key' | 'feed-shop';

export const BROKEN_SHOP_LINKS_STORE_MESSAGE = 'the shop-links store is down';

export type FakeShopLinksModelName =
  'ShopLink' | 'Offer' | 'Conversion' | 'InvolveShop';

export type FakeShopLinksCall = {
  model: FakeShopLinksModelName;
  method: string;
  args: unknown[];
  steps: Array<[string, ...unknown[]]>;
};

export type FakeShopLinksRows = Partial<Record<StoreName, Row[]>>;

export type FakeShopLinksStores = {
  shopLinkModel: unknown;
  offerModel: unknown;
  conversionModel: unknown;
  involveShopModel: unknown;
  connection: unknown;
  calls: FakeShopLinksCall[];
  /** Empties every store and removes the fences. */
  clear(): void;
  /** Stores rows as given, in the order given. */
  insert(rows: FakeShopLinksRows): void;
  /** Builds a unique fence of the shop links. */
  buildFence(fence: Fence): void;
  /** The shop links as stored, every field, in stored order. */
  storedShopLinks(): Row[];
  /**
   * A conversion model whose aggregate costs `msPerRow` for each stored
   * conversion and fails when that passes its `maxTimeMS`, as a slow
   * server does. It answers at once otherwise.
   */
  slowConversionModel(msPerRow: number): unknown;
};

/** A value as stored: Dates and lists copied, ObjectIds kept (they never change). */
function cloneValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof RegExp) return value;
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, cloneValue(item)]),
    );
  }
  return value;
}
const cloneRow = (row: Row): Row => cloneValue(row) as Row;
const copyStores = (from: Stores): Stores => ({
  shopLinks: from.shopLinks.map(cloneRow),
  offers: from.offers.map(cloneRow),
  conversions: from.conversions.map(cloneRow),
  feed: from.feed.map(cloneRow),
});

/** A read without `lean`: a document, which is not a plain row. */
class FakeShopLinkDocument {
  constructor(row: Row) {
    Object.assign(this, row);
  }
}

/** Two values as one: whole lists element by element, ObjectIds and Dates by value. */
function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => sameValue(item, right[index]))
    );
  }
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  if (left === null || left === undefined) {
    return right === null || right === undefined;
  }
  return left === right;
}

/**
 * `mongoFilterMatches`, plus `$ne` of a list, which it compares by identity:
 * MongoDB's `{ f: { $ne: [] } }` leaves out a stored empty list, and a list
 * holding an empty list.
 */
function matches(row: Row, filter: Row): boolean {
  const rest: Row = {};
  for (const [key, condition] of Object.entries(filter)) {
    const operators = condition as Row | null;
    if (
      operators !== null &&
      typeof operators === 'object' &&
      !Array.isArray(operators) &&
      Array.isArray(operators.$ne)
    ) {
      const value = row[key];
      const equal =
        sameValue(value, operators.$ne) ||
        (Array.isArray(value) &&
          value.some((item) => sameValue(item, operators.$ne)));
      if (equal) return false;
      const { $ne: _dropped, ...others } = operators;
      if (Object.keys(others).length) rest[key] = others;
      continue;
    }
    rest[key] = condition;
  }
  return mongoFilterMatches(row, rest);
}

const isHex24 = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);

/** Mongoose's casting of an id path: 24 hexadecimal characters become an ObjectId. */
function castId(value: unknown): unknown {
  return isHex24(value) ? new Types.ObjectId(value) : value;
}
function castIdCondition(condition: unknown): unknown {
  if (
    condition !== null &&
    typeof condition === 'object' &&
    !(condition instanceof Types.ObjectId) &&
    !Array.isArray(condition)
  ) {
    return Object.fromEntries(
      Object.entries(condition as Row).map(([operator, operand]) => [
        operator,
        Array.isArray(operand) ? operand.map(castId) : castId(operand),
      ]),
    );
  }
  return castId(condition);
}
function castFilter(filter: Row): Row {
  const out: Row = {};
  for (const [key, condition] of Object.entries(filter)) {
    out[key] =
      key === '_id' || key === 'offer_id'
        ? castIdCondition(condition)
        : condition;
  }
  return out;
}

/** MongoDB's order of BSON types, for the values these sorts meet. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Types.ObjectId) return 3;
  if (typeof value === 'boolean') return 4;
  if (value instanceof Date) return 5;
  throw new Error(`the fake does not sort ${String(value)}`);
}
function compareValues(left: unknown, right: unknown): number {
  const rank = typeRank(left) - typeRank(right);
  if (rank !== 0) return rank;
  if (left === undefined || left === null) return 0;
  if (left instanceof Types.ObjectId) {
    return left
      .toHexString()
      .localeCompare((right as Types.ObjectId).toHexString());
  }
  if (left instanceof Date) {
    return left.getTime() - (right as Date).getTime();
  }
  if (typeof left === 'boolean') return Number(left) - Number(right);
  if (typeof left === 'number') return left - (right as number);
  const a = left as string;
  const b = right as string;
  return a < b ? -1 : a > b ? 1 : 0;
}
function sortRows(rows: Row[], spec: Row): Row[] {
  const keys = Object.entries(spec);
  for (const [, direction] of keys) {
    if (direction !== 1 && direction !== -1) {
      throw new Error(`the fake does not sort by ${String(direction)}`);
    }
  }
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      const order = compareValues(a[key], b[key]) * (direction as number);
      if (order !== 0) return order;
    }
    return 0;
  });
}

/** An inclusion projection (`'a b c'`), with `_id` kept, of the fields a row holds. */
function project(row: Row, projection: unknown): Row {
  if (projection === undefined) return row;
  if (typeof projection !== 'string') {
    throw new Error('the fake reads a projection as a list of field names');
  }
  const fields = ['_id', ...projection.split(/\s+/).filter(Boolean)];
  for (const field of fields) {
    if (field.startsWith('-') || field.includes('.')) {
      throw new Error(`the fake does not project ${field}`);
    }
  }
  return Object.fromEntries(
    fields.filter((field) => field in row).map((field) => [field, row[field]]),
  );
}

/** The schema's defaults for a stored shop link, filled where a write leaves them out. */
const SHOP_LINK_DEFAULTS: Row = {
  logo_url: null,
  involve_shop_id: null,
  xtra_valid_from: null,
  xtra_valid_until: null,
  enabled: false,
  admin_edited_at: null,
  imported_at: null,
};

function duplicateKeyError(fence: Fence): Error {
  const index =
    fence === 'link-key' ? SHOP_LINK_KEY_INDEX : SHOP_LINK_XTRA_SHOP_INDEX;
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: shop_links index: ${index}`,
    ),
    { name: 'MongoServerError', code: 11000 },
  );
}

/** The fence a row breaks among `rows` (`skip` is the row itself on an update), or null. */
function brokenFence(
  rows: readonly Row[],
  candidate: Row,
  fences: ReadonlySet<Fence>,
  skip?: Row,
): Fence | null {
  const others = rows.filter((row) => row !== skip);
  if (fences.has('link-key')) {
    const key = candidate.shop_key ?? null;
    if (others.some((row) => sameValue(row.shop_key ?? null, key))) {
      return 'link-key';
    }
  }
  if (fences.has('feed-shop')) {
    const fenced = (row: Row) =>
      row.source === 'involve_xtra' && typeof row.involve_shop_id === 'number';
    if (
      fenced(candidate) &&
      others.some(
        (row) =>
          fenced(row) && row.involve_shop_id === candidate.involve_shop_id,
      )
    ) {
      return 'feed-shop';
    }
  }
  return null;
}

/** The value of an aggregation expression over one row. */
function evaluate(expression: unknown, row: Row): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return expression
      .slice(1)
      .split('.')
      .reduce<unknown>(
        (value, key) =>
          value !== null && typeof value === 'object'
            ? (value as Row)[key]
            : undefined,
        row,
      );
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    expression instanceof Date ||
    expression instanceof Types.ObjectId
  ) {
    return expression;
  }
  if (Array.isArray(expression)) {
    return expression.map((item) => evaluate(item, row));
  }
  const entries = Object.entries(expression as Row);
  if (entries.length === 1 && entries[0][0].startsWith('$')) {
    const [operator, operand] = entries[0];
    const args = Array.isArray(operand) ? operand : [operand];
    const values = () => args.map((arg) => evaluate(arg, row));
    switch (operator) {
      case '$cond': {
        const [condition, then, otherwise] = Array.isArray(operand)
          ? operand
          : [(operand as Row).if, (operand as Row).then, (operand as Row).else];
        return evaluate(condition, row)
          ? evaluate(then, row)
          : evaluate(otherwise, row);
      }
      case '$and':
        return values().every(Boolean);
      case '$or':
        return values().some(Boolean);
      case '$not':
        return !values()[0];
      case '$eq': {
        const [a, b] = values();
        return sameType(a, b) && sameValue(a, b);
      }
      case '$ne': {
        const [a, b] = values();
        return !(sameType(a, b) && sameValue(a, b));
      }
      case '$type':
        return bsonType(values()[0]);
      case '$ifNull': {
        const [value, fallback] = values();
        return value === null || value === undefined ? fallback : value;
      }
      default:
        throw new Error(`the fake does not evaluate ${operator}`);
    }
  }
  return Object.fromEntries(
    entries.map(([key, item]) => [key, evaluate(item, row)]),
  );
}
function sameType(a: unknown, b: unknown): boolean {
  return bsonType(a) === bsonType(b);
}
function bsonType(value: unknown): string {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') {
    return Number.isInteger(value) && Math.abs(value) <= 2 ** 31 - 1
      ? 'int'
      : 'double';
  }
  if (value instanceof Date) return 'date';
  if (value instanceof Types.ObjectId) return 'objectId';
  if (Array.isArray(value)) return 'array';
  return 'object';
}
const groupKey = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item instanceof Types.ObjectId ? `oid:${item.toHexString()}` : item,
  );

/** One accumulator over the rows of one group. */
function accumulate(spec: unknown, rows: Row[]): unknown {
  const entries = Object.entries(spec as Row);
  if (entries.length !== 1) throw new Error('the fake reads one accumulator');
  const [operator, operand] = entries[0];
  const values = rows.map((row) => evaluate(operand, row));
  const numbers = values.filter(
    (value): value is number => typeof value === 'number',
  );
  switch (operator) {
    case '$sum':
      return numbers.reduce((total, value) => total + value, 0);
    case '$max':
      return numbers.length ? Math.max(...numbers) : null;
    case '$min':
      return numbers.length ? Math.min(...numbers) : null;
    case '$first':
      return values[0] ?? null;
    case '$last':
      return values[values.length - 1] ?? null;
    default:
      throw new Error(`the fake does not accumulate ${operator}`);
  }
}

function runPipeline(rows: Row[], pipeline: unknown[]): Row[] {
  let current = rows;
  for (const stage of pipeline) {
    const entries = Object.entries(stage as Row);
    if (entries.length !== 1)
      throw new Error('the fake reads one stage per object');
    const [name, spec] = entries[0];
    if (name === '$match') {
      current = current.filter((row) => matches(row, spec as Row));
    } else if (name === '$group') {
      const { _id: idExpression, ...fields } = spec as Row;
      const groups = new Map<string, { id: unknown; rows: Row[] }>();
      for (const row of current) {
        const id = evaluate(idExpression, row);
        const key = groupKey(id);
        const group = groups.get(key) ?? { id, rows: [] };
        group.rows.push(row);
        groups.set(key, group);
      }
      current = [...groups.values()].map((group) => ({
        _id: group.id,
        ...Object.fromEntries(
          Object.entries(fields).map(([field, accumulator]) => [
            field,
            accumulate(accumulator, group.rows),
          ]),
        ),
      }));
    } else {
      throw new Error(`the fake does not run the ${name} stage`);
    }
  }
  return current;
}

/** A session; `pending` holds a transaction's writes until it commits. */
export class FakeShopLinksSession {
  pending: Stores | null = null;
  constructor(private readonly committed: Stores) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = copyStores(this.committed);
    try {
      const result = await fn();
      for (const name of Object.keys(this.committed) as StoreName[]) {
        this.committed[name].splice(
          0,
          this.committed[name].length,
          ...this.pending[name],
        );
      }
      return result;
    } finally {
      this.pending = null;
    }
  }

  async endSession(): Promise<void> {
    this.pending = null;
  }
}

/** A query: each chain step is checked and kept, and `then` runs it once. */
class FakeQuery<T> implements PromiseLike<T> {
  constructor(
    private readonly call: FakeShopLinksCall,
    private readonly allowed: readonly string[],
    private readonly run: (steps: FakeShopLinksCall['steps']) => Promise<T>,
  ) {
    for (const step of allowed) {
      (this as unknown as Record<string, unknown>)[step] = (
        ...args: unknown[]
      ) => {
        this.call.steps.push([step, ...args]);
        return this;
      };
    }
  }

  then<A = T, B = never>(
    onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.run(this.call.steps).then(onFulfilled, onRejected);
  }
}

/** The steps a query took, each by name once, in the order taken. */
function stepsOf(steps: FakeShopLinksCall['steps']): Map<string, unknown[]> {
  const out = new Map<string, unknown[]>();
  for (const [name, ...args] of steps) {
    if (out.has(name)) throw new Error(`the fake takes .${name}() once`);
    out.set(name, args);
  }
  return out;
}

export function fakeShopLinksStores(): FakeShopLinksStores {
  const stores: Stores = {
    shopLinks: [],
    offers: [],
    conversions: [],
    feed: [],
  };
  const fences = new Set<Fence>();
  const calls: FakeShopLinksCall[] = [];

  const record = (
    model: FakeShopLinksModelName,
    method: string,
    args: unknown[],
  ): FakeShopLinksCall => {
    const call: FakeShopLinksCall = { model, method, args, steps: [] };
    calls.push(call);
    return call;
  };

  /** Reads `store`: filter, sort, skip, limit and projection, plain only after `lean`. */
  const readRows = (
    store: StoreName,
    filter: Row,
    projection: unknown,
    steps: FakeShopLinksCall['steps'],
  ): Row[] => {
    const taken = stepsOf(steps);
    let rows = stores[store].filter((row) => matches(row, castFilter(filter)));
    if (taken.has('sort')) rows = sortRows(rows, taken.get('sort')![0] as Row);
    if (taken.has('skip')) rows = rows.slice(taken.get('skip')![0] as number);
    if (taken.has('limit')) {
      rows = rows.slice(0, taken.get('limit')![0] as number);
    }
    if (taken.has('select') && projection !== undefined) {
      throw new Error('the fake takes one projection');
    }
    const selected = taken.has('select') ? taken.get('select')![0] : projection;
    const answered = rows.map((row) => cloneRow(project(row, selected)));
    return taken.has('lean')
      ? answered
      : answered.map((row) => new FakeShopLinkDocument(row) as unknown as Row);
  };

  const findOne =
    (
      store: StoreName,
      model: FakeShopLinksModelName,
      allowed: readonly string[],
    ) =>
    (id: unknown) => {
      const call = record(model, 'findById', [id]);
      return new FakeQuery(call, allowed, async (steps) => {
        if (!isHex24(id) && !(id instanceof Types.ObjectId)) {
          throw Object.assign(
            new Error(`Cast to ObjectId failed for "${String(id)}"`),
            {
              name: 'CastError',
            },
          );
        }
        const [row] = readRows(store, { _id: id }, undefined, steps);
        return row ?? null;
      });
    };

  const findMany =
    (
      store: StoreName,
      model: FakeShopLinksModelName,
      allowed: readonly string[],
    ) =>
    (filter: Row = {}, projection?: unknown, ...rest: unknown[]) => {
      if (rest.length) throw new Error('the fake find takes no options');
      const call = record(model, 'find', [filter, projection]);
      return new FakeQuery(call, allowed, async (steps) =>
        readRows(store, filter, projection, steps),
      );
    };

  /** Stamps and fills a new shop link as the schema does. */
  const newShopLink = (doc: Row): Row => {
    const now = new Date();
    return {
      ...SHOP_LINK_DEFAULTS,
      ...cloneRow(doc),
      _id: doc._id ?? new Types.ObjectId(),
      offer_id: castId(doc.offer_id),
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };
  };

  /** Applies `{ $set }` to `row` in `rows`, stamped, or throws the fence it breaks. */
  const applySet = (rows: Row[], row: Row, update: Row): Row => {
    const operators = Object.keys(update);
    if (operators.length !== 1 || operators[0] !== '$set') {
      throw new Error(
        `the fake updates with $set alone, not ${operators.join(', ')}`,
      );
    }
    const set = update.$set as Row;
    const next: Row = {
      ...row,
      ...cloneRow(set),
      ...('offer_id' in set ? { offer_id: castId(set.offer_id) } : {}),
      updatedAt: new Date(),
    };
    const fence = brokenFence(rows, next, fences, row);
    if (fence) throw duplicateKeyError(fence);
    rows.splice(rows.indexOf(row), 1, next);
    return next;
  };

  const shopLinkModel = {
    collection: {
      indexes: async () => {
        record('ShopLink', 'collection.indexes', []);
        return [
          { v: 2, key: { _id: 1 }, name: '_id_' },
          ...SHOP_LINK_REQUIRED_INDEXES.filter(
            (index) =>
              (index.name === SHOP_LINK_KEY_INDEX && fences.has('link-key')) ||
              (index.name === SHOP_LINK_XTRA_SHOP_INDEX &&
                fences.has('feed-shop')),
          ).map((index) => ({
            v: 2,
            key: { ...index.key },
            name: index.name,
            ...(index.unique ? { unique: true } : {}),
            ...(index.partialFilterExpression
              ? {
                  partialFilterExpression: { ...index.partialFilterExpression },
                }
              : {}),
          })),
        ];
      },
    },
    find: findMany('shopLinks', 'ShopLink', ['sort', 'skip', 'limit', 'lean']),
    countDocuments: (filter: Row, ...rest: unknown[]) => {
      if (rest.length)
        throw new Error('the fake countDocuments takes no options');
      record('ShopLink', 'countDocuments', [filter]);
      return Promise.resolve(
        stores.shopLinks.filter((row) => matches(row, castFilter(filter)))
          .length,
      );
    },
    findById: findOne('shopLinks', 'ShopLink', ['lean']),
    create: async (doc: Row, ...rest: unknown[]) => {
      if (rest.length || Array.isArray(doc)) {
        throw new Error('the fake create takes one document and no options');
      }
      record('ShopLink', 'create', [doc]);
      const row = newShopLink(doc);
      const fence = brokenFence(stores.shopLinks, row, fences);
      if (fence) throw duplicateKeyError(fence);
      stores.shopLinks.push(row);
      const answered = cloneRow(row);
      return { toObject: () => cloneRow(answered) };
    },
    findOneAndUpdate: (filter: Row, update: Row, options: Row) => {
      const call = record('ShopLink', 'findOneAndUpdate', [
        filter,
        update,
        options,
      ]);
      return new FakeQuery(call, ['lean'], async (steps) => {
        const taken = stepsOf(steps);
        const keys = Object.keys(options ?? {});
        if (keys.some((key) => key !== 'returnDocument')) {
          throw new Error(
            `the fake findOneAndUpdate takes returnDocument alone`,
          );
        }
        const row = stores.shopLinks.find((each) =>
          matches(each, castFilter(filter)),
        );
        if (!row) return null;
        const next = applySet(stores.shopLinks, row, update);
        const answered = cloneRow(
          options?.returnDocument === 'after' ? next : row,
        );
        return taken.has('lean')
          ? answered
          : (new FakeShopLinkDocument(answered) as unknown as Row);
      });
    },
    bulkWrite: async (ops: Row[], options: Row) => {
      record('ShopLink', 'bulkWrite', [ops, options]);
      const keys = Object.keys(options ?? {}).sort();
      if (keys.some((key) => key !== 'ordered' && key !== 'session')) {
        throw new Error(`the fake bulkWrite takes ordered and session alone`);
      }
      const session = options?.session as FakeShopLinksSession | undefined;
      const target = session?.pending ?? stores;
      let insertedCount = 0;
      let matchedCount = 0;
      const failures: Row[] = [];
      for (const [index, op] of ops.entries()) {
        try {
          if (op.insertOne) {
            const row = newShopLink((op.insertOne as Row).document as Row);
            const fence = brokenFence(target.shopLinks, row, fences);
            if (fence) throw duplicateKeyError(fence);
            target.shopLinks.push(row);
            insertedCount += 1;
          } else if (op.updateOne) {
            const { filter, update, ...rest } = op.updateOne as Row;
            if (Object.keys(rest).length) {
              throw new Error(
                'the fake updateOne takes filter and update alone',
              );
            }
            const row = target.shopLinks.find((each) =>
              matches(each, castFilter(filter as Row)),
            );
            if (row) {
              applySet(target.shopLinks, row, update as Row);
              matchedCount += 1;
            }
          } else {
            throw new Error(
              `the fake bulkWrite does not take ${Object.keys(op)}`,
            );
          }
        } catch (error) {
          if ((error as { code?: unknown }).code !== 11000) throw error;
          failures.push({ index, code: 11000 });
          if (options?.ordered !== false) break;
        }
      }
      if (failures.length) {
        throw Object.assign(
          new Error('E11000 duplicate key error collection: shop_links'),
          {
            name: 'MongoBulkWriteError',
            code: 11000,
            writeErrors: failures,
            result: { insertedCount, matchedCount },
          },
        );
      }
      return { insertedCount, matchedCount };
    },
  };

  const offerModel = {
    find: findMany('offers', 'Offer', ['lean']),
    findById: findOne('offers', 'Offer', ['select', 'lean']),
  };

  const aggregateOver =
    (msPerRow: number | null) =>
    (pipeline: unknown[], options?: Row, ...rest: unknown[]) => {
      if (rest.length)
        throw new Error('the fake aggregate takes two arguments');
      record('Conversion', 'aggregate', [pipeline, options]);
      const keys = Object.keys(options ?? {});
      if (keys.some((key) => key !== 'maxTimeMS')) {
        throw new Error('the fake aggregate takes maxTimeMS alone');
      }
      const limit = options?.maxTimeMS as number | undefined;
      if (
        msPerRow !== null &&
        limit !== undefined &&
        stores.conversions.length * msPerRow > limit
      ) {
        return Promise.reject(
          Object.assign(new Error('operation exceeded time limit'), {
            name: 'MongoServerError',
            code: 50,
            codeName: 'MaxTimeMSExpired',
          }),
        );
      }
      return Promise.resolve(
        runPipeline(stores.conversions.map(cloneRow), pipeline).map(cloneRow),
      );
    };
  const conversionModel = { aggregate: aggregateOver(null) };

  const involveShopModel = {
    find: findMany('feed', 'InvolveShop', ['lean']),
  };

  const connection = {
    startSession: async () => new FakeShopLinksSession(stores),
  };

  return {
    shopLinkModel,
    offerModel,
    conversionModel,
    involveShopModel,
    connection,
    calls,
    clear() {
      for (const name of Object.keys(stores) as StoreName[]) {
        stores[name].splice(0, stores[name].length);
      }
      fences.clear();
      calls.splice(0, calls.length);
    },
    insert(rows) {
      for (const name of Object.keys(rows) as StoreName[]) {
        for (const row of rows[name] ?? []) stores[name].push(cloneRow(row));
      }
    },
    buildFence(fence) {
      fences.add(fence);
    },
    storedShopLinks() {
      return stores.shopLinks.map(cloneRow);
    },
    slowConversionModel(msPerRow) {
      return { aggregate: aggregateOver(msPerRow) };
    },
  };
}

/** A model whose every call fails: the broken store. */
export function brokenShopLinksModel(): unknown {
  const fail = () => Promise.reject(new Error(BROKEN_SHOP_LINKS_STORE_MESSAGE));
  const query: Record<string, unknown> = {};
  for (const step of ['sort', 'skip', 'limit', 'lean', 'select']) {
    query[step] = () => query;
  }
  query.then = (
    onFulfilled: (value: unknown) => unknown,
    onRejected: (reason: unknown) => unknown,
  ) => fail().then(onFulfilled, onRejected);
  return {
    collection: { indexes: fail },
    find: () => query,
    findById: () => query,
    findOneAndUpdate: () => query,
    countDocuments: fail,
    create: fail,
    bulkWrite: fail,
    aggregate: fail,
  };
}
