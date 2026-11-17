import { Types } from 'mongoose';

import { MISSION_ORDER_COLLECTION } from 'src/offer/schemas/missing-order.schema';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoDailyReportAdapter } from './daily-report.mongo.adapter';
import { describeDailyReportPortContract } from './daily-report.port.contract';

/**
 * The daily report's port contract on an in-memory fake (#6401 Part 8). CI
 * runs this file. `daily-report.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI.
 *
 * The fake is of the one model the adapter takes, so the real adapter runs
 * over it. It does not cast: an ObjectId matches only an equal ObjectId, a
 * string only an equal string and a number only an equal number, in a filter
 * and in a join alike. It honours exactly what the adapter asks of it and no
 * more: the filter (read by the shared `mongoFilterMatches`), the selection,
 * the `maxTimeMS` option it records, and an aggregation of `$match`, `$group`
 * (with `$sum`, `$min`, `$max`, `$first` and `$last`), `$lookup`, `$project` (a field, an
 * `$ifNull` and an `$arrayElemAt`) and `$sort`. Any other stage, accumulator
 * or expression throws, so a changed pipeline fails loudly instead of
 * passing by accident. A group comes out in the order its first row went in,
 * as a collection with no index feeds it, and a sort orders null before a
 * number before a string before a date, as MongoDB does.
 */

const STORE_DOWN = 'database unavailable';

type Row = Record<string, unknown>;

type Store = {
  offers: Row[];
  missionorders: Row[];
  conversions: Row[];
};

/** One call the adapter made to a collection, with the options it passed. */
type Call = { via: string; options?: unknown };

const OFFER_ID_FIELDS = ['_id', 'brand_id'] as const;
const CLAIM_ID_FIELDS = ['_id', 'offer_id', 'user_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id'] as const;

const HEX_ID = /^[0-9a-f]{24}$/i;

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copyValue);
  if (value !== null && typeof value === 'object') {
    const copy: Row = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = copyValue(item);
    }
    return copy;
  }
  return value;
}

const copyRow = (row: Row): Row => copyValue(row) as Row;

/** The row as the store keeps it: each named id field that holds hex text is an ObjectId. */
function stored(row: Row, fields: readonly string[]): Row {
  const copy = copyRow(row);
  for (const field of fields) {
    const value = copy[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      copy[field] = new Types.ObjectId(value);
    }
  }
  return copy;
}

/** The row as the contract reads it: each named id field is hex text. */
function asText(row: Row, fields: readonly string[]): Row {
  const copy = copyRow(row);
  for (const field of fields) {
    const value = copy[field];
    if (value instanceof Types.ObjectId) copy[field] = value.toHexString();
  }
  return copy;
}

/** A field by its Mongo path (`a.b`) through plain objects. */
function valueAtPath(row: Row, path: string): unknown {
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

/** What MongoDB returns for a selection: the named keys, and `_id` unless it is 0. */
function project(row: Row, projection: unknown): Row {
  if (projection === undefined || projection === null) return row;
  if (typeof projection !== 'object') {
    throw new Error('the fake reads only an object selection');
  }
  const spec = projection as Record<string, unknown>;
  const included = Object.entries(spec)
    .filter(([key, value]) => key !== '_id' && value === 1)
    .map(([key]) => key);
  if (included.length === 0) {
    const copy = { ...row };
    for (const [key, value] of Object.entries(spec)) {
      if (value === 0) delete copy[key];
    }
    return copy;
  }
  const out: Row = {};
  if (spec._id !== 0 && '_id' in row) out._id = row._id;
  for (const key of included) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

/** A promise-like that runs on `then`, `exec` or `toArray`, as a query does. */
function thenable(run: () => Promise<unknown>): Record<string, unknown> {
  return {
    exec: () => run(),
    toArray: () => run(),
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => run().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) =>
      run().catch(onRejected),
    finally: (onFinally?: () => void) => run().finally(onFinally),
  };
}

/** A Mongoose find: `select` (a field list in a string) and `lean` return the same query. */
function modelQuery(rows: Row[], filter: Row, calls: Call[]) {
  let projection: unknown;
  const query: Record<string, unknown> = thenable(async () =>
    rows
      .filter((row) => mongoFilterMatches(row, filter))
      .map((row) => project(copyRow(row), projection)),
  );
  calls.push({ via: 'offers.find' });
  query.select = (spec: unknown) => {
    projection =
      typeof spec === 'string'
        ? Object.fromEntries(
            spec
              .split(/\s+/)
              .filter(Boolean)
              .map((key) => [key, 1]),
          )
        : spec;
    return query;
  };
  query.lean = () => query;
  return query;
}

/** Where a value sorts among the types, as MongoDB orders them: null, number, string, date. */
function rank(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Date) return 3;
  throw new Error('the fake sorts null, numbers, strings and dates only');
}

