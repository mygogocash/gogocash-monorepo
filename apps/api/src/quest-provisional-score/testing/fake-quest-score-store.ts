import mongoose, { Types, type Schema } from 'mongoose';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { QuestConversionScoreEventSchema } from '../schemas/quest-conversion-score-event.schema';
import { QuestConversionScoreStateSchema } from '../schemas/quest-conversion-score-state.schema';

/**
 * An in-memory stand-in for the models the provisional-score board and
 * queue adapters take (#6403 Part 5), so the real adapters run over it in
 * PR CI. It answers exactly the calls those adapters make, as MongoDB and
 * Mongoose do, and throws on anything else:
 *
 * - filters: MongoDB's semantics through `mongoFilterMatches` (a `null`
 *   matches a missing field, `$in` with null too, `$gt` and `$lte` compare
 *   within one type), plus ranges on ObjectIds (the gap scan's cursor) and
 *   ranges over an array field (each bound is met by some element, the same
 *   element or not, as MongoDB does);
 * - sorts: BSON order across types (a missing or null value sorts first
 *   ascending and last descending); an array field sorts by its least element
 *   ascending and its greatest descending, as MongoDB does;
 * - `aggregate`: `$match`, `$sort`, `$lookup` (a missing local field joins a
 *   foreign `null`), `$unset`, `$unwind`, `$project` (field paths, `$ifNull`,
 *   `$literal`, inclusion) and `$group` by one field with `$sum: 1`;
 * - writes: `$set`, `$unset` (of a missing field, a no-op), `$inc` (creates
 *   a missing field; refuses a non-number, code 14) and `$setOnInsert`; an
 *   upsert seeds the new row with the filter's equalities; Mongoose's
 *   timestamps (`updatedAt` on every update of the jobs and the leases,
 *   `createdAt` and the version key `__v: 0` on an upsert's insert);
 * - `create` (score events and states only): the real schema, on an offline
 *   Mongoose, casts the row, drops fields it does not name and validates it
 *   (a `ValidationError`); the row is stored with a new id, `createdAt` and
 *   `updatedAt` at one instant and `__v: 0`, and a row that repeats one of
 *   the schema's unique indexes is refused as MongoDB refuses it (code 11000,
 *   with `keyPattern` and `keyValue`);
 * - hydrated reads: the schema defaults Mongoose fills (a job's status,
 *   attempts and `source_authoritative`, a lease's `backoff_attempts`), and
 *   `toObject()`; a lean read answers the row as stored;
 * - transactions: a write with a session lands in that session's copy and
 *   commits with it; a read with a session sees it; the token is a real
 *   MongoDB token (`mongoTokenFor`), so the adapters' `mongoSessionOf` works
 *   unchanged and refuses a token after its run.
 */

export type FakeCollection =
  | 'quests'
  | 'users'
  | 'conversions'
  | 'points'
  | 'withdraws'
  | 'usermycashbacks'
  | 'offers'
  | 'projections'
  | 'jobs'
  | 'leases'
  | 'states'
  | 'events';

export const FAKE_STORE_DOWN = 'provisional-score stand-in is down';

type Row = Record<string, unknown>;

const TIMESTAMPED = new Set<FakeCollection>(['jobs', 'leases']);

const HYDRATED_DEFAULTS: Partial<Record<FakeCollection, Row>> = {
  jobs: { source_authoritative: false, status: 'pending', attempts: 0 },
  leases: { backoff_attempts: 0 },
};

/** The schemas `create` runs, each on an offline Mongoose (no connection). */
const OFFLINE_MONGOOSE = new mongoose.Mongoose();
const CREATED: Partial<Record<FakeCollection, mongoose.Model<Row>>> = {
  events: OFFLINE_MONGOOSE.model<Row>(
    'FakeQuestConversionScoreEvent',
    QuestConversionScoreEventSchema.clone() as Schema,
  ),
  states: OFFLINE_MONGOOSE.model<Row>(
    'FakeQuestConversionScoreState',
    QuestConversionScoreStateSchema.clone() as Schema,
  ),
};

function refuse(what: string): never {
  throw new Error(`fake quest score store does not read ${what}`);
}

