import mongoose from 'mongoose';

import { FakeCollection } from 'src/ads/testing/fake-ads-store';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';

/**
 * The five models `MongoPartnerReversalAdapter` holds, in memory, for the
 * CI leg of `PartnerReversalPort`'s contract (#6405 Part 34b), for specs
 * only. They answer exactly the call shapes the adapter sends and throw on
 * any other, so a changed call fails loudly instead of matching by chance.
 *
 * - Matching and the unique fence are `FakeCollection`'s
 *   (`ads/testing/fake-ads-store.ts`), which compares values as MongoDB
 *   does and never casts: an ObjectId matches only an equal ObjectId.
 * - Every collection keeps MongoDB's unique `_id`; the line store also keeps
 *   the schema's partial unique key on `user_id` and
 *   `idempotency_key` and answers a second line with the store's own
 *   `E11000` error (code 11000). `create` validates and casts the document
 *   through the real WalletAdjustment schema on an unconnected Mongoose,
 *   so a document the schema refuses fails with its `ValidationError`, and
 *   stamps `createdAt`, `updatedAt` and `__v: 0` as Mongoose does.
 * - A marker write (`updateOne`) is atomic per row, stamps `updatedAt` on a
 *   match (the Conversion schema has timestamps) and answers the driver's
 *   counts.
 * - A session's transaction keeps its writes apart until it commits: a call
 *   with the session reads and writes the run's copy, a call without one
 *   only committed rows, and a run that fails leaves nothing. The commit
 *   applies only the writes the run staged (each insert, each update's
 *   operators) onto the committed rows as they are then, so a row stored
 *   outside the run meanwhile stays, and a commit the unique key refuses
 *   applies none of them. Not modelled: a write conflict between two open
 *   runs on one row, which the real-MongoDB leg covers.
 * - Every call yields to the event loop first, so two calls started with
 *   `Promise.all` interleave as they do on a server.
 * - Each call is logged (`calls`) with its model, method, arguments and the
 *   chain after it; a session in the arguments is logged as `IN_THE_RUN`.
 */

type Doc = Record<string, unknown>;

export type PartnerReversalStoreKind =
  'conversions' | 'offers' | 'feeRates' | 'walletAdjustments' | 'users';

const KINDS: readonly PartnerReversalStoreKind[] = [
  'conversions',
  'offers',
  'feeRates',
  'walletAdjustments',
  'users',
];

/** What a session in a logged call's arguments is shown as. */
export const IN_THE_RUN = 'IN_THE_RUN';

const BROKEN_MESSAGE = 'database unavailable';

/** Validates and casts a line through its schema; never connected. */
const LINE_SCHEMA = new mongoose.Mongoose().model(
  WalletAdjustment.name,
  WalletAdjustmentSchema,
);

const nonEmptyString = (value: unknown) =>
  typeof value === 'string' && value > '';

function yieldTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function emptyCollection(
  kind: PartnerReversalStoreKind,
  clock: () => Date,
): FakeCollection {
  return new FakeCollection(
    kind,
    [
      // MongoDB's own unique index on `_id`, on every collection: a row with
      // another row's `_id` is refused with code 11000, as the real store does.
      { name: '_id_', fields: ['_id'] },
      ...(kind === 'walletAdjustments'
        ? [
            {
              name: 'uniq_wallet_adjustment_user_command',
              fields: ['user_id', 'idempotency_key'],
              partial: (doc: Doc) => nonEmptyString(doc.idempotency_key),
            },
          ]
        : []),
    ],
    clock,
  );
}

type Collections = Record<PartnerReversalStoreKind, FakeCollection>;

/** A write a run staged, kept to be applied when the run commits. */
type StagedWrite =
  | { op: 'insert'; kind: PartnerReversalStoreKind; doc: Doc }
  | {
      op: 'update';
      kind: PartnerReversalStoreKind;
      id: unknown;
      update: Doc;
      at: Date;
    };

