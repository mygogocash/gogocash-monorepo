import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { plainRows } from 'src/offer/offer-plain-rows';

import {
  PolicyAggregatePort,
  type PolicyAggregateAttemptClaim,
  type PolicyAggregateAttemptFence,
  type PolicyAggregateCategoryEdit,
  type PolicyAggregateCommandRow,
  type PolicyAggregateCommandUpload,
  type PolicyAggregateCompensationClaim,
  type PolicyAggregateCompensationRenewal,
  type PolicyAggregateLegacyCategoryName,
  type PolicyAggregateNewCategory,
  type PolicyAggregateNewCommand,
  type PolicyAggregatePolicyChange,
  type PolicyAggregateStoredRow,
  type PolicyAggregateUploadPlan,
} from '../policy-aggregate.port';
import type { PolicyTransactionCapability } from '../policy-transaction-capability';

/**
 * In-memory `PolicyAggregatePort` (#6462 Part 12) over the four collections
 * `MongoPolicyAggregateAdapter` reads and writes: `commands`
 * (`policy_lifecycle_commands`), `categories`, `policies` and `sources`
 * (`policy_category_sources`). The port contract runs on it, so the CI unit
 * suite, which skips the replica-set specs, sees the same behaviour, and the
 * service specs run on it.
 *
 * Rows are kept as stored (ids of the store's own type, ObjectId) and leave
 * as plain rows through `plainRows`, every ObjectId as its text. It casts
 * nothing: an ObjectId matches only an equal ObjectId, a string only an equal
 * string, a date only an equal or earlier date (`$lte`). A field is present
 * when the row holds it, a stored `null` included, as `$exists` reads it, so
 * a stored `null` lease has not run out and a stored `null` `upload_state`
 * carries media. Each method's filter is written out clause by clause, the
 * way the adapter's query reads.
 *
 * It keeps the unique keys MongoDB keeps: a command's `request_key`, a
 * category's `name` and its `name_normalized` when that is text, a policy's
 * `category_id`, and a source's `source` with its `source_key`. A write that
 * breaks one fails with a store error coded 11000, as MongoDB's does. A
 * command write stamps `updatedAt`, and a new command also `createdAt` (the
 * same instant), `operation: 'aggregate-save'` and `__v: 0`, as Mongoose
 * does.
 *
 * Transactions (`transactions()`): a run reads a snapshot of the stored rows
 * taken when it starts, and its writes change only that snapshot until it
 * commits, when they are replayed on the stored rows in order; a run that
 * throws leaves the stored rows as they were. A read or write with `null`
 * goes to the stored rows at once, inside a run or not. A token works only
 * inside its own run of this store: after the run settles, or for a token of
 * another store, any use throws. A duplicate in a run poisons the token, as
 * `duplicateIn` does: the write throws `DuplicateKeyError`, any later use of
 * the token throws the same error, and the run rejects with it even when
 * `fn` swallowed it and returned, or when a store error followed; an error
 * of `fn`'s own reaches the caller unchanged. Runs do not overlap in the
 * specs and are not serialised.
 */

type Row = Record<string, unknown>;

type CollectionName = 'commands' | 'categories' | 'policies' | 'sources';

type State = Record<CollectionName, Row[]>;

/** What a store and its broken views share: the rows and the open runs. */
type Core = {
  readonly state: State;
  readonly runs: WeakMap<TransactionToken, Run>;
  capability: PolicyTransactionCapability;
};

type Run = {
  /** The run's snapshot of the stored rows. */
  readonly working: State;
  /** The run's writes, replayed on the stored rows when it commits. */
  readonly writes: Array<(state: State) => unknown>;
  poisoned?: DuplicateKeyError;
};

/** A store failure: it carries a numeric code, as a MongoDB error does. */
class FakePolicyAggregateStoreError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'FakePolicyAggregateStoreError';
  }
}

const DUPLICATE_KEY = 11000;
const STORE_DOWN = 6;

const COLLECTIONS: readonly CollectionName[] = [
  'commands',
  'categories',
  'policies',
  'sources',
];