/** A copy that keeps Dates and ObjectIds as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row))
      out[key] = copy(inner);
    return out as T;
  }
  return value;
}

// --- comparison in BSON order ---------------------------------------------

function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  if (Array.isArray(value)) return 5;
  if (typeof value === 'object') return 4;
  return refuse(`a value of type ${typeof value} in a sort`);
}

function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a) - typeRank(b);
  if (rank !== 0) return rank;
  if (a === undefined || a === null) return 0;
  if (typeof a === 'number') return a - (b as number);
  if (typeof a === 'string')
    return a < (b as string) ? -1 : a > (b as string) ? 1 : 0;
  if (a instanceof Types.ObjectId) {
    const left = a.toHexString();
    const right = (b as Types.ObjectId).toHexString();
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof a === 'boolean') return Number(a) - Number(b);
  if (a instanceof Date) return a.getTime() - (b as Date).getTime();
  return refuse('a sort on an object or array value');
}

function valueAtPath(row: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Row)[key]
          : undefined,
      row,
    );
}

/**
 * The value a sort compares for one row. MongoDB sorts an array field by its
 * least element ascending and its greatest element descending; a scalar sorts
 * as itself. An empty array and an array of arrays are refused.
 */
function sortKey(value: unknown, descending: boolean): unknown {
  if (!Array.isArray(value)) return value;
  if (value.length === 0) return refuse('a sort on an empty array');
  return value.reduce((best, element) => {
    const order = compareValues(element, best);
    return (descending ? order > 0 : order < 0) ? element : best;
  });
}

function sortRows(rows: Row[], spec: unknown): Row[] {
  const entries =
    spec instanceof Map
      ? [...spec.entries()]
      : Object.entries((spec ?? {}) as Row);
  return [...rows].sort((left, right) => {
    for (const [field, direction] of entries) {
      const descending = Number(direction) < 0;
      const order = compareValues(
        sortKey(valueAtPath(left, field), descending),
        sortKey(valueAtPath(right, field), descending),
      );
      if (order !== 0) return Number(direction) < 0 ? -order : order;
    }
    return 0;
  });
}

// --- filters -----------------------------------------------------------------

const RANGES = new Set(['$gt', '$gte', '$lt', '$lte']);

function isObjectIdRange(condition: unknown): boolean {
  if (!condition || typeof condition !== 'object') return false;
  if (condition instanceof Types.ObjectId || condition instanceof Date)
    return false;
  const entries = Object.entries(condition as Row);
  return (
    entries.length > 0 &&
    entries.every(
      ([operator, operand]) =>
        RANGES.has(operator) && operand instanceof Types.ObjectId,
    )
  );
}

function objectIdInRange(value: unknown, condition: Row): boolean {
  if (!(value instanceof Types.ObjectId)) return false;
  return Object.entries(condition).every(([operator, operand]) => {
    const order = compareValues(value, operand);
    if (operator === '$gt') return order > 0;
    if (operator === '$gte') return order >= 0;
    if (operator === '$lt') return order < 0;
    return order <= 0;
  });
}

/**
 * A range over an array field, as MongoDB reads it without `$elemMatch`: each
 * operator is met when some element meets it, so one element, or two, can
 * settle the range. `mongoFilterMatches` compares a scalar only.
 */
function arrayInRange(value: unknown[], condition: Row): boolean {
  return Object.entries(condition).every(([operator, operand]) =>
    value.some((element) =>
      mongoFilterMatches(
        { field: element },
        { field: { [operator]: operand } },
      ),
    ),
  );
}

function isRange(condition: unknown): boolean {
  if (!condition || typeof condition !== 'object') return false;
  if (condition instanceof Types.ObjectId || condition instanceof Date)
    return false;
  const entries = Object.entries(condition as Row);
  return entries.length > 0 && entries.every(([key]) => RANGES.has(key));
}

/** `mongoFilterMatches`, with `$or`, `$and`, ObjectId ranges and array ranges read here. */
function rowMatches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => rowMatches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => rowMatches(row, branch));
    }
    if (isObjectIdRange(condition)) {
      return objectIdInRange(valueAtPath(row, key), condition as Row);
    }
    const stored = valueAtPath(row, key);
    if (isRange(condition) && Array.isArray(stored)) {
      return arrayInRange(stored, condition as Row);
    }
    return mongoFilterMatches(row, { [key]: condition });
  });
}

// --- projections ---------------------------------------------------------------

function inclusion(fields: unknown): Set<string> | null {
  if (fields === undefined || fields === null) return null;
  const names =
    typeof fields === 'string'
      ? fields.split(/\s+/).filter(Boolean)
      : Object.entries(fields as Row).map(([name, on]) => {
          if (on !== 1 && on !== true)
            refuse(`a projection value ${String(on)}`);
          return name;
        });
  if (names.some((name) => name.startsWith('-') || name.startsWith('+'))) {
    refuse('an exclusion or a select with +');
  }
  return new Set(names);
}

