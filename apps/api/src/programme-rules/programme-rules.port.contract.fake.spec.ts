import { MongoProgrammeRulesAdapter } from './programme-rules.mongo.adapter';
import { describeProgrammeRulesPortContract } from './programme-rules.port.contract';

/**
 * The programme-rules port's shared contract, run in CI (#6396 Part 3).
 *
 * `programme-rules.port.contract.mongo.spec.ts` runs the same suite on a real
 * MongoDB replica set and stays the authority, but it skips in CI. Here the
 * real adapter runs over an in-memory model. The fake stores each field as
 * given: it does not fill schema defaults or recast values. It does refuse a
 * sequence below 1, and a repeated `(source, programme_id, kind, sequence)`
 * with the same duplicate-key code the MongoDB adapter already understands.
 */

const STORE_ONLY = new Set(['_id', '__v']);

type Row = Record<string, unknown>;

/** A copy a caller can mutate without changing the stored row. */
function copyRow(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) out[key] = new Date(value.getTime());
    else if (Array.isArray(value)) out[key] = [...value];
    else out[key] = value;
  }
  return out;
}

/** Comparable form of one sort key. Dates compare by instant, not by object. */
function sortValue(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  if (
    value !== null &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof value.toHexString === 'function'
  ) {
    return value.toHexString();
  }
  if (value == null) return '';
  return String(value);
}

/** Sort by the spec's key order. Direction is `1` or `-1`. `<`, not locale. */
function compareRows(
  left: Row,
  right: Row,
  spec: Record<string, number>,
): number {
  for (const [key, direction] of Object.entries(spec)) {
    const a = sortValue(left[key]);
    const b = sortValue(right[key]);
    if (a < b) return -direction;
    if (a > b) return direction;
  }
  return 0;
}

function matches(row: Row, filter: Row): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (
      expected !== null &&
      typeof expected === 'object' &&
      '$in' in expected
    ) {
      const list = (expected as { $in: readonly unknown[] }).$in;
      if (list.length === 0 || !list.includes(row[key])) return false;
      continue;
    }
    if (row[key] !== expected) return false;
  }
  return true;
}

/** `find` / `findOne` chain: `sort`, `limit`, `lean`, `exec`. */
class FindQuery {
  private spec: Record<string, number> | null = null;
  private max: number | null = null;

  constructor(
    private readonly rows: Row[],
    private readonly one: boolean,
  ) {}

  sort(spec: Record<string, number>): this {
    this.spec = spec;
    return this;
  }

  limit(count: number): this {
    this.max = count;
    return this;
  }

  lean(): this {
    return this;
  }

  exec(): Promise<Row | Row[] | null> {
    let rows = this.rows.map(copyRow);
    if (this.spec) {
      const spec = this.spec;
      rows = [...rows].sort((left, right) => compareRows(left, right, spec));
    }
    if (this.max !== null) rows = rows.slice(0, this.max);
    if (this.one) return Promise.resolve(rows[0] ?? null);
    return Promise.resolve(rows);
  }
}

/**
 * The model the adapter calls. `create` rejects sequence `< 1` with an
 * ordinary error, and a duplicate sequence with `{ code: 11000 }`.
 */
class FakeProgrammeModel {
  readonly rows: Row[] = [];
  private nextId = 1;

  find(filter: Row = {}): FindQuery {
    return new FindQuery(
      this.rows.filter((row) => matches(row, filter)),
      false,
    );
  }

  findOne(filter: Row = {}): FindQuery {
    return new FindQuery(
      this.rows.filter((row) => matches(row, filter)),
      true,
    );
  }

  /** A driver insert: the document as given, with no schema defaults. */
  insertRaw(row: Row): void {
    const stored = copyRow(row);
    if (stored._id === undefined) {
      stored._id = this.nextId;
      this.nextId += 1;
    }
    this.rows.push(stored);
  }

  async create(doc: Row): Promise<Row> {
    const sequence = doc.sequence;
    if (typeof sequence !== 'number' || !(sequence >= 1)) {
      throw new Error('sequence must be at least 1');
    }
    const clash = this.rows.some(
      (row) =>
        row.source === doc.source &&
        row.programme_id === doc.programme_id &&
        row.kind === doc.kind &&
        row.sequence === doc.sequence,
    );
    if (clash) {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    }
    const stored = copyRow(doc);
    stored._id = this.nextId;
    this.nextId += 1;
    this.rows.push(stored);
    return stored;
  }
}

/** A model whose every call fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query: Record<string, unknown> = {
    sort: () => query,
    limit: () => query,
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy({}, { get: () => () => query });
}

describe('MongoProgrammeRulesAdapter on the fake store (CI)', () => {
  let model: FakeProgrammeModel;

  describeProgrammeRulesPortContract('fake store', () => ({
    port: () => new MongoProgrammeRulesAdapter(model as never),
    reset: async () => {
      model = new FakeProgrammeModel();
    },
    stored: async () =>
      model.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !STORE_ONLY.has(key)),
        ),
      ),
    storeRaw: async (row) => {
      model.insertRaw(row);
    },
    brokenPort: () => new MongoProgrammeRulesAdapter(brokenModel() as never),
    prepareInsertionOrder: async () => {},
    restoreStoreOrder: async () => {},
  }));
});
