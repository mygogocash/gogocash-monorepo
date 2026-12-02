import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the two models `MongoInvolveCatalogueSyncAdapter`
 * holds (Offer and FeeRate) and for the connection the real
 * `MongoTransactionAdapter` opens sessions on, so the REAL adapter and the
 * real transaction adapter run the port's contract in CI, where the
 * real-MongoDB spec skips (#6465 Part 9).
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method, chain step, option or update
 * operator:
 * - `Offer.findOne(filter)` with `select`, `session`, `lean` and `exec`, and
 *   `Offer.findOne(filter, projection)` with `lean`, run by `exec` or awaited.
 *   A projection names fields with `1`; a select is a space-separated list.
 *   Either answers `_id` and the named fields the row stores. A select that
 *   excludes a field (`-_id`) is refused: only a real store answers it.
 * - `Offer.find(filter)` with `select` and `lean`, awaited.
 * - `Offer.updateOne(filter, update, options)`, awaited. The update holds
 *   `$set` and `$setOnInsert`; the options `upsert` and `session`, or none
 *   (`undefined`). It changes the first row that matches. With `upsert` and
 *   no match it inserts one row: the filter's equality fields, then `$set`,
 *   then `$setOnInsert`, with a new id. It answers MongoDB's counts and the
 *   inserted id.
 * - `FeeRate.findOne()` with `lean`, awaited: the first fee row, or null.
 * - Every filter value is compared as MongoDB compares it
 *   (`mongoFilterMatches`). A filter's `_id` given as text is cast as
 *   Mongoose casts it.
 * - `_id` is unique, and so are `{ source, offer_id }` and `{ source,
 *   provider_external_id }` for a text `provider_external_id`, as the offer
 *   schema's indexes hold them: a write that would break one fails with
 *   MongoDB's duplicate key error (11000) and changes nothing.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, and a callback that
 * throws leaves the store as it was. A commit applies only the rows the
 * transaction wrote, so a write made outside it in the meantime stays; a row
 * the transaction wrote that was also changed outside it meanwhile is a write
 * conflict, which the fake refuses at the commit instead of choosing a winner.
 * A broken store fails every call when it runs. The schema's timestamps are not stamped: the contract leaves them out.
 */

type Row = Record<string, unknown>;
type Store = Map<string, Row>;

const STORE_DOWN = 'database unavailable';

function refuse(what: string): never {
  throw new Error(`the fake catalogue sync models do not take ${what}`);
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

const withCastId = (filter: Row): Row =>
  '_id' in filter ? { ...filter, _id: castId(filter._id) } : filter;

const DUPLICATE_KEY = (index: string) =>
  Object.assign(new Error(`E11000 duplicate key error index: ${index}`), {
    name: 'MongoServerError',
    code: 11000,
  });

const sameRow = (a: Row | undefined, b: Row | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

class FakeSession {
  private staged: Store | null = null;
  /** The committed rows as they were at the transaction's first use. */
  private base: Store | null = null;
  /** The keys of the rows the transaction wrote. */
  private written = new Set<string>();
  active = false;
  constructor(private readonly owner: FakeCatalogueSyncStore) {}

  /** The transaction's rows: copied from the committed rows at its first use. */
  get pending(): Store | null {
    if (!this.active) return null;
    if (!this.staged) {
      this.base = new Map(
        [...this.owner.committed].map(([key, row]) => [key, copy(row)]),
      );
      this.staged = new Map(
        [...this.base].map(([key, row]) => [key, copy(row)]),
      );
    }
    return this.staged;
  }

  /** Records that the transaction wrote the row under `key`. */
  wrote(key: string): void {
    this.written.add(key);
  }

  /** Applies the rows the transaction wrote, and only those, to the committed rows. */
  private commit(): void {
    if (!this.staged || !this.base) return;
    const { committed } = this.owner;
    for (const key of this.written) {
      if (!sameRow(committed.get(key), this.base.get(key))) {
        refuse('a transaction write to a row that was changed outside it');
      }
    }
    const next = new Map(committed);
    for (const key of this.written) {
      const row = this.staged.get(key);
      if (row) next.set(key, copy(row));
      else next.delete(key);
    }
    for (const key of this.written) {
      const row = next.get(key);
      if (row) this.owner.assertUnique(next, row, key);
    }
    this.owner.committed = next;
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.active = true;
    this.reset();
    try {
      const result = await fn();
      this.commit();
      return result;
    } finally {
      this.active = false;
      this.reset();
    }
  }

  private reset(): void {
    this.staged = null;
    this.base = null;
    this.written = new Set();
  }

  async endSession(): Promise<void> {
    this.active = false;
    this.reset();
  }
}

/** Names a framework reads off a value to ask what it is. */
const PROBES = new Set(['then', 'constructor', 'toJSON', 'asymmetricMatch']);

/** `_id` and the named fields the row stores. */
function projected(row: Row, names: readonly string[]): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === '_id' || names.includes(key)) out[key] = copy(value);
  }
  return out;
}

