import mongoose, { Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';

import type { OfferSaveStore } from '../admin-offer-save.port.contract';

/**
 * In-memory stand-ins for the two models `MongoAdminOfferSaveAdapter` holds
 * (Offer and BrandTermsVersion) and for the connection the real
 * `MongoTransactionAdapter` opens sessions on, so the REAL adapter and the
 * real transaction adapter run the port's contract in CI, where the
 * real-MongoDB specs skip (#6402 Part 43).
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method, any chain step it does not
 * send, and any argument more than the adapter passes:
 * - Offer: `findById(id)` with `session`, `select`, `read('primary')`,
 *   `lean` and `exec`, run by `exec` or awaited as it is;
 *   `findByIdAndUpdate(id, update, options)` with `exec`; and
 *   `findOneAndUpdate(filter, update, options)` with `lean` and `exec`. An
 *   update holds `$set` and `$unset` only, and a key set to `undefined` is
 *   dropped, as Mongoose drops it; the options hold `returnDocument:
 *   'after'` and `session` only. A write stamps `updatedAt`, as the schema's
 *   timestamps do.
 * - BrandTermsVersion: `create(rows)` or `create(rows, { session })`, the
 *   rows a list (Mongoose ignores the session of a single row). A row is
 *   built through the real schema (its id, defaults and casts, unknown
 *   fields dropped), then stamped `recorded_at` and given `__v: 0`.
 * - A lean read answers rows as stored; any other read answers documents
 *   hydrated through the real schema (its defaults and casts), as Mongoose's
 *   are, so the adapter's own `toObject()` runs as it does on MongoDB.
 * - An id is cast as Mongoose casts `_id`: an ObjectId stays, 24 hex
 *   characters in either case become one, and any other value fails the
 *   call when it runs. Every other filter value is compared as MongoDB
 *   compares it (`mongoFilterMatches`: a null matches a missing field, an id
 *   only an equal id).
 * - `_id` is unique in both stores, and `{ source, offer_id }` in `offers`,
 *   as the schema's index holds them: a write that would break one fails
 *   with MongoDB's duplicate key error (11000) and changes nothing.
 * - A read or write by one row takes the first match in the order rows were
 *   stored.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, and a callback that
 * throws leaves the stores as they were. Every call is kept in `calls`, in
 * the order made. A broken store fails every call when it runs.
 */

type Row = Record<string, unknown>;
type Store = Map<string, Row>;
type Stores = Record<OfferSaveStore, Store>;

const KINDS: readonly OfferSaveStore[] = ['offers', 'terms'];

export type FakeOfferSaveCall = {
  model: string;
  method: string;
  args: unknown[];
  chain: string[];
};

const STORE_DOWN = 'database unavailable';

/** A model stand-in refuses what the adapter never sends, loudly. */
function refuse(what: string): never {
  throw new Error(`the fake offer save models do not take ${what}`);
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

const castError = (value: unknown) =>
  Object.assign(
    new Error(`Cast to ObjectId failed for value "${String(value)}"`),
    { name: 'CastError' },
  );

/** Mongoose's `_id` cast: an ObjectId stays, 24 hex characters become one. */
function castId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return new Types.ObjectId(value.toLowerCase());
  }
  throw castError(value);
}

const keyOf = (id: unknown) => castId(id).toHexString();

/** Documents and new rows made through the real schemas, on a connection that never opens. */
let schemaModels:
  | { offers: mongoose.Model<Offer>; terms: mongoose.Model<BrandTermsVersion> }
  | undefined;
function models() {
  if (!schemaModels) {
    const connection = mongoose.createConnection();
    schemaModels = {
      offers: connection.model<Offer>(Offer.name, OfferSchema),
      terms: connection.model<BrandTermsVersion>(
        BrandTermsVersion.name,
        BrandTermsVersionSchema,
      ),
    };
  }
  return schemaModels;
}

/** A stored programme as a Mongoose read hydrates it: a document, not its own properties. */
function hydrated(row: Row): unknown {
  return models().offers.hydrate(copy(row));
}

/**
 * A stored programme as the offer schema reads it back: the hydrated
 * document's `toObject()`, with `minimize` as given.
 */
export function offerAsRead(row: Row, options: { minimize: boolean }): Row {
  return (
    models().offers.hydrate(copy(row)) as unknown as {
      toObject(options: { minimize: boolean }): Row;
    }
  ).toObject(options);
}

/** `_id` and the named fields the row stores, as a select of a space-separated list answers them. */
function projected(row: Row, select: string | undefined): Row {
  if (select === undefined) return copy(row);
  const wanted = select.split(' ').filter(Boolean);
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === '_id' || wanted.includes(key)) out[key] = copy(value);
  }
  return out;
}