function project(row: Row, fields: Set<string> | null): Row {
  if (!fields) return row;
  const out: Row = {};
  if ('_id' in row) out._id = row._id;
  for (const name of fields) {
    if (name === '_id') continue;
    if (row[name] !== undefined) out[name] = row[name];
  }
  return out;
}

// --- aggregation ---------------------------------------------------------------

function resolvePath(value: unknown, parts: string[]): unknown {
  if (parts.length === 0) return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => resolvePath(item, parts))
      .filter((item) => item !== undefined);
  }
  if (value !== null && typeof value === 'object') {
    return resolvePath((value as Row)[parts[0]], parts.slice(1));
  }
  return undefined;
}

function evaluate(expression: unknown, row: Row): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return resolvePath(row, expression.slice(1).split('.'));
  }
  if (
    expression &&
    typeof expression === 'object' &&
    !Array.isArray(expression)
  ) {
    const entries = Object.entries(expression as Row);
    if (entries.length === 1 && entries[0][0] === '$ifNull') {
      const [value, replacement] = entries[0][1] as unknown[];
      const resolved = evaluate(value, row);
      return resolved === undefined || resolved === null
        ? evaluate(replacement, row)
        : resolved;
    }
    if (entries.length === 1 && entries[0][0] === '$literal')
      return entries[0][1];
    return refuse(`the expression ${JSON.stringify(expression)}`);
  }
  return expression;
}

function projectStage(rows: Row[], spec: Row): Row[] {
  const includeId = spec._id !== 0 && spec._id !== false;
  return rows.map((row) => {
    const out: Row = {};
    if (includeId && !('_id' in spec) && row._id !== undefined)
      out._id = row._id;
    for (const [field, expression] of Object.entries(spec)) {
      if (field === '_id' && (expression === 0 || expression === false))
        continue;
      const value =
        expression === 1 || expression === true
          ? row[field]
          : evaluate(expression, row);
      if (value !== undefined) out[field] = value;
    }
    return out;
  });
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId && b instanceof Types.ObjectId)
    return a.equals(b);
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  return a === b;
}

function lookupStage(rows: Row[], spec: Row, foreign: Row[]): Row[] {
  const localField = spec.localField as string;
  const foreignField = spec.foreignField as string;
  return rows.map((row) => {
    // MongoDB reads a missing local field as null, which joins a foreign
    // null or missing value.
    const local = valueAtPath(row, localField) ?? null;
    const joined = foreign.filter((other) => {
      const value = valueAtPath(other, foreignField) ?? null;
      return local === null ? value === null : sameValue(value, local);
    });
    return { ...row, [spec.as as string]: joined.map(copy) };
  });
}

function unwindStage(rows: Row[], path: unknown): Row[] {
  if (typeof path !== 'string' || !path.startsWith('$'))
    refuse('an $unwind document');
  const field = (path as string).slice(1);
  return rows.flatMap((row) => {
    const value = row[field];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) return [row];
    return value.map((item) => ({ ...row, [field]: item }));
  });
}

function groupStage(rows: Row[], spec: Row): Row[] {
  const groups: Array<{ _id: unknown; count: number }> = [];
  for (const [field, accumulator] of Object.entries(spec)) {
    if (field === '_id') continue;
    if (field !== 'count' || JSON.stringify(accumulator) !== '{"$sum":1}') {
      refuse(`the accumulator ${field}`);
    }
  }
  for (const row of rows) {
    const key = evaluate(spec._id, row) ?? null;
    const group = groups.find((each) => sameValue(each._id, key));
    if (group) group.count += 1;
    else groups.push({ _id: key, count: 1 });
  }
  return groups;
}

// --- updates -------------------------------------------------------------------

