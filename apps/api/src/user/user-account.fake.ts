import mongoose, { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';

import { RETIRED_PASSWORD_UIDS_INDEX } from './retired-password-uids-index.migration';
import { User, UserSchema } from './schemas/user.schema';
import {
  UserAccountPort,
  type UserAccountProjection,
  type UserAccountReadRow,
  type UserAccountWriteOptions,
} from './user-account.port';

/**
 * In-memory `UserAccountPort` for the store-neutral contract (#6399 Part 7a),
 * the leg PR CI runs. It answers as the MongoDB adapter does (fix round 1,
 * H1, M1, M2, L3):
 * - a hydrated answer is `Model.hydrate(row).toJSON()` from the real schema
 *   on a Mongoose instance with no connection: the schema's defaults and
 *   casts, `_id` an ObjectId, no `id` virtual. A lean write answers the
 *   stored row itself;
 * - values compare without casts, except an `_id`, which is cast from its
 *   24 hex digits as Mongoose casts it (anything else is a `CastError`); a
 *   field the row lacks matches `null` (bare or under `$eq`), as on MongoDB,
 *   and an array field matches a value it holds;
 * - a write sets `updatedAt`; an upsert's insert also sets `createdAt`, the
 *   filter's equality fields, the schema's defaults (Mongoose's
 *   `setDefaultsOnInsert`) and `__v: 0`; a plain update is a `$set`, also beside
 *   operators; `$addToSet` takes `$each`; `$inc` starts a missing field at 0
 *   and refuses a value that is not a number;
 * - a write answers the row from before it unless asked for the one after,
 *   as Mongoose does;
 * - the unique keys are production's: `id_firebase` (a row without it counts
 *   as null), `email`, `mobile` and `verified_phone_e164` (sparse: a row
 *   without the field is skipped, `''` and null are keys), and the social
 *   and password ids and the referral code (only a non-empty string is a
 *   key). A clash is a `DuplicateKeyError`;
 * - a hint must name an index the store has (the retired-uid index), or the
 *   read fails, as MongoDB fails it;
 * - rows keep their stored order, and the first row that matches is the one
 *   a write changes.
 * A filter or update operator, or a write option, that the service never
 * sends is refused with an error.
 */
type Row = Record<string, unknown>;

const offline = new mongoose.Mongoose();
const OfflineUser = offline.model<User>(User.name, UserSchema.clone());

/** The schema's defaults, as an upsert's insert stores them. */
const INSERT_DEFAULTS: Row = (() => {
  const doc = new OfflineUser({}).toObject() as unknown as Row;
  delete doc._id;
  return doc;
})();

const UNIQUE_KEYS: ReadonlyArray<{
  field: string;
  kind: 'full' | 'sparse' | 'nonEmptyString';
}> = [
  { field: 'id_firebase', kind: 'full' },
  { field: 'email', kind: 'sparse' },
  { field: 'mobile', kind: 'sparse' },
  { field: 'verified_phone_e164', kind: 'sparse' },
  { field: 'id_line', kind: 'nonEmptyString' },
  { field: 'id_google', kind: 'nonEmptyString' },
  { field: 'id_facebook', kind: 'nonEmptyString' },
  { field: 'id_password', kind: 'nonEmptyString' },
  { field: 'id_telegram', kind: 'nonEmptyString' },
  { field: 'referral_code', kind: 'nonEmptyString' },
];

const WRITE_OPTIONS = new Set([
  'upsert',
  'returnDocument',
  'runValidators',
  'lean',
]);
const UPDATE_OPERATORS = new Set(['$set', '$unset', '$inc', '$addToSet']);

function clone(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value !== null && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) out[key] = clone(inner);
    return out;
  }
  return value;
}

function cloneRow(row: Row): Row {
  return clone(row) as Row;
}

function hydrated(row: Row): Row {
  return OfflineUser.hydrate(cloneRow(row)).toJSON() as unknown as Row;
}

function project(row: Row, projection: UserAccountProjection): Row {
  return cloneRow(
    Object.fromEntries(
      Object.entries(row).filter(
        ([key]) => key === '_id' || projection[key] === 1,
      ),
    ),
  );
}

function selectedFields(fields: string): UserAccountProjection {
  return Object.fromEntries(fields.split(' ').map((field) => [field, 1]));
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function isOperatorObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

/** An id as Mongoose casts it: an ObjectId, or its 24 hex digits. */
function castId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return new Types.ObjectId(value);
  }
  throw new mongoose.Error.CastError('ObjectId', value, '_id');
}