/** Applies the operators the adapter sends (`$set`, `$unset`) to a stored row. */
function applyUpdate(row: Doc, update: Doc): void {
  for (const operator of Object.keys(update)) {
    const fields = (update as Record<string, Doc>)[operator];
    if (operator === '$set') Object.assign(row, fields);
    else if (operator === '$unset') {
      for (const field of Object.keys(fields)) delete row[field];
    } else {
      throw new Error(`fake partner reversal: update ${operator}`);
    }
  }
}

export type FakeCall = {
  model: string;
  method: string;
  args: unknown[];
  chain: string[];
};

/** A query: logs each chained call, runs when awaited. */
class FakeQuery<T> implements PromiseLike<T> {
  constructor(
    private readonly call: FakeCall,
    private readonly run: (lean: boolean) => T,
    private readonly chainable: readonly string[],
  ) {}

  private lean_ = false;

  lean(): this {
    if (!this.chainable.includes('lean')) {
      throw new Error(`fake partner reversal: ${this.call.method}().lean()`);
    }
    this.call.chain.push('lean');
    this.lean_ = true;
    return this;
  }

  async exec(): Promise<T> {
    this.call.chain.push('exec');
    return this.settle();
  }

  private async settle(): Promise<T> {
    await yieldTurn();
    return this.run(this.lean_);
  }

  then<R1 = T, R2 = never>(
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    this.call.chain.push('then');
    return this.settle().then(onFulfilled, onRejected);
  }
}

/**
 * A session; `pending` holds its transaction's copy of every collection
 * until it commits. A class instance, so Mongoose would not copy it
 * (lesson 2026-12-05-a-fake-session-must-be-a-class-instance).
 */
class FakePartnerReversalSession {
  pending: Collections | null = null;
  writes: StagedWrite[] = [];
  readonly transaction = { isActive: false };

  constructor(private readonly store: FakePartnerReversalStore) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = this.store.snapshot();
    this.writes = [];
    this.transaction.isActive = true;
    try {
      const result = await fn();
      this.store.commit(this.writes);
      return result;
    } finally {
      this.pending = null;
      this.writes = [];
      this.transaction.isActive = false;
    }
  }

  async endSession(): Promise<void> {
    this.pending = null;
  }
}

function only(options: unknown, allowed: readonly string[]): void {
  for (const key of Object.keys((options ?? {}) as Doc)) {
    if (!allowed.includes(key)) {
      throw new Error(`fake partner reversal: unsupported option ${key}`);
    }
  }
}

/** A projection of 1s, as MongoDB answers it: `_id` and the named fields. */
function project(row: Doc, projection: unknown): Doc {
  if (projection === undefined || projection === null) return { ...row };
  const fields = Object.entries(projection as Doc);
  if (fields.some(([, value]) => value !== 1)) {
    throw new Error('fake partner reversal: only inclusive projections');
  }
  const out: Doc = { _id: row._id };
  for (const [field] of fields) {
    if (row[field] !== undefined) out[field] = row[field];
  }
  return out;
}

function shown(value: unknown): unknown {
  if (value instanceof FakePartnerReversalSession) return IN_THE_RUN;
  if (Array.isArray(value)) return value.map(shown);
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value as Doc).map(([key, item]) => [key, shown(item)]),
    );
  }
  return value;
}

export class FakePartnerReversalStore {
  committed: Collections;
  readonly calls: FakeCall[] = [];

  constructor(private readonly clock: () => Date) {
    this.committed = this.empty();
  }

  private empty(): Collections {
    return Object.fromEntries(
      KINDS.map((kind) => [kind, emptyCollection(kind, this.clock)]),
    ) as Collections;
  }

  reset(): void {
    this.committed = this.empty();
    this.calls.length = 0;
  }

  snapshot(): Collections {
    const copy = this.empty();
    for (const kind of KINDS) {
      for (const doc of this.committed[kind].docs) {
        copy[kind].docs.push({ ...doc });
      }
    }
    return copy;
  }

