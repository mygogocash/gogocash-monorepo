import { Types } from 'mongoose';

import { MongoAdDoubleLedgerAdapter } from 'src/ads/ad-double-ledger.mongo.adapter';
import { reverseQuestTaskAdDouble } from 'src/ads/ad-double-reversal';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { TransactionPort } from 'src/data-access/transaction.port';
import type { BrandNameLookupPort } from 'src/offer/brand-name-lookup.port';
import {
  loadLinkedBrandNamesFrom,
  type LinkedBrandNames,
} from 'src/offer/customer-offer-names';
import { MERGE_LINK_PROJECTION } from 'src/user/merged-account';
import {
  hasMergePointer,
  mergedAccountRefusal,
} from 'src/user/merged-account-lock';

import { QuestTaskAwardsPort, type AwardTx } from './quest-task-awards.port';

/**
 * An in-memory `QuestTaskAwardsPort` for the store-neutral contract. It does
 * not cast ObjectId, string, or Date. A `run` that throws restores the rows
 * it wrote. It answers as MongoDB does where the service reads the answer:
 * a stored row gets an `_id`, an update answers its matched, modified and
 * upserted counts, and the unique indexes of the schemas refuse a duplicate
 * (#6921 fix round 1, M3). A matched row keeps its immutable paths, as
 * Mongoose writes them only on an insert (fix round 3).
 */
type Row = Record<string, unknown>;
type TableName =
  | 'users'
  | 'ingestions'
  | 'progress'
  | 'points'
  | 'contributions'
  | 'conversions'
  | 'quests'
  | 'memberships'
  | 'claims'
  | 'brands'
  | 'offers';

const STORE_DOWN = Object.assign(new Error('store down'), { code: 2 });

/** The fields `customerQuests` keeps of each populated offer. */
const CUSTOMER_OFFER_FIELDS =
  'offer_id merchant_id offer_name offer_name_display logo logo_circle logo_mobile logo_desktop disabled status brand_id';

/**
 * The unique indexes of the schemas behind each table, besides `_id`. A row
 * outside a partial index (`applies` false) never clashes on it. A missing
 * key equals null, as in a MongoDB index.
 */
const UNIQUE_INDEXES: Partial<
  Record<TableName, Array<{ keys: string[]; applies?: (row: Row) => boolean }>>
> = {
  users: [{ keys: ['id_firebase'] }],
  ingestions: [{ keys: ['source_type', 'source_event_id'] }],
  progress: [{ keys: ['quest_id', 'task_key', 'progress_scope_key'] }],
  points: [
    {
      keys: ['idempotency_key'],
      applies: (row) =>
        typeof row.idempotency_key === 'string' && row.idempotency_key > '',
    },
  ],
  contributions: [
    {
      keys: [
        'quest_id',
        'task_key',
        'progress_scope_key',
        'source_type',
        'source_aggregate_id',
        'source_transition_version',
      ],
    },
  ],
  conversions: [
    {
      keys: [
        'quest_id',
        'task_key',
        'progress_scope_key',
        'conversion_identity',
      ],
    },
  ],
  memberships: [{ keys: ['user_id'] }],
  claims: [
    { keys: ['claimant_id'], applies: (row) => row.status === 'pending' },
  ],
  offers: [{ keys: ['source', 'offer_id'] }],
};

/**
 * The immutable paths of the schemas behind the tables an update reaches.
 * Mongoose never writes one onto a matched row: `updateOne` drops it from
 * `$set`, and an upsert moves it to `$setOnInsert`, so only an insert writes
 * it (#6921 fix round 3).
 */
const IMMUTABLE_PATHS: Partial<Record<TableName, readonly string[]>> = {
  ingestions: ['source_type', 'source_event_id'],
  progress: [
    'quest_id',
    'task_key',
    'progress_scope_key',
    'beneficiary_user_id',
    'referee_user_id',
    'task_type',
    'config_revision',
  ],
  conversions: [
    'quest_id',
    'task_key',
    'progress_scope_key',
    'conversion_identity',
  ],
};

