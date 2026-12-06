import mongoose, { Types } from 'mongoose';

import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';

import type { AdminMoneyStore } from '../admin-money.port.contract';

/**
 * In-memory stand-ins for the two models `MongoAdminMoneyAdapter` holds
 * (FeeRate and BrandTermsVersion) and for the connection the real
 * `MongoTransactionAdapter` opens sessions on, so the REAL adapter and the
 * real transaction adapter run the port's contract in CI, where the
 * real-MongoDB specs skip (#6405 Part 32).
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method, any chain step it does not
 * send, and any argument more than the adapter passes:
 * - FeeRate (each call logged, `new` and `save` as two): `find()` with `exec`; `findOne()` or `findOne(filter)` with
 *   `select`, `session`, `lean` and `exec`, run by `exec` or awaited as it
 *   is; `findOneAndUpdate(filter, { $set }, { upsert: true, returnDocument:
 *   'after', session })` with `exec`; and `new FeeRate(fields)` then
 *   `save({ session })`. A filter holds `_id` only.
 * - BrandTermsVersion: `create(rows, { session })`, the rows a list
 *   (Mongoose ignores the session of a single row).
 * - The schema decides as Mongoose does: a save or a create is built and
 *   validated through the real schema (its id, defaults, casts and checks:
 *   a refused row rejects with Mongoose's own ValidationError and nothing is
 *   stored), then stamped (`createdAt` and `updatedAt`, or `recorded_at`)
 *   and given `__v: 0`. The update casts each `$set` field with the schema
 *   (`castObject`) and runs no check, stamps `updatedAt`, and on an upsert
 *   builds the row through the schema (its defaults) and stamps `createdAt`.
 * - A lean read answers rows as stored; any other read answers documents
 *   hydrated through the real schema, as Mongoose's are, so the adapter's
 *   own `toObject()` runs as it does on MongoDB.
 * - `_id` is unique in both stores, and so is a fee record's `system` after
 *   `uniqueSystemKey()` (a key only the contract adds), until `reset()`: a
 *   write that would break one fails with MongoDB's duplicate key error
 *   (11000) and changes nothing.
 * - A read by one row takes the first in the order rows were stored.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, and a callback that
 * throws leaves the stores as they were. Every call is kept in `calls`, in
 * the order made. A broken store fails every call when it runs.
 */

type Row = Record<string, unknown>;
type Store = Map<string, Row>;
type Stores = Record<AdminMoneyStore, Store>;

const KINDS: readonly AdminMoneyStore[] = ['feeRates', 'terms'];

export type FakeAdminMoneyCall = {
  model: string;
  method: string;
  args: unknown[];
  chain: string[];
};

const STORE_DOWN = 'database unavailable';

/** A model stand-in refuses what the adapter never sends, loudly. */
function refuse(what: string): never {
  throw new Error(`the fake admin money models do not take ${what}`);
}

/** A deep copy: plain objects and lists copied, ObjectIds and dates kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

/** Mongoose's `_id` cast: an ObjectId stays, 24 hex characters become one. */
function castId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return new Types.ObjectId(value.toLowerCase());
  }
  throw Object.assign(
    new Error(`Cast to ObjectId failed for value "${String(value)}"`),
    { name: 'CastError' },
  );
}

const keyOf = (id: unknown) => castId(id).toHexString();

/** Documents and new rows made through the real schemas, on a connection that never opens. */
let schemaModels:
  | {
      feeRates: mongoose.Model<FeeRate>;
      terms: mongoose.Model<BrandTermsVersion>;
    }
  | undefined;
function models() {
  if (!schemaModels) {
    const connection = mongoose.createConnection();
    schemaModels = {
      feeRates: connection.model<FeeRate>(FeeRate.name, FeeRateSchema),
      terms: connection.model<BrandTermsVersion>(
        BrandTermsVersion.name,
        BrandTermsVersionSchema,
      ),
    };
  }
  return schemaModels;
}

/** A stored fee record as a Mongoose read hydrates it: a document, not its own properties. */
function hydrated(row: Row): unknown {
  return models().feeRates.hydrate(copy(row));
}

/**
 * A stored fee record as the fee schema reads it back: the hydrated
 * document's `toObject()`.
 */
export function feeRateAsRead(row: Row): Row {
  return (
    models().feeRates.hydrate(copy(row)) as unknown as { toObject(): Row }
  ).toObject();
}