/** What a store that runs transactions answers, as a replica set does. */
const REPLICA_SET: PolicyTransactionCapability = {
  supported: true,
  topology: 'replica-set',
};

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

function cloneState(state: State): State {
  return {
    commands: state.commands.map((row) => clone(row)),
    categories: state.categories.map((row) => clone(row)),
    policies: state.policies.map((row) => clone(row)),
    sources: state.sources.map((row) => clone(row)),
  };
}

/** Whether two stored values are equal, as a MongoDB equality reads them. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  return left === right;
}

/** Whether the row holds the (dotted) path, a stored `null` included. */
function has(row: Row, path: string): boolean {
  let current: unknown = row;
  for (const part of path.split('.')) {
    if (!isPlainObject(current)) return false;
    if (!Object.prototype.hasOwnProperty.call(current, part)) return false;
    current = current[part];
  }
  return true;
}

/** `lease_expires_at` at or before `now` (`$lte`, dates only), or absent. */
function leaseRanOut(row: Row, now: Date): boolean {
  if (!has(row, 'lease_expires_at')) return true;
  const lease = row.lease_expires_at;
  return lease instanceof Date && lease.getTime() <= now.getTime();
}

/** Stores neither `planned_asset.object_key` nor `upload_state`. */
function carriesNoMedia(row: Row): boolean {
  return !has(row, 'planned_asset.object_key') && !has(row, 'upload_state');
}

/** Stores `planned_asset.object_key` or `upload_state`. */
function carriesMedia(row: Row): boolean {
  return has(row, 'planned_asset.object_key') || has(row, 'upload_state');
}

/** `lifecycle_status` is `'active'`, or absent (a stored `null` is not). */
function isActiveCategory(row: Row): boolean {
  return !has(row, 'lifecycle_status') || row.lifecycle_status === 'active';
}

/** The attempt's three fence values, each an equality. */
function matchesFence(row: Row, fence: PolicyAggregateAttemptFence): boolean {
  return (
    sameValue(row.request_key, fence.request_key) &&
    sameValue(row.payload_hash, fence.payload_hash) &&
    sameValue(row.attempt_token, fence.attempt_token)
  );
}

function setFields(row: Row, fields: Row): void {
  for (const [key, value] of Object.entries(fields)) row[key] = clone(value);
}

function unsetFields(row: Row, fields: readonly string[]): void {
  for (const field of fields) delete row[field];
}

function commandRow(row: Row): PolicyAggregateCommandRow {
  return plainRows([row])[0] as PolicyAggregateCommandRow;
}

function storedRow(row: Row): PolicyAggregateStoredRow {
  return plainRows([row])[0];
}

class FakePolicyAggregateTransactions extends TransactionPort {
  constructor(private readonly store: FakePolicyAggregateStore) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    return this.store.runInTransaction(fn);
  }
}