  /**
   * Applies a run's staged writes to the committed rows as they are now.
   * They go onto a copy first, so a write the unique key or a missing row
   * refuses leaves every committed row as it was.
   */
  commit(writes: readonly StagedWrite[]): void {
    const next = this.snapshot();
    for (const write of writes) {
      const rows = next[write.kind];
      if (write.op === 'insert') {
        rows.insertRaw({ ...write.doc });
        continue;
      }
      const [found] = rows.find({ _id: write.id });
      if (!found) {
        throw new Error('fake partner reversal: the row is gone at commit');
      }
      applyUpdate(found, write.update);
      found.updatedAt = write.at;
    }
    this.committed = next;
  }

  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection = {
    startSession: async () => new FakePartnerReversalSession(this),
  };

  /** Stores rows as given, as the driver's `insertOne` does. */
  insert(kind: PartnerReversalStoreKind, rows: Doc[]): void {
    for (const row of rows) this.committed[kind].insertRaw({ ...row });
  }

  /** Stores rows as given inside a run's transaction. */
  insertInRun(
    session: unknown,
    kind: PartnerReversalStoreKind,
    rows: Doc[],
  ): void {
    for (const row of rows) this.insertAt({ session }, kind, row);
  }

  /** The committed rows of one collection, as stored. */
  rows(kind: PartnerReversalStoreKind): Doc[] {
    return this.committed[kind].docs.map((doc) => ({ ...doc }));
  }

  private log(model: string, method: string, args: unknown[]): FakeCall {
    const call: FakeCall = {
      model,
      method,
      args: args.map(shown),
      chain: [],
    };
    this.calls.push(call);
    return call;
  }

  /** Stores a row in the committed rows, or in the run's copy (staged for its commit). */
  private insertAt(
    options: unknown,
    kind: PartnerReversalStoreKind,
    row: Doc,
  ): Doc {
    const stored = this.sessionView(options)[kind].insertRaw({ ...row });
    const session = (options as { session?: unknown } | undefined)?.session;
    if (session instanceof FakePartnerReversalSession) {
      session.writes.push({ op: 'insert', kind, doc: { ...stored } });
    }
    return stored;
  }

  private sessionView(options: unknown): Collections {
    const session = (options as { session?: unknown } | undefined)?.session;
    if (session === undefined) return this.committed;
    if (!(session instanceof FakePartnerReversalSession) || !session.pending) {
      throw new Error('fake partner reversal: a session with no open run');
    }
    return session.pending;
  }

  private findOneOn(
    model: string,
    kind: PartnerReversalStoreKind,
    args: unknown[],
  ) {
    const [filter, projection, options] = args;
    if (args.length !== 0 && args.length !== 1 && args.length !== 3) {
      throw new Error(`fake partner reversal: ${model}.findOne arity`);
    }
    if (args.length === 3 && projection !== null) {
      throw new Error('fake partner reversal: findOne takes a null projection');
    }
    only(options, ['session']);
    const call = this.log(model, 'findOne', args);
    return new FakeQuery(
      call,
      (lean) => {
        if (!lean) throw new Error('fake partner reversal: findOne is lean');
        const [first] = this.sessionView(options)[kind].find(
          (filter ?? {}) as Doc,
        );
        return first ? { ...first } : null;
      },
      ['lean'],
    );
  }

  readonly conversionModel = {
    findOne: (...args: unknown[]) =>
      this.findOneOn('Conversion', 'conversions', args),
    updateOne: (...args: unknown[]) => {
      const [filter, update, options] = args;
      if (args.length !== 2 && args.length !== 3) {
        throw new Error('fake partner reversal: Conversion.updateOne arity');
      }
      if (args.length === 3 && options === undefined) {
        throw new Error('fake partner reversal: an options of undefined');
      }
      only(options, ['session']);
      const call = this.log('Conversion', 'updateOne', args);
      return new FakeQuery(call, () => {
        const rows = this.sessionView(options).conversions;
        const [found] = rows.find(filter as Doc);
        if (!found) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        applyUpdate(found, update as Doc);
        found.updatedAt = this.clock();
        const session = (options as { session?: unknown } | undefined)?.session;
        if (session instanceof FakePartnerReversalSession) {
          session.writes.push({
            op: 'update',
            kind: 'conversions',
            id: found._id,
            update: update as Doc,
            at: found.updatedAt as Date,
          });
        }
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      }, []);
    },
  };