class FakeSession {
  private staged: Stores | null = null;
  active = false;
  touched: Record<OfferSaveStore, Set<string>> | null = null;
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
    this.touched = { offers: new Set(), terms: new Set() };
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
const IN_THE_RUN = '<the run session>';

const DUPLICATE_KEY = (index: string) =>
  Object.assign(new Error(`E11000 duplicate key error index: ${index}`), {
    name: 'MongoServerError',
    code: 11000,
  });

/** Names a framework reads off a value to ask what it is, which a model stand-in answers with nothing. */
const PROBES = new Set([
  'then',
  'constructor',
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
  findById: ['session', 'select', 'read', 'lean', 'exec'],
  findByIdAndUpdate: ['exec'],
  findOneAndUpdate: ['lean', 'exec'],
};

export class FakeOfferSaveStore {
  readonly calls: FakeOfferSaveCall[] = [];
  private readonly committed: Stores = { offers: new Map(), terms: new Map() };

  readonly offerModel: unknown;
  readonly termsModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection: unknown;

  private constructor(private readonly down: boolean) {
    this.offerModel = this.offers();
    this.termsModel = this.terms();
    this.connection = {
      startSession: async () => new FakeSession(this.committed),
    };
  }

  static working(): FakeOfferSaveStore {
    return new FakeOfferSaveStore(false);
  }

  static broken(): FakeOfferSaveStore {
    return new FakeOfferSaveStore(true);
  }

  /** Empties the stores and the call log. */
  reset(): void {
    for (const kind of KINDS) this.committed[kind].clear();
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, outside any transaction, in the order given. */
  insert(kind: OfferSaveStore, rows: readonly Row[]): void {
    for (const row of rows) {
      this.assertUnique(kind, this.committed[kind], row, undefined);
      this.committed[kind].set(keyOf(row._id), copy(row));
    }
  }

  /** The committed rows of a store as stored, in the order stored. */
  rows(kind: OfferSaveStore): Row[] {
    return [...this.committed[kind].values()].map((row) => copy(row));
  }

  /** The store's rows a call sees: its transaction's when it carries one. */
  private view(kind: OfferSaveStore, session: unknown): Store {
    if (session !== undefined && !(session instanceof FakeSession)) {
      refuse(`a session that is not one of its own`);
    }
    return session instanceof FakeSession && session.pending
      ? session.pending[kind]
      : this.committed[kind];
  }

  private write(
    kind: OfferSaveStore,
    session: unknown,
    key: string,
    row: Row,
  ): void {
    const store = this.view(kind, session);
    store.set(key, row);
    if (session instanceof FakeSession && session.touched) {
      session.touched[kind].add(key);
    }
  }

  /** The store's unique indexes: `_id`, and `{ source, offer_id }` in `offers`. */
  private assertUnique(
    kind: OfferSaveStore,
    store: Store,
    row: Row,
    replacing: string | undefined,
  ): void {
    const key = keyOf(row._id);
    if (key !== replacing && store.has(key)) throw DUPLICATE_KEY('_id_');
    if (kind !== 'offers') return;
    const pair = JSON.stringify([row.source ?? null, row.offer_id ?? null]);
    for (const [other, stored] of store) {
      if (other === key) continue;
      if (
        JSON.stringify([stored.source ?? null, stored.offer_id ?? null]) ===
        pair
      ) {
        throw DUPLICATE_KEY('source_1_offer_id_1');
      }
    }
  }

  private failIfDown(): void {
    if (this.down) throw new Error(STORE_DOWN);
  }

  /** A model stand-in: only the named methods; framework probes read as nothing. */
  private model(name: string, methods: Record<string, unknown>): unknown {
    return new Proxy(methods, {
      get(target, key) {
        if (typeof key === 'string' && key in target) return target[key];
        if (typeof key !== 'string' || PROBES.has(key)) return undefined;
        return () => refuse(`${name}.${key}`);
      },
    });
  }

  /** A query: its chain steps are kept, and it runs at `exec` or when awaited. */
  private query(
    call: FakeOfferSaveCall,
    run: (steps: Map<string, unknown[]>) => unknown,
  ) {
    const steps = new Map<string, unknown[]>();
    const allowed = CHAINS[call.method];
    const go = async () => {
      this.failIfDown();
      return run(steps);
    };
    const query: Record<string, unknown> = {};
    for (const step of allowed) {
      if (step === 'exec') continue;
      query[step] = (...args: unknown[]) => {
        if (steps.has(step)) refuse(`a second ${step}`);
        // `lean()` takes nothing; `session`, `select` and `read` one value.
        const arity = step === 'lean' ? 0 : 1;
        if (args.length !== arity) {
          refuse(`${step} with ${args.length} arguments`);
        }
        if (step === 'read' && args[0] !== 'primary') {
          refuse(`read('${String(args[0])}')`);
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

  private log(model: string, method: string, args: unknown[]) {
    const call: FakeOfferSaveCall = {
      model,
      method,
      args: args.map((arg) =>
        arg instanceof FakeSession
          ? IN_THE_RUN
          : arg && typeof arg === 'object' && !Array.isArray(arg)
            ? Object.fromEntries(
                Object.entries(arg).map(([key, value]) => [
                  key,
                  value instanceof FakeSession ? IN_THE_RUN : value,
                ]),
              )
            : arg,
      ),
      chain: [],
    };
    this.calls.push(call);
    return call;
  }

  /** The update a write sends: `$set` (undefined keys dropped) and `$unset`, applied to a copy of the row. */
  private updated(row: Row, update: Row): Row {
    for (const key of Object.keys(update)) {
      if (key !== '$set' && key !== '$unset')
        refuse(`the update operator ${key}`);
    }
    const next = copy(row);
    for (const [field, value] of Object.entries(
      (update.$set as Row | undefined) ?? {},
    )) {
      if (value !== undefined) next[field] = copy(value);
    }
    for (const field of Object.keys((update.$unset as Row | undefined) ?? {})) {
      delete next[field];
    }
    next.updatedAt = new Date();
    return next;
  }

  private sessionOf(options: unknown): unknown {
    const given = (options ?? {}) as Row;
    for (const key of Object.keys(given)) {
      if (key !== 'returnDocument' && key !== 'session') {
        refuse(`the option ${key}`);
      }
    }
    if (given.returnDocument !== 'after') refuse('a write that answers before');
    return given.session;
  }

  private offers(): unknown {
    const first = (session: unknown, filter: Row): [string, Row] | undefined =>
      [...this.view('offers', session)].find(([, row]) =>
        mongoFilterMatches(row, filter),
      );
    return this.model('Offer', {
      findById: (...args: unknown[]) => {
        if (args.length !== 1) refuse(`findById with ${args.length} arguments`);
        const call = this.log('Offer', 'findById', args);
        return this.query(call, (steps) => {
          const session = steps.get('session')?.[0];
          const found = first(session, { _id: castId(args[0]) });
          if (!found) return null;
          const select = steps.get('select')?.[0] as string | undefined;
          const row = projected(found[1], select);
          return steps.has('lean') ? row : hydrated(row);
        });
      },
      findByIdAndUpdate: (...args: unknown[]) => {
        if (args.length !== 3) {
          refuse(`findByIdAndUpdate with ${args.length} arguments`);
        }
        const call = this.log('Offer', 'findByIdAndUpdate', args);
        return this.query(call, () => {
          const session = this.sessionOf(args[2]);
          const found = first(session, { _id: castId(args[0]) });
          if (!found) return null;
          const [key, row] = found;
          const next = this.updated(row, args[1] as Row);
          this.assertUnique('offers', this.view('offers', session), next, key);
          this.write('offers', session, key, next);
          return hydrated(next);
        });
      },
      findOneAndUpdate: (...args: unknown[]) => {
        if (args.length !== 3) {
          refuse(`findOneAndUpdate with ${args.length} arguments`);
        }
        const call = this.log('Offer', 'findOneAndUpdate', args);
        return this.query(call, (steps) => {
          const session = this.sessionOf(args[2]);
          const filter = { ...(args[0] as Row) };
          filter._id = castId(filter._id);
          const found = first(session, filter);
          if (!found) return null;
          const [key, row] = found;
          const next = this.updated(row, args[1] as Row);
          this.assertUnique('offers', this.view('offers', session), next, key);
          this.write('offers', session, key, next);
          return steps.has('lean') ? copy(next) : hydrated(next);
        });
      },
    });
  }

  private terms(): unknown {
    return this.model('BrandTermsVersion', {
      create: (...args: unknown[]) => {
        if (args.length < 1 || args.length > 2) {
          refuse(`create with ${args.length} arguments`);
        }
        if (!Array.isArray(args[0])) refuse('create of a single row');
        const options = (args[1] ?? {}) as Row;
        for (const key of Object.keys(options)) {
          if (key !== 'session') refuse(`the option ${key}`);
        }
        this.log('BrandTermsVersion', 'create', args);
        return (async () => {
          this.failIfDown();
          const session = options.session;
          const store = this.view('terms', session);
          const built: Row[] = [];
          for (const given of args[0] as Row[]) {
            const row = {
              ...(new (models().terms)(
                copy(given),
              ).toObject() as unknown as Row),
              recorded_at: new Date(),
              __v: 0,
            };
            this.assertUnique('terms', store, row, undefined);
            built.push(row);
          }
          for (const row of built) {
            this.write('terms', session, keyOf(row._id), row);
          }
          return built.map((row) => copy(row));
        })();
      },
    });
  }
}
