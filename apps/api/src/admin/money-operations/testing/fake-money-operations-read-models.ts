import mongoose, { type Schema, Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * #6405 Part 4b: in-memory stand-ins for the Conversion and MissionOrder
 * models behind `AdminMoneyOperationsPort`'s reads, for the port contract in
 * CI. They answer only the call shapes `MongoAdminMoneyOperationsAdapter`
 * sends; any other query method is missing, so an adapter that adds one
 * fails instead of being ignored:
 *
 * - `find(filter)` then `select`, `sort`, `skip`, `limit`, `maxTimeMS`,
 *   `lean` and `exec`;
 * - `findOne(filter, projection?)` then `select`, `lean` and `exec`;
 * - `countDocuments(filter)` then `exec`.
 *
 * The filter is cast by Mongoose itself (the real schema on a Mongoose that
 * never connects), so text for a Number path becomes a number, and text
 * that is not one fails the read with Mongoose's own CastError. The cast
 * filter is then compared as MongoDB compares it (`mongoFilterMatches`: no
 * cast of its own, a null matches a missing field). A projection is a text
 * of names or `{ field: 1 }` entries, dotted paths included, with `_id: 0`
 * to leave the id out. `sort` orders by dates, numbers, text and ObjectIds,
 * missing and null first. A read that is not lean answers documents, not
 * plain rows. A broken model rejects every read. With a time per row, a read
 * that names a `maxTimeMS` shorter than its scan fails with MongoDB's code
 * 50, and one that names none answers.
 */
type Row = Record<string, unknown>;

/** What a read that is not lean answers: a document, not a plain row. */
class FakeReadDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

function copy<T>(value: T): T {
  if (value instanceof Types.ObjectId) {
    return new Types.ObjectId(value.toHexString()) as T;
  }
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copy(item)]),
    ) as T;
  }
  return value;
}

/** The `{ path: 0 | 1 }` entries of a text or object projection. */
function projectionEntries(projection: unknown): [string, number][] {
  if (typeof projection === 'string') {
    return projection
      .split(/\s+/)
      .filter((name) => name.length > 0)
      .map((name) => {
        if (name.startsWith('-')) {
          throw new Error(`fake store: no exclusion like ${name}`);
        }
        return [name, 1];
      });
  }
  if (
    projection === null ||
    typeof projection !== 'object' ||
    Array.isArray(projection)
  ) {
    throw new Error(`fake store: no projection like ${String(projection)}`);
  }
  return Object.entries(projection as Row).map(([path, value]) => {
    if (value !== 0 && value !== 1) {
      throw new Error(`fake store: ${path} must be 0 or 1`);
    }
    if (value === 0 && path !== '_id') {
      throw new Error(`fake store: only _id may be left out, not ${path}`);
    }
    return [path, value];
  });
}

/** An inclusion projection as MongoDB answers it. */
function project(doc: Row, projection: unknown): Row {
  const entries = projectionEntries(projection);
  const out: Row = {};
  const idLeftOut = entries.some(([path, value]) => path === '_id' && !value);
  if (!idLeftOut && doc._id !== undefined) out._id = doc._id;
  for (const [path, value] of entries) {
    if (path === '_id' || !value) continue;
    const keys = path.split('.');
    let from: unknown = doc;
    for (const key of keys) {
      from =
        from !== null && typeof from === 'object' && !Array.isArray(from)
          ? (from as Row)[key]
          : undefined;
    }
    if (from === undefined) continue;
    let into = out;
    for (const key of keys.slice(0, -1)) {
      into[key] = (into[key] as Row | undefined) ?? {};
      into = into[key] as Row;
    }
    into[keys[keys.length - 1]] = from;
  }
  return out;
}

/** MongoDB's order across the types these reads sort on. */
function compare(a: unknown, b: unknown): number {
  const rank = (value: unknown) =>
    value === null || value === undefined
      ? 0
      : typeof value === 'number'
        ? 1
        : typeof value === 'string'
          ? 2
          : value instanceof Types.ObjectId
            ? 3
            : value instanceof Date
              ? 4
              : 5;
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 5) throw new Error('fake store: cannot sort this value');
  if (ra === 0) return 0;
  if (ra === 3) {
    return (a as Types.ObjectId)
      .toHexString()
      .localeCompare((b as Types.ObjectId).toHexString());
  }
  const left = ra === 4 ? (a as Date).getTime() : (a as number | string);
  const right = ra === 4 ? (b as Date).getTime() : (b as number | string);
  return left < right ? -1 : left > right ? 1 : 0;
}