function compare(a: unknown, b: unknown): number {
  const byType = rank(a) - rank(b);
  if (byType !== 0 || rank(a) === 0) return byType;
  const left = a instanceof Date ? a.getTime() : (a as number | string);
  const right = b instanceof Date ? b.getTime() : (b as number | string);
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/** A stable sort over the keys of a `{ key: 1 | -1 }` spec. */
function sortedRows(rows: Row[], spec: Record<string, 1 | -1>): Row[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const [key, direction] of Object.entries(spec)) {
        const result = compare(a.row[key], b.row[key]) * direction;
        if (result !== 0) return result;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

/** Group keys that MongoDB treats as one: a missing field and a null. */
function groupKey(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (value instanceof Types.ObjectId) return `oid:${value.toHexString()}`;
  if (value instanceof Date) return `date:${value.getTime()}`;
  return `${typeof value}:${String(value)}`;
}

/** The one accumulator of a `$group` over the rows of a group. */
function accumulate(rows: Row[], accumulator: unknown): unknown {
  const [operator, operand] = Object.entries(accumulator as Row)[0] ?? [];
  if (operator === '$sum' && typeof operand === 'number') {
    return rows.length * operand;
  }
  if (typeof operand !== 'string' || !operand.startsWith('$')) {
    throw new Error('the fake reads an accumulator over a field path only');
  }
  const path = operand.slice(1);
  if (operator === '$first') return valueAtPath(rows[0] ?? {}, path) ?? null;
  if (operator === '$last') {
    return valueAtPath(rows[rows.length - 1] ?? {}, path) ?? null;
  }
  if (operator === '$min' || operator === '$max') {
    const present = rows
      .map((row) => valueAtPath(row, path))
      .filter((value) => value !== null && value !== undefined);
    if (present.length === 0) return null;
    const sign = operator === '$min' ? 1 : -1;
    return present.reduce((best, value) =>
      compare(value, best) * sign < 0 ? value : best,
    );
  }
  throw new Error(`the fake does not read ${String(operator)}`);
}

function groupRows(rows: Row[], spec: Row): Row[] {
  const { _id: keySpec, ...accumulators } = spec;
  if (typeof keySpec !== 'string' || !keySpec.startsWith('$')) {
    throw new Error('the fake groups by one field path');
  }
  const groups = new Map<string, { id: unknown; rows: Row[] }>();
  for (const row of rows) {
    const id = valueAtPath(row, keySpec.slice(1)) ?? null;
    const key = groupKey(id);
    const group = groups.get(key) ?? { id, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const out: Row = { _id: group.id };
    for (const [name, accumulator] of Object.entries(accumulators)) {
      out[name] = accumulate(group.rows, accumulator);
    }
    return out;
  });
}

/** A join key: null matches null or missing, an ObjectId only an equal ObjectId, the rest only the same type and value. */
function joinsOn(local: unknown, foreign: unknown): boolean {
  if (local === null || local === undefined) {
    return foreign === null || foreign === undefined;
  }
  if (local instanceof Types.ObjectId) {
    return foreign instanceof Types.ObjectId && foreign.equals(local);
  }
  if (local instanceof Date) {
    return foreign instanceof Date && foreign.getTime() === local.getTime();
  }
  return local === foreign;
}

function lookupRows(rows: Row[], spec: Row, store: Store): Row[] {
  const { from, localField, foreignField, as } = spec as Record<string, string>;
  const foreignRows = (store as Record<string, Row[] | undefined>)[from];
  if (!foreignRows) throw new Error(`the fake has no collection named ${from}`);
  return rows.map((row) => ({
    ...row,
    [as]: foreignRows
      .filter((doc) =>
        joinsOn(valueAtPath(row, localField), valueAtPath(doc, foreignField)),
      )
      .map(copyRow),
  }));
}

/** The values a field path reads; through a list of documents, one value per document that has it. */
function pathValue(row: Row, path: string): unknown {
  const [head, ...rest] = path.split('.');
  const value = row[head];
  if (Array.isArray(value) && rest.length > 0) {
    return value
      .map((item) => valueAtPath(item as Row, rest.join('.')))
      .filter((item) => item !== undefined);
  }
  return rest.length === 0 ? value : valueAtPath(row, path);
}

/** The expressions of the adapter's `$project`: a field path, `$arrayElemAt` and `$ifNull`. */
function evaluate(row: Row, expression: unknown): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return pathValue(row, expression.slice(1));
  }
  if (expression !== null && typeof expression === 'object') {
    const spec = expression as Row;
    if ('$arrayElemAt' in spec) {
      const [list, index] = spec.$arrayElemAt as [unknown, number];
      const items = evaluate(row, list);
      return Array.isArray(items) ? items[index] : undefined;
    }
    if ('$ifNull' in spec) {
      const [value, otherwise] = spec.$ifNull as [unknown, unknown];
      const first = evaluate(row, value);
      return first === null || first === undefined
        ? evaluate(row, otherwise)
        : first;
    }
  }
  throw new Error('the fake reads a field path, $arrayElemAt and $ifNull only');
}

