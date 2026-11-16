import { Types } from 'mongoose';

/**
 * In-memory stand-in for the quest_outbox collection (#6403 Part 1).
 * An ObjectId matches only an equal ObjectId, a string only an equal
 * string, and a Date only an equal Date. The real adapter runs the port
 * contract on it, so the CI unit suite sees the same behaviour the
 * replica set does.
 */

type Row = Record<string, unknown> & { _id: Types.ObjectId };

function isObjectId(value: unknown): value is Types.ObjectId {
  return (
    value instanceof Types.ObjectId ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
      typeof (value as { toHexString?: unknown }).toHexString === 'function')
  );
}

function sameValue(left: unknown, right: unknown): boolean {
  if (isObjectId(left) && isObjectId(right)) {
    return left.toHexString() === right.toHexString();
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  if (
    typeof left === typeof right &&
    (typeof left !== 'object' || left === null)
  ) {
    return left === right;
  }
  return false;
}

function matches(row: Row, filter: Record<string, unknown>): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    const actual = row[key];
    if (
      expected &&
      typeof expected === 'object' &&
      !isObjectId(expected) &&
      !(expected instanceof Date)
    ) {
      const clause = expected as { $in?: unknown[]; $regex?: string };
      if (Array.isArray(clause.$in)) {
        if (!clause.$in.some((item) => sameValue(item, actual))) return false;
        continue;
      }
      if (typeof clause.$regex === 'string') {
        if (typeof actual !== 'string') return false;
        if (!new RegExp(clause.$regex).test(actual)) return false;
        continue;
      }
    }
    if (!sameValue(actual, expected)) return false;
  }
  return true;
}

function compare(left: Row, right: Row, sort: Record<string, 1 | -1>): number {
  for (const [key, direction] of Object.entries(sort)) {
    const a = left[key];
    const b = right[key];
    const aTime = a instanceof Date ? a.getTime() : 0;
    const bTime = b instanceof Date ? b.getTime() : 0;
    if (a instanceof Date || b instanceof Date) {
      if (aTime !== bTime) return aTime < bTime ? -direction : direction;
      continue;
    }
    if (a === b) continue;
    if (typeof a === 'string' && typeof b === 'string' && a !== b) {
      return a < b ? -direction : direction;
    }
  }
  return 0;
}

function duplicateKey(): Error & { code: number } {
  const error = new Error('E11000 duplicate key error') as Error & {
    code: number;
  };
  error.code = 11000;
  return error;
}

class Query {
  private sortSpec: Record<string, 1 | -1> | null = null;
  private max: number | null = null;
  private one = false;

  constructor(
    private readonly rows: Row[],
    private readonly filter: Record<string, unknown>,
    one: boolean,
  ) {
    this.one = one;
  }

  sort(spec: Record<string, 1 | -1>): this {
    this.sortSpec = spec;
    return this;
  }

  limit(max: number): this {
    this.max = max;
    return this;
  }

  select(_projection: unknown): this {
    return this;
  }

  private matched(): Row[] {
    let found = this.rows.filter((row) => matches(row, this.filter));
    if (this.sortSpec) {
      found = [...found].sort((left, right) =>
        compare(left, right, this.sortSpec!),
      );
    }
    if (this.one) found = found.slice(0, 1);
    else if (this.max != null) found = found.slice(0, this.max);
    return found.map((row) => ({
      ...row,
      payload: { ...(row.payload as object) },
    }));
  }

  lean(): Promise<Row | Row[] | null> {
    const found = this.matched();
    return Promise.resolve(this.one ? (found[0] ?? null) : found);
  }

  then<T>(
    onFulfilled: (value: Row[]) => T,
    onRejected?: (error: unknown) => T,
  ): Promise<T> {
    return Promise.resolve(this.matched()).then(onFulfilled, onRejected);
  }
}

export class FakeQuestOutboxStore {
  readonly rows: Row[] = [];

  private query(filter: Record<string, unknown>, one: boolean): Query {
    return new Query(this.rows, filter, one);
  }

  find(filter: Record<string, unknown>): Query {
    return this.query(filter, false);
  }

  findOne(filter: Record<string, unknown>): Query {
    return this.query(filter, true);
  }

  async create(row: Record<string, unknown>): Promise<Row> {
    const clash = this.rows.find(
      (stored) =>
        stored.source_type === row.source_type &&
        stored.source_event_id === row.source_event_id,
    );
    if (clash) throw duplicateKey();
    const stored: Row = {
      ...row,
      payload: { ...(row.payload as object) },
      _id: new Types.ObjectId(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.rows.push(stored);
    return { ...stored };
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: {
      $setOnInsert?: Record<string, unknown>;
      $set?: Record<string, unknown>;
    },
    options?: { upsert?: boolean },
  ): Promise<{ upsertedCount: number; modifiedCount: number }> {
    const index = this.rows.findIndex((row) => matches(row, filter));
    if (index >= 0) {
      if (update.$set) Object.assign(this.rows[index], update.$set);
      return { upsertedCount: 0, modifiedCount: update.$set ? 1 : 0 };
    }
    if (options?.upsert && update.$setOnInsert) {
      const sourceType = update.$setOnInsert.source_type;
      const sourceEventId = update.$setOnInsert.source_event_id;
      const clash = this.rows.find(
        (stored) =>
          stored.source_type === sourceType &&
          stored.source_event_id === sourceEventId,
      );
      if (clash) throw duplicateKey();
      this.rows.push({
        ...update.$setOnInsert,
        payload: { ...(update.$setOnInsert.payload as object) },
        _id: new Types.ObjectId(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      return { upsertedCount: 1, modifiedCount: 0 };
    }
    return { upsertedCount: 0, modifiedCount: 0 };
  }

  async updateMany(
    filter: Record<string, unknown>,
    update: { $set?: Record<string, unknown> },
  ): Promise<{ modifiedCount: number }> {
    let modifiedCount = 0;
    for (const row of this.rows) {
      if (!matches(row, filter)) continue;
      if (update.$set) {
        Object.assign(row, update.$set, { updatedAt: new Date() });
        modifiedCount += 1;
      }
    }
    return { modifiedCount };
  }
}

export function throwingQuestOutboxModel(): FakeQuestOutboxStore {
  const fail = () => Promise.reject(new Error('store down'));
  const query = () => {
    const q = {
      sort: () => q,
      limit: () => q,
      select: () => q,
      lean: fail,
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (error: unknown) => unknown,
      ) => fail().then(onFulfilled, onRejected),
    };
    return q;
  };
  return {
    create: fail,
    updateOne: fail,
    updateMany: fail,
    find: query,
    findOne: query,
  } as unknown as FakeQuestOutboxStore;
}