function same(value: unknown, expected: unknown): boolean {
  if (expected === null) return value == null;
  if (value instanceof Date || expected instanceof Date) {
    const left = value instanceof Date ? value.getTime() : Number.NaN;
    const right = expected instanceof Date ? expected.getTime() : Number.NaN;
    return left === right;
  }
  if (
    value &&
    expected &&
    typeof (value as { equals?: unknown }).equals === 'function'
  ) {
    return (value as { equals: (other: unknown) => boolean }).equals(expected);
  }
  return Object.is(value, expected);
}

function sameKey(left: unknown, right: unknown): boolean {
  if (left == null || right == null) return left == null && right == null;
  return same(left, right);
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameValue(item, right[index]))
    );
  }
  if (
    left &&
    right &&
    typeof left === 'object' &&
    typeof right === 'object' &&
    !(left instanceof Date) &&
    typeof (left as { equals?: unknown }).equals !== 'function'
  ) {
    const leftKeys = Object.keys(left as Row);
    const rightKeys = Object.keys(right as Row);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key) =>
        sameValue((left as Row)[key], (right as Row)[key]),
      )
    );
  }
  return sameKey(left, right);
}

function matches(row: Row, filter: unknown): boolean {
  if (!filter || typeof filter !== 'object') return true;
  for (const [key, expected] of Object.entries(filter as Row)) {
    if (key === '$or') {
      const branches = expected as unknown[];
      if (!branches.some((branch) => matches(row, branch))) return false;
      continue;
    }
    const value = row[key];
    if (
      expected &&
      typeof expected === 'object' &&
      !(expected instanceof Date) &&
      typeof (expected as { equals?: unknown }).equals !== 'function'
    ) {
      const ops = expected as Row;
      if ('$eq' in ops && !same(value, ops.$eq)) return false;
      if ('$ne' in ops && same(value, ops.$ne)) return false;
      if (
        '$in' in ops &&
        !(ops.$in as unknown[]).some((item) => same(value, item))
      ) {
        return false;
      }
      if ('$gt' in ops && !(Number(value) > Number(ops.$gt))) return false;
      if ('$gte' in ops) {
        const left = value instanceof Date ? value.getTime() : Number(value);
        const right =
          ops.$gte instanceof Date ? ops.$gte.getTime() : Number(ops.$gte);
        if (!(left >= right)) return false;
      }
      if ('$lte' in ops) {
        const left = value instanceof Date ? value.getTime() : Number(value);
        const right =
          ops.$lte instanceof Date ? ops.$lte.getTime() : Number(ops.$lte);
        if (!(left <= right)) return false;
      }
      if ('$exists' in ops && (value !== undefined) !== Boolean(ops.$exists)) {
        return false;
      }
      if (
        '$type' in ops &&
        ops.$type === 'string' &&
        typeof value !== 'string'
      ) {
        return false;
      }
      continue;
    }
    if (!same(value, expected)) return false;
  }
  return true;
}

function project(row: Row, projection: unknown): Row {
  if (projection == null) return { ...row };
  if (typeof projection === 'string') {
    const keys = projection.split(/\s+/).filter(Boolean);
    const picked: Row = {};
    if (row._id !== undefined) picked._id = row._id;
    for (const key of keys) {
      if (key in row) picked[key] = row[key];
    }
    return picked;
  }
  const spec = projection as Row;
  const include = Object.entries(spec).filter(([, flag]) => flag);
  if (include.length === 0) return { ...row };
  const picked: Row = {};
  const keepId = spec._id !== 0;
  if (keepId && row._id !== undefined) picked._id = row._id;
  for (const [key, flag] of include) {
    if (key === '_id' || !flag) continue;
    if (key in row) picked[key] = row[key];
  }
  return picked;
}