export class FakePolicyAggregateStore extends PolicyAggregatePort {
  private broken = false;

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly core: Core = {
      state: { commands: [], categories: [], policies: [], sources: [] },
      runs: new WeakMap<TransactionToken, Run>(),
      capability: REPLICA_SET,
    },
  ) {
    super();
  }

  private get state(): State {
    return this.core.state;
  }

  /** The stored commands (committed), as stored. */
  get commands(): Row[] {
    return this.state.commands;
  }

  /** The stored categories (committed), as stored. */
  get categories(): Row[] {
    return this.state.categories;
  }

  /** The stored sources (committed), as stored. */
  get sources(): Row[] {
    return this.state.sources;
  }

  /** The stored policies (committed), as stored. */
  get policies(): Row[] {
    return this.state.policies;
  }

  reset(): void {
    for (const collection of COLLECTIONS) this.state[collection].length = 0;
    this.core.capability = REPLICA_SET;
  }

  /** What `inspectTransactionCapability` answers from now until `reset`. */
  answerCapability(capability: PolicyTransactionCapability): void {
    this.core.capability = { ...capability };
  }

  transactions(): TransactionPort {
    return new FakePolicyAggregateTransactions(this);
  }

  /**
   * The same rows, every read and write failing as a store failure; the
   * capability probe answers unsupported, as a probe that cannot reach the
   * store does.
   */
  brokenPort(): FakePolicyAggregateStore {
    const view = new FakePolicyAggregateStore(this.now, this.core);
    view.broken = true;
    return view;
  }

  /** Stores rows as given, in this order: committed, or in the run with a token. */
  store(
    collection: CollectionName,
    rows: Row[],
    tx: TransactionToken | null = null,
  ): void {
    for (const row of rows) {
      this.write(tx, (state) => {
        this.checkKeys(state, collection, row, -1);
        state[collection].push(clone(row));
      });
    }
  }

  async inspectTransactionCapability(): Promise<PolicyTransactionCapability> {
    if (this.broken) {
      return {
        supported: false,
        topology: 'unavailable',
        reason:
          'MongoDB transaction capability check failed (FakePolicyAggregateStoreError)',
      };
    }
    return { ...this.core.capability };
  }

  async expiredCommands(
    now: Date,
    limit: number,
  ): Promise<PolicyAggregateCommandRow[]> {
    const rows = this.read(null).commands.filter(
      (row) =>
        (row.status === 'processing' || row.status === 'compensating') &&
        leaseRanOut(row, now),
    );
    return rows.slice(0, limit).map((row) => commandRow(row));
  }

  async commandByRequestKey(
    requestKey: string,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    const row = this.read(tx).commands.find((stored) =>
      sameValue(stored.request_key, requestKey),
    );
    return row ? commandRow(row) : null;
  }

  async createCommand(
    command: PolicyAggregateNewCommand,
    tx: TransactionToken,
  ): Promise<void> {
    this.read(tx);
    const now = this.now();
    const row: Row = {
      _id: new Types.ObjectId(),
      ...clone(command),
      category_id: new Types.ObjectId(command.category_id),
      operation: 'aggregate-save',
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };
    this.write(tx, (state) => {
      this.checkKeys(state, 'commands', row, -1);
      state.commands.push(clone(row));
    });
  }

  async failExpiredAttempt(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    lastError: string,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) =>
        matchesFence(row, fence) &&
        row.status === 'processing' &&
        leaseRanOut(row, now),
      (row) => {
        setFields(row, { status: 'failed', last_error: lastError });
        unsetFields(row, ['lease_expires_at']);
      },
    );
  }

  async reclaimExpiredAttempt(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    claim: PolicyAggregateAttemptClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) =>
        matchesFence(row, fence) &&
        row.status === 'processing' &&
        leaseRanOut(row, now) &&
        carriesNoMedia(row),
      (row) => {
        setFields(row, {
          attempt_token: claim.attempt_token,
          lease_expires_at: claim.lease_expires_at,
        });
        unsetFields(row, [
          'compensation_token',
          'compensation_claimed_at',
          'last_error',
        ]);
        row.attempts = Number(row.attempts ?? 0) + 1;
      },
    );
  }

  async reclaimFailedAttempt(
    fence: PolicyAggregateAttemptFence,
    claim: PolicyAggregateAttemptClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) =>
        matchesFence(row, fence) &&
        row.status === 'failed' &&
        carriesNoMedia(row),
      (row) => {
        setFields(row, {
          status: 'processing',
          attempt_token: claim.attempt_token,
          lease_expires_at: claim.lease_expires_at,
        });
        unsetFields(row, [
          'compensation_token',
          'compensation_claimed_at',
          'last_error',
        ]);
        row.attempts = Number(row.attempts ?? 0) + 1;
      },
    );
  }

  async beginCompensation(
    fence: PolicyAggregateAttemptFence,
    claim: PolicyAggregateCompensationClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) => matchesFence(row, fence) && row.status === 'processing',
      (row) => {
        setFields(row, {
          status: 'compensating',
          compensation_token: claim.compensation_token,
          last_error: claim.last_error,
          lease_expires_at: claim.lease_expires_at,
        });
        unsetFields(row, ['compensation_claimed_at']);
      },
    );
  }

  async moveExpiredToCompensation(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    claim: PolicyAggregateCompensationClaim,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) =>
        matchesFence(row, fence) &&
        row.status === 'processing' &&
        leaseRanOut(row, now) &&
        carriesMedia(row),
      (row) => {
        setFields(row, {
          status: 'compensating',
          compensation_token: claim.compensation_token,
          last_error: claim.last_error,
          lease_expires_at: claim.lease_expires_at,
        });
        unsetFields(row, ['compensation_claimed_at']);
      },
    );
  }

  async renewExpiredCompensation(
    fence: PolicyAggregateAttemptFence,
    compensationToken: string,
    now: Date,
    renewal: PolicyAggregateCompensationRenewal,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) =>
        matchesFence(row, fence) &&
        row.status === 'compensating' &&
        sameValue(row.compensation_token, compensationToken) &&
        leaseRanOut(row, now),
      (row) => {
        setFields(row, {
          compensation_token: renewal.compensation_token,
          lease_expires_at: renewal.lease_expires_at,
        });
        unsetFields(row, ['compensation_claimed_at']);
      },
    );
  }

  async activeCategory(
    categoryId: string,
  ): Promise<PolicyAggregateStoredRow | null> {
    const id = new Types.ObjectId(categoryId);
    const row = this.read(null).categories.find(
      (stored) => sameValue(stored._id, id) && isActiveCategory(stored),
    );
    return row ? storedRow(row) : null;
  }

  async categoryPolicy(
    categoryId: string,
  ): Promise<PolicyAggregateStoredRow | null> {
    const id = new Types.ObjectId(categoryId);
    const row = this.read(null).policies.find((stored) =>
      sameValue(stored.category_id, id),
    );
    return row ? storedRow(row) : null;
  }

  async tombstonedSource(
    sourceKey: string,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const row = this.read(tx).sources.find(
      (stored) =>
        sameValue(stored.source_key, sourceKey) && stored.tombstoned === true,
    );
    return row ? storedRow(row) : null;
  }

  async activeSourceOfAnotherCategory(
    sourceKey: string,
    categoryId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const other = categoryId === null ? null : new Types.ObjectId(categoryId);
    const row = this.read(tx).sources.find(
      (stored) =>
        sameValue(stored.source_key, sourceKey) &&
        stored.active === true &&
        (other === null || !sameValue(stored.category_id, other)),
    );
    return row ? storedRow(row) : null;
  }

  async activeCategoryNamed(
    nameNormalized: string,
    excludeId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const excluded = excludeId === null ? null : new Types.ObjectId(excludeId);
    const row = this.read(tx).categories.find(
      (stored) =>
        sameValue(stored.name_normalized, nameNormalized) &&
        (excluded === null || !sameValue(stored._id, excluded)) &&
        isActiveCategory(stored),
    );
    return row ? storedRow(row) : null;
  }

  async activeLegacyCategoryNames(
    excludeId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateLegacyCategoryName[]> {
    const excluded = excludeId === null ? null : new Types.ObjectId(excludeId);
    return this.read(tx)
      .categories.filter(
        (stored) =>
          !has(stored, 'name_normalized') &&
          (excluded === null || !sameValue(stored._id, excluded)) &&
          isActiveCategory(stored),
      )
      .map((stored) => {
        // The projection `{ _id: 1, name: 1 }`: a row with no name has none.
        const projected: Row = { _id: stored._id };
        if (has(stored, 'name')) projected.name = stored.name;
        return storedRow(projected) as PolicyAggregateLegacyCategoryName;
      });
  }

  async ownedCommand(
    fence: PolicyAggregateAttemptFence,
    upload: PolicyAggregateCommandUpload | null,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const row = this.read(tx).commands.find(
      (stored) =>
        matchesFence(stored, fence) &&
        stored.status === 'processing' &&
        (upload
          ? stored.upload_state === 'confirmed' &&
            sameValue(
              (stored.planned_asset as Row | undefined)?.object_key,
              upload.object_key,
            )
          : carriesNoMedia(stored)),
    );
    return row ? commandRow(row) : null;
  }

  async activeCategoryInRun(
    categoryId: string,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow | null> {
    const id = new Types.ObjectId(categoryId);
    const row = this.read(tx).categories.find(
      (stored) => sameValue(stored._id, id) && isActiveCategory(stored),
    );
    return row ? storedRow(row) : null;
  }

  async categoryPolicyInRun(
    categoryId: string,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow | null> {
    const id = new Types.ObjectId(categoryId);
    const row = this.read(tx).policies.find((stored) =>
      sameValue(stored.category_id, id),
    );
    return row ? storedRow(row) : null;
  }

  async createCategory(
    category: PolicyAggregateNewCategory,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow> {
    this.read(tx);
    const now = this.now();
    const row: Row = {
      _id: new Types.ObjectId(category.category_id),
      name: category.name,
      name_normalized: category.name_normalized,
      icon_key: category.icon_key,
      lifecycle_status: 'active',
      revision: 1,
      ...(category.banner
        ? {
            banner: category.banner.url,
            banner_asset: clone(category.banner.asset),
          }
        : {}),
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };
    this.write(tx, (state) => {
      this.checkKeys(state, 'categories', row, -1);
      state.categories.push(clone(row));
    });
    return storedRow(row);
  }

  async editCategory(
    categoryId: string,
    edit: PolicyAggregateCategoryEdit,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow | null> {
    this.read(tx);
    const id = new Types.ObjectId(categoryId);
    const now = this.now();
    const after = this.write(tx, (state) => {
      const index = state.categories.findIndex(
        (stored) => sameValue(stored._id, id) && isActiveCategory(stored),
      );
      if (index === -1) return null;
      const next = clone(state.categories[index]);
      setFields(next, {
        name: edit.name,
        name_normalized: edit.name_normalized,
        icon_key: edit.icon_key,
        lifecycle_status: 'active',
        ...(edit.banner
          ? { banner: edit.banner.url, banner_asset: edit.banner.asset }
          : {}),
      });
      next.revision = Number(next.revision ?? 0) + 1;
      next.updatedAt = now;
      this.checkKeys(state, 'categories', next, index);
      state.categories[index] = next;
      return next;
    });
    return after ? storedRow(after) : null;
  }

  async savePolicy(
    categoryId: string,
    change: PolicyAggregatePolicyChange,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow> {
    this.read(tx);
    const id = new Types.ObjectId(categoryId);
    const rowId = new Types.ObjectId();
    const now = this.now();
    const after = this.write(tx, (state) => {
      const index = state.policies.findIndex((stored) =>
        sameValue(stored.category_id, id),
      );
      const next: Row =
        index === -1
          ? {
              _id: rowId,
              category_id: id,
              createdAt: now,
              __v: 0,
            }
          : clone(state.policies[index]);
      setFields(next, change.$set);
      unsetFields(next, Object.keys(change.$unset ?? {}));
      next.updatedAt = now;
      if (index === -1) state.policies.push(next);
      else state.policies[index] = next;
      return next;
    });
    return storedRow(after);
  }

  async saveSource(
    categoryId: string,
    sourceKey: string,
    requestKey: string,
    tx: TransactionToken,
  ): Promise<void> {
    this.read(tx);
    const id = new Types.ObjectId(categoryId);
    const rowId = new Types.ObjectId();
    const now = this.now();
    this.write(tx, (state) => {
      const index = state.sources.findIndex(
        (stored) =>
          sameValue(stored.category_id, id) &&
          sameValue(stored.source, 'policy-admin') &&
          sameValue(stored.source_key, sourceKey),
      );
      const next: Row =
        index === -1
          ? {
              _id: rowId,
              category_id: id,
              source: 'policy-admin',
              source_key: sourceKey,
              tombstoned: false,
              revision: 1,
              createdAt: now,
              __v: 0,
            }
          : clone(state.sources[index]);
      setFields(next, { request_key: requestKey, active: true });
      next.updatedAt = now;
      this.checkKeys(state, 'sources', next, index);
      if (index === -1) state.sources.push(next);
      else state.sources[index] = next;
    });
  }

  async commitCommand(
    fence: PolicyAggregateAttemptFence,
    upload: PolicyAggregateCommandUpload | null,
    response: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) =>
        matchesFence(row, fence) &&
        row.status === 'processing' &&
        (!upload ||
          (row.upload_state === 'confirmed' &&
            sameValue(
              (row.planned_asset as Row | undefined)?.object_key,
              upload.object_key,
            ))),
      (row) => {
        setFields(row, { status: 'committed', response });
        unsetFields(row, [
          'lease_expires_at',
          'compensation_token',
          'compensation_claimed_at',
          'last_error',
        ]);
      },
    );
  }

  async planUpload(
    fence: PolicyAggregateAttemptFence,
    plan: PolicyAggregateUploadPlan,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) =>
        matchesFence(row, fence) &&
        row.status === 'processing' &&
        carriesNoMedia(row),
      (row) =>
        setFields(row, {
          planned_asset: plan.asset,
          upload_state: 'planned',
          lease_expires_at: plan.lease_expires_at,
        }),
    );
  }

  async confirmUpload(
    fence: PolicyAggregateAttemptFence,
    upload: PolicyAggregateCommandUpload,
    leaseExpiresAt: Date,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    return this.updateCommand(
      tx,
      (row) =>
        matchesFence(row, fence) &&
        row.status === 'processing' &&
        row.upload_state === 'planned' &&
        sameValue(
          (row.planned_asset as Row | undefined)?.object_key,
          upload.object_key,
        ),
      (row) =>
        setFields(row, {
          upload_state: 'confirmed',
          lease_expires_at: leaseExpiresAt,
        }),
    );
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
          (error instanceof FakePolicyAggregateStoreError ||
            error === run.poisoned)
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

  /**
   * The first command in the store's order that `matches`, changed by
   * `change` and stamped, answered as it is after the write; `null` when
   * none matches.
   */
  private updateCommand(
    tx: TransactionToken | null,
    matches: (row: Row) => boolean,
    change: (row: Row) => void,
  ): PolicyAggregateCommandRow | null {
    this.read(tx);
    const now = this.now();
    const after = this.write(tx, (state) => {
      const index = state.commands.findIndex(matches);
      if (index === -1) return null;
      const next = clone(state.commands[index]);
      change(next);
      next.updatedAt = now;
      state.commands[index] = next;
      return next;
    });
    return after ? commandRow(after) : null;
  }

  private runOf(tx: TransactionToken): Run {
    const run = this.core.runs.get(tx);
    if (run?.poisoned) throw run.poisoned;
    if (!run) {
      throw new TypeError(
        'not a transaction token of this fake policy aggregate store',
      );
    }
    return run;
  }

  /** The rows a read sees: the run's snapshot with a token, else the stored rows. */
  private read(tx: TransactionToken | null): State {
    const state = tx ? this.runOf(tx).working : this.state;
    if (this.broken) {
      throw new FakePolicyAggregateStoreError(
        'fake policy aggregate store: the store is down',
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
        error instanceof FakePolicyAggregateStoreError &&
        error.code === DUPLICATE_KEY
      ) {
        run.poisoned ??= new DuplicateKeyError(undefined, { cause: error });
        throw run.poisoned;
      }
      throw error;
    }
  }

  /** The collection's unique keys, against every other stored row. */
  private checkKeys(
    state: State,
    collection: CollectionName,
    row: Row,
    ownIndex: number,
  ): void {
    const others = state[collection].filter((_, index) => index !== ownIndex);
    const clash = (fields: readonly string[], when = (_: Row) => true) =>
      when(row) &&
      others.some(
        (other) =>
          when(other) &&
          fields.every((field) => sameValue(other[field], row[field])),
      );
    const keys: Record<CollectionName, () => string | undefined> = {
      commands: () => (clash(['request_key']) ? 'request_key' : undefined),
      categories: () =>
        clash(['name'])
          ? 'name'
          : clash(
                ['name_normalized'],
                (candidate) => typeof candidate.name_normalized === 'string',
              )
            ? 'name_normalized'
            : undefined,
      policies: () => (clash(['category_id']) ? 'category_id' : undefined),
      sources: () =>
        clash(['source', 'source_key']) ? 'source, source_key' : undefined,
    };
    const key = keys[collection]();
    if (key) {
      throw new FakePolicyAggregateStoreError(
        `fake policy aggregate store: E11000 duplicate key ${collection} ${key}`,
        DUPLICATE_KEY,
      );
    }
  }
}