/** A built document as the row the store keeps: plain, every value as built. */
function builtRow(document: unknown): Row {
  return (document as { toObject(): Row }).toObject();
}

class FakeSession {
  private staged: Stores | null = null;
  active = false;
  touched: Record<AdminMoneyStore, Set<string>> | null = null;
  constructor(private readonly committed: Stores) {}

  /**
   * The transaction's rows: copied from the committed rows at its FIRST use,
   * as MongoDB takes a transaction's snapshot at its first operation.
   */
  get pending(): Stores | null {
    if (!this.active) return null;
    this.staged ??= Object.fromEntries(
      KINDS.map((kind) => [
        kind,
        new Map(
          [...this.committed[kind]].map(([key, row]) => [key, copy(row)]),
        ),
      ]),
    ) as Stores;
    return this.staged;
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.active = true;
    this.staged = null;
    this.touched = { feeRates: new Set(), terms: new Set() };
    try {
      const result = await fn();
      // Commit: the rows the transaction wrote become the stores' rows.
      const staged = this.staged as Stores | null;
      if (staged) {
        for (const kind of KINDS) {
          for (const key of this.touched[kind]) {
            const row = staged[kind].get(key);
            if (row) this.committed[kind].set(key, row);
            else this.committed[kind].delete(key);
          }
        }
      }
      return result;
    } finally {
      this.active = false;
      this.staged = null;
      this.touched = null;
    }
  }

  async endSession(): Promise<void> {
    this.active = false;
    this.staged = null;
  }
}

/** How a session shows in a call's arguments. */
export const IN_THE_RUN = '<the run session>';

const DUPLICATE_KEY = (index = '_id_') =>
  Object.assign(new Error(`E11000 duplicate key error index: ${index}`), {
    name: 'MongoServerError',
    code: 11000,
  });

/** Names a framework reads off a value to ask what it is, which a model stand-in answers with nothing. */
const PROBES = new Set([
  'then',
  'constructor',
  'prototype',
  'name',
  'length',
  'toJSON',
  'asymmetricMatch',
  '$$typeof',
  'nodeType',
  'onModuleInit',
  'onModuleDestroy',
  'onApplicationBootstrap',
  'onApplicationShutdown',
  'beforeApplicationShutdown',
]);

/** The chain steps each call takes. */
const CHAINS: Record<string, readonly string[]> = {
  find: ['exec'],
  findOne: ['select', 'session', 'lean', 'exec'],
  findOneAndUpdate: ['exec'],
};

export class FakeAdminMoneyStore {
  readonly calls: FakeAdminMoneyCall[] = [];
  private readonly committed: Stores = {
    feeRates: new Map(),
    terms: new Map(),
  };

  readonly feeRateModel: unknown;
  readonly termsModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection: unknown;

  private constructor(private readonly down: boolean) {
    this.feeRateModel = this.feeRates();
    this.termsModel = this.terms();
    this.connection = {
      startSession: async () => new FakeSession(this.committed),
    };
  }

  static working(): FakeAdminMoneyStore {
    return new FakeAdminMoneyStore(false);
  }

  static broken(): FakeAdminMoneyStore {
    return new FakeAdminMoneyStore(true);
  }

  /** Makes `system` unique among the fee records until the next `reset`. */
  private uniqueSystem = false;

  /** Empties the stores and the call log, and drops the `system` key. */
  reset(): void {
    for (const kind of KINDS) this.committed[kind].clear();
    this.calls.length = 0;
    this.uniqueSystem = false;
  }

  /** The contract's test-only unique key on a fee record's `system`. */
  uniqueSystemKey(): void {
    this.uniqueSystem = true;
  }

  /** Stores rows exactly as given, outside any transaction, in the order given. */
  insert(kind: AdminMoneyStore, rows: readonly Row[]): void {
    for (const row of rows) {
      const key = keyOf(row._id);
      if (this.committed[kind].has(key)) throw DUPLICATE_KEY();
      this.committed[kind].set(key, copy(row));
    }
  }

  /** The committed rows of a store as stored, in the order stored. */
  rows(kind: AdminMoneyStore): Row[] {
    return [...this.committed[kind].values()].map((row) => copy(row));
  }

  /** The store's rows a call sees: its transaction's when it carries one. */
  private view(kind: AdminMoneyStore, session: unknown): Store {
    if (session !== undefined && !(session instanceof FakeSession)) {
      refuse('a session that is not one of its own');
    }
    return session instanceof FakeSession && session.pending
      ? session.pending[kind]
      : this.committed[kind];
  }