  readonly feeRateModel = {
    findOne: (...args: unknown[]) =>
      this.findOneOn('FeeRate', 'feeRates', args),
  };

  readonly offerModel = {
    find: (...args: unknown[]) => {
      const [filter, projection, options] = args;
      if (args.length !== 2 && args.length !== 3) {
        throw new Error('fake partner reversal: Offer.find arity');
      }
      only(options, ['session']);
      const call = this.log('Offer', 'find', args);
      return new FakeQuery(
        call,
        (lean) => {
          if (!lean) throw new Error('fake partner reversal: find is lean');
          return this.sessionView(options)
            .offers.find(filter as Doc)
            .map((row) => project(row, projection));
        },
        ['lean'],
      );
    },
  };

  readonly userModel = {
    findById: (...args: unknown[]) => {
      const [id, projection, options] = args;
      if (args.length !== 3) {
        throw new Error('fake partner reversal: User.findById arity');
      }
      only(options, ['lean', 'session']);
      if ((options as Doc).lean !== true) {
        throw new Error('fake partner reversal: findById is lean');
      }
      const call = this.log('User', 'findById', args);
      return new FakeQuery(call, () => {
        const [found] = this.sessionView(options).users.find({ _id: id });
        return found ? project(found, projection) : null;
      }, []);
    },
  };

  readonly walletAdjustmentModel = {
    findOne: (...args: unknown[]) =>
      this.findOneOn('WalletAdjustment', 'walletAdjustments', args),
    create: async (...args: unknown[]) => {
      const [docs, options] = args;
      const inRun = args.length === 2;
      if (inRun ? !Array.isArray(docs) : Array.isArray(docs)) {
        throw new Error(
          'fake partner reversal: create(doc) alone, or create([doc], { session })',
        );
      }
      if (args.length !== 1 && args.length !== 2) {
        throw new Error('fake partner reversal: WalletAdjustment.create arity');
      }
      only(options, ['session']);
      this.log('WalletAdjustment', 'create', args);
      await yieldTurn();
      const list = (inRun ? docs : [docs]) as Doc[];
      const created: Doc[] = [];
      for (const doc of list) {
        const document = new LINE_SCHEMA(doc);
        await document.validate();
        const now = this.clock();
        const row = {
          ...(document.toObject() as unknown as Doc),
          createdAt: now,
          updatedAt: now,
          __v: 0,
        };
        created.push(this.insertAt(options, 'walletAdjustments', row));
      }
      return inRun ? created : created[0];
    },
  };

  /**
   * The line store whose next `create` meets `rival` first: the rival is
   * stored with the same options (in the same run when given a session,
   * committed otherwise), then the call goes on and meets the unique key.
   */
  racedLineModel(
    rival: Doc,
  ): FakePartnerReversalStore['walletAdjustmentModel'] {
    let raced = false;
    return {
      ...this.walletAdjustmentModel,
      create: async (...args: unknown[]) => {
        if (!raced) {
          raced = true;
          const options = args[1];
          this.insertAt(options, 'walletAdjustments', rival);
        }
        return this.walletAdjustmentModel.create(...args);
      },
    };
  }
}

/** A model whose every call fails, as a database that is down. */
export function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error(BROKEN_MESSAGE));
  const query: Record<string, unknown> = {
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy(
    {},
    {
      get: (_target, property) =>
        property === 'create' ? failure : () => query,
    },
  );
}
