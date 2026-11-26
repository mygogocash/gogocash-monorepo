import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { plainRows } from 'src/offer/offer-plain-rows';

import {
  PolicyPort,
  type PolicyContentRecord,
  type PolicyRow,
  type PolicyWrite,
} from '../policy.port';

/**
 * In-memory `PolicyPort` (#6462 Part 11) over the two collections
 * `MongoPolicyAdapter` reads and writes, `categories` and `policies`. The
 * port contract runs on it, so the CI unit suite, which skips the
 * replica-set specs, sees the same behaviour, and the service specs run on
 * it.
 *
 * Rows are kept as stored (ids of the store's own type, ObjectId) and leave
 * as plain rows through the adapter's own `plainRows`, every ObjectId as its
 * text. It casts nothing: an ObjectId matches only an equal ObjectId, so a
 * row that holds the id as text matches nothing. A category is active when
 * its `lifecycle_status` is `'active'` or absent (a stored `null` is not
 * absent). It keeps the unique keys MongoDB keeps: a category's `name` and
 * a policy's `category_id`, and the terms' `template_id` once
 * `holdTermsTemplate` asks for it. A write that breaks one fails with a store
 * error coded 11000, as MongoDB's does. A write stamps `updatedAt`, and an
 * insert also `createdAt` (the same instant) and `__v: 0`, as Mongoose does.
 *
 * Transactions (`transactions()`): a run reads a snapshot of the stored rows
 * taken when it starts, and its writes change only that snapshot until it
 * commits, when they are replayed on the stored rows in order; a run that
 * throws leaves the stored rows as they were. A read or write with `null`
 * goes to the stored rows at once, inside a run or not. A token works only
 * inside its own run of this store: after the run settles, or for a token
 * of another store, any use throws. A duplicate in a run poisons the token,
 * as `duplicateIn` does: the write throws `DuplicateKeyError`, any later use
 * of the token throws the same error, and the run rejects with it even when
 * `fn` swallowed it and returned, or when a store error followed; an error
 * of `fn`'s own reaches the caller unchanged. Runs do not overlap in the
 * specs and are not serialised.
 */

type Row = Record<string, unknown>;

type State = { categories: Row[]; policies: Row[] };

/** What a store and its broken views share: the rows, the open runs, the keys. */
type Core = {
  readonly state: State;
  readonly runs: WeakMap<TransactionToken, Run>;
  uniqueTermsTemplate: boolean;
};

type Run = {
  /** The run's snapshot of the stored rows. */
  readonly working: State;
  /** The run's writes, replayed on the stored rows when it commits. */
  readonly writes: Array<(state: State) => unknown>;
  poisoned?: DuplicateKeyError;
};

/** A store failure: it carries a numeric code, as a MongoDB error does. */
export class FakePolicyStoreError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'FakePolicyStoreError';
  }
}

const DUPLICATE_KEY = 11000;
const CONFLICTING_UPDATE = 40;
const STORE_DOWN = 6;

function isPlainObject(value: unknown): value is Row {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function clone<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => clone(item)) as T;
  if (isPlainObject(value)) {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) out[key] = clone(inner);
    return out as T;
  }
  return value;
}

/** The block as MongoDB stores it: a field left undefined is not stored. */
function storedBlock(block: PolicyContentRecord): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(block)) {
    if (value !== undefined) out[key] = clone(value);
  }
  return out;
}

function cloneState(state: State): State {
  return {
    categories: state.categories.map((row) => clone(row)),
    policies: state.policies.map((row) => clone(row)),
  };
}

/** Whether two stored values are the same key value, as an index reads them. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  return left === right;
}

function isActive(category: Row): boolean {
  return (
    !Object.prototype.hasOwnProperty.call(category, 'lifecycle_status') ||
    category.lifecycle_status === 'active'
  );
}

/** Missing or null sorts lowest, as BSON orders it; then dates by time. */
function updatedAtRank(row: Row): number {
  const value = row.updatedAt;
  if (value === undefined || value === null) return Number.NEGATIVE_INFINITY;
  if (value instanceof Date) return value.getTime();
  throw new Error('fake policy store: updatedAt of another type');
}

function plainRow(row: Row): PolicyRow {
  return plainRows([row])[0] as PolicyRow;
}

function termsTemplateOf(row: Row): unknown {
  const terms = row.terms;
  return isPlainObject(terms) ? terms.template_id : undefined;
}