  /** Writes one row; `fresh` refuses an `_id` the store already holds. */
  private write(
    kind: AdminMoneyStore,
    session: unknown,
    key: string,
    row: Row,
    fresh: boolean,
  ): void {
    const store = this.view(kind, session);
    if (fresh && store.has(key)) throw DUPLICATE_KEY();
    if (
      kind === 'feeRates' &&
      this.uniqueSystem &&
      row.system !== undefined &&
      [...store].some(
        ([other, kept]) => other !== key && kept.system === row.system,
      )
    ) {
      throw DUPLICATE_KEY('system_1');
    }
    store.set(key, row);
    if (session instanceof FakeSession && session.touched) {
      session.touched[kind].add(key);
    }
  }

  private failIfDown(): void {
    if (this.down) throw new Error(STORE_DOWN);
  }

  /** A model stand-in: only the named methods; framework probes read as nothing. */
  private model(
    name: string,
    methods: Record<string, unknown>,
    construct?: (args: unknown[]) => object,
  ): unknown {
    const target = Object.assign(function model() {}, methods);
    return new Proxy(target, {
      get(on, key) {
        if (typeof key === 'string' && key in methods) return methods[key];
        if (typeof key !== 'string' || PROBES.has(key)) return undefined;
        return () => refuse(`${name}.${key}`);
      },
      apply() {
        return refuse(`${name} called as a function`);
      },
      construct(_on, args) {
        return construct ? construct(args) : refuse(`new ${name}`);
      },
    });
  }

  private log(model: string, method: string, args: unknown[]) {
    const shown = (value: unknown): unknown =>
      value instanceof FakeSession ? IN_THE_RUN : value;
    const call: FakeAdminMoneyCall = {
      model,
      method,
      args: args.map((arg) =>
        arg && typeof arg === 'object' && !Array.isArray(arg)
          ? arg instanceof FakeSession
            ? IN_THE_RUN
            : arg instanceof Types.ObjectId
              ? arg
              : Object.fromEntries(
                  Object.entries(arg).map(([key, value]) => [
                    key,
                    shown(value),
                  ]),
                )
          : arg,
      ),
      chain: [],
    };
    this.calls.push(call);
    return call;
  }

  /** A query: its chain steps are kept, and it runs at `exec` or when awaited. */
  private query(
    call: FakeAdminMoneyCall,
    run: (steps: Map<string, unknown[]>) => unknown,
  ) {
    const steps = new Map<string, unknown[]>();
    const go = async () => {
      this.failIfDown();
      return run(steps);
    };
    const query: Record<string, unknown> = {};
    for (const step of CHAINS[call.method]) {
      if (step === 'exec') continue;
      query[step] = (...args: unknown[]) => {
        if (steps.has(step)) refuse(`a second ${step}`);
        // `lean()` takes nothing; `select` and `session` one value.
        const arity = step === 'lean' ? 0 : 1;
        if (args.length !== arity) {
          refuse(`${step} with ${args.length} arguments`);
        }
        if (step === 'select' && typeof args[0] !== 'string') {
          refuse('a select that is not a field list');
        }
        call.chain.push(step);
        steps.set(step, args);
        return query;
      };
    }
    query.exec = (...args: unknown[]) => {
      if (args.length > 0) refuse('an argument to exec');
      call.chain.push('exec');
      return go();
    };
    query.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => {
      call.chain.push('then');
      return go().then(onFulfilled, onRejected);
    };
    return query;
  }

  /** A filter of `_id` only, cast as Mongoose casts it; none matches every row. */
  private idOf(filter: unknown): string | undefined {
    if (filter === undefined) return undefined;
    const keys = Object.keys(filter as Row);
    if (keys.length !== 1 || keys[0] !== '_id') {
      refuse(`the filter ${JSON.stringify(filter)}`);
    }
    return keyOf((filter as Row)._id);
  }

  private first(session: unknown, filter: unknown): Row | undefined {
    const id = this.idOf(filter);
    const store = this.view('feeRates', session);
    if (id !== undefined) return store.get(id);
    return store.values().next().value;
  }