function applyUpdate(row: Row, update: Row, inserting: boolean): Row {
  if (Array.isArray(update)) refuse('a pipeline update');
  const next = copy(row);
  for (const [operator, fields] of Object.entries(update)) {
    for (const [field, value] of Object.entries(fields as Row)) {
      if (field.includes('.')) refuse(`a dotted update path ${field}`);
      if (operator === '$set') next[field] = copy(value);
      else if (operator === '$setOnInsert') {
        if (inserting) next[field] = copy(value);
      } else if (operator === '$unset') delete next[field];
      else if (operator === '$inc') {
        const current = next[field];
        if (current !== undefined && typeof current !== 'number') {
          throw Object.assign(
            new Error(
              `Cannot apply $inc to a value of non-numeric type (${field})`,
            ),
            { code: 14 },
          );
        }
        next[field] =
          (current === undefined ? 0 : (current as number)) + (value as number);
      } else refuse(`the update operator ${operator}`);
    }
  }
  return next;
}

/** What an upsert stores from its filter: the top-level equalities. */
function filterEqualities(filter: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key.startsWith('$') || key.includes('.')) continue;
    const isOperator =
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Types.ObjectId) &&
      !(value instanceof Date) &&
      Object.keys(value as Row).some((inner) => inner.startsWith('$'));
    if (!isOperator) out[key] = copy(value);
  }
  return out;
}

// --- the store -----------------------------------------------------------------

/** A transaction: copies of what it touched; `commit` lands them. */
export class FakeScoreSession {
  /** What `mongoTokenFor` reads; undefined once the transaction ended. */
  transaction: { isActive: boolean } | undefined = { isActive: true };
  readonly copies = new Map<FakeCollection, Row[]>();
  readonly written = new Set<FakeCollection>();
}

export class FakeQuestScoreStore {
  private readonly tables = new Map<FakeCollection, Row[]>();
  private readonly down = new Set<FakeCollection>();

  reset(): void {
    this.tables.clear();
    this.down.clear();
  }

  seed(collection: FakeCollection, rows: Row[]): void {
    const table = this.table(collection);
    for (const row of rows) {
      table.push(
        copy(
          row._id === undefined ? { _id: new Types.ObjectId(), ...row } : row,
        ),
      );
    }
  }

  rows(collection: FakeCollection): Row[] {
    return this.table(collection).map(copy);
  }

  /** Every call on this collection throws, as a store that is down. */
  fail(collection: FakeCollection): void {
    this.down.add(collection);
  }

  startSession(): FakeScoreSession {
    return new FakeScoreSession();
  }

  commit(session: FakeScoreSession): void {
    for (const collection of session.written) {
      this.tables.set(collection, session.copies.get(collection)!.map(copy));
    }
  }

  /** The rows a call sees: its session's copy, or the stored rows. */
  bucket(collection: FakeCollection, session?: unknown): Row[] {
    this.assertUp(collection);
    if (session === undefined || session === null)
      return this.table(collection);
    if (!(session instanceof FakeScoreSession))
      refuse('a session the store did not start');
    const owned = session as FakeScoreSession;
    if (!owned.transaction?.isActive)
      refuse('a session whose transaction ended');
    let rows = owned.copies.get(collection);
    if (!rows) {
      rows = this.table(collection).map(copy);
      owned.copies.set(collection, rows);
    }
    return rows;
  }

  markWritten(collection: FakeCollection, session?: unknown): void {
    if (session instanceof FakeScoreSession) session.written.add(collection);
  }

  assertUp(collection: FakeCollection): void {
    if (this.down.has(collection)) throw new Error(FAKE_STORE_DOWN);
  }

  private table(collection: FakeCollection): Row[] {
    let rows = this.tables.get(collection);
    if (!rows) {
      rows = [];
      this.tables.set(collection, rows);
    }
    return rows;
  }

  /** A model of one collection, as the adapters call it. */
  model(collection: FakeCollection): FakeModel {
    return new FakeModel(this, collection);
  }
}

/** A query: thenable, as a Mongoose query is; `lean()` answers plain rows. */
class FakeQuery<T> implements PromiseLike<T> {
  private sortSpec: unknown;
  private fields: Set<string> | null;
  private max: number | undefined;
  private plain = false;

  constructor(
    private readonly model: FakeModel,
    private readonly filter: Row,
    projection: unknown,
    private readonly session: unknown,
    private readonly single: boolean,
  ) {
    this.fields = inclusion(projection);
  }

  sort(spec: unknown): this {
    this.sortSpec = spec;
    return this;
  }

  select(fields: string): this {
    this.fields = inclusion(fields);
    return this;
  }

  limit(count: number): this {
    this.max = count;
    return this;
  }

  lean(): this {
    this.plain = true;
    return this;
  }