function applyUpdate(
  row: Row,
  update: Row,
  inserting: boolean,
  immutable: readonly string[] = [],
): Row {
  const next = { ...row };
  const set = (update.$set ?? {}) as Row;
  for (const [key, value] of Object.entries(set)) {
    if (!inserting && immutable.includes(key)) continue;
    next[key] = value;
  }
  if (inserting) {
    const onInsert = (update.$setOnInsert ?? {}) as Row;
    for (const [key, value] of Object.entries(onInsert)) next[key] = value;
  }
  const inc = (update.$inc ?? {}) as Row;
  for (const [key, value] of Object.entries(inc)) {
    next[key] = Number(next[key] ?? 0) + Number(value);
  }
  const unset = (update.$unset ?? {}) as Row;
  for (const key of Object.keys(unset)) delete next[key];
  return next;
}

/** The equality fields of a filter, which an upsert stores, `_id` included. */
function filterEqualities(filter: Row): Row {
  const seed: Row = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key.startsWith('$')) continue;
    if (
      value &&
      typeof value === 'object' &&
      !(value instanceof Date) &&
      typeof (value as { equals?: unknown }).equals !== 'function'
    ) {
      continue;
    }
    seed[key] = value;
  }
  return seed;
}

function withId(row: Row): Row {
  return row._id === undefined ? { _id: new Types.ObjectId(), ...row } : row;
}

type FakeUpdateAnswer = {
  acknowledged: true;
  matchedCount: number;
  modifiedCount: number;
  upsertedCount: number;
  upsertedId: unknown;
};

export class FakeAwardStore {
  readonly tables: Record<TableName, Row[]> = {
    users: [],
    ingestions: [],
    progress: [],
    points: [],
    contributions: [],
    conversions: [],
    quests: [],
    memberships: [],
    claims: [],
    brands: [],
    offers: [],
  };

  refused: TableName | null = null;

  snapshot(): Record<TableName, Row[]> {
    const copy = {} as Record<TableName, Row[]>;
    for (const name of Object.keys(this.tables) as TableName[]) {
      copy[name] = this.tables[name].map((row) => ({ ...row }));
    }
    return copy;
  }

  restore(snapshot: Record<TableName, Row[]>) {
    for (const name of Object.keys(this.tables) as TableName[]) {
      this.tables[name] = snapshot[name];
    }
  }

  reset() {
    for (const name of Object.keys(this.tables) as TableName[]) {
      this.tables[name] = [];
    }
    this.refused = null;
  }

  /** A seed is an insert: it gets an `_id` and meets the unique indexes. */
  seed(table: TableName, row: Row) {
    const stored = withId({ ...row });
    this.assertUnique(table, stored, null);
    this.tables[table].push(stored);
  }

  rows(table: TableName, filter: unknown = {}): Row[] {
    return this.tables[table]
      .filter((row) => matches(row, filter))
      .map((row) => ({ ...row }));
  }

  private guard(table: TableName) {
    if (this.refused === table) {
      throw Object.assign(new Error(`write refused: ${table}`), { code: 121 });
    }
  }

  findOne(table: TableName, filter: unknown, projection: unknown): Row | null {
    const found = this.tables[table].find((row) => matches(row, filter));
    return found ? project(found, projection) : null;
  }

