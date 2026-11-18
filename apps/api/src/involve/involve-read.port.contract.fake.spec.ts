import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import {
  describeInvolveReadPortContract,
  type InvolveReadContractHarness,
  type SeedRow,
} from './involve-read.port.contract';

/**
 * The read port contract on an in-memory fake (#6465 Part 4). CI runs this
 * file. `involve-read.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB, with the member-conversion contract, and skips in CI.
 *
 * The real adapter runs over three models. A fake can host the category
 * list, the duplicate check and the fee rate. It cannot host the member's
 * conversion list, whose nine-stage pipeline needs a real store, so the
 * conversion model refuses every call here.
 *
 * What each model does, the way MongoDB does it, because a contract test
 * reads it:
 *
 * - `Offer.find` takes the empty filter and nothing else; `select` takes the
 *   one field the service asked for and `exec` answers a row holding only
 *   that field, as a document read with a projection does. A filter, a
 *   different projection, a sort, a limit or `lean` is refused.
 * - `Offer.aggregate` runs the three stages the duplicate check sends:
 *   `$group` (the one key `$offer_id` and a `$sum: 1`), `$match` on a count
 *   with `$gt`, and `$sort` on the count. A row with no `offer_id` groups
 *   under `null`, as in a real `$group`. Any other stage or operator is
 *   refused.
 * - `FeeRate.findOne` takes no argument; `exec` answers the first stored row.
 *   A filter, a projection or `lean` is refused.
 *
 * Refusing what the service never sent means a changed call fails a named
 * test here, and not only on a real store.
 */

type Doc = Record<string, unknown>;

const STORE_DOWN = 'database unavailable';

const refuse = (what: string): never => {
  throw new Error(`the fake store refuses ${what}`);
};

const isObject = (value: unknown): value is Doc =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function groupByOfferId(docs: Doc[], spec: unknown): Doc[] {
  if (
    !isObject(spec) ||
    spec._id !== '$offer_id' ||
    !same(spec.count, { $sum: 1 }) ||
    Object.keys(spec).length !== 2
  ) {
    return refuse('this $group');
  }
  const groups = new Map<string, { _id: unknown; count: number }>();
  for (const doc of docs) {
    const key = doc.offer_id === undefined ? null : doc.offer_id;
    const held = groups.get(JSON.stringify(key));
    if (held) held.count += 1;
    else groups.set(JSON.stringify(key), { _id: key, count: 1 });
  }
  return [...groups.values()];
}

function aggregateOffers(docs: Doc[], pipeline: unknown): Doc[] {
  if (!Array.isArray(pipeline)) return refuse('a pipeline that is not a list');
  let rows: Doc[] = docs;
  for (const stage of pipeline) {
    if (!isObject(stage) || Object.keys(stage).length !== 1) {
      return refuse('a stage that is not a single operator');
    }
    const [[operator, spec]] = Object.entries(stage);
    if (operator === '$group') {
      rows = groupByOfferId(rows, spec);
    } else if (operator === '$match') {
      if (!isObject(spec) || !same(Object.keys(spec), ['count'])) {
        return refuse('this $match');
      }
      const test = spec.count;
      if (!isObject(test) || !same(Object.keys(test), ['$gt'])) {
        return refuse('a count test that is not $gt');
      }
      const above = test.$gt as number;
      rows = rows.filter((row) => (row.count as number) > above);
    } else if (operator === '$sort') {
      if (!same(spec, { count: -1 })) return refuse('this $sort');
      rows = [...rows].sort(
        (a, b) => (b.count as number) - (a.count as number),
      );
    } else {
      return refuse(`the stage ${operator}`);
    }
  }
  return rows;
}

/** The models of one store: the rows of a fake database, or one that is down. */
function models(store: { offers: Doc[]; feeRates: Doc[] }, down: boolean) {
  const answer = <T>(read: () => T): Promise<T> =>
    down ? Promise.reject(new Error(STORE_DOWN)) : Promise.resolve().then(read);
  return {
    offer: {
      find(filter: unknown) {
        if (!isObject(filter) || Object.keys(filter).length > 0) {
          return refuse('a filter on the offers');
        }
        return {
          select(fields: unknown) {
            if (fields !== 'categories') return refuse('this projection');
            return {
              exec: () =>
                answer(() =>
                  store.offers.map((doc) =>
                    doc.categories === undefined
                      ? {}
                      : { categories: doc.categories },
                  ),
                ),
            };
          },
        };
      },
      aggregate: (pipeline: unknown) =>
        answer(() => aggregateOffers(store.offers, pipeline)),
    },
    feeRate: {
      findOne(...args: unknown[]) {
        if (args.length > 0) return refuse('an argument to findOne');
        return {
          exec: () => answer(() => store.feeRates[0] ?? null),
        };
      },
    },
    conversion: {
      aggregate: () => refuse('a conversion aggregation'),
    },
  };
}

function adapterOver(store: { offers: Doc[]; feeRates: Doc[] }, down: boolean) {
  const fake = models(store, down);
  return new MongoInvolveReadAdapter(
    fake.offer as never,
    fake.conversion as never,
    fake.feeRate as never,
  );
}

function fakeHarness(): InvolveReadContractHarness {
  const store = { offers: [] as Doc[], feeRates: [] as Doc[] };
  const stored = ({ id, ...fields }: SeedRow): Doc => ({ _id: id, ...fields });
  return {
    port: () => adapterOver(store, false),
    brokenPort: () => adapterOver(store, true),
    reset: async () => {
      store.offers.length = 0;
      store.feeRates.length = 0;
    },
    seedOffers: async (rows) => {
      store.offers.push(...rows.map(stored));
    },
    seedFeeRates: async (rows) => {
      store.feeRates.push(...rows.map(stored));
    },
  };
}

describeInvolveReadPortContract('in-memory fake', fakeHarness);

type FakeModels = ReturnType<typeof models>;

/** Calls the service never makes. The fake refuses each, so a changed call fails a named test. */
const REFUSED: Array<[string, (fake: FakeModels) => unknown]> = [
  ['a filter on find', (fake) => fake.offer.find({ a: 1 })],
  [
    'lean on the category query',
    (fake) =>
      (
        fake.offer.find({}).select('categories') as unknown as {
          lean(): void;
        }
      ).lean(),
  ],
  ['another projection', (fake) => fake.offer.find({}).select('offer_name')],
  [
    'a $gte count test',
    (fake) =>
      fake.offer.aggregate([
        { $group: { _id: '$offer_id', count: { $sum: 1 } } },
        { $match: { count: { $gte: 1 } } },
      ]),
  ],
  ['a filter on findOne', (fake) => fake.feeRate.findOne({ system: 30 })],
];

describe('the fake store itself', () => {
  it.each(REFUSED)('refuses %s', async (_name, call) => {
    const fake = models({ offers: [], feeRates: [] }, false);

    await expect(
      (async () => {
        await call(fake);
      })(),
    ).rejects.toThrow();
  });
});