class FakePolicyTransactions extends TransactionPort {
  constructor(private readonly store: FakePolicyStore) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    return this.store.runInTransaction(fn);
  }
}

export class FakePolicyStore extends PolicyPort {
  private broken: 'none' | 'all' | 'policies' = 'none';

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly core: Core = {
      state: { categories: [], policies: [] },
      runs: new WeakMap<TransactionToken, Run>(),
      uniqueTermsTemplate: false,
    },
  ) {
    super();
  }

  private get state(): State {
    return this.core.state;
  }

  /** The stored categories (committed), as stored. */
  get categories(): Row[] {
    return this.state.categories;
  }

  /** The stored policies (committed), as stored. */
  get policies(): Row[] {
    return this.state.policies;
  }

  reset(): void {
    this.state.categories.length = 0;
    this.state.policies.length = 0;
    this.core.uniqueTermsTemplate = false;
  }

  transactions(): TransactionPort {
    return new FakePolicyTransactions(this);
  }

  /** The same rows, every read and write failing as a store failure. */
  brokenPort(): FakePolicyStore {
    return this.view('all');
  }

  /** The same rows: categories answer, every policy read and write fails. */
  withFailingPolicies(): FakePolicyStore {
    return this.view('policies');
  }

  storeCategories(rows: Row[], tx: TransactionToken | null = null): void {
    for (const row of rows) {
      this.write(tx, (state) => {
        if (state.categories.some((stored) => stored.name === row.name)) {
          throw this.duplicate('categories', 'name');
        }
        state.categories.push(clone(row));
      });
    }
  }

  storePolicies(rows: Row[]): void {
    for (const row of rows) {
      this.write(null, (state) => {
        this.checkPolicyKeys(state, row, -1);
        state.policies.push(clone(row));
      });
    }
  }

  /**
   * A unique key on the terms' `template_id` from now until `reset`, and a
   * policy of another category that holds `templateId`.
   */
  holdTermsTemplate(templateId: string): void {
    this.core.uniqueTermsTemplate = true;
    this.storePolicies([
      {
        _id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        terms: {
          primary_locale: 'en',
          translations: { en: 'held' },
          template_id: templateId,
        },
        createdAt: this.now(),
        updatedAt: this.now(),
      },
    ]);
  }

  async activeCategoryExists(
    categoryId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const id = new Types.ObjectId(categoryId);
    const state = this.read(tx, 'categories');
    return state.categories.some(
      (row) => sameValue(row._id, id) && isActive(row),
    );
  }

  async categoryPolicy(categoryId: string): Promise<PolicyRow | null> {
    const id = new Types.ObjectId(categoryId);
    const row = this.read(null, 'policies').policies.find((stored) =>
      sameValue(stored.category_id, id),
    );
    return row ? plainRow(row) : null;
  }

  async activeCategoryPolicies(): Promise<PolicyRow[]> {
    const activeIds = this.read(null, 'categories')
      .categories.filter(isActive)
      .map((row) => row._id);
    if (activeIds.length === 0) return [];
    for (const id of activeIds) {
      if (!(id instanceof Types.ObjectId)) {
        throw new Error(
          'fake policy store: an active category id that is no ObjectId',
        );
      }
    }
    const rows = this.read(null, 'policies').policies.filter((row) =>
      activeIds.some((id) => sameValue(row.category_id, id)),
    );
    const sorted = rows
      .map((row, position) => ({ row, position }))
      .sort(
        (left, right) =>
          updatedAtRank(right.row) - updatedAtRank(left.row) ||
          left.position - right.position,
      )
      .map(({ row }) => row);
    return plainRows(sorted) as PolicyRow[];
  }

  async policyExists(
    categoryId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const id = new Types.ObjectId(categoryId);
    return this.read(tx, 'policies').policies.some((row) =>
      sameValue(row.category_id, id),
    );
  }

  async writePolicy(
    categoryId: string,
    write: PolicyWrite,
    tx: TransactionToken | null,
  ): Promise<PolicyRow | null> {
    const id = new Types.ObjectId(categoryId);
    if (
      (write.banner && write.clearBanner) ||
      (write.terms && write.clearTerms)
    ) {
      throw new FakePolicyStoreError(
        'fake policy store: a block set and cleared in one write',
        CONFLICTING_UPDATE,
      );
    }
    this.read(tx, 'policies');
    const now = this.now();
    const insertedId = new Types.ObjectId();
    const row = this.write(tx, (state) => {
      const index = state.policies.findIndex((stored) =>
        sameValue(stored.category_id, id),
      );
      if (index === -1 && !write.insert) return null;
      const next: Row =
        index === -1
          ? { _id: insertedId, category_id: id, createdAt: now, __v: 0 }
          : clone(state.policies[index]);
      if (write.banner) next.banner = storedBlock(write.banner);
      if (write.terms) next.terms = storedBlock(write.terms);
      if (write.clearBanner) delete next.banner;
      if (write.clearTerms) delete next.terms;
      next.updatedAt = now;
      this.checkPolicyKeys(state, next, index);
      if (index === -1) state.policies.push(next);
      else state.policies[index] = next;
      return next;
    });
    return row ? plainRow(row as Row) : null;
  }

  async deletePolicy(categoryId: string): Promise<boolean> {
    const id = new Types.ObjectId(categoryId);
    this.read(null, 'policies');
    return this.write(null, (state) => {
      const index = state.policies.findIndex((stored) =>
        sameValue(stored.category_id, id),
      );
      if (index === -1) return false;
      state.policies.splice(index, 1);
      return true;
    }) as boolean;
  }

  /** `TransactionPort.run` on this store (see the class comment). */
  async runInTransaction<T>(
    fn: (tx: TransactionToken) => Promise<T>,
  ): Promise<T> {
    const tx: TransactionToken = { kind: 'transaction-token' };
    const run: Run = { working: cloneState(this.state), writes: [] };
    this.core.runs.set(tx, run);
    try {
      let result: T;
      try {
        result = await fn(tx);
      } catch (error) {
        throw run.poisoned &&
          (error instanceof FakePolicyStoreError || error === run.poisoned)
          ? run.poisoned
          : error;
      }
      if (run.poisoned) throw run.poisoned;
      for (const replay of run.writes) replay(this.state);
      return result;
    } finally {
      this.core.runs.delete(tx);
    }
  }

  private view(broken: 'all' | 'policies'): FakePolicyStore {
    const view = new FakePolicyStore(this.now, this.core);
    view.broken = broken;
    return view;
  }

  private runOf(tx: TransactionToken): Run {
    const run = this.core.runs.get(tx);
    if (run?.poisoned) throw run.poisoned;
    if (!run) {
      throw new TypeError('not a transaction token of this fake policy store');
    }
    return run;
  }

  /** The rows a read sees: the run's snapshot with a token, else the stored rows. */
  private read(
    tx: TransactionToken | null,
    collection: 'categories' | 'policies',
  ): State {
    const state = tx ? this.runOf(tx).working : this.state;
    if (
      this.broken === 'all' ||
      (this.broken === 'policies' && collection === 'policies')
    ) {
      throw new FakePolicyStoreError(
        `fake policy store: ${collection} are down`,
        STORE_DOWN,
      );
    }
    return state;
  }

  /**
   * Applies a write: with a token to the run's snapshot, recorded for the
   * commit; with `null` to the stored rows. A duplicate in a run poisons it.
   */
  private write<T>(tx: TransactionToken | null, apply: (state: State) => T): T {
    if (!tx) return apply(this.state);
    const run = this.runOf(tx);
    try {
      const value = apply(run.working);
      run.writes.push(apply);
      return value;
    } catch (error) {
      if (
        error instanceof FakePolicyStoreError &&
        error.code === DUPLICATE_KEY
      ) {
        run.poisoned ??= new DuplicateKeyError(undefined, { cause: error });
        throw run.poisoned;
      }
      throw error;
    }
  }

  /** The policy's unique keys, against every other stored policy. */
  private checkPolicyKeys(state: State, row: Row, ownIndex: number): void {
    const others = state.policies.filter((_, index) => index !== ownIndex);
    if (others.some((other) => sameValue(other.category_id, row.category_id))) {
      throw this.duplicate('policies', 'category_id');
    }
    const template = termsTemplateOf(row);
    if (
      this.core.uniqueTermsTemplate &&
      typeof template === 'string' &&
      others.some((other) => termsTemplateOf(other) === template)
    ) {
      throw this.duplicate('policies', 'terms.template_id');
    }
  }

  private duplicate(collection: string, key: string): FakePolicyStoreError {
    return new FakePolicyStoreError(
      `fake policy store: E11000 duplicate key ${collection} ${key}`,
      DUPLICATE_KEY,
    );
  }
}