/** The filter with its `_id` operands cast, as Mongoose casts a query. */
function castFilter(filter: Row): Row {
  if (!('_id' in filter)) return filter;
  const id = filter._id;
  if (!isOperatorObject(id)) return { ...filter, _id: castId(id) };
  const cast: Row = {};
  for (const [operator, operand] of Object.entries(id)) {
    cast[operator] =
      operator === '$in' && Array.isArray(operand)
        ? operand.map(castId)
        : castId(operand);
  }
  return { ...filter, _id: cast };
}

/**
 * One value of an equality against the row's field, as MongoDB reads it:
 * null matches a field the row lacks and a stored null; an array field
 * matches a value it holds.
 */
function fieldEquals(has: boolean, value: unknown, wanted: unknown): boolean {
  if (wanted === null || wanted === undefined) {
    return !has || value === null || value === undefined;
  }
  if (!has) return false;
  if (Array.isArray(value) && !Array.isArray(wanted)) {
    return value.some((item) => same(item, wanted));
  }
  return same(value, wanted);
}

function isString(has: boolean, value: unknown): boolean {
  if (!has) return false;
  if (Array.isArray(value))
    return value.some((item) => typeof item === 'string');
  return typeof value === 'string';
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key === '$or' || key === '$and') {
      if (!Array.isArray(wanted)) {
        throw new Error(`the in-memory users store takes ${key} as a list`);
      }
      return key === '$or'
        ? wanted.some((branch) => matches(row, castFilter(branch as Row)))
        : wanted.every((branch) => matches(row, castFilter(branch as Row)));
    }
    if (key.startsWith('$')) {
      throw new Error(`the in-memory users store has no ${key}`);
    }
    const arrayFirst = key.endsWith('.0');
    const stored = row[arrayFirst ? key.slice(0, -2) : key];
    const has = arrayFirst
      ? Array.isArray(stored) && stored.length > 0
      : Object.prototype.hasOwnProperty.call(row, key);
    const value = arrayFirst && Array.isArray(stored) ? stored[0] : stored;
    if (!isOperatorObject(wanted)) return fieldEquals(has, value, wanted);
    return Object.entries(wanted).every(([operator, operand]) => {
      if (operator === '$eq') return fieldEquals(has, value, operand);
      if (operator === '$ne') return !fieldEquals(has, value, operand);
      if (operator === '$exists') return has === operand;
      if (operator === '$lte' && operand instanceof Date) {
        return value instanceof Date && value.getTime() <= operand.getTime();
      }
      if (operator === '$in' && Array.isArray(operand)) {
        return operand.some((candidate) => fieldEquals(has, value, candidate));
      }
      if (
        operator === '$regex' &&
        typeof operand === 'string' &&
        wanted.$options === 'i'
      ) {
        return (
          typeof value === 'string' && new RegExp(operand, 'i').test(value)
        );
      }
      if (operator === '$options' && '$regex' in wanted && operand === 'i')
        return true;
      if (operator === '$type' && operand === 'string') {
        return isString(has, value);
      }
      throw new Error(`the in-memory users store has no ${operator}`);
    });
  });
}

/** The equality fields of a filter, which an upsert's insert copies. */
function equalityFields(filter: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(filter)) {
    if (!key.startsWith('$') && !isOperatorObject(value)) {
      out[key] = clone(value);
    }
  }
  return out;
}

/** A plain update, and plain fields beside operators, are a `$set`. */
function operatorsOf(update: Row): Row {
  const set: Row = {};
  const out: Row = {};
  for (const [key, value] of Object.entries(update)) {
    if (key.startsWith('$')) {
      if (!UPDATE_OPERATORS.has(key)) {
        throw new Error(`the in-memory users store has no ${key}`);
      }
      out[key] = value;
    } else {
      set[key] = value;
    }
  }
  if (Object.keys(set).length > 0) {
    out.$set = { ...((out.$set as Row | undefined) ?? {}), ...set };
  }
  return out;
}