  updateOne(
    table: TableName,
    filter: unknown,
    update: unknown,
    upsert: boolean,
  ): FakeUpdateAnswer {
    this.guard(table);
    const index = this.tables[table].findIndex((row) => matches(row, filter));
    if (index >= 0) {
      const before = this.tables[table][index];
      const after = applyUpdate(
        before,
        update as Row,
        false,
        IMMUTABLE_PATHS[table],
      );
      this.assertUnique(table, after, before);
      this.tables[table][index] = after;
      return {
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: sameValue(before, after) ? 0 : 1,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    if (!upsert) {
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    const inserted = withId(
      applyUpdate(filterEqualities(filter as Row), update as Row, true),
    );
    this.assertUnique(table, inserted, null);
    this.tables[table].push(inserted);
    return {
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
      upsertedId: inserted._id,
    };
  }

  insert(table: TableName, doc: unknown) {
    this.guard(table);
    const row = withId({ ...(doc as Row) });
    this.assertUnique(table, row, null);
    this.tables[table].push(row);
  }

  /** Refuses `row` when another stored row holds its `_id` or a unique key. */
  private assertUnique(table: TableName, row: Row, replacing: Row | null) {
    const indexes = UNIQUE_INDEXES[table] ?? [];
    const clash = (existing: Row) => {
      if (existing === replacing) return false;
      if (sameKey(existing._id, row._id)) return true;
      return indexes.some(
        ({ keys, applies }) =>
          (!applies || (applies(existing) && applies(row))) &&
          keys.every((key) => sameKey(existing[key], row[key])),
      );
    };
    if (this.tables[table].some(clash)) {
      throw Object.assign(new Error(`E11000 duplicate key on ${table}`), {
        code: 11000,
      });
    }
  }
}

export class FakeAwardTransactions extends TransactionPort {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly store: FakeAwardStore) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const job = this.chain.then(async () => {
      const snapshot = this.store.snapshot();
      const tx: TransactionToken = { kind: 'transaction-token' };
      try {
        return await fn(tx);
      } catch (error) {
        this.store.restore(snapshot);
        if ((error as { code?: number }).code === 11000) {
          throw new DuplicateKeyError(undefined, { cause: error });
        }
        throw error;
      }
    });
    this.chain = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }
}

export class FakeQuestTaskAwards extends QuestTaskAwardsPort {
  constructor(
    private readonly store: FakeAwardStore,
    private readonly broken = false,
  ) {
    super();
  }

  private fail(): never {
    throw STORE_DOWN;
  }

  async ingestionFindOne(filter: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.findOne('ingestions', filter, null);
  }

  async ingestionCreate(doc: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    this.store.insert('ingestions', doc);
  }

  async ingestionUpdateOne(filter: unknown, update: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    this.store.updateOne('ingestions', filter, update, false);
  }

  async questFind(filter: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.rows('quests', filter);
  }

  async questUpdateOne(filter: unknown, update: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.updateOne('quests', filter, update, false);
  }

  async questFindById(id: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.findOne('quests', { _id: id }, null);
  }

  async questLeanById(id: unknown) {
    if (this.broken) this.fail();
    if (typeof id === 'string' && !/^[a-f0-9]{24}$/i.test(id)) {
      throw Object.assign(new Error('Cast to ObjectId failed'), {
        name: 'CastError',
      });
    }
    return this.store.findOne('quests', { _id: id }, null);
  }

  /** Sorted by `start_date`; each task's `offer` id becomes its offer row. */
  async customerQuests(filter: unknown) {
    if (this.broken) this.fail();
    const time = (value: unknown) =>
      value instanceof Date
        ? value.getTime()
        : new Date(String(value)).getTime();
    return this.store
      .rows('quests', filter)
      .sort((left, right) => time(left.start_date) - time(right.start_date))
      .map((quest) => ({
        ...quest,
        tasks: (Array.isArray(quest.tasks) ? quest.tasks : []).map(
          (task: Row) => {
            if (task.offer == null) return { ...task };
            const offer = this.store.findOne(
              'offers',
              { _id: task.offer },
              CUSTOMER_OFFER_FIELDS,
            );
            return { ...task, offer };
          },
        ),
      }));
  }

  async userFindById(
    id: unknown,
    projection: unknown,
    _tx: AwardTx,
    _lean: boolean,
  ) {
    if (this.broken) this.fail();
    return this.store.findOne('users', { _id: id }, projection);
  }

  async userFindLean(filter: unknown, projection: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store
      .rows('users', filter)
      .map((row) => project(row, projection));
  }

  async userUpdateOne(filter: unknown, update: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.updateOne('users', filter, update, false);
  }

  async refuseMerged(id: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    const row = this.store.findOne('users', { _id: id }, null);
    if (hasMergePointer(row)) throw mergedAccountRefusal();
  }