function selectNames(select: unknown): string[] {
  if (typeof select !== 'string') refuse('a select that is not a list');
  const names = select.split(/\s+/).filter(Boolean);
  const excluded = names.find((name) => name.startsWith('-'));
  if (excluded) refuse(`the select exclusion ${excluded}`);
  return names;
}

function projectionNames(projection: unknown): string[] {
  if (!projection || typeof projection !== 'object') refuse('a projection');
  return Object.entries(projection as Row).map(([key, value]) =>
    value === 1 ? key : refuse(`the projection ${key}: ${String(value)}`),
  );
}

/** The equality fields of a filter, which an upsert copies onto the row it inserts. */
function equalities(filter: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key.startsWith('$')) continue;
    const isOperator =
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Types.ObjectId) &&
      !(value instanceof Date) &&
      Object.keys(value).some((inner) => inner.startsWith('$'));
    if (!isOperator) out[key] = copy(value);
  }
  return out;
}

export class FakeCatalogueSyncStore {
  committed: Store = new Map();
  private feeRates: Row[] = [];

  readonly offerModel: unknown;
  readonly feeRateModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection: unknown;

  private constructor(private readonly down: boolean) {
    this.offerModel = this.offers();
    this.feeRateModel = this.fees();
    this.connection = { startSession: async () => new FakeSession(this) };
  }

  static working(): FakeCatalogueSyncStore {
    return new FakeCatalogueSyncStore(false);
  }

  static broken(): FakeCatalogueSyncStore {
    return new FakeCatalogueSyncStore(true);
  }

  reset(): void {
    this.committed = new Map();
    this.feeRates = [];
  }

  /** Stores programmes exactly as given, outside any transaction, in the order given. */
  insertOffers(rows: readonly Row[]): void {
    for (const row of rows) {
      this.assertUnique(this.committed, row, undefined);
      this.committed.set(keyOf(row._id), copy(row));
    }
  }

  insertFeeRates(rows: readonly Row[]): void {
    this.feeRates.push(...rows.map((row) => copy(row)));
  }

  /** The committed programmes as stored. */
  offerRows(): Row[] {
    return [...this.committed.values()].map((row) => copy(row));
  }

  private view(session: unknown): Store {
    if (session !== undefined && !(session instanceof FakeSession)) {
      refuse('a session that is not one of its own');
    }
    return session instanceof FakeSession && session.pending
      ? session.pending
      : this.committed;
  }

  /** `_id`, `{ source, offer_id }` and `{ source, provider_external_id }` (text only). */
  assertUnique(store: Store, row: Row, replacing?: string): void {
    const key = keyOf(row._id);
    if (key !== replacing && store.has(key)) throw DUPLICATE_KEY('_id_');
    const same = (a: unknown, b: unknown) =>
      JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    for (const [other, stored] of store) {
      if (other === key || other === replacing) continue;
      if (
        same(stored.source, row.source) &&
        same(stored.offer_id, row.offer_id)
      ) {
        throw DUPLICATE_KEY('source_1_offer_id_1');
      }
      if (
        typeof row.provider_external_id === 'string' &&
        typeof stored.provider_external_id === 'string' &&
        same(stored.source, row.source) &&
        stored.provider_external_id === row.provider_external_id
      ) {
        throw DUPLICATE_KEY('offer_source_provider_external_identity_unique');
      }
    }
  }

  /** A write into a transaction's rows is recorded for its commit. */
  private noteWrite(session: unknown, store: Store, key: string): void {
    if (store !== this.committed && session instanceof FakeSession) {
      session.wrote(key);
    }
  }

  private failIfDown(): void {
    if (this.down) throw new Error(STORE_DOWN);
  }