function projectStage(row: Row, spec: Row): Row {
  const out: Row = {};
  if (spec._id !== 0 && '_id' in row) out._id = row._id;
  for (const [key, value] of Object.entries(spec)) {
    if (key === '_id') continue;
    if (value === 1) {
      if (key in row) out[key] = row[key];
      continue;
    }
    const computed = evaluate(row, value);
    // MongoDB leaves out a computed field that has no value.
    if (computed !== undefined) out[key] = computed;
  }
  return out;
}

function aggregateRows(rows: Row[], pipeline: Row[], store: Store): Row[] {
  let current = rows.map(copyRow);
  for (const stage of pipeline) {
    const entries = Object.entries(stage);
    if (entries.length !== 1) throw new Error('the fake reads one key a stage');
    const [name, spec] = entries[0];
    switch (name) {
      case '$match':
        current = current.filter((row) => mongoFilterMatches(row, spec as Row));
        break;
      case '$group':
        current = groupRows(current, spec as Row);
        break;
      case '$lookup':
        current = lookupRows(current, spec as Row, store);
        break;
      case '$project':
        current = current.map((row) => projectStage(row, spec as Row));
        break;
      case '$sort':
        current = sortedRows(current, spec as Record<string, 1 | -1>);
        break;
      default:
        throw new Error(`the fake does not read ${name}`);
    }
  }
  return current;
}

/** A driver collection: the claims take an aggregation, the conversions a count and a find. */
function driverCollection(store: Store, name: string, calls: Call[]) {
  if (name === MISSION_ORDER_COLLECTION) {
    return {
      aggregate: (pipeline: Row[]) => {
        calls.push({ via: `${name}.aggregate` });
        return thenable(async () =>
          aggregateRows(store.missionorders, pipeline, store),
        );
      },
    };
  }
  if (name === 'conversions') {
    return {
      countDocuments: async (filter: Row, options?: unknown) => {
        calls.push({ via: 'conversions.countDocuments', options });
        return store.conversions.filter((row) =>
          mongoFilterMatches(row, filter),
        ).length;
      },
      find: (
        filter: Row,
        options?: { projection?: unknown; maxTimeMS?: number },
      ) => {
        calls.push({ via: 'conversions.find', options });
        return thenable(async () =>
          store.conversions
            .filter((row) => mongoFilterMatches(row, filter))
            .map((row) => project(copyRow(row), options?.projection)),
        );
      },
    };
  }
  throw new Error(`the fake has no collection named ${name}`);
}

function fakeAdapter(
  store: Store,
  calls: Call[] = [],
): MongoDailyReportAdapter {
  const offerModel = {
    collection: { name: 'offers' },
    find: (filter: Row) => modelQuery(store.offers, filter, calls),
    db: {
      collection: (name: string) => driverCollection(store, name, calls),
    },
  };
  return new MongoDailyReportAdapter(offerModel as never);
}