function apply(row: Row, update: Row, now: Date, inserting: boolean): Row {
  const next = cloneRow(row);
  const operators = operatorsOf(update);
  const set = operators.$set as Row | undefined;
  if (set) {
    for (const [key, value] of Object.entries(set)) next[key] = clone(value);
  }
  const unset = operators.$unset as Row | undefined;
  if (unset) {
    for (const key of Object.keys(unset)) delete next[key];
  }
  const inc = operators.$inc as Row | undefined;
  if (inc) {
    for (const [key, by] of Object.entries(inc)) {
      const has = Object.prototype.hasOwnProperty.call(next, key);
      if (has && typeof next[key] !== 'number') {
        throw new Error(
          `Cannot apply $inc to a value of non-numeric type (${key})`,
        );
      }
      next[key] = (has ? (next[key] as number) : 0) + (by as number);
    }
  }
  const add = operators.$addToSet as Row | undefined;
  if (add) {
    for (const [key, value] of Object.entries(add)) {
      const has = Object.prototype.hasOwnProperty.call(next, key);
      if (has && !Array.isArray(next[key])) {
        throw new Error(`Cannot apply $addToSet to a non-array field (${key})`);
      }
      const list = has ? [...(next[key] as unknown[])] : [];
      const items =
        isOperatorObject(value) && '$each' in value
          ? (value.$each as unknown[])
          : [value];
      for (const item of items) {
        if (!list.some((existing) => same(existing, item))) {
          list.push(clone(item));
        }
      }
      next[key] = list;
    }
  }
  if (inserting) {
    for (const [key, value] of Object.entries(INSERT_DEFAULTS)) {
      if (!Object.prototype.hasOwnProperty.call(next, key)) {
        next[key] = clone(value);
      }
    }
    next.createdAt = new Date(now.getTime());
    next.__v = 0;
  }
  next.updatedAt = new Date(now.getTime());
  return next;
}

function uniqueKey(
  row: Row,
  field: string,
  kind: string,
): { key: unknown } | null {
  const has = Object.prototype.hasOwnProperty.call(row, field);
  const value = row[field];
  if (kind === 'full') return { key: has ? (value ?? null) : null };
  if (kind === 'sparse') return has ? { key: value ?? null } : null;
  return typeof value === 'string' && value > '' ? { key: value } : null;
}

export class FakeUserAccount extends UserAccountPort {
  fail: Error | null = null;
  /** The indexes a hint may name, as the replica set holds them. */
  readonly indexes = new Set<string>([RETIRED_PASSWORD_UIDS_INDEX.name]);

  constructor(readonly rows: Row[] = []) {
    super();
  }

  findOne(filter: Row): Promise<Row | null> {
    return this.answer(() => {
      const found = this.rows.find((row) => matches(row, castFilter(filter)));
      return found ? hydrated(found) : null;
    });
  }

  findById(id: unknown): Promise<Row | null> {
    return this.answer(() => {
      const _id = castId(id);
      const found = this.rows.find((row) => same(row._id, _id));
      return found ? hydrated(found) : null;
    });
  }

  count(filter: Row, limit: number): Promise<number> {
    return this.answer(() => {
      const n = this.rows.filter((row) =>
        matches(row, castFilter(filter)),
      ).length;
      return limit > 0 ? Math.min(n, limit) : n;
    });
  }

  findByIdSelect(id: unknown, fields: string): Promise<Row | null> {
    return this.findByIdProject(id, selectedFields(fields));
  }

  findByIdProject(
    id: unknown,
    projection: UserAccountProjection,
  ): Promise<Row | null> {
    return this.answer(() => {
      const _id = castId(id);
      const found = this.rows.find((row) => same(row._id, _id));
      return found ? project(found, projection) : null;
    });
  }

  findOneSelect(filter: Row, fields: string): Promise<Row | null> {
    return this.answer(() => {
      const cast = castFilter(filter);
      const found = this.rows.find((row) => matches(row, cast));
      return found ? project(found, selectedFields(fields)) : null;
    });
  }

  findPage(
    filter: Row,
    projection: UserAccountProjection,
    skip: number,
    limit: number,
  ): Promise<Row[]> {
    return this.answer(() => {
      const cast = castFilter(filter);
      return this.rows
        .filter((row) => matches(row, cast))
        .slice(skip, limit === 0 ? undefined : skip + limit)
        .map((row) =>
          OfflineUser.hydrate(
            project(row, projection),
            projection,
          ).toObject<Row>(),
        );
    });
  }

  findMany(
    filter: Row,
    projection?: UserAccountProjection,
  ): Promise<UserAccountReadRow[]> {
    return this.answer(() => {
      const cast = castFilter(filter);
      return this.rows
        .filter((row) => matches(row, cast))
        .map((row) =>
          OfflineUser.hydrate(
            projection ? project(row, projection) : cloneRow(row),
            projection && { _id: 1, ...projection },
          ).toObject<UserAccountReadRow>(),
        );
    });
  }

  findManyLean(filter: Row, projection: UserAccountProjection): Promise<Row[]> {
    return this.answer(() => {
      const cast = castFilter(filter);
      return this.rows
        .filter((row) => matches(row, cast))
        .map((row) => project(row, projection));
    });
  }

  findByIdLean(
    id: unknown,
    projection: UserAccountProjection,
  ): Promise<Row | null> {
    return this.findByIdProject(id, projection);
  }

