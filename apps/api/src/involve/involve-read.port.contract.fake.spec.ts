import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import {
  programmeDistinct,
  programmeRows,
} from 'src/test-support/offer-programme-rows';
import { projectFields } from 'src/test-support/project-fields';

import { describeOfferCashbackAllowedPortContract } from '../offer/offer-cashback-allowed.port.contract';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import {
  describeCachedDestinationContract,
  describeClickPreflightContract,
  describeInvolveReadPortContract,
  type CachedDestinationContractHarness,
  type ClickPreflightContractHarness,
  type SeedRow,
} from './involve-read.port.contract';

/**
 * The read port contract on an in-memory fake (#6465 Parts 4, 5a and 5b). CI
 * runs this file. `involve-read.port.contract.mongo.spec.ts` runs the same
 * suites on a real MongoDB, with the member-conversion contract, and skips in
 * CI.
 *
 * The real adapter runs over five models. A fake can host the category
 * list, the duplicate check, the fee rate, the seven click preflight reads,
 * a member's two cached links and the cashback guard's three reads. It
 * cannot host the member's conversion list, whose nine-stage pipeline needs
 * a real store, so the conversion model refuses every call here.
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
 * - `FeeRate.findOne` takes no argument and `exec` answers the first stored
 *   row, or takes `{}` and `'max_cap'` and `lean` answers the first stored
 *   row's `_id` and `max_cap`. Any other call is refused.
 * - `Offer.findOne` takes a filter and one of the five projections the click
 *   preflight sends, and `lean` answers the first row that matches, cut to
 *   that projection, or `null`. The legacy read sends no projection and
 *   selects through `select`, which takes the one string it sends. The filter
 *   is read by `mongoFilterMatches`, which throws on an operator the service
 *   does not send. `exec`, a sort or a limit is not on the chain.
 * - `InvolveShop.findOne` takes a filter and `'trackingLink shopName'`, and
 *   `lean` answers the first shop that matches, cut to that projection.
 * - `Deeplink.findOne` takes the filter alone and is awaited as it is: it
 *   answers the first link that matches as a document, or `null`. The
 *   document hides its fields; `toObject()` shows every stored one, with the
 *   schema's defaults (`source` `'involve'`, `click_date` `[]`) where the row
 *   lacks them, as a hydrated read does. `lean`, `exec`, `select` and a
 *   projection are refused. The store keeps `_id` and `user_id` as ids.
 * - `Offer.exists` takes the filter alone and `Offer.distinct` the field and
 *   the filter, read by the matcher the offer module's fake uses
 *   (`programmeRows`, `programmeDistinct`). An option added to either call
 *   is refused.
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

/** The projections the click preflight sends, as the services wrote them. */
const LEGACY_SELECT =
  'source offer_id merchant_id preview_url tracking_link merchant_domains';
const OFFER_PROJECTIONS = [
  '_id offer_id merchant_id offer_name offer_name_display',
  'offer_id merchant_id tracking_link provider_offer_id provider_merchant_id tracking_period_mode tracking_days confirm_days validation_terms flow_type max_cap currency updatedAt',
  'offer_id merchant_id offer_name preview_url tracking_link provider_offer_id provider_merchant_id consecutive_mint_failures mint_circuit_last_failure_at',
  '_id',
];
const SHOP_PROJECTION = 'trackingLink shopName';

/** `'a b'` as the `{ a: 1, b: 1 }` that `projectFields` cuts a row to. */
const inclusion = (projection: string): Record<string, 1> =>
  Object.fromEntries(projection.split(' ').map((field) => [field, 1]));

/** The first row of `docs` that the filter matches, cut to the projection, or null. */
function firstMatch(docs: Doc[], filter: unknown, projection: string) {
  if (!isObject(filter)) return refuse('a filter that is not an object');
  const hit = docs.find((doc) => mongoFilterMatches(doc, filter));
  return hit ? projectFields(hit, inclusion(projection)) : null;
}

type FakeStore = {
  offers: Doc[];
  feeRates: Doc[];
  shops: Doc[];
  deeplinks: Doc[];
};

/** The defaults the link schema gives a path a stored row lacks. */
const DEEPLINK_DEFAULTS: Readonly<Doc> = { source: 'involve', click_date: [] };

/**
 * A link read as a document. Its fields are not properties: `toObject()`
 * hands them out, the schema's defaults first where the row lacks them, then
 * every stored field, declared or not, as a hydrated read's `toObject()` does.
 */
class FakeDeeplinkDocument {
  readonly #stored: Doc;

  constructor(stored: Doc) {
    this.#stored = stored;
  }

