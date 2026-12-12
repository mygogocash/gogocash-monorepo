import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { assertSamePointLedgerEffect } from 'src/point/point-ledger-idempotency';
import type { MemberLockedCreditRecord } from 'src/point/point-store.port';
import { sumNetLedgerPoints } from 'src/point/net-ledger-points';

/**
 * In-memory stand-ins for the two collections the rewarded-ad double touches
 * (`rewarded_ad_permits` and `points`), for specs only.
 *
 * The double's safety properties live in unique indexes: one issued permit per
 * member, one SSV transaction per permit, one consumed permit per doubled
 * grant, one ledger row per idempotency key. A per-call `mockResolvedValue`
 * cannot prove any of them, and this repo has no mongodb-memory-server, so the
 * fake enforces the same unique (partial) indexes the schemas declare and
 * makes every operation yield to the event loop first, so two flows started
 * with `Promise.all` really interleave. `findOneAndUpdate` is atomic per
 * document, as in Mongo.
 *
 * Only the query operators and options the production code sends are
 * supported; anything else throws, so a changed query fails loudly instead of
 * matching by chance.
 *
 * Its answers are checked against MongoDB's by one shared table
 * (`fake-ads-store.fidelity.ts`): `fake-ads-store.fidelity.spec.ts` runs it
 * here in CI, and `fake-ads-store.fidelity.mongo.spec.ts` runs the same rows
 * on a real replica set. A change here that the table does not cover needs a
 * row there first. Not modelled: Mongoose casting a query value on a typed
 * path, schema validation, and the counts an `updateMany` returns.
 */

type Doc = Record<string, unknown>;

type UniqueIndex = {
  readonly name: string;
  readonly fields: readonly string[];
  readonly partial?: (doc: Doc) => boolean;
};

const SUPPORTED_OPERATORS = new Set([
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$type',
  '$exists',
]);

function yieldTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function duplicateKey(collection: string, index: string): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: ${collection} index: ${index}`,
    ),
    { code: 11000 },
  );
}

function isObjectIdLike(value: unknown): boolean {
  return value instanceof Types.ObjectId;
}

/**
 * A value as MongoDB compares it: its type, and its key within that type.
 * MongoDB compares a stored value with a query value only within one type and
 * never casts: an ObjectId matches only an equal ObjectId, a string only an
 * equal string, a Date only an equal Date. The permit's `user_id` is a Mixed
 * path (`audit/mixed-object-id-paths.ts`), so Mongoose does not cast it
 * either. This fake once turned an ObjectId into its hex string, so a string
 * member id in the `day_key` count passed every unit test while real MongoDB
 * counted nothing against the daily cap (#6395 Part 5 review, L3).
 */
function comparable(value: unknown): readonly [type: string, key: unknown] {
  // A missing field compares as null, in a filter and in a unique index alike
  // (`{f: null}` and `{f: undefined}` match both; a null key and a missing
  // one clash). `$exists` still tells them apart.
  if (value === undefined || value === null) return ['null', null];
  if (isObjectIdLike(value)) return ['objectId', String(value)];
  if (value instanceof Date) return ['date', value.getTime()];
  if (Array.isArray(value)) return ['array', value];
  return [typeof value, value];
}

function valuesEqual(a: unknown, b: unknown): boolean {
  const [leftType, left] = comparable(a);
  const [rightType, right] = comparable(b);
  return leftType === rightType && left === right;
}

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    isObjectIdLike(value) ||
    value instanceof Date
  ) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

/** Order within one type, as MongoDB's `$gt`/`$lt`; null across types. */
function compare(a: unknown, b: unknown): number | null {
  const [leftType, left] = comparable(a);
  const [rightType, right] = comparable(b);
  if (leftType !== rightType) return null;
  if (typeof left === 'string' && typeof right === 'string') {
    // MongoDB orders strings by their UTF-8 bytes, not by UTF-16 code units.
    return Buffer.compare(
      Buffer.from(left, 'utf8'),
      Buffer.from(right, 'utf8'),
    );
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  return null;
}

/**
 * MongoDB's sort order across BSON types, a missing field sorting as null:
 * null, then numbers, strings, objects, arrays, ObjectIds, booleans and Dates.
 * Within a type, `compare` decides. An object or an array as a sort key is
 * not modelled and throws.
 */
const SORT_RANK: Readonly<Record<string, number>> = {
  null: 2,
  number: 3,
  string: 4,
  object: 5,
  array: 6,
  objectId: 8,
  boolean: 9,
  date: 10,
};

function sortOrder(a: unknown, b: unknown): number {
  const [leftType, left] = comparable(a);
  const [rightType, right] = comparable(b);
  const leftRank = SORT_RANK[leftType];
  const rightRank = SORT_RANK[rightType];
  if (leftRank === undefined || rightRank === undefined) {
    const type = leftRank === undefined ? leftType : rightType;
    throw new Error(`fake-ads-store: sorting by a ${type} is not modelled`);
  }
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (leftType === 'object' || leftType === 'array') {
    throw new Error(
      `fake-ads-store: sorting by an ${leftType} is not modelled`,
    );
  }
  if (leftType === 'boolean') return Number(left) - Number(right);
  return compare(a, b) ?? 0;
}

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (!isOperatorObject(condition)) return valuesEqual(value, condition);
  for (const [operator, operand] of Object.entries(condition)) {
    if (!SUPPORTED_OPERATORS.has(operator)) {
      throw new Error(`fake-ads-store: unsupported operator ${operator}`);
    }
    switch (operator) {
      case '$eq':
        if (!valuesEqual(value, operand)) return false;
        break;
      case '$ne':
        if (valuesEqual(value, operand)) return false;
        break;
      case '$in':
        if (!(operand as unknown[]).some((item) => valuesEqual(value, item))) {
          return false;
        }
        break;
      case '$type':
        if (operand !== 'string') {
          throw new Error(
            `fake-ads-store: unsupported $type ${String(operand)}`,
          );
        }
        if (typeof value !== 'string') return false;
        break;
      case '$exists':
        if ((value !== undefined) !== Boolean(operand)) return false;
        break;
      default: {
        const order = compare(value, operand);
        if (order === null) return false;
        if (operator === '$gt' && !(order > 0)) return false;
        if (operator === '$gte' && !(order >= 0)) return false;
        if (operator === '$lt' && !(order < 0)) return false;
        if (operator === '$lte' && !(order <= 0)) return false;
      }
    }
  }
  return true;
}

function matches(doc: Doc, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (field === '$or') {
      // MongoDB refuses an `$or` that is not a non-empty array of filters.
      if (!Array.isArray(condition) || condition.length === 0) {
        throw new Error('fake-ads-store: $or needs a non-empty array');
      }
      return condition.some((branch: Record<string, unknown>) =>
        matches(doc, branch),
      );
    }
    if (field.startsWith('$')) {
      throw new Error(`fake-ads-store: unsupported top-level ${field}`);
    }
    return matchesCondition(doc[field], condition);
  });
}

function sortDocs(docs: Doc[], spec?: Record<string, 1 | -1>): Doc[] {
  if (!spec) return docs;
  const entries = Object.entries(spec);
  return [...docs].sort((a, b) => {
    for (const [field, direction] of entries) {
      const order = sortOrder(a[field], b[field]);
      if (order !== 0) return order * direction;
    }
    return 0;
  });
}

class FakeDocument {
  constructor(private readonly row: Doc) {}

  toObject(): Doc {
    return { ...this.row };
  }
}

class FakeQuery<T> implements PromiseLike<T> {
  private sortSpec?: Record<string, 1 | -1>;
  private limitCount?: number;
  private isLean = false;
  private maxTimeMs?: number;

  constructor(
    private readonly run: (options: {
      sort?: Record<string, 1 | -1>;
      limit?: number;
      lean: boolean;
      maxTimeMS?: number;
    }) => T,
  ) {}

  sort(spec: Record<string, 1 | -1>): this {
    this.sortSpec = spec;
    return this;
  }

  /** MongoDB's limit: 0 is no limit. A negative or fractional one is not modelled. */
  limit(count: number): this {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error(`fake-ads-store: limit ${String(count)} is not modelled`);
    }
    this.limitCount = count === 0 ? undefined : count;
    return this;
  }

  lean(): this {
    this.isLean = true;
    return this;
  }

  /** Kept for the caller to read back: the fake answers at once, so it never ends a read. */
  maxTimeMS(ms: number): this {
    if (!Number.isSafeInteger(ms) || ms < 1) {
      throw new Error(
        `fake-ads-store: maxTimeMS ${String(ms)} is not modelled`,
      );
    }
    this.maxTimeMs = ms;
    return this;
  }

  /** Not modelled: a projection changes what MongoDB answers. */
  select(): never {
    throw new Error('fake-ads-store: select() is not modelled');
  }

  /** Not modelled: the fake has no transactions. */
  session(): never {
    throw new Error('fake-ads-store: session() is not modelled');
  }

  async exec(): Promise<T> {
    await yieldTurn();
    return this.run({
      sort: this.sortSpec,
      limit: this.limitCount,
      lean: this.isLean,
      maxTimeMS: this.maxTimeMs,
    });
  }

  then<R1 = T, R2 = never>(
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.exec().then(onFulfilled, onRejected);
  }
}

/** What Mongoose sends for a create or a `$set`: undefined values dropped. */
function withoutUndefined(doc: Doc): Doc {
  return Object.fromEntries(
    Object.entries(doc).filter(([, value]) => value !== undefined),
  );
}

export class FakeCollection {
  readonly docs: Doc[] = [];
  /** The `maxTimeMS` each `find` ran under, in order (#9046 review). */
  readonly readBounds: (number | undefined)[] = [];

  constructor(
    readonly name: string,
    private readonly uniques: readonly UniqueIndex[],
    private readonly clock: () => Date,
  ) {}

  private assertUnique(candidate: Doc, self?: Doc): void {
    for (const index of this.uniques) {
      if (index.partial && !index.partial(candidate)) continue;
      const clash = this.docs.find(
        (doc) =>
          doc !== self &&
          (!index.partial || index.partial(doc)) &&
          index.fields.every((field) =>
            valuesEqual(doc[field], candidate[field]),
          ),
      );
      if (clash) throw duplicateKey(this.name, index.name);
    }
  }

  /**
   * Stores a row as the driver's `insertOne` does: no timestamps and no other
   * default, only an `_id` when the row has none, and an `undefined` value
   * stored as null (the driver's `ignoreUndefined` is off). The unique fences
   * apply.
   */
  insertRaw(input: Doc): Doc {
    const stored = Object.fromEntries(
      Object.entries(input).map(([key, value]) => [
        key,
        value === undefined ? null : value,
      ]),
    );
    const doc: Doc =
      '_id' in stored ? stored : { _id: new Types.ObjectId(), ...stored };
    this.assertUnique(doc);
    this.docs.push(doc);
    return { ...doc };
  }

  /**
   * Mongoose's `create`: an `_id`, the schema's timestamps, and a field whose
   * value is `undefined` left out.
   */
  insert(input: Doc): Doc {
    const now = this.clock();
    const doc: Doc = {
      _id: new Types.ObjectId(),
      createdAt: now,
      updatedAt: now,
      ...withoutUndefined(input),
    };
    this.assertUnique(doc);
    this.docs.push(doc);
    return { ...doc };
  }

  find(filter: Record<string, unknown>): Doc[] {
    return this.docs.filter((doc) => matches(doc, filter));
  }

  /**
   * Atomic per document, like Mongo: match, check indexes, then replace. The
   * schema's `updatedAt` moves unless `timestamps` is false, as Mongoose's
   * update option of that name does.
   */
  setOne(
    filter: Record<string, unknown>,
    set: Doc,
    sort?: Record<string, 1 | -1>,
    timestamps = true,
  ): { before: Doc; after: Doc } | null {
    const [doc] = sortDocs(this.find(filter), sort);
    if (!doc) return null;
    const before = { ...doc };
    // Mongoose drops a `$set` value that is undefined: the stored value stays.
    const next = { ...doc, ...withoutUndefined(set) };
    if (timestamps) next.updatedAt = this.clock();
    this.assertUnique(next, doc);
    Object.assign(doc, next);
    return { before, after: { ...doc } };
  }
}

function setOf(update: unknown): Doc {
  const keys = Object.keys((update ?? {}) as Doc);
  if (keys.length !== 1 || keys[0] !== '$set') {
    throw new Error(`fake-ads-store: only $set updates are supported`);
  }
  return (update as { $set: Doc }).$set;
}

function setOnInsertOf(update: unknown): Doc {
  const keys = Object.keys((update ?? {}) as Doc);
  if (keys.length !== 1 || keys[0] !== '$setOnInsert') {
    throw new Error(`fake-ads-store: only $setOnInsert upserts are supported`);
  }
  return (update as { $setOnInsert: Doc }).$setOnInsert;
}

function permitModel(collection: FakeCollection) {
  return {
    findOne(filter: Record<string, unknown>) {
      return new FakeQuery(({ sort, lean }) => {
        const [first] = sortDocs(collection.find(filter), sort);
        if (!first) return null;
        return lean ? { ...first } : new FakeDocument({ ...first });
      });
    },
    find(filter: Record<string, unknown>) {
      return new FakeQuery(({ sort, limit, lean, maxTimeMS }) => {
        collection.readBounds.push(maxTimeMS);
        const rows = sortDocs(collection.find(filter), sort);
        return (limit === undefined ? rows : rows.slice(0, limit)).map((row) =>
          lean ? { ...row } : new FakeDocument({ ...row }),
        );
      });
    },
    findOneAndUpdate(
      filter: Record<string, unknown>,
      update: unknown,
      options?: Record<string, unknown>,
    ) {
      for (const option of Object.keys(options ?? {})) {
        if (option !== 'returnDocument') {
          throw new Error(
            `fake-ads-store: unsupported findOneAndUpdate option ${option}`,
          );
        }
      }
      const returnDocument = options?.returnDocument;
      if (
        returnDocument !== undefined &&
        returnDocument !== 'before' &&
        returnDocument !== 'after'
      ) {
        throw new Error(
          `fake-ads-store: unsupported returnDocument ${String(returnDocument)}`,
        );
      }
      return new FakeQuery(({ lean }) => {
        const result = collection.setOne(filter, setOf(update));
        if (!result) return null;
        // Mongoose answers the document before the write unless told otherwise.
        const doc =
          options?.returnDocument === 'after' ? result.after : result.before;
        return lean ? { ...doc } : new FakeDocument(doc);
      });
    },
    async create(docs: Doc[], options?: Record<string, unknown>) {
      for (const [option, value] of Object.entries(options ?? {})) {
        if (option !== 'ordered' || value !== true) {
          throw new Error(
            `fake-ads-store: unsupported create option ${option}: ${String(value)}`,
          );
        }
      }
      await yieldTurn();
      // In order, stopping at the first refusal, as `ordered: true` does.
      return docs.map((doc) => collection.insert(doc));
    },
    countDocuments(filter: Record<string, unknown>) {
      return new FakeQuery(() => collection.find(filter).length);
    },
    updateMany(filter: Record<string, unknown>, update: unknown) {
      return new FakeQuery(() => {
        const set = setOf(update);
        let modifiedCount = 0;
        for (const doc of collection.find(filter)) {
          if (collection.setOne({ _id: doc._id }, set)) modifiedCount += 1;
        }
        return { modifiedCount };
      });
    },
    /** The settle mark: one `$set`, with the schema's timestamps left alone. */
    updateOne(
      filter: Record<string, unknown>,
      update: unknown,
      options?: Record<string, unknown>,
    ) {
      const keys = Object.keys(options ?? {});
      if (
        keys.length !== 1 ||
        keys[0] !== 'timestamps' ||
        options?.timestamps !== false
      ) {
        throw new Error(
          'fake-ads-store: only updateOne with { timestamps: false } is modelled',
        );
      }
      return new FakeQuery(() => {
        const result = collection.setOne(
          filter,
          setOf(update),
          undefined,
          false,
        );
        return { matchedCount: result ? 1 : 0 };
      });
    },
  };
}

function pointModel(collection: FakeCollection) {
  return {
    findOne(filter: Record<string, unknown>) {
      return new FakeQuery(({ sort }) => {
        const [first] = sortDocs(collection.find(filter), sort);
        return first ? { ...first } : null;
      });
    },
    find(filter: Record<string, unknown>) {
      return new FakeQuery(({ sort, limit }) => {
        const rows = sortDocs(collection.find(filter), sort);
        return (limit === undefined ? rows : rows.slice(0, limit)).map(
          (row) => ({ ...row }),
        );
      });
    },
    /**
     * The upsert the double reversal makes. `$setOnInsert` is inserted only when
     * no row carries the key, through the collection's insert so the unique
     * index still applies. An existing row is left as it is.
     */
    updateOne(
      filter: Record<string, unknown>,
      update: unknown,
      options?: { upsert?: boolean },
    ) {
      return new FakeQuery(() => {
        if (collection.find(filter).length > 0) {
          return { matchedCount: 1, modifiedCount: 0, upsertedCount: 0 };
        }
        if (!options?.upsert) {
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        }
        collection.insert(setOnInsertOf(update));
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      });
    },
  };
}

/**
 * The members the locked write sees (#9046 round 3): a merged or a missing
 * member refuses a new row, a closed one too when the caller refuses closed
 * members, and each new row bumps the member's lock count, as
 * `withdraw_lock_seq` does on the real member row. A closed refusal the
 * caller's record stores bumps it too (#9095 follow-up), as it commits with
 * the lock on the real row.
 */
type FakeAdsMembers = {
  merged: Set<string>;
  closed: Set<string>;
  missing: Set<string>;
  lockSeq: Map<string, number>;
};

/**
 * The member row lock the real locked write holds from its lock to its
 * commit: one holder per member at a time, the rest wait in turn. The fake
 * holds it across the record's reads and writes, which yield, so a rival
 * write of the same member waits for them, as it does on the real row.
 */
function memberLocks() {
  const tails = new Map<string, Promise<void>>();
  return async function underMemberLock<T>(
    userId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const before = tails.get(userId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = before.then(() => held);
    tails.set(userId, tail);
    await before;
    try {
      return await work();
    } finally {
      release();
      if (tails.get(userId) === tail) tails.delete(userId);
    }
  };
}

/**
 * The idempotent branch of `PointService.addPointsToUser`,
 * `PointService.addPointsUnderMemberLock`, `PointService.memberMergeState`
 * and `PointService.netPointsForAction`, over the fake ledger.
 */
function pointService(collection: FakeCollection, members: FakeAdsMembers) {
  const underMemberLock = memberLocks();
  const bumpLock = (userId: string) =>
    members.lockSeq.set(userId, (members.lockSeq.get(userId) ?? 0) + 1);
  return {
    netPointsForAction: jest.fn(async (userId: string, action: string) => {
      await yieldTurn();
      return sumNetLedgerPoints(
        collection.find({ user_id: new Types.ObjectId(userId), action }),
      );
    }),
    addPointsToUser: jest.fn(
      async (
        userId: string,
        points: number,
        conversionId: number,
        action?: string,
        idempotencyKey?: string,
      ) => {
        await yieldTurn();
        if (!idempotencyKey) {
          throw new Error('fake-ads-store: the double always sends a key');
        }
        const effect = {
          user_id: new Types.ObjectId(userId),
          point: points,
          conversion_id: conversionId,
          type: 'add',
          action: action ?? 'purchase',
          idempotency_key: idempotencyKey,
        };
        const [existing] = collection.find({ idempotency_key: idempotencyKey });
        if (existing) return assertSamePointLedgerEffect(existing, effect);
        try {
          return collection.insert(effect);
        } catch (error) {
          if ((error as { code?: number }).code !== 11000) throw error;
          const [winner] = collection.find({ idempotency_key: idempotencyKey });
          return assertSamePointLedgerEffect(winner, effect);
        }
      },
    ),
    /**
     * The real order: the key is trimmed and must be 1 to 512 characters
     * (400), the points must be a whole number of at least 0 (400), a row
     * already under it replays first (and must hold this effect, or 409),
     * then, under the member lock, a row under the key replays again (a
     * rival paid it while this write waited, so it answers before any
     * refusal, merged included, with no lock bump); then a merged or missing
     * member writes nothing; with a record, a refusal the record already
     * holds answers `refused` (nothing written); then a closed member, when
     * the caller refuses one, is refused on the locked row (its lock rolled
     * back, or, with a record, committed with the refusal the record
     * stores), then the record's paid mark and the row are written.
     * The fake has no transaction (the record gets a null token), so it
     * writes the mark before the row and the lock: a record that fails
     * leaves nothing written, as the real rollback does.
     */
    addPointsUnderMemberLock: jest.fn(
      async (
        userId: string,
        points: number,
        conversionId: number,
        action: string,
        idempotencyKey: string,
        refusals: { closed: boolean; record?: MemberLockedCreditRecord },
      ): Promise<
        'inserted' | 'replayed' | 'merged' | 'closed' | 'missing' | 'refused'
      > => {
        const key = idempotencyKey.trim();
        if (!key || key.length > 512) {
          throw new BadRequestException(
            'idempotencyKey must be a nonempty string',
          );
        }
        if (!Number.isSafeInteger(points) || points < 0) {
          throw new BadRequestException(
            'points must be a non-negative integer',
          );
        }
        await yieldTurn();
        const effect = {
          user_id: new Types.ObjectId(userId),
          point: points,
          conversion_id: conversionId,
          type: 'add',
          action,
          idempotency_key: key,
        };
        const [spent] = collection.find({ idempotency_key: key });
        if (spent) {
          assertSamePointLedgerEffect(spent, effect);
          return 'replayed';
        }
        return underMemberLock(userId, async () => {
          // As both real stores: Postgres reads the key again under the lock
          // (or after a refusal it rolled back), and on MongoDB the rival's
          // lock bump conflicts, so this attempt starts again from its first
          // read (#9095 follow-up review).
          const [paid] = collection.find({ idempotency_key: key });
          if (paid) {
            assertSamePointLedgerEffect(paid, effect);
            return 'replayed';
          }
          if (members.merged.has(userId)) return 'merged';
          if (members.missing.has(userId)) return 'missing';
          const { record } = refusals;
          if (record && (await record.refusedBefore(null))) return 'refused';
          if (refusals.closed && members.closed.has(userId)) {
            if (!record) return 'closed';
            await record.storeClosedRefusal(null);
            bumpLock(userId);
            return 'closed';
          }
          await record?.markPaid(null);
          bumpLock(userId);
          try {
            collection.insert(effect);
            return 'inserted';
          } catch (error) {
            if ((error as { code?: number }).code !== 11000) throw error;
            const [winner] = collection.find({ idempotency_key: key });
            assertSamePointLedgerEffect(winner, effect);
            return 'replayed';
          }
        });
      },
    ),
    /** Any merge pointer reads as merged; a member the store lacks is missing. */
    memberMergeState: jest.fn(
      async (userId: string): Promise<'merged' | 'open' | 'missing'> => {
        await yieldTurn();
        if (members.merged.has(userId)) return 'merged';
        return members.missing.has(userId) ? 'missing' : 'open';
      },
    ),
  };
}

const nonEmptyString = (value: unknown) =>
  typeof value === 'string' && value > '';

/** One store per test: the permit and point collections plus their models. */
export function createFakeAdsStore(clock: () => Date) {
  const permits = new FakeCollection(
    'rewarded_ad_permits',
    [
      { name: 'uniq_rewarded_ad_permit_id', fields: ['permit_id'] },
      {
        name: 'uniq_rewarded_ad_issued_permit_per_user',
        fields: ['user_id'],
        partial: (doc) => doc.status === 'issued',
      },
      {
        name: 'uniq_rewarded_ad_ssv_transaction_id',
        fields: ['ssv_transaction_id'],
        partial: (doc) => nonEmptyString(doc.ssv_transaction_id),
      },
      {
        name: 'uniq_rewarded_ad_consumed_grant',
        fields: ['grant_key'],
        partial: (doc) =>
          doc.status === 'consumed' && nonEmptyString(doc.grant_key),
      },
    ],
    clock,
  );
  const points = new FakeCollection(
    'points',
    [
      {
        name: 'uniq_point_idempotency_key',
        fields: ['idempotency_key'],
        partial: (doc) => nonEmptyString(doc.idempotency_key),
      },
    ],
    clock,
  );
  const members: FakeAdsMembers = {
    merged: new Set(),
    closed: new Set(),
    missing: new Set(),
    lockSeq: new Map(),
  };
  return {
    permits,
    points,
    members,
    permitModel: permitModel(permits),
    pointModel: pointModel(points),
    pointService: pointService(points, members),
  };
}

export type FakeAdsStore = ReturnType<typeof createFakeAdsStore>;