  updateOne(
    filter: Row,
    update: Row,
    options?: { strict: false },
  ): Promise<void> {
    return this.answer(() => {
      const cast = castFilter(filter);
      const index = this.rows.findIndex((row) => matches(row, cast));
      if (index !== -1) this.updateRow(index, update, options?.strict);
    });
  }

  updateMany(filter: Row, update: Row): Promise<void> {
    return this.answer(() => {
      const cast = castFilter(filter);
      for (const [index, row] of this.rows.entries()) {
        if (matches(row, cast)) this.updateRow(index, update);
      }
    });
  }

  clearMemberAddressUndeliverable(input: {
    addresses: readonly string[];
    fingerprint: string;
    clearedAt: Date;
  }): Promise<number> {
    return this.answer(() => {
      const cast = castFilter({
        email: { $in: [...input.addresses] },
        email_undeliverable_fingerprint: input.fingerprint,
      });
      let modified = 0;
      for (const [index, row] of this.rows.entries()) {
        if (matches(row, cast)) {
          this.updateRow(index, {
            $set: { email_undeliverable_cleared_at: input.clearedAt },
            $unset: {
              email_undeliverable_at: '',
              email_undeliverable_reason: '',
              email_undeliverable_fingerprint: '',
            },
          });
          modified += 1;
        }
      }
      return modified;
    });
  }

  private updateRow(index: number, update: Row, strict?: false): void {
    const operators = operatorsOf(update);
    const accepted =
      strict === false
        ? operators
        : Object.fromEntries(
            Object.entries(operators).map(([operator, fields]) => [
              operator,
              Object.fromEntries(
                Object.entries(fields as Row).filter(([field]) =>
                  OfflineUser.schema.path(field),
                ),
              ),
            ]),
          );
    const next = apply(this.rows[index], accepted, new Date(), false);
    this.assertUnique(next, index);
    this.rows[index] = next;
  }

  countAll(filter: Row): Promise<number> {
    return this.count(filter, 0);
  }

  findFirst(filter: Row): Promise<Row[]> {
    return this.answer(() => {
      const cast = castFilter(filter);
      const found = this.rows.find((row) => matches(row, cast));
      return found
        ? [OfflineUser.hydrate(cloneRow(found)).toObject<Row>()]
        : [];
    });
  }

  exists(filter: Row, hint?: string): Promise<boolean> {
    return this.answer(() => {
      if (hint !== undefined && !this.indexes.has(hint)) {
        throw Object.assign(
          new Error('hint provided does not correspond to an existing index'),
          { name: 'MongoServerError', code: 2 },
        );
      }
      return this.rows.some((row) => matches(row, castFilter(filter)));
    });
  }

  modifyById(
    id: unknown,
    update: Row,
    options: UserAccountWriteOptions,
  ): Promise<Row | null> {
    return this.answer(() => this.modify({ _id: castId(id) }, update, options));
  }

  modifyOne(
    filter: Row,
    update: Row,
    options: UserAccountWriteOptions,
  ): Promise<Row | null> {
    return this.answer(() => this.modify(castFilter(filter), update, options));
  }

  private modify(
    filter: Row,
    update: Row,
    options: UserAccountWriteOptions,
  ): Row | null {
    for (const key of Object.keys(options)) {
      if (!WRITE_OPTIONS.has(key)) {
        throw new Error(`the in-memory users store has no option ${key}`);
      }
    }
    const index = this.rows.findIndex((row) => matches(row, filter));
    if (index < 0 && options.upsert !== true) return null;
    const now = new Date();
    const inserting = index < 0;
    const before = inserting ? null : this.rows[index];
    const base = inserting
      ? { _id: new Types.ObjectId(), ...equalityFields(filter) }
      : before!;
    const after = apply(base, update, now, inserting);
    this.assertUnique(after, index);
    if (inserting) this.rows.push(after);
    else this.rows[index] = after;
    const answered = options.returnDocument === 'after' ? after : before;
    if (!answered) return null;
    return options.lean ? cloneRow(answered) : hydrated(answered);
  }

  private assertUnique(next: Row, index: number): void {
    for (const { field, kind } of UNIQUE_KEYS) {
      const mine = uniqueKey(next, field, kind);
      if (!mine) continue;
      const clash = this.rows.some((row, i) => {
        if (i === index) return false;
        const theirs = uniqueKey(row, field, kind);
        return theirs !== null && same(theirs.key, mine.key);
      });
      if (clash) throw new DuplicateKeyError('A unique key refused the write.');
    }
  }

  private answer<T>(read: () => T): Promise<T> {
    if (this.fail) return Promise.reject(this.fail);
    try {
      return Promise.resolve(read());
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