  exec(): Promise<T> {
    return Promise.resolve().then(() => {
      let rows = this.model
        .bucketFor(this.session)
        .filter((row) => rowMatches(row, this.filter));
      if (this.sortSpec !== undefined) rows = sortRows(rows, this.sortSpec);
      if (this.single) rows = rows.slice(0, 1);
      else if (this.max !== undefined && this.max > 0)
        rows = rows.slice(0, this.max);
      const answers = rows.map((row) =>
        this.plain
          ? project(copy(row), this.fields)
          : this.model.hydrate(project(copy(row), this.fields)),
      );
      return (this.single ? (answers[0] ?? null) : answers) as T;
    });
  }

  then<R1 = T, R2 = never>(
    resolve?: ((value: T) => R1 | PromiseLike<R1>) | null,
    reject?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.exec().then(resolve, reject);
  }
}

/** A hydrated document: its fields, the schema defaults and `toObject()`. */
export class FakeDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }

  toObject(): Row {
    const out: Row = {};
    for (const [key, value] of Object.entries(this)) out[key] = copy(value);
    return out;
  }
}

export class FakeModel {
  constructor(
    private readonly store: FakeQuestScoreStore,
    readonly collectionName: FakeCollection,
  ) {}

  bucketFor(session: unknown): Row[] {
    return this.store.bucket(this.collectionName, session);
  }

  hydrate(row: Row): FakeDocument {
    return new FakeDocument({
      ...copy(HYDRATED_DEFAULTS[this.collectionName] ?? {}),
      ...row,
    });
  }

  findById(id: unknown): FakeQuery<Row | null> {
    const cast = typeof id === 'string' ? new Types.ObjectId(id) : id;
    return new FakeQuery(this, { _id: cast }, undefined, undefined, true);
  }

  findOne(filter: Row, projection?: unknown, options?: { session?: unknown }) {
    return new FakeQuery<Row | null>(
      this,
      filter,
      projection ?? undefined,
      options?.session,
      true,
    );
  }

  find(filter: Row, projection?: unknown, options?: { session?: unknown }) {
    return new FakeQuery<Row[]>(
      this,
      filter,
      projection ?? undefined,
      options?.session,
      false,
    );
  }

  async distinct(field: string, filter: Row): Promise<unknown[]> {
    const values: unknown[] = [];
    for (const row of this.bucketFor(undefined)) {
      if (!rowMatches(row, filter)) continue;
      const value = valueAtPath(row, field);
      if (value === undefined) continue;
      if (!values.some((each) => sameValue(each, value)))
        values.push(copy(value));
    }
    return values;
  }

  async aggregate(pipeline: Row[], session?: unknown): Promise<Row[]> {
    let rows = this.bucketFor(session).map(copy);
    for (const stage of pipeline) {
      const [[name, spec]] = Object.entries(stage);
      if (name === '$match')
        rows = rows.filter((row) => rowMatches(row, spec as Row));
      else if (name === '$sort') rows = sortRows(rows, spec);
      else if (name === '$lookup') {
        const from = (spec as Row).from as FakeCollection;
        rows = lookupStage(rows, spec as Row, this.store.bucket(from, session));
      } else if (name === '$unset' && typeof spec === 'string') {
        for (const row of rows) delete row[spec];
      } else if (name === '$unwind') rows = unwindStage(rows, spec);
      else if (name === '$project') rows = projectStage(rows, spec as Row);
      else if (name === '$group') rows = groupStage(rows, spec as Row);
      else refuse(`the stage ${name}`);
    }
    return rows;
  }

  /** Mongoose's `create` of an array of rows, one new document each, in order. */
  async create(
    rows: Row[],
    options: { session?: unknown },
  ): Promise<FakeDocument[]> {
    const model =
      CREATED[this.collectionName] ??
      refuse(`a create on ${this.collectionName}`);
    if (!Array.isArray(rows)) refuse('a create of a row outside an array');
    const created: FakeDocument[] = [];
    for (const input of rows) {
      const doc = new model(input);
      await doc.validate();
      const now = new Date();
      const row: Row = {
        ...(doc.toObject({ versionKey: false }) as Row),
        createdAt: now,
        updatedAt: now,
        __v: 0,
      };
      const bucket = this.bucketFor(options.session);
      assertUnique(model.schema, this.collectionName, bucket, row);
      bucket.push(copy(row));
      this.store.markWritten(this.collectionName, options.session);
      created.push(this.hydrate(row));
    }
    return created;
  }

