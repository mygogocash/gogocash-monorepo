import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { TransactionPort } from 'src/data-access/transaction.port';
import type { LinkedBrandNames } from 'src/offer/customer-offer-names';

import { QuestTaskAwardsPort, type AwardTx } from './quest-task-awards.port';

/**
 * An in-memory `QuestTaskAwardsPort` for the store-neutral contract. It does
 * not cast ObjectId, string, or Date. A `run` that throws restores the rows
 * it wrote.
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
  | 'claims';

const STORE_DOWN = Object.assign(new Error('store down'), { code: 2 });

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
    for (const key of keys) picked[key] = row[key];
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

function applyUpdate(row: Row, update: Row, inserting: boolean): Row {
  const next = { ...row };
  const set = (update.$set ?? {}) as Row;
  for (const [key, value] of Object.entries(set)) next[key] = value;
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

  seed(table: TableName, row: Row) {
    this.tables[table].push({ ...row });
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
  ): { matchedCount: number } {
    this.guard(table);
    const index = this.tables[table].findIndex((row) => matches(row, filter));
    if (index >= 0) {
      this.tables[table][index] = applyUpdate(
        this.tables[table][index],
        update as Row,
        false,
      );
      return { matchedCount: 1 };
    }
    if (!upsert) return { matchedCount: 0 };
    const inserted = applyUpdate(
      filterEqualities(filter as Row),
      update as Row,
      true,
    );
    this.assertUnique(table, inserted);
    this.tables[table].push(inserted);
    return { matchedCount: 0 };
  }

  insert(table: TableName, doc: unknown) {
    this.guard(table);
    const row = { ...(doc as Row) };
    this.assertUnique(table, row);
    this.tables[table].push(row);
  }

  private assertUnique(table: TableName, row: Row) {
    const clash = (existing: Row) => {
      if (table === 'ingestions') {
        return (
          existing.source_type === row.source_type &&
          existing.source_event_id === row.source_event_id
        );
      }
      if (table === 'points' && row.idempotency_key != null) {
        return existing.idempotency_key === row.idempotency_key;
      }
      if (table === 'contributions') {
        return (
          same(existing.quest_id, row.quest_id) &&
          existing.task_key === row.task_key &&
          existing.progress_scope_key === row.progress_scope_key &&
          existing.source_transition_version === row.source_transition_version
        );
      }
      return false;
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

  async customerQuests(filter: unknown) {
    if (this.broken) this.fail();
    return this.store.rows('quests', filter).sort((left, right) => {
      const time = (value: unknown) =>
        value instanceof Date
          ? value.getTime()
          : new Date(String(value)).getTime();
      return time(left.start_date) - time(right.start_date);
    });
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
    if (row?.merged_into_user_id != null) {
      throw Object.assign(
        new Error(
          'This account was merged into another account, so nothing was changed. Use the account it was merged into.',
        ),
        { name: 'ConflictException' },
      );
    }
  }

  mergeLinkLoader(_tx: AwardTx) {
    return async (id: unknown) =>
      this.store.findOne('users', { _id: id }, null);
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
    return [
      ...new Set(this.store.rows('progress', filter).map((row) => row[field])),
    ];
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

  async reverseAdDouble(_awardIdentity: string, _tx: AwardTx) {
    if (this.broken) this.fail();
  }

  async approvedClaims(friendId: unknown, _tx: AwardTx) {
    if (this.broken) this.fail();
    return this.store.rows('claims', {
      claimant_id: friendId,
      status: 'approved',
    });
  }

  async brandNames(_offers: unknown[]): Promise<LinkedBrandNames> {
    if (this.broken) this.fail();
    return new Map();
  }
}