/** A model whose every call fails with `error`, as a database that is down. */
function brokenAdapter(error: Error): MongoDailyReportAdapter {
  const down = () => Promise.reject(error);
  const chain: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'then') {
          return (
            onFulfilled?: (value: unknown) => unknown,
            onRejected?: (reason: unknown) => unknown,
          ) => down().then(onFulfilled, onRejected);
        }
        if (property === 'catch') {
          return (onRejected?: (reason: unknown) => unknown) =>
            down().catch(onRejected);
        }
        if (property === 'finally') {
          return (onFinally?: () => void) => down().finally(onFinally);
        }
        if (property === 'exec' || property === 'toArray') return down;
        return () => chain;
      },
    },
  );
  const collection = {
    aggregate: () => chain,
    countDocuments: down,
    find: () => chain,
  };
  const model = {
    collection: { name: 'offers' },
    find: () => chain,
    db: { collection: () => collection },
  };
  return new MongoDailyReportAdapter(model as never);
}

describe('MongoDailyReportAdapter on the fake store (CI)', () => {
  const store: Store = { offers: [], missionorders: [], conversions: [] };
  const calls: Call[] = [];

  const NOW = new Date('2026-11-16T23:00:00.000Z');
  const DAY_MS = 24 * 60 * 60 * 1000;
  const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS);
  const oid = (n: number) =>
    new Types.ObjectId(`6551e${String(n).padStart(19, '0')}`);

  describeDailyReportPortContract('fake store', () => ({
    port: () => fakeAdapter(store, calls),
    reset: async () => {
      store.offers.length = 0;
      store.missionorders.length = 0;
      store.conversions.length = 0;
      calls.length = 0;
    },
    storeOffers: async (rows) => {
      store.offers.push(...rows.map((row) => stored(row, OFFER_ID_FIELDS)));
    },
    storeClaims: async (rows) => {
      store.missionorders.push(
        ...rows.map((row) => stored(row, CLAIM_ID_FIELDS)),
      );
    },
    storeConversions: async (rows) => {
      store.conversions.push(
        ...rows.map((row) => stored(row, CONVERSION_ID_FIELDS)),
      );
    },
    storedOffers: async () =>
      store.offers.map((row) => asText(row, OFFER_ID_FIELDS)),
    storedClaims: async () =>
      store.missionorders.map((row) => asText(row, CLAIM_ID_FIELDS)),
    storedConversions: async () =>
      store.conversions.map((row) => asText(row, CONVERSION_ID_FIELDS)),
    brokenPort: () => brokenAdapter(new Error(STORE_DOWN)),
  }));

  describe('what the fake lets the adapter be held to', () => {
    beforeEach(() => {
      store.offers.length = 0;
      store.missionorders.length = 0;
      store.conversions.length = 0;
      calls.length = 0;
    });

    it('sends the 20-second limit on the owed-points count and on the confirmation read, and no limit on the other four', async () => {
      const adapter = fakeAdapter(store, calls);
      const sent = async (run: () => Promise<unknown>) => {
        calls.length = 0;
        await run();
        return calls.map((call) => [call.via, call.options]);
      };

      expect(await sent(() => adapter.unsentClaimGroups())).toEqual([
        ['missionorders.aggregate', undefined],
      ]);
      expect(
        await sent(() => adapter.dueClaimGroups(ago(90), ago(83))),
      ).toEqual([['missionorders.aggregate', undefined]]);
      expect(await sent(() => adapter.unansweredClaimGroups(NOW))).toEqual([
        ['missionorders.aggregate', undefined],
      ]);
      expect(await sent(() => adapter.partnerRefreshOffers())).toEqual([
        ['offers.find', undefined],
      ]);
      expect(
        await sent(() => adapter.countOwedPurchasesOutsideWindow(NOW, 2)),
      ).toEqual([['conversions.countDocuments', { maxTimeMS: 20_000 }]]);
      expect(await sent(() => adapter.orderConfirmationRows([9001]))).toEqual([
        [
          'conversions.find',
          {
            projection: {
              _id: 0,
              conversion_id: 1,
              source: 1,
              conversion_status: 1,
              partner_status: 1,
              partner_paid_at: 1,
              partner_approved_at: 1,
            },
            maxTimeMS: 20_000,
          },
        ],
      ]);
    });

    it('does not find the offer of a claim whose offer id is stored as text: the join does not cast', async () => {
      store.offers.push({ _id: oid(1), offer_name: 'Offer 1' });
      store.missionorders.push(
        {
          _id: oid(201),
          offer_id: oid(1),
          status: 'pending',
          createdAt: ago(5),
        },
        {
          _id: oid(202),
          offer_id: oid(1).toHexString(),
          status: 'pending',
          createdAt: ago(4),
        },
      );

      const found = await fakeAdapter(store).unsentClaimGroups();

      const pairs = found.map((group) => [group.count, group.offerName]);
      expect(pairs).toHaveLength(2);
      expect(pairs).toContainEqual([1, 'Offer 1']);
      expect(pairs).toContainEqual([1, null]);
    });

    it('reads the snapshot off the first stored claim of the group', async () => {
      store.missionorders.push(
        {
          _id: oid(201),
          offer_id: oid(1),
          status: 'pending',
          createdAt: ago(5),
          offer_snapshot: { name: 'First stored', source: 'involve' },
        },
        {
          _id: oid(202),
          offer_id: oid(1),
          status: 'pending',
          createdAt: ago(6),
          offer_snapshot: { name: 'Second stored', source: 'optimise' },
        },
      );

      const [group] = await fakeAdapter(store).unsentClaimGroups();

      expect([group.snapshotName, group.snapshotSource]).toEqual([
        'First stored',
        'involve',
      ]);
    });

    it('reads an approval time stored as null as an approval time, not as a missing one', async () => {
      store.conversions.push(
        {
          _id: oid(301),
          conversion_id: 9001,
          conversion_status: 'approved',
          payout: 12,
          user_id: oid(900),
          lifecycle_occurred_at: null,
          datetime_conversion: ago(1),
        },
        {
          _id: oid(302),
          conversion_id: 9002,
          conversion_status: 'approved',
          payout: 12,
          user_id: oid(900),
          datetime_conversion: ago(1),
        },
      );

      await expect(
        fakeAdapter(store).countOwedPurchasesOutsideWindow(NOW, 2),
      ).resolves.toBe(1);
    });

    it('does not find an order whose conversion id is stored as text: the list matches numbers only', async () => {
      store.conversions.push(
        { _id: oid(301), conversion_id: '9001', source: 'involve' },
        { _id: oid(302), conversion_id: 9001, source: 'involve' },
      );

      const found = await fakeAdapter(store).orderConfirmationRows([9001]);

      expect(found).toEqual([{ conversion_id: 9001, source: 'involve' }]);
    });

    it('logs nothing on any channel, whether the reads succeed or the store fails', async () => {
      store.offers.push({ _id: oid(1), offer_name: 'Offer 1' });
      store.missionorders.push({
        _id: oid(201),
        offer_id: oid(1),
        status: 'pending',
        createdAt: ago(5),
        customer: { email: 'member@example.test' },
      });
      store.conversions.push({
        _id: oid(301),
        conversion_id: 9001,
        source: 'involve',
        user_id: oid(900),
      });
      const reads: Array<(a: MongoDailyReportAdapter) => Promise<unknown>> = [
        (a) => a.unsentClaimGroups(),
        (a) => a.dueClaimGroups(ago(90), ago(83)),
        (a) => a.unansweredClaimGroups(NOW),
        (a) => a.partnerRefreshOffers(),
        (a) => a.countOwedPurchasesOutsideWindow(NOW, 2),
        (a) => a.orderConfirmationRows([9001]),
      ];
      const capture = captureEveryLog();
      try {
        for (const read of reads) {
          await read(fakeAdapter(store));
          await expect(
            read(brokenAdapter(new Error(STORE_DOWN))),
          ).rejects.toThrow(STORE_DOWN);
        }

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
      } finally {
        capture.restore();
      }
    });
  });

  describe('a store error', () => {
    it.each<[string, (adapter: MongoDailyReportAdapter) => Promise<unknown>]>([
      ['unsentClaimGroups', (a) => a.unsentClaimGroups()],
      ['dueClaimGroups', (a) => a.dueClaimGroups(ago(90), ago(83))],
      ['unansweredClaimGroups', (a) => a.unansweredClaimGroups(NOW)],
      ['partnerRefreshOffers', (a) => a.partnerRefreshOffers()],
      [
        'countOwedPurchasesOutsideWindow',
        (a) => a.countOwedPurchasesOutsideWindow(NOW, 2),
      ],
      ['orderConfirmationRows', (a) => a.orderConfirmationRows([9001])],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      await expect(call(brokenAdapter(storeError))).rejects.toBe(storeError);
    });
  });
});