  async updateOne(
    filter: Row,
    update: Row,
    options?: { session?: unknown },
  ): Promise<{
    acknowledged: true;
    matchedCount: number;
    modifiedCount: number;
  }> {
    const rows = this.bucketFor(options?.session);
    const index = rows.findIndex((row) => rowMatches(row, filter));
    if (index < 0)
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    rows[index] = applyUpdate(
      rows[index],
      this.withTimestamps(update, false),
      false,
    );
    this.store.markWritten(this.collectionName, options?.session);
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  }

  async findOneAndUpdate(
    filter: Row,
    update: Row,
    options: {
      returnDocument?: 'before' | 'after';
      sort?: unknown;
      session?: unknown;
    },
  ): Promise<FakeDocument | null> {
    const rows = this.bucketFor(options.session);
    const candidates = sortRows(
      rows.filter((row) => rowMatches(row, filter)),
      options.sort ?? {},
    );
    const target = candidates[0];
    if (!target) return null;
    const index = rows.indexOf(target);
    const after = applyUpdate(
      target,
      this.withTimestamps(update, false),
      false,
    );
    rows[index] = after;
    this.store.markWritten(this.collectionName, options.session);
    return this.hydrate(
      copy(options.returnDocument === 'after' ? after : target),
    );
  }

  async bulkWrite(
    operations: Array<{
      updateOne?: { filter: Row; update: Row; upsert?: boolean };
    }>,
    options: { ordered?: boolean },
  ): Promise<{ upsertedCount: number; matchedCount: number }> {
    if (options.ordered !== false) refuse('an ordered bulk write');
    const rows = this.bucketFor(undefined);
    let upsertedCount = 0;
    let matchedCount = 0;
    for (const operation of operations) {
      const one =
        operation.updateOne ?? refuse('a bulk operation other than updateOne');
      if (one.upsert !== true) refuse('a bulk updateOne without upsert');
      const index = rows.findIndex((row) => rowMatches(row, one.filter));
      if (index >= 0) {
        rows[index] = applyUpdate(
          rows[index],
          this.withTimestamps(one.update, false),
          false,
        );
        matchedCount += 1;
      } else {
        rows.push(
          applyUpdate(
            { _id: new Types.ObjectId(), ...filterEqualities(one.filter) },
            this.withTimestamps(one.update, true),
            true,
          ),
        );
        upsertedCount += 1;
      }
    }
    return { upsertedCount, matchedCount };
  }

  /** Mongoose's timestamps: `updatedAt` on an update, `createdAt` (and `__v: 0`) on an upsert's insert. */
  private withTimestamps(update: Row, inserting: boolean): Row {
    if (!TIMESTAMPED.has(this.collectionName)) return update;
    const now = new Date();
    const next: Row = { ...update };
    next.$set = { ...((update.$set as Row | undefined) ?? {}), updatedAt: now };
    if (inserting) {
      // Mongoose also stores the version key on an upsert's insert.
      next.$setOnInsert = {
        ...((update.$setOnInsert as Row | undefined) ?? {}),
        createdAt: now,
        __v: 0,
      };
    }
    return next;
  }
}

/** MongoDB's refusal of a row that repeats one of the schema's unique indexes. */
function assertUnique(
  schema: Schema,
  collection: FakeCollection,
  rows: Row[],
  row: Row,
): void {
  for (const [fields, options] of schema.indexes()) {
    if (!(options as { unique?: boolean } | undefined)?.unique) continue;
    const keys = Object.keys(fields);
    const taken = rows.some((other) =>
      keys.every((key) =>
        sameValue(valueAtPath(other, key), valueAtPath(row, key)),
      ),
    );
    if (!taken) continue;
    const name = (options as { name?: string }).name;
    throw Object.assign(
      new Error(
        `E11000 duplicate key error collection: ${collection} index: ${name}`,
      ),
      {
        code: 11000,
        keyPattern: { ...fields },
        keyValue: Object.fromEntries(
          keys.map((key) => [key, valueAtPath(row, key)]),
        ),
      },
    );
  }
}

/** `TransactionPort` over the stand-in: one session per run, a real MongoDB token. */
export class FakeScoreTransactions extends TransactionPort {
  constructor(private readonly store: FakeQuestScoreStore) {
    super();
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const session = this.store.startSession();
    const tx = mongoTokenFor(session as never);
    try {
      const result = await fn(tx);
      this.store.commit(session);
      return result;
    } finally {
      session.transaction = undefined;
    }
  }
}
