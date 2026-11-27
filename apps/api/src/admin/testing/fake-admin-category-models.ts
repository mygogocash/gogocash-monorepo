import mongoose, { Types } from 'mongoose';

import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the one model `MongoAdminCategoryAdapter` holds
 * (Category) and for the connection the real `MongoTransactionAdapter` opens
 * sessions on, so the REAL adapter and the real transaction adapter run the
 * port's contract in CI, where the real-MongoDB specs skip (#6402 Part 28).
 *
 * The model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method, any chain step it does not
 * send, and any argument more than the adapter passes:
 * - `findById(id)` with `read('primary')`, `lean` and `exec`, run by `exec`
 *   or awaited as it is;
 * - `findByIdAndUpdate(id, update, { returnDocument: 'after' })` with `exec`,
 *   the update a plain object of fields (Mongoose's implicit `$set`), and no
 *   session (the legacy save has none);
 * - `findOne(filter)` with `session` and `lean`, awaited as it is;
 * - `findOneAndUpdate(filter, { $set, $inc }, { returnDocument: 'after',
 *   session })` with `lean`, awaited as it is.
 *
 * Values are cast as Mongoose casts them through the real schema: an id as
 * `_id` is cast (an ObjectId stays, 24 hex characters in either case become
 * one, anything else fails the call when it runs); a filter's `revision` as
 * the schema's number (a text that cannot be one fails the call), and a
 * filter value that is `undefined` sent as `null`, as the driver serializes
 * it (Mongoose hands it on as it is): it matches only a field that is null
 * or missing, so a revision the active read did not find matches only a row
 * that stores none (probed on MongoDB 8.3.7, #6402 Part 28); each
 * written field through `Model.castObject` (a number image becomes text, a
 * field the schema lacks is not written), a key set to `undefined` dropped
 * and a key set to `null` written as `null`, as Mongoose's update cast keeps
 * it (`castObject` alone would drop it). `$inc` adds to the stored number. A
 * write stamps `updatedAt`, as the schema's timestamps do.
 * Every other filter value is compared as MongoDB compares it
 * (`mongoFilterMatches`: a null matches a missing field, an id only an equal
 * id, a text never a number).
 *
 * A lean read answers rows as stored; any other read answers documents
 * hydrated through the real schema (its defaults and casts), as Mongoose's
 * are, so the adapter's own `toObject()` runs as it does on MongoDB.
 *
 * `_id` and `name` are unique (a missing name is indexed as null, as MongoDB
 * indexes it), and `name_normalized` where it is text (the schema's partial
 * index): a write that would break one fails with MongoDB's duplicate key
 * error (11000) and changes nothing. A read or write by one row takes the
 * first match in the order rows were stored.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, and a callback that
 * throws leaves the store as it was. The session shows its open transaction
 * as the driver does (`transaction.isActive`), so a token bridged with
 * `mongoTokenFor` works on it. Every call is kept in `calls`, in the order
 * made. A broken store fails every call when it runs.
 */

type Row = Record<string, unknown>;
type Store = Map<string, Row>;

export type FakeCategoryCall = {
  method: string;
  args: unknown[];
  chain: string[];
};

const STORE_DOWN = 'database unavailable';

/** Whether `error` is the failure a broken store raises (and not, say, a bug of the adapter's own). */
export function isFakeStoreDown(error: unknown): boolean {
  return error instanceof Error && error.message === STORE_DOWN;
}

/** A model stand-in refuses what the adapter never sends, loudly. */
function refuse(what: string): never {
  throw new Error(`the fake category model does not take ${what}`);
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

/** The real Category model, on a connection that never opens: hydration and casts only. */
let schemaModel: mongoose.Model<Category> | undefined;
function categoryModel(): mongoose.Model<Category> {
  schemaModel ??= mongoose
    .createConnection()
    .model<Category>(Category.name, CategorySchema);
  return schemaModel;
}

/** A stored category as a Mongoose read hydrates it: a document. */
function hydrated(row: Row): unknown {
  return categoryModel().hydrate(copy(row));
}

/**
 * A stored category as the category schema reads it back: the hydrated
 * document's `toObject()` (its defaults, its casts, the fields it keeps).
 */
export function categoryAsRead(row: Row): Row {
  return (
    categoryModel().hydrate(copy(row)) as unknown as { toObject(): Row }
  ).toObject();
}

/** Each field cast as Mongoose casts a written path: undefined dropped, unknown fields dropped. */
function castFields(fields: Row): Row {
  const defined = Object.entries(fields).filter(
    ([, value]) => value !== undefined,
  );
  const cast = (
    categoryModel() as unknown as { castObject(value: Row): Row }
  ).castObject(
    Object.fromEntries(defined.filter(([, value]) => value !== null)),
  );
  const out: Row = {};
  for (const [key, value] of defined) {
    if (value === null) {
      // Mongoose keeps a null for a path of the schema, and drops a field the
      // schema lacks (strict), null or not.
      if (categoryModel().schema.path(key)) out[key] = null;
    } else if (key in cast) out[key] = cast[key];
  }
  return out;
}

class FakeSession {
  private staged: Store | null = null;
  /** The driver's open transaction: replaced on every start, as the driver replaces it. */
  transaction: { isActive: boolean } | undefined;
  touched: Set<string> | null = null;
  constructor(private readonly committed: Store) {}

  get active(): boolean {
    return this.transaction?.isActive === true;
  }

  /**
   * The transaction's rows: copied from the committed rows at its FIRST use,
   * as MongoDB takes a transaction's snapshot at its first operation.
   */
  get pending(): Store | null {
    if (!this.active) return null;
    this.staged ??= new Map(
      [...this.committed].map(([key, row]) => [key, copy(row)]),
    );
    return this.staged;
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.transaction = { isActive: true };
    this.staged = null;
    this.touched = new Set();
    try {
      const result = await fn();
      // Commit: the rows the transaction wrote become the store's rows.
      const staged = this.staged as Store | null;
      if (staged) {
        for (const key of this.touched) {
          const row = staged.get(key);
          if (row) this.committed.set(key, row);
          else this.committed.delete(key);
        }
      }
      return result;
    } finally {
      if (this.transaction) this.transaction.isActive = false;
      this.transaction = undefined;
      this.staged = null;
      this.touched = null;
    }
  }

  async endSession(): Promise<void> {
    if (this.transaction) this.transaction.isActive = false;
    this.transaction = undefined;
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
  findById: ['read', 'lean', 'exec'],
  findByIdAndUpdate: ['exec'],
  findOne: ['session', 'lean'],
  findOneAndUpdate: ['lean'],
};

export class FakeCategoryStore {
  readonly calls: FakeCategoryCall[] = [];
  private readonly committed: Store = new Map();

  readonly categoryModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection: unknown;

  private constructor(private readonly down: boolean) {
    this.categoryModel = this.categories();
    this.connection = {
      startSession: async () => new FakeSession(this.committed),
    };
  }

  static working(): FakeCategoryStore {
    return new FakeCategoryStore(false);
  }

  static broken(): FakeCategoryStore {
    return new FakeCategoryStore(true);
  }

  /** A session of this store's connection, for a spec that opens its own transaction. */
  async startSession(): Promise<FakeSession> {
    return new FakeSession(this.committed);
  }

  /** Empties the store and the call log. */
  reset(): void {
    this.committed.clear();
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, outside any transaction, in the order given. */
  insert(rows: readonly Row[]): void {
    for (const row of rows) {
      this.assertUnique(this.committed, row, undefined);
      this.committed.set(keyOf(row._id), copy(row));
    }
  }

  /** The committed rows as stored, in the order stored. */
  rows(): Row[] {
    return [...this.committed.values()].map((row) => copy(row));
  }

  /** The rows a call sees: its transaction's when it carries one. */
  private view(session: unknown): Store {
    if (session !== undefined && !(session instanceof FakeSession)) {
      refuse(`a session that is not one of its own`);
    }
    return session instanceof FakeSession && session.pending
      ? session.pending
      : this.committed;
  }

  private write(session: unknown, key: string, row: Row): void {
    this.view(session).set(key, row);
    if (session instanceof FakeSession && session.touched) {
      session.touched.add(key);
    }
  }

  /** The schema's unique indexes: `_id`, `name`, and `name_normalized` where it is text. */
  private assertUnique(
    store: Store,
    row: Row,
    replacing: string | undefined,
  ): void {
    const key = keyOf(row._id);
    if (key !== replacing && store.has(key)) throw DUPLICATE_KEY('_id_');
    for (const [other, stored] of store) {
      if (other === key) continue;
      if ((stored.name ?? null) === (row.name ?? null)) {
        throw DUPLICATE_KEY('name_1');
      }
      if (
        typeof row.name_normalized === 'string' &&
        stored.name_normalized === row.name_normalized
      ) {
        throw DUPLICATE_KEY('policy_category_name_normalized_v2');
      }
    }
  }

  private failIfDown(): void {
    if (this.down) throw new Error(STORE_DOWN);
  }

  /** A model stand-in: only the named methods; framework probes read as nothing. */
  private model(methods: Record<string, unknown>): unknown {
    return new Proxy(methods, {
      get(target, key) {
        if (typeof key === 'string' && key in target) return target[key];
        if (typeof key !== 'string' || PROBES.has(key)) return undefined;
        return () => refuse(`Category.${key}`);
      },
    });
  }

  /** A query: its chain steps are kept, and it runs at `exec` or when awaited. */
  private query(
    call: FakeCategoryCall,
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
        // `lean()` takes nothing; `session` and `read` one value.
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
    if (allowed.includes('exec')) {
      query.exec = (...args: unknown[]) => {
        if (args.length > 0) refuse('an argument to exec');
        call.chain.push('exec');
        return go();
      };
    }
    query.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => {
      call.chain.push('then');
      return go().then(onFulfilled, onRejected);
    };
    return query;
  }

  private log(method: string, args: unknown[]) {
    const call: FakeCategoryCall = {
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

  /** The options of a write: `returnDocument: 'after'`, and a session only where `withSession`. */
  private sessionOf(options: unknown, withSession: boolean): unknown {
    const given = (options ?? {}) as Row;
    for (const key of Object.keys(given)) {
      if (key === 'returnDocument') continue;
      if (key === 'session' && withSession) continue;
      refuse(`the option ${key}`);
    }
    if (given.returnDocument !== 'after') refuse('a write that answers before');
    return given.session;
  }

  /**
   * A filter as Mongoose casts it and the driver sends it: `_id` as an id,
   * `revision` as a number, and an `undefined` value as `null`.
   */
  private castFilter(filter: Row): Row {
    const out: Row = {};
    for (const [key, value] of Object.entries(filter)) {
      if (value === undefined) {
        if (key !== 'revision') refuse(`an undefined ${key} in a filter`);
        out.revision = null;
        continue;
      }
      if (key === '_id') out._id = castId(value);
      else if (key === 'revision')
        out.revision = castFields({ revision: value }).revision;
      else if (key === 'lifecycle_status') out.lifecycle_status = value;
      else refuse(`a filter on ${key}`);
    }
    return out;
  }

  private categories(): unknown {
    const first = (session: unknown, filter: Row): [string, Row] | undefined =>
      [...this.view(session)].find(([, row]) =>
        mongoFilterMatches(row, filter),
      );
    return this.model({
      findById: (...args: unknown[]) => {
        if (args.length !== 1) refuse(`findById with ${args.length} arguments`);
        const call = this.log('findById', args);
        return this.query(call, (steps) => {
          const found = first(undefined, { _id: castId(args[0]) });
          if (!found) return null;
          return steps.has('lean') ? copy(found[1]) : hydrated(found[1]);
        });
      },
      findByIdAndUpdate: (...args: unknown[]) => {
        if (args.length !== 3) {
          refuse(`findByIdAndUpdate with ${args.length} arguments`);
        }
        const call = this.log('findByIdAndUpdate', args);
        return this.query(call, () => {
          this.sessionOf(args[2], false);
          const update = args[1] as Row;
          for (const key of Object.keys(update)) {
            if (key.startsWith('$')) refuse(`the update operator ${key}`);
          }
          const found = first(undefined, { _id: castId(args[0]) });
          if (!found) return null;
          const [key, row] = found;
          const next = { ...copy(row), ...castFields(update) };
          next.updatedAt = new Date();
          this.assertUnique(this.committed, next, key);
          this.write(undefined, key, next);
          return hydrated(next);
        });
      },
      findOne: (...args: unknown[]) => {
        if (args.length !== 1) refuse(`findOne with ${args.length} arguments`);
        const call = this.log('findOne', args);
        return this.query(call, (steps) => {
          const session = steps.get('session')?.[0];
          if (!steps.has('lean')) refuse('a hydrated findOne');
          const found = first(session, this.castFilter(args[0] as Row));
          return found ? copy(found[1]) : null;
        });
      },
      findOneAndUpdate: (...args: unknown[]) => {
        if (args.length !== 3) {
          refuse(`findOneAndUpdate with ${args.length} arguments`);
        }
        const call = this.log('findOneAndUpdate', args);
        return this.query(call, (steps) => {
          if (!steps.has('lean')) refuse('a hydrated findOneAndUpdate');
          const session = this.sessionOf(args[2], true);
          const update = args[1] as Row;
          for (const key of Object.keys(update)) {
            if (key !== '$set' && key !== '$inc') {
              refuse(`the update operator ${key}`);
            }
          }
          const found = first(session, this.castFilter(args[0] as Row));
          if (!found) return null;
          const [key, row] = found;
          const next: Row = {
            ...copy(row),
            ...castFields((update.$set as Row | undefined) ?? {}),
          };
          for (const [field, by] of Object.entries(
            (update.$inc as Row | undefined) ?? {},
          )) {
            const stored = next[field];
            if (stored !== undefined && typeof stored !== 'number') {
              refuse(`$inc of a ${typeof stored} field`);
            }
            next[field] =
              ((stored as number | undefined) ?? 0) + (by as number);
          }
          next.updatedAt = new Date();
          this.assertUnique(this.view(session), next, key);
          this.write(session, key, next);
          return copy(next);
        });
      },
    });
  }
}