  toObject(): Doc {
    const defaults = Object.fromEntries(
      Object.entries(DEEPLINK_DEFAULTS)
        .filter(([key]) => !(key in this.#stored))
        .map(([key, value]) => [key, structuredClone(value)]),
    );
    return { ...defaults, ...this.#stored };
  }
}

/**
 * A link read awaited as it is. Like a Mongoose query, it asks the store only
 * when it is awaited, so a chained call the service never sends (`lean`,
 * `exec`, `select`) fails on its own and leaves no refused read unhandled.
 */
class AwaitedRead<T> implements PromiseLike<T> {
  constructor(private readonly read: () => Promise<T>) {}

  then<A = T, B = never>(
    onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.read().then(onFulfilled, onRejected);
  }

  lean(): never {
    return refuse('a lean read of the links');
  }

  exec(): never {
    return refuse('exec on a link read');
  }

  select(): never {
    return refuse('a select on the links');
  }
}

/** The models of one store: the rows of a fake database, or one that is down. */
function models(store: FakeStore, down: boolean) {
  const answer = <T>(read: () => T): Promise<T> =>
    down ? Promise.reject(new Error(STORE_DOWN)) : Promise.resolve().then(read);
  const flaggedRow = programmeRows(store.offers);
  const wrappedIds = programmeDistinct(store.offers);
  return {
    offer: {
      exists(...args: unknown[]) {
        if (args.length !== 1 || !isObject(args[0])) {
          return refuse('an exists with an option or no filter');
        }
        const filter = args[0];
        return answer(() => flaggedRow(filter));
      },
      distinct(...args: unknown[]) {
        if (
          args.length !== 2 ||
          typeof args[0] !== 'string' ||
          !isObject(args[1])
        ) {
          return refuse('a distinct with an option or no filter');
        }
        const [field, filter] = args as [string, Doc];
        return answer(() => wrappedIds(field, filter));
      },
      findOne(filter: unknown, projection?: unknown) {
        if (projection === undefined) {
          return {
            select(fields: unknown) {
              if (fields !== LEGACY_SELECT) return refuse('this select');
              return {
                lean: () =>
                  answer(() => firstMatch(store.offers, filter, LEGACY_SELECT)),
              };
            },
          };
        }
        if (
          typeof projection !== 'string' ||
          !OFFER_PROJECTIONS.includes(projection)
        ) {
          return refuse('this projection on the offers');
        }
        return {
          lean: () =>
            answer(() => firstMatch(store.offers, filter, projection)),
        };
      },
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
        if (args.length === 0) {
          return {
            exec: () => answer(() => store.feeRates[0] ?? null),
          };
        }
        if (
          args.length !== 2 ||
          !isObject(args[0]) ||
          Object.keys(args[0]).length > 0 ||
          args[1] !== 'max_cap'
        ) {
          return refuse('this call to findOne');
        }
        return {
          lean: () => answer(() => firstMatch(store.feeRates, {}, 'max_cap')),
        };
      },
    },
    involveShop: {
      findOne(filter: unknown, projection: unknown) {
        if (projection !== SHOP_PROJECTION) {
          return refuse('this projection on the shops');
        }
        return {
          lean: () =>
            answer(() => firstMatch(store.shops, filter, SHOP_PROJECTION)),
        };
      },
    },
    conversion: {
      aggregate: () => refuse('a conversion aggregation'),
    },
    deeplink: {
      findOne(...args: unknown[]) {
        if (args.length !== 1) return refuse('a projection on the links');
        const filter = args[0];
        if (!isObject(filter)) return refuse('a filter that is not an object');
        return new AwaitedRead(() =>
          answer(() => {
            const hit = store.deeplinks.find((doc) =>
              mongoFilterMatches(doc, filter),
            );
            return hit ? new FakeDeeplinkDocument(hit) : null;
          }),
        );
      },
    },
  };
}

function adapterOver(store: FakeStore, down: boolean) {
  const fake = models(store, down);
  return new MongoInvolveReadAdapter(
    fake.offer as never,
    fake.conversion as never,
    fake.feeRate as never,
    fake.involveShop as never,
    fake.deeplink as never,
  );
}

const emptyStore = (): FakeStore => ({
  offers: [],
  feeRates: [],
  shops: [],
  deeplinks: [],
});

/** An offer row, refused as the real `{ source, offer_id }` unique index refuses it. */
function insertOfferRow(rows: Doc[], doc: Doc): void {
  const key = (row: Doc) => `${String(row.source ?? null)}:${row.offer_id}`;
  if (rows.some((row) => key(row) === key(doc))) {
    throw new Error(`E11000 duplicate { source, offer_id }: ${key(doc)}`);
  }
  rows.push({ ...doc });
}

function fakeHarness(): ClickPreflightContractHarness &
  CachedDestinationContractHarness {
  const store = emptyStore();
  const stored = ({ id, ...fields }: SeedRow): Doc => ({ _id: id, ...fields });
  return {
    port: () => adapterOver(store, false),
    brokenPort: () => adapterOver(store, true),
    reset: async () => {
      store.offers.length = 0;
      store.feeRates.length = 0;
      store.shops.length = 0;
      store.deeplinks.length = 0;
    },
    // A store keeps a link's id and its member's id as the id type.
    seedDeeplinks: async (rows) => {
      store.deeplinks.push(
        ...rows.map(({ id, ...fields }) => ({
          _id: new Types.ObjectId(id),
          ...fields,
          ...(typeof fields.user_id === 'string'
            ? { user_id: new Types.ObjectId(fields.user_id) }
            : {}),
        })),
      );
    },
    seedOffers: async (rows) => {
      store.offers.push(...rows.map(stored));
    },
    seedFeeRates: async (rows) => {
      store.feeRates.push(...rows.map(stored));
    },
    // A store keeps the parent offer's id as the id type, not as text.
    seedInvolveShops: async (rows) => {
      store.shops.push(
        ...rows.map((entry) => {
          const doc = stored(entry);
          return typeof doc.offerId === 'string'
            ? { ...doc, offerId: new Types.ObjectId(doc.offerId) }
            : doc;
        }),
      );
    },
  };
}

describeInvolveReadPortContract('in-memory fake', fakeHarness);
describeClickPreflightContract('in-memory fake', fakeHarness);
describeCachedDestinationContract('in-memory fake', fakeHarness);

describe('the cashback reader InvolveReadPort hands out, on the in-memory fake', () => {
  const store = emptyStore();

  describeOfferCashbackAllowedPortContract(
    'InvolveReadPort.offerCashbackAllowedReads (in-memory fake)',
    () => ({
      port: () => adapterOver(store, false).offerCashbackAllowedReads(),
      reset: async () => {
        store.offers.length = 0;
      },
      insertOffer: async (doc) => {
        insertOfferRow(store.offers, doc);
      },
      storedOffers: async () => store.offers.map((row) => ({ ...row })),
      brokenPort: () => adapterOver(store, true).offerCashbackAllowedReads(),
    }),
  );
});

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
  [
    'another projection on the fee rate',
    (fake) => fake.feeRate.findOne({}, 'system'),
  ],
  [
    'a filter on the fee rate lean read',
    (fake) => fake.feeRate.findOne({ a: 1 }, 'max_cap'),
  ],
  [
    'a widened offer projection',
    (fake) => fake.offer.findOne({}, '_id offer_id categories'),
  ],
  [
    'an offer read with no select and no projection read through exec',
    (fake) => (fake.offer.findOne({}) as unknown as { exec(): void }).exec(),
  ],
  [
    'another select on the legacy read',
    (fake) =>
      (fake.offer.findOne({}) as unknown as { select(f: string): void }).select(
        'source',
      ),
  ],
  [
    'exec on a lean offer read',
    (fake) =>
      (fake.offer.findOne({}, '_id') as unknown as { exec(): void }).exec(),
  ],
  [
    'another projection on the shops',
    (fake) => fake.involveShop.findOne({}, 'trackingLink'),
  ],
  [
    'an operator the services never send',
    (fake) => fake.offer.findOne({ offer_id: { $size: 1 } }, '_id').lean(),
  ],
  [
    'a projection on the links',
    (fake) =>
      (
        fake.deeplink.findOne as unknown as (
          filter: unknown,
          projection: unknown,
        ) => unknown
      )({}, 'deeplink'),
  ],
  [
    'a lean read of the links',
    (fake) => (fake.deeplink.findOne({}) as unknown as { lean(): void }).lean(),
  ],
  [
    'exec on a link read',
    (fake) => (fake.deeplink.findOne({}) as unknown as { exec(): void }).exec(),
  ],
  [
    'an option on exists',
    (fake) =>
      (
        fake.offer.exists as unknown as (
          filter: unknown,
          options: unknown,
        ) => unknown
      )({}, { lean: true }),
  ],
  [
    'an option on distinct',
    (fake) =>
      (
        fake.offer.distinct as unknown as (
          field: string,
          filter: unknown,
          options: unknown,
        ) => unknown
      )('provider_offer_id', {}, { maxTimeMS: 1 }),
  ],
];

describe('the fake store itself', () => {
  it.each(REFUSED)('refuses %s', async (_name, call) => {
    // One offer is stored, so a filter is read against a row: an operator the
    // matcher does not know throws when it meets one.
    const fake = models(
      {
        offers: [{ _id: 'a', offer_id: 7 }],
        feeRates: [],
        shops: [],
        deeplinks: [],
      },
      false,
    );

    await expect(
      (async () => {
        await call(fake);
      })(),
    ).rejects.toThrow();
  });
});
