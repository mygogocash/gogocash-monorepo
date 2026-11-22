import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';

import {
  UserAccountPort,
  type UserAccountWriteOptions,
} from './user-account.port';

/**
 * In-memory `UserAccountPort` for the store-neutral contract. It applies
 * `$set`, `$unset`, `$inc`, `$addToSet` and a plain update (which MongoDB
 * stores as `$set`). Unique fields match the account indexes the contract
 * cares about: `id_firebase`, a non-empty `email`, a non-empty
 * `verified_phone_e164`, and a non-empty social or password id.
 */

const UNIQUE_FIELDS = [
  'id_firebase',
  'email',
  'verified_phone_e164',
  'id_line',
  'id_google',
  'id_facebook',
  'id_telegram',
  'id_password',
] as const;

function idOf(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value && typeof value === 'object' && 'toHexString' in value) {
    const hex = (value as { toHexString?: () => string }).toHexString;
    if (typeof hex === 'function') return hex.call(value);
  }
  return String(value);
}

function sameId(left: unknown, right: unknown): boolean {
  return idOf(left) === idOf(right);
}

function isOperator(update: Record<string, unknown>): boolean {
  return Object.keys(update).some((key) => key.startsWith('$'));
}

function matchesClause(row: Record<string, unknown>, clause: unknown): boolean {
  if (!clause || typeof clause !== 'object' || Array.isArray(clause)) {
    return false;
  }
  return Object.entries(clause as Record<string, unknown>).every(
    ([key, expected]) => matchesValue(row[key], expected),
  );
}

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (expected instanceof Types.ObjectId) return sameId(actual, expected);
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    const op = expected as Record<string, unknown>;
    if ('$ne' in op) return !sameId(actual, op.$ne) && actual !== op.$ne;
    if ('$eq' in op) {
      if (op.$type === 'string' && typeof actual !== 'string') {
        if (Array.isArray(actual)) {
          return actual.some(
            (item) => typeof item === 'string' && item === op.$eq,
          );
        }
        return false;
      }
      return actual === op.$eq || sameId(actual, op.$eq);
    }
    return false;
  }
  if (actual instanceof Types.ObjectId) return sameId(actual, expected);
  return actual === expected;
}

function matches(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or' && Array.isArray(expected)) {
      return expected.some((clause) => matchesClause(row, clause));
    }
    return matchesValue(row[key], expected);
  });
}

function clone(row: Record<string, unknown>): Record<string, unknown> {
  return { ...row };
}

export class FakeUserAccount extends UserAccountPort {
  readonly rows: Record<string, unknown>[] = [];
  fail: Error | null = null;

  findOne(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const refused = this.refused();
    if (refused) return refused;
    const found = this.rows.find((row) => matches(row, filter));
    return Promise.resolve(found ? clone(found) : null);
  }

  findById(id: unknown): Promise<Record<string, unknown> | null> {
    return this.findOne({ _id: id });
  }

  count(filter: Record<string, unknown>, limit: number): Promise<number> {
    const refused = this.refused();
    if (refused) return refused;
    const n = this.rows.filter((row) => matches(row, filter)).length;
    return Promise.resolve(Math.min(n, limit));
  }

  exists(filter: Record<string, unknown>): Promise<boolean> {
    const refused = this.refused();
    if (refused) return refused;
    return Promise.resolve(this.rows.some((row) => matches(row, filter)));
  }

  modifyById(
    id: unknown,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null> {
    return this.modify({ _id: id }, update, options);
  }

  modifyOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null> {
    return this.modify(filter, update, options);
  }

  private modify(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null> {
    const refused = this.refused();
    if (refused) return refused;
    try {
      const index = this.rows.findIndex((row) => matches(row, filter));
      if (index < 0 && options.upsert !== true) return Promise.resolve(null);
      const base =
        index < 0
          ? { _id: filter._id ?? new Types.ObjectId(), ...plainFilter(filter) }
          : clone(this.rows[index]);
      const next = apply(base, update, index < 0);
      this.assertUnique(next, index);
      if (index < 0) this.rows.push(next);
      else this.rows[index] = next;
      return Promise.resolve(clone(next));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private assertUnique(next: Record<string, unknown>, index: number): void {
    for (const field of UNIQUE_FIELDS) {
      const value = next[field];
      if (typeof value !== 'string' || value === '') continue;
      const clash = this.rows.findIndex(
        (row, i) => i !== index && row[field] === value,
      );
      if (clash >= 0) {
        throw new DuplicateKeyError('A unique key refused the write.');
      }
    }
  }

  private refused(): Promise<never> | null {
    return this.fail ? Promise.reject(this.fail) : null;
  }
}

function plainFilter(filter: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filter)) {
    if (!key.startsWith('$') && (typeof value !== 'object' || value === null)) {
      out[key] = value;
    }
    if (value instanceof Types.ObjectId) out[key] = value;
  }
  return out;
}

function apply(
  row: Record<string, unknown>,
  update: Record<string, unknown>,
  inserting: boolean,
): Record<string, unknown> {
  const next = clone(row);
  if (!isOperator(update)) {
    Object.assign(next, update);
    return next;
  }
  const set = update.$set as Record<string, unknown> | undefined;
  if (set) Object.assign(next, set);
  const setOnInsert = update.$setOnInsert as
    Record<string, unknown> | undefined;
  if (inserting && setOnInsert) Object.assign(next, setOnInsert);
  const unset = update.$unset as Record<string, unknown> | undefined;
  if (unset) {
    for (const key of Object.keys(unset)) delete next[key];
  }
  const inc = update.$inc as Record<string, unknown> | undefined;
  if (inc) {
    for (const [key, by] of Object.entries(inc)) {
      const current = typeof next[key] === 'number' ? next[key] : 0;
      next[key] = (current as number) + (by as number);
    }
  }
  const add = update.$addToSet as Record<string, unknown> | undefined;
  if (add) {
    for (const [key, value] of Object.entries(add)) {
      const list = Array.isArray(next[key])
        ? [...(next[key] as unknown[])]
        : [];
      if (!list.includes(value)) list.push(value);
      next[key] = list;
    }
  }
  return next;
}