  mergeLinkLoader(_tx: AwardTx) {
    return async (id: unknown) => {
      if (this.broken) this.fail();
      return this.store.findOne('users', { _id: id }, MERGE_LINK_PROJECTION);
    };
  }

  async progressFindOne(filter: unknown, projection: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.findOne('progress', filter, projection);
  }

  async progressFind(filter: unknown) {
    if (this.broken) this.fail();
    return this.store.rows('progress', filter);
  }

  async progressFindLean(filter: unknown) {
    if (this.broken) this.fail();
    return this.store.rows('progress', filter);
  }

  async progressUpdateOne(
    filter: unknown,
    update: unknown,
    _tx: AwardTx,
    upsert: boolean,
  ) {
    if (this.broken) this.fail();
    return this.store.updateOne('progress', filter, update, upsert);
  }

  async progressCount(filter: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.rows('progress', filter).length;
  }

  async progressDistinct(field: string, filter: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    const values: unknown[] = [];
    for (const row of this.store.rows('progress', filter)) {
      const value = row[field];
      if (value === undefined) continue;
      if (!values.some((seen) => sameKey(seen, value))) values.push(value);
    }
    return values;
  }

  async membershipFindOne(
    filter: unknown,
    _tx: AwardTx,
    _absent: 'empty' | 'undefined',
  ) {
    if (this.broken) this.fail();
    return this.store.findOne('memberships', filter, null);
  }

  async conversionFindOne(filter: unknown, projection: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.findOne('conversions', filter, projection);
  }

  async conversionUpdateOne(
    filter: unknown,
    update: unknown,
    _tx: AwardTx,
    upsert: boolean,
  ) {
    if (this.broken) this.fail();
    return this.store.updateOne('conversions', filter, update, upsert);
  }

  async conversionCount(filter: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.rows('conversions', filter).length;
  }

  async contributionFindOne(
    filter: unknown,
    projection: unknown,
    _tx: AwardTx,
  ) {
    if (this.broken) this.fail();
    return this.store.findOne('contributions', filter, projection);
  }

  async contributionCreate(doc: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    this.store.insert('contributions', doc);
  }

  async pointUpdateOne(
    filter: unknown,
    update: unknown,
    _tx: AwardTx,
    upsert: boolean,
  ) {
    if (this.broken) this.fail();
    return this.store.updateOne('points', filter, update, upsert);
  }

  async pointFindOne(filter: unknown, projection: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.findOne('points', filter, projection);
  }

  /** The adapter's helper over this store's points, so the write is real. */
  async reverseAdDouble(awardIdentity: string, _tx: AwardTx) {
    if (this.broken) this.fail();
    const points = {
      findOne: async (filter: unknown) =>
        this.store.findOne('points', filter, null),
      updateOne: async (
        filter: unknown,
        update: unknown,
        options?: { upsert?: boolean },
      ) =>
        this.store.updateOne(
          'points',
          filter,
          update,
          Boolean(options?.upsert),
        ),
    };
    await reverseQuestTaskAdDouble({
      ledger: new MongoAdDoubleLedgerAdapter(points as never),
      awardIdentity,
    });
  }

  async approvedClaims(friendId: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store
      .rows('claims', { claimant_id: friendId, status: 'approved' })
      .map((row) => project(row, 'decided_by evidence inviter_id status'));
  }

  /** The real helper over a lookup of this store's enabled brands. */
  async brandNames(offers: unknown[]): Promise<LinkedBrandNames> {
    if (this.broken) this.fail();
    const lookup = {
      findEnabledBrandNames: async (ids: readonly string[]) =>
        this.store
          .rows('brands', { _id: { $in: [...ids] }, disabled: { $ne: true } })
          .map((row) => ({ id: String(row._id), brand_name: row.brand_name })),
    } as unknown as BrandNameLookupPort;
    return loadLinkedBrandNamesFrom(lookup, offers);
  }
}