  private model(name: string, methods: Row): unknown {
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
    allowed: readonly string[],
    run: (steps: Map<string, unknown[]>) => unknown,
  ): Row {
    const steps = new Map<string, unknown[]>();
    const go = async () => {
      this.failIfDown();
      return run(steps);
    };
    const query: Row = {};
    for (const step of allowed) {
      if (step === 'exec') {
        query.exec = (...args: unknown[]) =>
          args.length > 0 ? refuse('an argument to exec') : go();
        continue;
      }
      query[step] = (...args: unknown[]) => {
        if (steps.has(step)) refuse(`a second ${step}`);
        const arity = step === 'lean' ? 0 : 1;
        if (args.length !== arity)
          refuse(`${step} with ${args.length} arguments`);
        steps.set(step, args);
        return query;
      };
    }
    query.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => go().then(onFulfilled, onRejected);
    return query;
  }

  private offers(): unknown {
    const matches = (session: unknown, filter: Row): Array<[string, Row]> =>
      [...this.view(session)].filter(([, row]) =>
        mongoFilterMatches(row, withCastId(filter)),
      );
    return this.model('Offer', {
      findOne: (...args: unknown[]) => {
        if (args.length < 1 || args.length > 2) {
          refuse(`findOne with ${args.length} arguments`);
        }
        const filter = args[0] as Row;
        const withProjection = args.length === 2;
        const chain = withProjection
          ? ['lean']
          : ['select', 'session', 'lean', 'exec'];
        return this.query(chain, (steps) => {
          if (!steps.has('lean')) refuse('a hydrated read');
          const session = steps.get('session')?.[0];
          const found = matches(session, filter)[0];
          if (!found) return null;
          const names = withProjection
            ? projectionNames(args[1])
            : steps.has('select')
              ? selectNames(steps.get('select')![0])
              : refuse('a read with no select');
          return projected(found[1], names);
        });
      },
      find: (...args: unknown[]) => {
        if (args.length !== 1) refuse(`find with ${args.length} arguments`);
        return this.query(['select', 'lean'], (steps) => {
          if (!steps.has('lean')) refuse('a hydrated read');
          const names = selectNames(steps.get('select')?.[0]);
          return matches(undefined, args[0] as Row).map(([, row]) =>
            projected(row, names),
          );
        });
      },
      updateOne: (...args: unknown[]) => {
        if (args.length !== 3)
          refuse(`updateOne with ${args.length} arguments`);
        const [filter, update, options] = args as [Row, Row, Row | undefined];
        for (const key of Object.keys(options ?? {})) {
          if (key !== 'upsert' && key !== 'session')
            refuse(`the option ${key}`);
        }
        for (const key of Object.keys(update)) {
          if (key !== '$set' && key !== '$setOnInsert') {
            refuse(`the update operator ${key}`);
          }
        }
        return this.query([], () => {
          const session = options?.session;
          const store = this.view(session);
          const found = matches(session, filter)[0];
          const set = (update.$set as Row | undefined) ?? {};
          if (found) {
            const [key, row] = found;
            const next = { ...copy(row), ...copy(set) };
            this.assertUnique(store, next, key);
            store.set(key, next);
            this.noteWrite(session, store, key);
            return {
              acknowledged: true,
              matchedCount: 1,
              modifiedCount: 1,
              upsertedCount: 0,
              upsertedId: null,
            };
          }
          if (options?.upsert !== true) {
            return {
              acknowledged: true,
              matchedCount: 0,
              modifiedCount: 0,
              upsertedCount: 0,
              upsertedId: null,
            };
          }
          const id = new Types.ObjectId();
          const row: Row = {
            ...equalities(withCastId(filter)),
            ...copy(set),
            ...copy((update.$setOnInsert as Row | undefined) ?? {}),
            _id: id,
          };
          this.assertUnique(store, row);
          store.set(id.toHexString(), row);
          this.noteWrite(session, store, id.toHexString());
          return {
            acknowledged: true,
            matchedCount: 0,
            modifiedCount: 0,
            upsertedCount: 1,
            upsertedId: id,
          };
        });
      },
    });
  }

  private fees(): unknown {
    return this.model('FeeRate', {
      findOne: (...args: unknown[]) => {
        if (args.length !== 0) refuse(`findOne with ${args.length} arguments`);
        return this.query(['lean'], (steps) => {
          if (!steps.has('lean')) refuse('a hydrated read');
          return this.feeRates[0] ? copy(this.feeRates[0]) : null;
        });
      },
    });
  }
}