type ReadCall = {
  method: 'find' | 'findOne' | 'countDocuments';
  filter: Row;
  projection?: unknown;
  sort?: Record<string, 1 | -1>;
  skip?: number;
  limit?: number;
  maxTimeMS?: number;
  lean: boolean;
};

export class FakeReadModel {
  /** The real schema on a Mongoose that never connects: it only casts. */
  private readonly caster: mongoose.Model<Row>;

  constructor(
    readonly collectionName: string,
    private readonly modelName: string,
    private readonly schema: Schema,
    private readonly broken: boolean,
    private readonly docs: Row[] = [],
    private readonly msPerRow = 0,
  ) {
    this.caster = new mongoose.Mongoose().model<Row>(modelName, schema);
  }

  // ---- what the harness reads and writes outside the port ----

  seed(rows: readonly Row[]): void {
    for (const row of rows) this.docs.push(copy(row));
  }

  clear(): void {
    this.docs.length = 0;
  }

  /** The same rows, read at `msPerRow` of scan time per stored row. */
  slowed(msPerRow: number): FakeReadModel {
    return new FakeReadModel(
      this.collectionName,
      this.modelName,
      this.schema,
      this.broken,
      this.docs,
      msPerRow,
    );
  }

  /** The same rows, every read of which fails. */
  failing(): FakeReadModel {
    return new FakeReadModel(
      this.collectionName,
      this.modelName,
      this.schema,
      true,
      this.docs,
    );
  }

  // ---- the model calls the adapter sends ----

  find(filter: Row, ...extra: unknown[]) {
    this.refuseExtra('find', extra);
    const call: ReadCall = { method: 'find', filter, lean: false };
    const chain = {
      select: (projection: unknown) => {
        call.projection = projection;
        return chain;
      },
      sort: (sort: Record<string, 1 | -1>) => {
        call.sort = sort;
        return chain;
      },
      skip: (skip: number) => {
        call.skip = skip;
        return chain;
      },
      limit: (limit: number) => {
        call.limit = limit;
        return chain;
      },
      maxTimeMS: (ms: number) => {
        call.maxTimeMS = ms;
        return chain;
      },
      lean: () => {
        call.lean = true;
        return chain;
      },
      exec: async () => this.read(call),
    };
    return chain;
  }

  findOne(filter: Row, projection?: unknown, ...extra: unknown[]) {
    this.refuseExtra('findOne', extra);
    const call: ReadCall = {
      method: 'findOne',
      filter,
      projection,
      limit: 1,
      lean: false,
    };
    const chain = {
      select: (selected: unknown) => {
        call.projection = selected;
        return chain;
      },
      lean: () => {
        call.lean = true;
        return chain;
      },
      exec: async () => (await this.read(call))[0] ?? null,
    };
    return chain;
  }

  countDocuments(filter: Row, ...extra: unknown[]) {
    this.refuseExtra('countDocuments', extra);
    const call: ReadCall = { method: 'countDocuments', filter, lean: true };
    return { exec: async () => (await this.read(call)).length };
  }

  // ---- internals ----

  private async read(call: ReadCall): Promise<Row[]> {
    if (this.broken) {
      throw new Error(`fake store: ${this.collectionName} is failing`);
    }
    if (
      this.msPerRow > 0 &&
      call.maxTimeMS !== undefined &&
      this.docs.length * this.msPerRow > call.maxTimeMS
    ) {
      throw Object.assign(new Error('operation exceeded time limit'), {
        code: 50,
        codeName: 'MaxTimeMSExpired',
      });
    }
    const filter = this.caster.find(call.filter).cast(this.caster) as Row;
    let rows = this.docs.filter((doc) => mongoFilterMatches(doc, filter));
    if (call.sort) {
      const keys = Object.entries(call.sort);
      rows = [...rows].sort((a, b) => {
        for (const [key, direction] of keys) {
          const order = compare(a[key], b[key]) * direction;
          if (order !== 0) return order;
        }
        return 0;
      });
    }
    const from = call.skip ?? 0;
    rows = rows.slice(
      from,
      call.limit === undefined || call.limit === 0
        ? undefined
        : from + call.limit,
    );
    return rows.map((doc) => {
      const row = copy(
        call.projection === undefined ? doc : project(doc, call.projection),
      );
      return call.lean ? row : (new FakeReadDocument(row) as unknown as Row);
    });
  }

  private refuseExtra(call: string, extra: unknown[]): void {
    if (extra.length > 0) {
      throw new Error(`fake store: ${call} takes no further argument`);
    }
  }
}