  private feeRates(): unknown {
    return this.model(
      'FeeRate',
      {
        find: (...args: unknown[]) => {
          if (args.length !== 0) refuse(`find with ${args.length} arguments`);
          const call = this.log('FeeRate', 'find', args);
          return this.query(call, () =>
            [...this.view('feeRates', undefined).values()].map((row) =>
              hydrated(row),
            ),
          );
        },
        findOne: (...args: unknown[]) => {
          if (args.length > 1) refuse(`findOne with ${args.length} arguments`);
          const call = this.log('FeeRate', 'findOne', args);
          return this.query(call, (steps) => {
            const found = this.first(steps.get('session')?.[0], args[0]);
            if (!found) return null;
            const select = steps.get('select')?.[0] as string | undefined;
            const row =
              select === undefined ? copy(found) : projected(found, select);
            return steps.has('lean') ? row : hydrated(row);
          });
        },
        findOneAndUpdate: (...args: unknown[]) => {
          if (args.length !== 3) {
            refuse(`findOneAndUpdate with ${args.length} arguments`);
          }
          const call = this.log('FeeRate', 'findOneAndUpdate', args);
          return this.query(call, () => {
            const options = args[2] as Row;
            for (const key of Object.keys(options)) {
              if (!['upsert', 'returnDocument', 'session'].includes(key)) {
                refuse(`the option ${key}`);
              }
            }
            if (options.upsert !== true)
              refuse('an update that does not upsert');
            if (options.returnDocument !== 'after') {
              refuse('a write that answers before');
            }
            const update = args[1] as Row;
            for (const key of Object.keys(update)) {
              if (key !== '$set') refuse(`the update operator ${key}`);
            }
            const set = models().feeRates.castObject(
              copy(update.$set as Row),
            ) as unknown as Row;
            const session = options.session;
            const id = this.idOf(args[0]) as string;
            const found = this.first(session, args[0]);
            const now = new Date();
            const next: Row = found
              ? { ...copy(found), ...set, updatedAt: now }
              : {
                  ...builtRow(
                    new (models().feeRates)({ _id: castId(id), ...set }),
                  ),
                  createdAt: now,
                  updatedAt: now,
                };
            this.write('feeRates', session, id, next, false);
            return hydrated(next);
          });
        },
      },
      (args) => this.newFeeRate(args),
    );
  }

  /** `new FeeRate(fields)`: a real schema document whose `save` stores it here. */
  private newFeeRate(args: unknown[]): object {
    if (args.length !== 1) refuse(`new FeeRate with ${args.length} arguments`);
    this.log('FeeRate', 'new', args);
    const document = new (models().feeRates)(copy(args[0] as Row));
    Object.defineProperty(document, 'save', {
      configurable: true,
      value: (...saveArgs: unknown[]) => {
        if (saveArgs.length !== 1) {
          refuse(`save with ${saveArgs.length} arguments`);
        }
        const options = saveArgs[0] as Row;
        for (const key of Object.keys(options)) {
          if (key !== 'session') refuse(`the save option ${key}`);
        }
        this.log('FeeRate', 'save', saveArgs);
        return (async () => {
          this.failIfDown();
          await document.validate();
          const now = new Date();
          const row: Row = {
            ...builtRow(document),
            createdAt: now,
            updatedAt: now,
            __v: 0,
          };
          this.write('feeRates', options.session, keyOf(row._id), row, true);
          return hydrated(row);
        })();
      },
    });
    return document;
  }

  private terms(): unknown {
    return this.model('BrandTermsVersion', {
      create: (...args: unknown[]) => {
        if (args.length !== 2) refuse(`create with ${args.length} arguments`);
        if (!Array.isArray(args[0])) refuse('create of a single row');
        const options = args[1] as Row;
        for (const key of Object.keys(options)) {
          if (key !== 'session') refuse(`the option ${key}`);
        }
        this.log('BrandTermsVersion', 'create', args);
        return (async () => {
          this.failIfDown();
          const built: Row[] = [];
          for (const given of args[0] as Row[]) {
            const document = new (models().terms)(copy(given));
            await document.validate();
            built.push({
              ...builtRow(document),
              recorded_at: new Date(),
              __v: 0,
            });
          }
          for (const row of built) {
            this.write('terms', options.session, keyOf(row._id), row, true);
          }
          return built.map((row) => copy(row));
        })();
      },
    });
  }
}

/** `_id` and the named fields the row stores, as a select of a space-separated list answers them. */
function projected(row: Row, select: string): Row {
  const wanted = select.split(' ').filter(Boolean);
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === '_id' || wanted.includes(key)) out[key] = copy(value);
  }
  return out;
}
