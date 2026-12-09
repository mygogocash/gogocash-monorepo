import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS,
} from '../brand-pages/brand-page.util';
import type {
  BrandGroupingPort,
  GroupingScope,
  InvolveOfferRow,
} from './brand-grouping.port';
import type { BrandGroupingBrandSnapshot } from './brand-grouping.schema';

/**
 * The contract every `BrandGroupingPort` adapter keeps (#6402 Part 37). In CI
 * the real MongoDB adapter runs it over in-memory models
 * (`brand-grouping.port.contract.fake.spec.ts`); a real replica set runs it
 * with `npm run test:mongo` (`brand-grouping.port.contract.mongo.spec.ts`),
 * which also pins the collection names and the two unique indexes. Data is
 * synthetic.
 *
 * - Every clause of every read, write and delete has a decoy: a row that
 *   differs from the wanted row in that clause alone, stored BEFORE it. A
 *   by-id call also has a twin whose id differs in its last character, stored
 *   before the target, and probes with an id that sorts below a stored row.
 * - Each value of an id list keeps a row through that value alone, so a list
 *   that loses its first or its last value loses a row; each country of a
 *   markets list likewise.
 * - A read answers the fields it names and no other: rows hold fields the
 *   projections leave out, and the exact keys of every row are asserted.
 * - A call that takes a transaction token runs in it: a row written inside a
 *   run is seen by a read with the token and not by a read without it, a
 *   write with the token is gone when the run throws, and a write with `null`
 *   survives it.
 * - The two creates reject with `DuplicateKeyError`, in a run (which then
 *   rejects after one attempt) and outside one.
 * - Every method rejects on a store that is down, and none throws at once.
 */
export interface BrandGroupingContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): BrandGroupingPort;
  /** A transaction port over the same stores. */
  transactions(): TransactionPort;
  /** Empties the four stores. */
  reset(): Promise<void>;
  /**
   * Writes rows exactly as given, outside the port, in the order given. A key
   * whose value is `undefined` is dropped first: the driver stores it as null
   * and a fake keeps no value, so a "no such field" row leaves the key out.
   */
  store(kind: GroupingStore, ...rows: Row[]): Promise<void>;
  /** Writes rows inside the run of `tx`, outside the port: they commit with the run. */
  storeIn(
    tx: TransactionToken,
    kind: GroupingStore,
    ...rows: Row[]
  ): Promise<void>;
  /** Every row of a store as stored, read outside the port in the order stored, its ids as text at any depth. */
  stored(kind: GroupingStore): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): BrandGroupingPort;
  /**
   * A port over the same stores that reads and writes as `port()` does, except
   * that every write to an offer rejects with a store error after the reads
   * before it succeeded.
   */
  portRefusingOfferWrites(): BrandGroupingPort;
  /** Optional Postgres flag: omit Mongoose `__v` on returned/stored rows. */
  readonly omitVersion?: boolean;
  /**
   * Optional Postgres flag (`0052` `brand_groupings` stores `undone_by`,
   * `undone_at`, `undo_result` as SQL `NULL` so unset fields are omitted).
   */
  readonly omitNullUndoneFields?: boolean;
  /**
   * Optional Postgres flag (`0033` `offers.offer_id` is `bigint`, not BSON Mixed;
   * `0032` `brands.*_asset` stores cleared assets as SQL `NULL`). Defaults to `true`.
   */
  readonly supportsBsonTypedOfferId?: boolean;
  readonly supportsExplicitNullAssets?: boolean;
}

/**
 * A model that reads as the model it wraps does and rejects every `updateOne`,
 * for a harness's `portRefusingOfferWrites`: a view that fails everything
 * (`createFailingView`) fails the read first and never reaches the write.
 */
export function withRejectedUpdates<T extends object>(model: T): T {
  return new Proxy(model, {
    get(target, property) {
      if (property === 'updateOne') {
        return () => Promise.reject(new Error('the update was refused'));
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export type GroupingStore = 'offers' | 'brands' | 'groupings' | 'routes';

type Row = Record<string, unknown>;
type Window = { from: number; to: number };

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const offerId = (n: number) => hexOf('6437a1', n);
const brandId = (n: number) => hexOf('6437b2', n);
const groupingId = (n: number) => hexOf('6437c3', n);
const routeId = (n: number) => hexOf('6437d4', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const at = (day: number) =>
  new Date(`2026-11-${String(day).padStart(2, '0')}T05:00:00.000Z`);
const SEEDED = at(1);
const MEDIA = 'https://media.example.invalid';

/** A stored offer: fields both projections name, and fields neither names. */
function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(offerId(n)),
    offer_id: 7000 + n,
    offer_name: `Synthetic Offer ${n}`,
    source: 'accesstrade',
    disabled: false,
    status: 'approved',
    countries_iso: ['TH'],
    countries: 'Thailand',
    commission_store: 4,
    // Neither projection names these.
    tracking_link: `https://shop.example.invalid/offer/${n}`,
    internal_note: `kept ${n}`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored brand: fields the brand read names, and fields it does not. */
function brand(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(brandId(n)),
    brand_name: `Synthetic Brand ${n}`,
    brand_slug: `synthetic_brand_${n}`,
    default_country: 'TH',
    is_global: false,
    disabled: false,
    // The brand read does not name these.
    description: `stored description ${n}`,
    categories: [],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

const asset = (name: string): Row => ({
  provider: 'legacy-unverified',
  ownership: 'legacy-unverified',
  url: `${MEDIA}/${name}`,
  original_name: name,
  content_type: 'image/png',
  uploaded_at: SEEDED,
  width: 64,
  height: 64,
  size_bytes: 1024,
});

const snapshotOf = (name: string, overrides: Row = {}) =>
  ({
    brand_name: name,
    brand_slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
    logo: null,
    logo_asset: null,
    banner: null,
    banner_asset: null,
    ...overrides,
  }) as BrandGroupingBrandSnapshot;

/** A stored grouping record, as Apply writes it. */
function grouping(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(groupingId(n)),
    request_id: `req-${n}`,
    payload_hash: `hash-${n}`,
    country: 'TH',
    brand_id: oid(brandId(1)),
    brand_created: false,
    links: [{ offer_id: oid(offerId(1)), before_brand_id: null }],
    brand_before: null,
    brand_after: snapshotOf('Synthetic Brand 1'),
    status: 'applied',
    applied_by: { id: 'admin-1', label: 'ops@example.invalid' },
    applied_at: at(n),
    undone_by: null,
    undone_at: null,
    undo_result: null,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored brand route: a route of a brand to a link. */
function route(n: number, brandN: number, offerN: number, country = 'TH'): Row {
  return {
    _id: oid(routeId(n)),
    brand_id: oid(brandId(brandN)),
    integration_id: oid(offerId(offerN)),
    country,
    priority: 100,
    enabled: true,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
  };
}

/** A value with every ObjectId turned into its text, at any depth. */
function textIds(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => textIds(item));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, textIds(item)]),
  );
}
const asRow = (row: Row): Row => textIds(row) as Row;

/** The fields of a stored row a projection names, `_id` first, as a read answers them. */
function pick(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(
    Object.entries(asRow(row)).filter(
      ([key]) => key === '_id' || fields.includes(key),
    ),
  );
}

const PLANNER_OFFER_FIELDS = [
  ...BRAND_PAGE_OFFER_FIELDS.split(' '),
  'logo_asset',
  'banner_asset',
  'offer_id',
];
const MARKET_FIELDS = ['countries', 'countries_iso'];
const BRAND_FIELDS = [
  ...BRAND_PAGE_BRAND_FIELDS.split(' '),
  'brand_slug',
  'disabled',
];

const byId = <T extends { readonly _id: unknown }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

/** A call's outcome, so a "rejects" test also sees a method that throws at once. */
function settle<T>(call: () => Promise<T>): Promise<T> {
  let promise: Promise<T>;
  try {
    promise = call();
  } catch (error) {
    throw new Error(`threw at once instead of rejecting: ${String(error)}`);
  }
  return promise;
}

function withinWindow(value: unknown, window: Window): void {
  expect(value).toBeInstanceOf(Date);
  const ms = (value as Date).getTime();
  expect(ms).toBeGreaterThanOrEqual(window.from);
  expect(ms).toBeLessThanOrEqual(window.to);
}

async function timed<T>(run: () => Promise<T>): Promise<[T, Window]> {
  const from = Date.now();
  const result = await run();
  return [result, { from, to: Date.now() }];
}

const FROM_MEDIA = snapshotOf('Synthetic Brand 22', {
  logo: `${MEDIA}/old-logo.png`,
  logo_asset: asset('old-logo.png'),
  banner: `${MEDIA}/old-banner.png`,
  banner_asset: asset('old-banner.png'),
});
const TO_MEDIA = snapshotOf('Synthetic Brand 22', {
  logo: `${MEDIA}/new-logo.png`,
  logo_asset: asset('new-logo.png'),
  banner: `${MEDIA}/new-banner.png`,
  banner_asset: null,
});

/** An Involve campaign stored twice, and the rows around it that are not its duplicate. */
const CAMPAIGN = 8001;

export function describeBrandGroupingPortContract(
  name: string,
  makeHarness: () => BrandGroupingContractHarness,
): void {
  describe(`BrandGroupingPort contract (${name})`, () => {
    const harness = makeHarness();
    let port: BrandGroupingPort;

    const normRow = (row: Row): Row => {
      let out = asRow(row);
      if (harness.omitVersion) {
        const { __v: _v, ...rest } = out;
        out = rest;
      }
      if (harness.omitNullUndoneFields) {
        const copy = { ...out };
        for (const k of ['undone_by', 'undone_at', 'undo_result'] as const) {
          if (copy[k] === null) delete copy[k];
        }
        out = copy;
      }
      return out;
    };
    const normKeys = (row: Row): string[] => Object.keys(normRow(row));
    const normDoneKeys = (row: Row): string[] => {
      const keys = Object.keys(row);
      return harness.omitVersion ? keys.filter((k) => k !== '__v') : keys;
    };

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      harness.transactions().run(fn);
    const rowOf = async (kind: GroupingStore, id: string) =>
      (await harness.stored(kind)).find((row) => row._id === id);
    const everything = async () => ({
      offers: await harness.stored('offers'),
      brands: await harness.stored('brands'),
      groupings: await harness.stored('groupings'),
      routes: await harness.stored('routes'),
    });
    const involveRow = (row: Row): InvolveOfferRow => ({
      _id: String(textIds(row._id)),
      source: row.source,
      offer_id: row.offer_id,
    });

    // -------------------------------------------------------------------
    describe('groupings', () => {
      it('[request_id] answers the grouping of that request id, whole, and no other', async () => {
        await harness.store(
          'groupings',
          grouping(1, { request_id: 'req-target-x' }),
          grouping(2, { request_id: 'REQ-TARGET' }),
          grouping(3, { request_id: 'req-target' }),
          grouping(4, { request_id: 'req-target-2' }),
        );

        const found = await port.findGroupingByRequest('req-target');

        expect(found).toEqual(
          normRow(grouping(3, { request_id: 'req-target' })),
        );
        expectExactPortRow(found, normKeys(grouping(3)));
        await expect(
          port.findGroupingByRequest('req-nobody'),
        ).resolves.toBeNull();
      });

      it('[_id] answers the grouping of that id, whole, and no other; an unknown id answers null', async () => {
        await harness.store(
          'groupings',
          grouping(4),
          grouping(6),
          grouping(5, { links: [] }),
          grouping(7),
        );

        const found = await port.findGrouping(groupingId(5));

        expect(found).toEqual(normRow(grouping(5, { links: [] })));
        expectExactPortRow(found, normKeys(grouping(5)));
        // An id below the stored rows, one between them and one above.
        for (const n of [2, 8]) {
          await expect(port.findGrouping(groupingId(n))).resolves.toBeNull();
        }
        await harness.store('groupings', grouping(20));
        await expect(port.findGrouping(groupingId(19))).resolves.toBeNull();
      });

      it('rejects, and does not throw at once, for an id that cannot be an ObjectId', async () => {
        const outcomes = await Promise.allSettled([
          settle(() => port.findGrouping('not-an-object-id')),
        ]);
        expect(outcomes[0].status).toBe('rejected');
      });

      describe('listGroupings', () => {
        // Stored out of chronological order, so an adapter that drops the sort
        // (or flips it) answers another order than newest first.
        const seed = () =>
          harness.store(
            'groupings',
            grouping(3, { country: 'TH', applied_at: at(13) }),
            grouping(1, { country: 'SG', applied_at: at(11) }),
            grouping(5, { country: 'TH', applied_at: at(15) }),
            grouping(2, { country: 'th', applied_at: at(12) }),
            grouping(4, { country: 'VN', applied_at: at(14) }),
            grouping(6, { country: 'SG', applied_at: at(16) }),
            grouping(7, { country: 'TH', applied_at: at(10) }),
          );
        const list = async (scope: GroupingScope, limit = 50) =>
          (await port.listGroupings(scope, limit)).map((row) => row._id);

        it('[sort] answers every grouping, newest applied first', async () => {
          await seed();
          expect(await list({ by: 'every-market' })).toEqual([
            groupingId(6),
            groupingId(5),
            groupingId(4),
            groupingId(3),
            groupingId(2),
            groupingId(1),
            groupingId(7),
          ]);
        });

        it('[limit] answers at most the limit, the newest of them', async () => {
          await seed();
          expect(await list({ by: 'every-market' }, 3)).toEqual([
            groupingId(6),
            groupingId(5),
            groupingId(4),
          ]);
          expect(await list({ by: 'every-market' }, 1)).toEqual([
            groupingId(6),
          ]);
        });

        it('[country] a market answers that market only, matched exactly', async () => {
          await seed();
          expect(await list({ by: 'market', market: 'TH' })).toEqual([
            groupingId(5),
            groupingId(3),
            groupingId(7),
          ]);
          expect(await list({ by: 'market', market: 'th' })).toEqual([
            groupingId(2),
          ]);
          expect(await list({ by: 'market', market: 'ID' })).toEqual([]);
          expect(await list({ by: 'market', market: 'TH' }, 2)).toEqual([
            groupingId(5),
            groupingId(3),
          ]);
        });

        it('[country $in] each market of a list keeps its groupings alone, and none keeps none', async () => {
          await seed();
          expect(await list({ by: 'markets', markets: ['TH', 'SG'] })).toEqual([
            groupingId(6),
            groupingId(5),
            groupingId(3),
            groupingId(1),
            groupingId(7),
          ]);
          expect(await list({ by: 'markets', markets: ['SG'] })).toEqual([
            groupingId(6),
            groupingId(1),
          ]);
          expect(await list({ by: 'markets', markets: ['VN'] })).toEqual([
            groupingId(4),
          ]);
          expect(await list({ by: 'markets', markets: ['TH'] })).toEqual([
            groupingId(5),
            groupingId(3),
            groupingId(7),
          ]);
          expect(await list({ by: 'markets', markets: [] })).toEqual([]);
          expect(
            await list({ by: 'markets', markets: ['TH', 'SG'] }, 2),
          ).toEqual([groupingId(6), groupingId(5)]);
        });

        it('answers whole rows, each with its exact keys', async () => {
          await seed();
          const rows = await port.listGroupings({ by: 'every-market' }, 50);
          for (const row of rows) {
            expectExactPortRow(row, normKeys(grouping(1)));
          }
          expect(rows[0]).toEqual(
            normRow(grouping(6, { country: 'SG', applied_at: at(16) })),
          );
        });
      });
    });

    // -------------------------------------------------------------------
    describe('offers and brands the planner reads', () => {
      const seedOffers = () =>
        harness.store(
          'offers',
          offer(9, { brand_id: oid(brandId(9)) }),
          offer(3, { brand_id: oid(brandId(2)) }),
          offer(4, { brand_id: oid(brandId(2)), countries_iso: ['SG'] }),
          offer(5, { brand_id: oid(brandId(3)), logo_asset: asset('l5.png') }),
          offer(6),
          offer(7, { brand_id: oid(brandId(4)) }),
        );

      it('[_id $in] answers the offers of the ids, each through its own id, with the planner fields only', async () => {
        await seedOffers();
        const all = await harness.stored('offers');
        const row = (n: number) =>
          all.find((candidate) => candidate._id === offerId(n))!;

        const found = await port.offersByIds(
          [offerId(4), offerId(6), offerId(5)],
          'planner',
        );

        expect(byId(found)).toEqual(
          [4, 5, 6].map((n) => pick(row(n), PLANNER_OFFER_FIELDS)),
        );
        for (const each of found) {
          expect(Object.keys(each)).not.toContain('tracking_link');
          expect(Object.keys(each)).not.toContain('internal_note');
          expect(Object.keys(each)).not.toContain('updatedAt');
        }
        for (const n of [3, 4, 5, 6, 7]) {
          expect(await port.offersByIds([offerId(n)], 'planner')).toEqual([
            pick(row(n), PLANNER_OFFER_FIELDS),
          ]);
        }
        // An id no offer has, between stored ids and below them, answers nothing.
        await expect(
          port.offersByIds([offerId(2), offerId(8), offerId(30)], 'planner'),
        ).resolves.toEqual([]);
        await expect(port.offersByIds([], 'planner')).resolves.toEqual([]);
      });

      it('answers the market fields only for the markets fields', async () => {
        await seedOffers();
        const found = await port.offersByIds(
          [offerId(3), offerId(4)],
          'markets',
        );
        expect(byId(found)).toEqual([
          { _id: offerId(3), countries: 'Thailand', countries_iso: ['TH'] },
          { _id: offerId(4), countries: 'Thailand', countries_iso: ['SG'] },
        ]);
        for (const each of found) {
          expectExactPortRow(each, ['_id', 'countries', 'countries_iso']);
        }
      });

      it('rejects, and does not throw at once, for an id that cannot be an ObjectId', async () => {
        const outcomes = await Promise.allSettled([
          settle(() => port.offersByIds(['not-an-object-id'], 'planner')),
        ]);
        expect(outcomes[0].status).toBe('rejected');
      });

      it('[brand_id] answers the offers of that brand only, whichever fields are named', async () => {
        await seedOffers();
        const all = await harness.stored('offers');
        const row = (n: number) =>
          all.find((candidate) => candidate._id === offerId(n))!;

        expect(byId(await port.offersOfBrand(brandId(2), 'planner'))).toEqual(
          [3, 4].map((n) => pick(row(n), PLANNER_OFFER_FIELDS)),
        );
        expect(byId(await port.offersOfBrand(brandId(2), 'markets'))).toEqual(
          [3, 4].map((n) => pick(row(n), MARKET_FIELDS)),
        );
        await expect(
          port.offersOfBrand(brandId(3), 'planner'),
        ).resolves.toEqual([pick(row(5), PLANNER_OFFER_FIELDS)]);
        await expect(
          port.offersOfBrand(brandId(1), 'planner'),
        ).resolves.toEqual([]);
      });

      it('[brand_id $in] each brand of a list keeps its offers alone, with the planner fields', async () => {
        await seedOffers();
        const all = await harness.stored('offers');
        const row = (n: number) =>
          all.find((candidate) => candidate._id === offerId(n))!;

        expect(
          byId(await port.offersOfBrands([brandId(2), brandId(3), brandId(4)])),
        ).toEqual([3, 4, 5, 7].map((n) => pick(row(n), PLANNER_OFFER_FIELDS)));
        for (const [b, n] of [
          [2, [3, 4]],
          [3, [5]],
          [4, [7]],
        ] as const) {
          expect(byId(await port.offersOfBrands([brandId(b)]))).toEqual(
            n.map((each) => pick(row(each), PLANNER_OFFER_FIELDS)),
          );
        }
        await expect(port.offersOfBrands([])).resolves.toEqual([]);
        await expect(port.offersOfBrands([brandId(1)])).resolves.toEqual([]);
      });

      describe('brands', () => {
        const seedBrands = () =>
          harness.store(
            'brands',
            brand(3, { logo: `${MEDIA}/b3.png`, disabled: true }),
            brand(2, {
              logo: `${MEDIA}/b2.png`,
              logo_asset: asset('b2.png'),
              main_links: [
                { country: 'TH', offer_id: oid(offerId(3)), pinned: true },
              ],
            }),
            brand(4, { brand_slug: 'taken_slug', brand_name: 'Taken Brand' }),
            brand(5, { brand_slug: 'taken_slug_2' }),
          );

        it('[_id] answers the brand of that id with the brand fields only; an unknown id answers null', async () => {
          await seedBrands();
          const all = await harness.stored('brands');
          const row = (n: number) =>
            all.find((candidate) => candidate._id === brandId(n))!;

          const found = await port.brandById(brandId(2));

          expect(found).toEqual(pick(row(2), BRAND_FIELDS));
          expect(found).toHaveProperty('main_links');
          expect((found as Row).main_links).toEqual([
            { country: 'TH', offer_id: offerId(3), pinned: true },
          ]);
          expect(Object.keys(found!)).not.toContain('description');
          expect(Object.keys(found!)).not.toContain('updatedAt');
          expect(await port.brandById(brandId(3))).toEqual(
            pick(row(3), BRAND_FIELDS),
          );
          for (const n of [1, 6]) {
            await expect(port.brandById(brandId(n))).resolves.toBeNull();
          }
        });

        it('[_id $in] each brand of a list is read through its own id', async () => {
          await seedBrands();
          const all = await harness.stored('brands');
          const row = (n: number) =>
            all.find((candidate) => candidate._id === brandId(n))!;

          expect(
            byId(await port.brandsByIds([brandId(2), brandId(3), brandId(5)])),
          ).toEqual([2, 3, 5].map((n) => pick(row(n), BRAND_FIELDS)));
          for (const n of [2, 3, 4, 5]) {
            expect(await port.brandsByIds([brandId(n)])).toEqual([
              pick(row(n), BRAND_FIELDS),
            ]);
          }
          await expect(
            port.brandsByIds([brandId(1), brandId(6)]),
          ).resolves.toEqual([]);
          await expect(port.brandsByIds([])).resolves.toEqual([]);
        });

        it('[brand_slug] answers the brand that holds that slug, its id and name only', async () => {
          await seedBrands();
          await harness.store(
            'brands',
            brand(8, { brand_slug: 'taken_slu', brand_name: 'Near slug' }),
          );

          const found = await port.brandBySlug('taken_slug');

          expect(found).toEqual({ _id: brandId(4), brand_name: 'Taken Brand' });
          expectExactPortRow(found, ['_id', 'brand_name']);
          await expect(port.brandBySlug('taken_slug_3')).resolves.toBeNull();
          await expect(port.brandBySlug('taken')).resolves.toBeNull();
        });
      });

      describe('routesBetween', () => {
        // Routes: (brand 2, offer 3) (brand 2, offer 4) (brand 3, offer 3)
        // (brand 3, offer 5): each differs from the next in one clause.
        const seedRoutes = () =>
          harness.store(
            'routes',
            route(1, 3, 3),
            route(2, 2, 4),
            route(3, 2, 3),
            route(4, 3, 5),
            route(5, 4, 6),
          );

        it('[brand_id $in AND integration_id $in] answers a route only when both ids are listed', async () => {
          await seedRoutes();
          const all = await harness.stored('routes');
          const row = (n: number) =>
            all.find((candidate) => candidate._id === routeId(n))!;
          const keys = ['_id', 'brand_id', 'integration_id'];

          // Brand 2 only, offer 3 only: the one route of both.
          expect(await port.routesBetween([brandId(2)], [offerId(3)])).toEqual([
            pick(row(3), keys),
          ]);
          // A listed brand with an unlisted offer, and an unlisted brand with a listed offer.
          expect(await port.routesBetween([brandId(2)], [offerId(5)])).toEqual(
            [],
          );
          expect(await port.routesBetween([brandId(4)], [offerId(3)])).toEqual(
            [],
          );
          // Each value of each list keeps a route through itself alone.
          expect(
            byId(
              await port.routesBetween([brandId(2), brandId(3)], [offerId(3)]),
            ),
          ).toEqual([1, 3].map((n) => pick(row(n), keys)));
          expect(
            byId(
              await port.routesBetween([brandId(2)], [offerId(3), offerId(4)]),
            ),
          ).toEqual([2, 3].map((n) => pick(row(n), keys)));
          expect(
            byId(
              await port.routesBetween(
                [brandId(3), brandId(4)],
                [offerId(5), offerId(6)],
              ),
            ),
          ).toEqual([4, 5].map((n) => pick(row(n), keys)));
          for (const each of await port.routesBetween(
            [brandId(2), brandId(3)],
            [offerId(3), offerId(4), offerId(5)],
          )) {
            expectExactPortRow(each, keys);
          }
          await expect(port.routesBetween([], [offerId(3)])).resolves.toEqual(
            [],
          );
          await expect(port.routesBetween([brandId(2)], [])).resolves.toEqual(
            [],
          );
        });
      });

      describe('Involve duplicates', () => {
        // Campaign 8001 stored twice: the synced row (no brand) and a legacy
        // row with no source (in brand 2). Decoys: another partner's row of
        // the same campaign id (source clause), an Involve row of another
        // campaign (offer_id clause), and rows with no campaign id.
        const seedCampaign = () =>
          harness.store(
            'offers',
            offer(30, {
              source: 'accesstrade',
              offer_id: CAMPAIGN,
              brand_id: oid(brandId(7)),
            }),
            offer(31, {
              source: 'involve',
              offer_id: CAMPAIGN + 1,
              brand_id: oid(brandId(7)),
            }),
            offer(32, { source: 'involve', offer_id: CAMPAIGN }),
            (() => {
              const legacy = offer(33, {
                offer_id: CAMPAIGN,
                brand_id: oid(brandId(2)),
              });
              delete legacy.source;
              return legacy;
            })(),
          );
        const synced = () =>
          involveRow(offer(32, { source: 'involve', offer_id: CAMPAIGN }));

        it('[source $in AND offer_id $in AND _id $nin] answers the rows whose duplicate is in another brand', async () => {
          await seedCampaign();

          // Any brand: the legacy duplicate is in brand 2.
          await expect(
            port.offersSplitFromDuplicate([synced()], null),
          ).resolves.toEqual(new Set([offerId(32)]));
          // Another brand than the holder's: split; the holder's own: not.
          await expect(
            port.offersSplitFromDuplicate([synced()], brandId(5)),
          ).resolves.toEqual(new Set([offerId(32)]));
          await expect(
            port.offersSplitFromDuplicate([synced()], brandId(2)),
          ).resolves.toEqual(new Set());
          // Rows moved together are not split from each other.
          await expect(
            port.offersSplitFromDuplicate(
              [
                synced(),
                involveRow({
                  ...offer(33, { offer_id: CAMPAIGN }),
                  source: undefined,
                }),
              ],
              null,
            ),
          ).resolves.toEqual(new Set());
          // A row with no Involve source, and a row of a campaign with no duplicate.
          await expect(
            port.offersSplitFromDuplicate(
              [
                involveRow(
                  offer(30, { source: 'accesstrade', offer_id: CAMPAIGN }),
                ),
              ],
              null,
            ),
          ).resolves.toEqual(new Set());
          await expect(
            port.offersSplitFromDuplicate(
              [
                involveRow(
                  offer(31, { source: 'involve', offer_id: CAMPAIGN + 1 }),
                ),
              ],
              null,
            ),
          ).resolves.toEqual(new Set());
        });

        it('[source $in] the synced Involve row of a legacy row with no source is found through the involve value alone', async () => {
          // Campaign 8006 stored twice: the synced row in brand 8 and a legacy
          // row with no source and no brand, the one that moves. Decoy: another
          // partner's row of the same campaign id, in brand 9.
          await harness.store(
            'offers',
            offer(36, {
              source: 'accesstrade',
              offer_id: CAMPAIGN + 5,
              brand_id: oid(brandId(9)),
            }),
            offer(34, {
              source: 'involve',
              offer_id: CAMPAIGN + 5,
              brand_id: oid(brandId(8)),
            }),
            { ...offer(35, { offer_id: CAMPAIGN + 5 }), source: undefined },
          );
          const legacy = involveRow({
            ...offer(35, { offer_id: CAMPAIGN + 5 }),
            source: undefined,
          });

          await expect(
            port.offersSplitFromDuplicate([legacy], null),
          ).resolves.toEqual(new Set([offerId(35)]));
          await expect(
            port.offersSplitFromDuplicate([legacy], brandId(5)),
          ).resolves.toEqual(new Set([offerId(35)]));
          await expect(
            port.offersSplitFromDuplicate([legacy], brandId(8)),
          ).resolves.toEqual(new Set());
        });

        it('answers each split row among rows of several campaigns, and only those', async () => {
          // Campaign 8001 (seeded): its legacy duplicate is in brand 2.
          // Campaign +6: both rows in no brand. Campaign +7: the legacy
          // duplicate is in brand 6.
          await seedCampaign();
          await harness.store(
            'offers',
            offer(43, { source: 'involve', offer_id: CAMPAIGN + 6 }),
            { ...offer(44, { offer_id: CAMPAIGN + 6 }), source: undefined },
            offer(45, { source: 'involve', offer_id: CAMPAIGN + 7 }),
            {
              ...offer(46, {
                offer_id: CAMPAIGN + 7,
                brand_id: oid(brandId(6)),
              }),
              source: undefined,
            },
          );
          const rows = [
            synced(),
            involveRow(
              offer(43, { source: 'involve', offer_id: CAMPAIGN + 6 }),
            ),
            involveRow(
              offer(45, { source: 'involve', offer_id: CAMPAIGN + 7 }),
            ),
          ];

          await expect(
            port.offersSplitFromDuplicate(rows, null),
          ).resolves.toEqual(new Set([offerId(32), offerId(45)]));
          await expect(
            port.offersSplitFromDuplicate(rows, brandId(5)),
          ).resolves.toEqual(new Set([offerId(32), offerId(45)]));
          await expect(
            port.offersSplitFromDuplicate(rows, brandId(6)),
          ).resolves.toEqual(new Set([offerId(32)]));
          await expect(
            port.offersSplitFromDuplicate(rows, brandId(2)),
          ).resolves.toEqual(new Set([offerId(45)]));
        });

        it('[source $in] a row stored with a null source is an Involve row, split from its duplicate in whichever form the duplicate is stored', async () => {
          // Campaign +20: the moving link has a null source, its synced
          // duplicate is in brand 6. Campaign +21: the duplicate (a null
          // source too) is in no brand. Campaign +22: the moving link is
          // synced and its duplicate has a null source, in brand 6.
          await harness.store(
            'offers',
            offer(70, {
              source: 'involve',
              offer_id: CAMPAIGN + 20,
              brand_id: oid(brandId(6)),
            }),
            offer(71, { source: null, offer_id: CAMPAIGN + 20 }),
            offer(72, { source: 'involve', offer_id: CAMPAIGN + 21 }),
            offer(73, { source: null, offer_id: CAMPAIGN + 21 }),
            offer(74, { source: 'involve', offer_id: CAMPAIGN + 22 }),
            offer(75, {
              source: null,
              offer_id: CAMPAIGN + 22,
              brand_id: oid(brandId(6)),
            }),
          );
          const nulled = involveRow(
            offer(71, { source: null, offer_id: CAMPAIGN + 20 }),
          );
          const nulledAlone = involveRow(
            offer(73, { source: null, offer_id: CAMPAIGN + 21 }),
          );
          const syncedOf75 = involveRow(
            offer(74, { source: 'involve', offer_id: CAMPAIGN + 22 }),
          );

          await expect(
            port.offersSplitFromDuplicate([nulled], null),
          ).resolves.toEqual(new Set([offerId(71)]));
          await expect(
            port.offersSplitFromDuplicate([nulled], brandId(5)),
          ).resolves.toEqual(new Set([offerId(71)]));
          await expect(
            port.offersSplitFromDuplicate([nulled], brandId(6)),
          ).resolves.toEqual(new Set());
          await expect(
            port.offersSplitFromDuplicate([nulledAlone], null),
          ).resolves.toEqual(new Set());
          await expect(
            port.offersSplitFromDuplicate([syncedOf75], brandId(5)),
          ).resolves.toEqual(new Set([offerId(74)]));
          await expect(
            port.offersSplitFromDuplicate([syncedOf75], brandId(6)),
          ).resolves.toEqual(new Set());
        });

        it('a duplicate stored with a null brand holds nothing back', async () => {
          await harness.store(
            'offers',
            offer(78, { source: 'involve', offer_id: CAMPAIGN + 23 }),
            {
              ...offer(79, { offer_id: CAMPAIGN + 23, brand_id: null }),
              source: undefined,
            },
          );
          await expect(
            port.offersSplitFromDuplicate(
              [
                involveRow(
                  offer(78, { source: 'involve', offer_id: CAMPAIGN + 23 }),
                ),
              ],
              brandId(5),
            ),
          ).resolves.toEqual(new Set());
        });

        it('answers only the rows of Involve, though a row of another partner has the campaign id of a split row in the same call', async () => {
          await seedCampaign();
          await expect(
            port.offersSplitFromDuplicate(
              [
                synced(),
                involveRow(
                  offer(30, { source: 'accesstrade', offer_id: CAMPAIGN }),
                ),
              ],
              null,
            ),
          ).resolves.toEqual(new Set([offerId(32)]));
        });

        it('[offer_id $in] a row whose campaign id is stored as text is no duplicate of the numbered campaign', async () => {
          if (harness.supportsBsonTypedOfferId === false) return;
          await harness.store(
            'offers',
            offer(80, { source: 'involve', offer_id: CAMPAIGN + 30 }),
            offer(81, {
              source: 'involve',
              offer_id: String(CAMPAIGN + 30),
              brand_id: oid(brandId(7)),
            }),
          );
          await expect(
            port.offersSplitFromDuplicate(
              [
                involveRow(
                  offer(80, { source: 'involve', offer_id: CAMPAIGN + 30 }),
                ),
              ],
              null,
            ),
          ).resolves.toEqual(new Set());
        });

        it('answers none for rows with no Involve campaign', async () => {
          await seedCampaign();
          await expect(
            port.offersSplitFromDuplicate([], null),
          ).resolves.toEqual(new Set());
          await expect(
            port.offersSplitFromDuplicate(
              [involveRow(offer(40, { source: 'accesstrade' }))],
              null,
            ),
          ).resolves.toEqual(new Set());
        });
      });
    });

    // -------------------------------------------------------------------
    describe('reads inside the write unit', () => {
      const reads: Array<{
        name: string;
        /** Rows the run stores for the read to find, and what the read answers without and with them. */
        seed: () => Promise<void>;
        inRun: (tx: TransactionToken) => Promise<void>;
        read: (tx: TransactionToken | null) => Promise<unknown>;
        outside: unknown;
        inside: unknown;
      }> = [
        {
          name: 'countRoutesToLink',
          seed: () =>
            harness.store(
              'routes',
              route(1, 2, 3),
              route(2, 2, 4),
              route(3, 5, 3),
            ),
          inRun: (tx) => harness.storeIn(tx, 'routes', route(9, 2, 3, 'SG')),
          read: (tx) => port.countRoutesToLink(brandId(2), offerId(3), tx),
          outside: 1,
          inside: 2,
        },
        {
          name: 'countRoutes',
          seed: () =>
            harness.store(
              'routes',
              route(1, 2, 3),
              route(2, 2, 4),
              route(3, 5, 3),
            ),
          inRun: (tx) => harness.storeIn(tx, 'routes', route(9, 2, 8)),
          read: (tx) => port.countRoutes(brandId(2), tx),
          outside: 2,
          inside: 3,
        },
        {
          name: 'countLinks',
          seed: () =>
            harness.store(
              'offers',
              offer(1, { brand_id: oid(brandId(2)) }),
              offer(2, { brand_id: oid(brandId(3)) }),
              offer(3),
            ),
          inRun: (tx) =>
            harness.storeIn(
              tx,
              'offers',
              offer(9, { brand_id: oid(brandId(2)) }),
            ),
          read: (tx) => port.countLinks(brandId(2), tx),
          outside: 1,
          inside: 2,
        },
        {
          name: 'countGroupingsMovingOut',
          seed: () =>
            harness.store(
              'groupings',
              grouping(1, {
                links: [
                  {
                    offer_id: oid(offerId(1)),
                    before_brand_id: oid(brandId(2)),
                  },
                ],
              }),
              grouping(2, {
                status: 'undone',
                links: [
                  {
                    offer_id: oid(offerId(2)),
                    before_brand_id: oid(brandId(2)),
                  },
                ],
              }),
              grouping(3, {
                links: [
                  {
                    offer_id: oid(offerId(3)),
                    before_brand_id: oid(brandId(3)),
                  },
                ],
              }),
              grouping(4, {
                links: [
                  { offer_id: oid(offerId(4)), before_brand_id: null },
                  {
                    offer_id: oid(offerId(5)),
                    before_brand_id: oid(brandId(2)),
                  },
                ],
              }),
            ),
          inRun: (tx) =>
            harness.storeIn(
              tx,
              'groupings',
              grouping(9, {
                links: [
                  {
                    offer_id: oid(offerId(9)),
                    before_brand_id: oid(brandId(2)),
                  },
                ],
              }),
            ),
          read: (tx) => port.countGroupingsMovingOut(brandId(2), tx),
          outside: 2,
          inside: 3,
        },
        {
          name: 'involveFieldsOf',
          seed: () => harness.store('offers', offer(1), offer(2)),
          inRun: (tx) => harness.storeIn(tx, 'offers', offer(9)),
          read: async (tx) =>
            byId(await port.involveFieldsOf([offerId(1), offerId(9)], tx)).map(
              (row) => row._id,
            ),
          outside: [offerId(1)],
          inside: [offerId(1), offerId(9)],
        },
        {
          name: 'copyBrand',
          seed: () => harness.store('brands', brand(2)),
          inRun: (tx) => harness.storeIn(tx, 'brands', brand(9)),
          read: async (tx) => (await port.copyBrand(brandId(9), tx)) !== null,
          outside: false,
          inside: true,
        },
        {
          name: 'duplicateHeldElsewhere',
          seed: () =>
            harness.store(
              'offers',
              offer(32, { source: 'involve', offer_id: CAMPAIGN }),
            ),
          inRun: (tx) =>
            harness.storeIn(tx, 'offers', {
              ...offer(33, { offer_id: CAMPAIGN, brand_id: oid(brandId(2)) }),
              source: undefined,
            }),
          read: (tx) =>
            port.duplicateHeldElsewhere(
              [
                involveRow(
                  offer(32, { source: 'involve', offer_id: CAMPAIGN }),
                ),
              ],
              brandId(5),
              tx,
            ),
          outside: null,
          inside: {
            row: offerId(32),
            duplicate: offerId(33),
            brand: brandId(2),
          },
        },
        {
          // A write, but the duplicate it looks for is read in the run too: a
          // duplicate the run itself stored in another brand refuses the hold.
          name: 'holdDuplicates',
          seed: () =>
            harness.store(
              'offers',
              offer(32, { source: 'involve', offer_id: CAMPAIGN }),
            ),
          inRun: (tx) =>
            harness.storeIn(tx, 'offers', {
              ...offer(33, { offer_id: CAMPAIGN, brand_id: oid(brandId(2)) }),
              source: undefined,
            }),
          read: (tx) =>
            port.holdDuplicates(
              [
                involveRow(
                  offer(32, { source: 'involve', offer_id: CAMPAIGN }),
                ),
              ],
              brandId(5),
              tx,
            ),
          outside: true,
          inside: false,
        },
      ];

      it.each(reads.map((r) => [r.name, r] as const))(
        "%s answers without a transaction, sees the run's own writes with its token, and not without it",
        async (_name, r) => {
          await r.seed();

          expect(await r.read(null)).toEqual(r.outside);
          await run(async (tx) => {
            expect(await r.read(tx)).toEqual(r.outside);
            await r.inRun(tx);
            expect(await r.read(tx)).toEqual(r.inside);
            // A read with no token is outside the transaction: it sees nothing of it.
            expect(await r.read(null)).toEqual(r.outside);
          });
          expect(await r.read(null)).toEqual(r.inside);
        },
      );

      it('[brand_id AND integration_id] countRoutesToLink counts the routes of that brand to that link only', async () => {
        await harness.store(
          'routes',
          route(1, 3, 3),
          route(2, 2, 4),
          route(3, 2, 3),
          route(4, 2, 3, 'SG'),
        );
        expect(await port.countRoutesToLink(brandId(2), offerId(3), null)).toBe(
          2,
        );
        expect(await port.countRoutesToLink(brandId(3), offerId(3), null)).toBe(
          1,
        );
        expect(await port.countRoutesToLink(brandId(2), offerId(4), null)).toBe(
          1,
        );
        expect(await port.countRoutesToLink(brandId(2), offerId(9), null)).toBe(
          0,
        );
        expect(await port.countRoutesToLink(brandId(9), offerId(3), null)).toBe(
          0,
        );
      });

      it('[brand_id] countRoutes and countLinks count one brand only', async () => {
        await harness.store(
          'routes',
          route(1, 3, 3),
          route(2, 2, 4),
          route(3, 2, 3),
        );
        await harness.store(
          'offers',
          offer(1, { brand_id: oid(brandId(3)) }),
          offer(2, { brand_id: oid(brandId(2)) }),
          offer(3, { brand_id: oid(brandId(2)) }),
          offer(4),
        );
        expect(await port.countRoutes(brandId(2), null)).toBe(2);
        expect(await port.countRoutes(brandId(3), null)).toBe(1);
        expect(await port.countRoutes(brandId(9), null)).toBe(0);
        expect(await port.countLinks(brandId(2), null)).toBe(2);
        expect(await port.countLinks(brandId(3), null)).toBe(1);
        expect(await port.countLinks(brandId(9), null)).toBe(0);
      });

      it('[status AND links.before_brand_id] countGroupingsMovingOut counts applied groupings that moved a link out of the brand', async () => {
        const link = (n: number, before: number | null) => ({
          offer_id: oid(offerId(n)),
          before_brand_id: before === null ? null : oid(brandId(before)),
        });
        await harness.store(
          'groupings',
          grouping(1, { status: 'undone', links: [link(1, 2)] }),
          grouping(2, { links: [link(2, 3)] }),
          grouping(3, { links: [link(3, null)] }),
          grouping(4, { links: [link(4, null), link(5, 2)] }),
          grouping(5, { links: [link(6, 2), link(7, 2)] }),
        );
        // Applied and naming brand 2: groupings 4 and 5 (once each).
        expect(await port.countGroupingsMovingOut(brandId(2), null)).toBe(2);
        expect(await port.countGroupingsMovingOut(brandId(3), null)).toBe(1);
        expect(await port.countGroupingsMovingOut(brandId(9), null)).toBe(0);
      });

      it('[_id $in] involveFieldsOf answers the id, source and campaign id of each listed offer only', async () => {
        await harness.store(
          'offers',
          offer(3, { source: 'involve', offer_id: 8101 }),
          offer(4),
          offer(5),
        );
        const found = await port.involveFieldsOf(
          [offerId(3), offerId(5)],
          null,
        );
        expect(byId(found)).toEqual([
          { _id: offerId(3), source: 'involve', offer_id: 8101 },
          { _id: offerId(5), source: 'accesstrade', offer_id: 7005 },
        ]);
        for (const each of found)
          expectExactPortRow(each, ['_id', 'source', 'offer_id']);
        await expect(port.involveFieldsOf([offerId(9)], null)).resolves.toEqual(
          [],
        );
      });

      it('[_id] copyBrand holds the brand of that id whole, and null for no brand', async () => {
        await harness.store('brands', brand(1), brand(2), brand(3));
        await expect(port.copyBrand(brandId(9), null)).resolves.toBeNull();
        const copy = await port.copyBrand(brandId(2), null);
        expect(copy).not.toBeNull();
        expect(copy).toEqual({ kind: 'brand-copy' });
      });

      it('duplicateHeldElsewhere names the duplicate held by another brand, and none when there is none', async () => {
        await harness.store(
          'offers',
          offer(32, { source: 'involve', offer_id: CAMPAIGN }),
          offer(40, {
            source: 'accesstrade',
            offer_id: CAMPAIGN,
            brand_id: oid(brandId(7)),
          }),
          offer(41, {
            source: 'involve',
            offer_id: CAMPAIGN + 1,
            brand_id: oid(brandId(7)),
          }),
          {
            ...offer(33, { offer_id: CAMPAIGN, brand_id: oid(brandId(2)) }),
            source: undefined,
          },
        );
        const synced = [
          involveRow(offer(32, { source: 'involve', offer_id: CAMPAIGN })),
        ];
        expect(
          await port.duplicateHeldElsewhere(synced, brandId(5), null),
        ).toEqual({
          row: offerId(32),
          duplicate: offerId(33),
          brand: brandId(2),
        });
        // In its own brand, or in no brand, a duplicate holds nothing back.
        expect(
          await port.duplicateHeldElsewhere(synced, brandId(2), null),
        ).toBeNull();
        expect(
          await port.duplicateHeldElsewhere(
            [
              involveRow(
                offer(41, { source: 'involve', offer_id: CAMPAIGN + 1 }),
              ),
            ],
            brandId(5),
            null,
          ),
        ).toBeNull();
      });

      it('duplicateHeldElsewhere answers none for rows with no Involve campaign, reading nothing', async () => {
        await harness.store(
          'offers',
          offer(32, { source: 'involve', offer_id: CAMPAIGN }),
          offer(33, { offer_id: CAMPAIGN, brand_id: oid(brandId(2)) }),
        );
        expect(
          await port.duplicateHeldElsewhere([], brandId(5), null),
        ).toBeNull();
        expect(
          await port.duplicateHeldElsewhere(
            [involveRow(offer(40, { source: 'accesstrade' }))],
            brandId(5),
            null,
          ),
        ).toBeNull();
      });

      it('[source $in] duplicateHeldElsewhere names the synced Involve row of a legacy row with no source, found through the involve value alone', async () => {
        // The legacy row moves; its duplicate is the synced row, in brand 3.
        await harness.store(
          'offers',
          offer(42, {
            source: 'involve',
            offer_id: CAMPAIGN + 4,
            brand_id: oid(brandId(3)),
          }),
          { ...offer(43, { offer_id: CAMPAIGN + 4 }), source: undefined },
        );
        const legacy = [
          involveRow({
            ...offer(43, { offer_id: CAMPAIGN + 4 }),
            source: undefined,
          }),
        ];
        expect(
          await port.duplicateHeldElsewhere(legacy, brandId(5), null),
        ).toEqual({
          row: offerId(43),
          duplicate: offerId(42),
          brand: brandId(3),
        });
        expect(
          await port.duplicateHeldElsewhere(legacy, brandId(3), null),
        ).toBeNull();
      });

      it('[source $in] duplicateHeldElsewhere names the duplicate of a row stored with a null source', async () => {
        await harness.store(
          'offers',
          offer(46, {
            source: 'involve',
            offer_id: CAMPAIGN + 8,
            brand_id: oid(brandId(3)),
          }),
          offer(47, { source: null, offer_id: CAMPAIGN + 8 }),
        );
        const nulled = [
          involveRow(offer(47, { source: null, offer_id: CAMPAIGN + 8 })),
        ];
        expect(
          await port.duplicateHeldElsewhere(nulled, brandId(5), null),
        ).toEqual({
          row: offerId(47),
          duplicate: offerId(46),
          brand: brandId(3),
        });
        expect(
          await port.duplicateHeldElsewhere(nulled, brandId(3), null),
        ).toBeNull();
      });
    });

    // -------------------------------------------------------------------
    describe('writes inside the write unit', () => {
      type WriteCase = {
        name: string;
        seed: () => Promise<void>;
        act: (
          p: BrandGroupingPort,
          tx: TransactionToken | null,
        ) => Promise<unknown>;
      };
      const newBrand = (overrides: Record<string, unknown> = {}) => ({
        _id: brandId(40),
        brand_name: 'Created Brand',
        brand_slug: 'created_brand',
        default_country: 'TH',
        ...overrides,
      });
      const newGrouping = (overrides: Record<string, unknown> = {}) => ({
        request_id: 'req-created',
        payload_hash: 'hash-created',
        country: 'TH',
        brand_id: brandId(40),
        brand_created: true,
        links: [
          { offer_id: offerId(1), before_brand_id: null },
          { offer_id: offerId(2), before_brand_id: brandId(3) },
        ],
        brand_before: null,
        brand_after: snapshotOf('Created Brand'),
        status: 'applied' as const,
        applied_by: { id: 'admin-1', label: 'ops@example.invalid' },
        applied_at: at(20),
        ...overrides,
      });
      const mediaSeed = () =>
        harness.store(
          'brands',
          brand(21, {
            logo: FROM_MEDIA.logo,
            logo_asset: FROM_MEDIA.logo_asset,
            banner: FROM_MEDIA.banner,
            banner_asset: FROM_MEDIA.banner_asset,
          }),
          brand(22, {
            logo: FROM_MEDIA.logo,
            logo_asset: FROM_MEDIA.logo_asset,
            banner: FROM_MEDIA.banner,
            banner_asset: FROM_MEDIA.banner_asset,
          }),
        );
      const duplicatesSeed = () =>
        harness.store(
          'offers',
          offer(32, { source: 'involve', offer_id: CAMPAIGN }),
          { ...offer(33, { offer_id: CAMPAIGN }), source: undefined },
        );
      let copy: Awaited<ReturnType<BrandGroupingPort['copyBrand']>> = null;

      const CASES: WriteCase[] = [
        {
          name: 'createBrand',
          seed: async () => undefined,
          act: (p, tx) => p.createBrand(newBrand(), tx),
        },
        {
          name: 'setBrandMedia',
          seed: mediaSeed,
          act: (p, tx) =>
            p.setBrandMedia(
              brandId(22),
              ['logo', 'banner'],
              FROM_MEDIA,
              TO_MEDIA,
              tx,
            ),
        },
        {
          name: 'moveLink',
          seed: () => harness.store('offers', offer(1)),
          act: (p, tx) => p.moveLink(offerId(1), null, brandId(2), tx),
        },
        {
          name: 'holdDuplicates',
          seed: duplicatesSeed,
          act: (p, tx) =>
            p.holdDuplicates(
              [
                involveRow(
                  offer(32, { source: 'involve', offer_id: CAMPAIGN }),
                ),
              ],
              brandId(2),
              tx,
            ),
        },
        {
          name: 'touchLiveBrand',
          seed: () => harness.store('brands', brand(2)),
          act: (p, tx) => p.touchLiveBrand(brandId(2), tx),
        },
        {
          name: 'createGrouping',
          seed: async () => undefined,
          act: (p, tx) => p.createGrouping(newGrouping(), tx),
        },
        {
          name: 'revertLink',
          seed: () =>
            harness.store('offers', offer(1, { brand_id: oid(brandId(2)) })),
          act: (p, tx) => p.revertLink(offerId(1), brandId(2), null, tx),
        },
        {
          name: 'deleteBrand',
          seed: () => harness.store('brands', brand(2)),
          act: (p, tx) => p.deleteBrand(brandId(2), tx),
        },
        {
          name: 'reinsertBrand',
          seed: async () => {
            await harness.store('brands', brand(2, { legacy_flag: 'kept' }));
            copy = await harness.port().copyBrand(brandId(2), null);
            await harness.port().deleteBrand(brandId(2), null);
          },
          act: (p, tx) => p.reinsertBrand(copy!, tx),
        },
        {
          name: 'restoreBrandMedia',
          seed: mediaSeed,
          act: (p, tx) =>
            p.restoreBrandMedia(
              brandId(22),
              ['logo', 'banner'],
              FROM_MEDIA,
              TO_MEDIA,
              tx,
            ),
        },
        {
          name: 'markUndone',
          seed: () => harness.store('groupings', grouping(1)),
          act: (p, tx) =>
            p.markUndone(
              groupingId(1),
              { id: 'admin-2', label: 'two@example.invalid' },
              at(21),
              {
                reverted: [],
                skipped: [],
                brand_removed: false,
                media_restored: false,
                notes: [],
              },
              tx,
            ),
        },
      ];

      describe.each(CASES.map((c) => [c.name, c] as const))(
        '%s',
        (_name, c) => {
          it('with null writes outside any transaction', async () => {
            await c.seed();
            const before = await everything();
            await c.act(port, null);
            expect(await everything()).not.toEqual(before);
          });

          it('with a token commits with the run, and is gone when the run throws', async () => {
            await c.seed();
            const before = await everything();
            await run(async (tx) => {
              await c.act(port, tx);
            });
            const committed = await everything();
            expect(committed).not.toEqual(before);

            await harness.reset();
            await c.seed();
            const seeded = await everything();
            await expect(
              run(async (tx) => {
                await c.act(port, tx);
                throw new Error('stop the run');
              }),
            ).rejects.toThrow('stop the run');
            expect(await everything()).toEqual(seeded);
          });

          it('with null inside a run is not part of the run: it survives the run throwing', async () => {
            await c.seed();
            const seeded = await everything();
            await expect(
              run(async () => {
                await c.act(port, null);
                throw new Error('stop the run');
              }),
            ).rejects.toThrow('stop the run');
            expect(await everything()).not.toEqual(seeded);
          });
        },
      );

      it('newBrandId answers 24 lower-case hex characters, a different one each time', () => {
        const first = port.newBrandId();
        const second = port.newBrandId();
        expect(first).toMatch(/^[0-9a-f]{24}$/);
        expect(second).toMatch(/^[0-9a-f]{24}$/);
        expect(second).not.toBe(first);
      });

      describe('createBrand', () => {
        it('stores the brand with its name, slug, market, not global, no categories and no image', async () => {
          await port.createBrand(newBrand(), null);

          const rows = await harness.stored('brands');
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({
            _id: brandId(40),
            brand_name: 'Created Brand',
            brand_slug: 'created_brand',
            default_country: 'TH',
            is_global: false,
            description: '',
            categories: [],
            ...(harness.omitVersion ? {} : { __v: 0 }),
          });
          expect(Object.keys(rows[0])).not.toContain('logo');
          expect(Object.keys(rows[0])).not.toContain('banner');
        });

        // Each image takes its own record alone: the other one has none, so a
        // record written for the wrong image, or not written, shows.
        it.each([
          [
            'logo',
            {
              logo: { url: `${MEDIA}/logo.png`, asset: asset('logo.png') },
              banner: { url: `${MEDIA}/banner.png` },
            },
            {
              logo: `${MEDIA}/logo.png`,
              logo_asset: asset('logo.png'),
              banner: `${MEDIA}/banner.png`,
            },
            'banner_asset',
          ],
          [
            'banner',
            {
              logo: { url: `${MEDIA}/logo.png` },
              banner: {
                url: `${MEDIA}/banner.png`,
                asset: asset('banner.png'),
              },
            },
            {
              logo: `${MEDIA}/logo.png`,
              banner: `${MEDIA}/banner.png`,
              banner_asset: asset('banner.png'),
            },
            'logo_asset',
          ],
        ])(
          'stores the images it takes, each with its record when it has one (the %s alone has a record)',
          async (_which, images, stored, absent) => {
            await port.createBrand(newBrand(images), null);
            const [row] = await harness.stored('brands');
            expect(row).toMatchObject(stored);
            expect(Object.keys(row)).not.toContain(absent);
          },
        );

        it('rejects with DuplicateKeyError for a slug a brand holds, storing nothing, outside a run', async () => {
          await harness.store(
            'brands',
            brand(1, { brand_slug: 'created_brand' }),
          );
          const before = await everything();

          await expect(
            settle(() => port.createBrand(newBrand(), null)),
          ).rejects.toBeInstanceOf(DuplicateKeyError);
          expect(await everything()).toEqual(before);
        });

        it('rejects a duplicate slug in a run with DuplicateKeyError after one attempt, committing nothing of it', async () => {
          await harness.store('offers', offer(1));
          await harness.store(
            'brands',
            brand(1, { brand_slug: 'created_brand' }),
          );
          const before = await everything();
          let attempts = 0;

          await expect(
            run(async (tx) => {
              attempts += 1;
              await port.moveLink(offerId(1), null, brandId(1), tx);
              await port.createBrand(newBrand(), tx);
            }),
          ).rejects.toBeInstanceOf(DuplicateKeyError);

          expect(attempts).toBe(1);
          expect(await everything()).toEqual(before);
        });

        it('a run that swallows the duplicate still rejects with it, and the token is dead for later calls', async () => {
          await harness.store(
            'brands',
            brand(1, { brand_slug: 'created_brand' }),
          );
          let later: unknown;

          await expect(
            run(async (tx) => {
              try {
                await port.createBrand(newBrand(), tx);
              } catch {
                // swallowed on purpose
              }
              later = await Promise.allSettled([
                port.touchLiveBrand(brandId(1), tx),
              ]);
            }),
          ).rejects.toBeInstanceOf(DuplicateKeyError);
          expect((later as PromiseSettledResult<unknown>[])[0].status).toBe(
            'rejected',
          );
        });
      });

      describe('createGrouping', () => {
        it('stores the record and answers its id', async () => {
          await harness.store('groupings', grouping(1));
          const [created, window] = await timed(() =>
            port.createGrouping(newGrouping(), null),
          );

          expect(created).toMatch(/^[0-9a-f]{24}$/);
          const row = await rowOf('groupings', created);
          expect(row).toMatchObject({
            request_id: 'req-created',
            payload_hash: 'hash-created',
            country: 'TH',
            brand_id: brandId(40),
            brand_created: true,
            links: [
              { offer_id: offerId(1), before_brand_id: null },
              { offer_id: offerId(2), before_brand_id: brandId(3) },
            ],
            brand_before: null,
            status: 'applied',
            applied_by: { id: 'admin-1', label: 'ops@example.invalid' },
            ...(harness.omitNullUndoneFields
              ? {}
              : { undone_by: null, undo_result: null }),
            ...(harness.omitVersion ? {} : { __v: 0 }),
          });
          expect((row!.applied_at as Date).getTime()).toBe(at(20).getTime());
          withinWindow(row!.createdAt, window);
          expect((await harness.stored('groupings')).map((r) => r._id)).toEqual(
            [groupingId(1), created],
          );
        });

        it('rejects with DuplicateKeyError for a request id a record holds, storing nothing, outside a run', async () => {
          await harness.store(
            'groupings',
            grouping(1, { request_id: 'req-created' }),
          );
          const before = await everything();

          await expect(
            settle(() => port.createGrouping(newGrouping(), null)),
          ).rejects.toBeInstanceOf(DuplicateKeyError);
          expect(await everything()).toEqual(before);
        });

        it('rejects a duplicate request id in a run with DuplicateKeyError after one attempt', async () => {
          await harness.store(
            'groupings',
            grouping(1, { request_id: 'req-created' }),
          );
          const before = await everything();
          let attempts = 0;

          await expect(
            run(async (tx) => {
              attempts += 1;
              await port.createGrouping(newGrouping(), tx);
            }),
          ).rejects.toBeInstanceOf(DuplicateKeyError);
          expect(attempts).toBe(1);
          expect(await everything()).toEqual(before);
        });
      });

      describe('setBrandMedia', () => {
        const stateOf = (row: Row | undefined) => ({
          logo: row?.logo,
          logo_asset: row?.logo_asset,
          banner: row?.banner,
          banner_asset: row?.banner_asset,
        });

        it('[_id] sets the media of that brand only, each field and its record, stamping updatedAt', async () => {
          await mediaSeed();
          const twin = await rowOf('brands', brandId(21));
          const [matched, window] = await timed(() =>
            port.setBrandMedia(
              brandId(22),
              ['logo', 'banner'],
              FROM_MEDIA,
              TO_MEDIA,
              null,
            ),
          );

          expect(matched).toBe(true);
          const written = await rowOf('brands', brandId(22));
          expect(stateOf(written)).toEqual({
            logo: TO_MEDIA.logo,
            logo_asset: asText(TO_MEDIA.logo_asset),
            banner: TO_MEDIA.banner,
            ...(harness.supportsExplicitNullAssets === false
              ? {}
              : { banner_asset: null }),
          });
          withinWindow(written!.updatedAt, window);
          expect(await rowOf('brands', brandId(21))).toEqual(twin);
        });

        it('[logo] answers false and writes nothing when the logo is no longer the one it read', async () => {
          await mediaSeed();
          await harness.store(
            'brands',
            brand(23, {
              logo: `${MEDIA}/other.png`,
              logo_asset: FROM_MEDIA.logo_asset,
              banner: FROM_MEDIA.banner,
              banner_asset: FROM_MEDIA.banner_asset,
            }),
          );
          const before = await everything();
          expect(
            await port.setBrandMedia(
              brandId(23),
              ['logo', 'banner'],
              FROM_MEDIA,
              TO_MEDIA,
              null,
            ),
          ).toBe(false);
          expect(await everything()).toEqual(before);
        });

        it('[banner] answers false and writes nothing when the banner is no longer the one it read', async () => {
          await harness.store(
            'brands',
            brand(23, {
              logo: FROM_MEDIA.logo,
              logo_asset: FROM_MEDIA.logo_asset,
              banner: `${MEDIA}/other.png`,
              banner_asset: FROM_MEDIA.banner_asset,
            }),
          );
          const before = await everything();
          expect(
            await port.setBrandMedia(
              brandId(23),
              ['logo', 'banner'],
              FROM_MEDIA,
              TO_MEDIA,
              null,
            ),
          ).toBe(false);
          expect(await everything()).toEqual(before);
        });

        it('writes and checks only the fields it is given', async () => {
          await harness.store(
            'brands',
            brand(23, {
              logo: FROM_MEDIA.logo,
              logo_asset: FROM_MEDIA.logo_asset,
              banner: `${MEDIA}/other.png`,
              banner_asset: FROM_MEDIA.banner_asset,
            }),
          );
          expect(
            await port.setBrandMedia(
              brandId(23),
              ['logo'],
              FROM_MEDIA,
              TO_MEDIA,
              null,
            ),
          ).toBe(true);
          const row = await rowOf('brands', brandId(23));
          expect(row).toMatchObject({
            logo: TO_MEDIA.logo,
            banner: `${MEDIA}/other.png`,
          });
          expect(row!.banner_asset).toEqual(asText(FROM_MEDIA.banner_asset));
        });

        it('a missing value matches a null one, and an unknown brand matches nothing', async () => {
          await harness.store('brands', brand(23), brand(24, { logo: null }));
          const from = snapshotOf('x');
          const to = snapshotOf('x', {
            logo: `${MEDIA}/new.png`,
            logo_asset: asset('new.png'),
          });
          expect(
            await port.setBrandMedia(brandId(23), ['logo'], from, to, null),
          ).toBe(true);
          expect(
            await port.setBrandMedia(brandId(24), ['logo'], from, to, null),
          ).toBe(true);
          expect(
            await port.setBrandMedia(brandId(30), ['logo'], from, to, null),
          ).toBe(false);
          expect(await rowOf('brands', brandId(23))).toMatchObject({
            logo: `${MEDIA}/new.png`,
          });
          expect(await rowOf('brands', brandId(24))).toMatchObject({
            logo: `${MEDIA}/new.png`,
          });
        });
      });

      describe('moveLink', () => {
        it('[_id AND brand_id] moves that link only, and only while it is in the brand it was read in', async () => {
          await harness.store(
            'offers',
            offer(2, { brand_id: oid(brandId(5)) }),
            offer(3, { brand_id: oid(brandId(5)) }),
            offer(4, { brand_id: oid(brandId(6)) }),
          );
          const before = await everything();
          const [moved, window] = await timed(() =>
            port.moveLink(offerId(3), brandId(5), brandId(9), null),
          );

          expect(moved).toBe(true);
          const rows = await harness.stored('offers');
          expect(rows.find((r) => r._id === offerId(3))).toMatchObject({
            brand_id: brandId(9),
          });
          withinWindow(
            rows.find((r) => r._id === offerId(3))!.updatedAt,
            window,
          );
          expect(rows.filter((r) => r._id !== offerId(3))).toEqual(
            before.offers.filter((r) => r._id !== offerId(3)),
          );
          // The link is no longer in brand 5: another brand's guess matches nothing.
          expect(
            await port.moveLink(offerId(4), brandId(5), brandId(9), null),
          ).toBe(false);
          expect((await rowOf('offers', offerId(4)))!.brand_id).toBe(
            brandId(6),
          );
        });

        it('a link with no brand moves from null: no field, a null field, and not a link with a brand', async () => {
          const bare = offer(3);
          delete bare.brand_id;
          await harness.store(
            'offers',
            offer(2, { brand_id: oid(brandId(5)) }),
            bare,
            offer(4, { brand_id: null }),
            offer(5, { brand_id: oid(brandId(6)) }),
          );
          expect(await port.moveLink(offerId(2), null, brandId(9), null)).toBe(
            false,
          );
          expect(await port.moveLink(offerId(3), null, brandId(9), null)).toBe(
            true,
          );
          expect(await port.moveLink(offerId(4), null, brandId(9), null)).toBe(
            true,
          );
          expect(await port.moveLink(offerId(5), null, brandId(9), null)).toBe(
            false,
          );
          expect(await port.moveLink(offerId(30), null, brandId(9), null)).toBe(
            false,
          );
          const rows = await harness.stored('offers');
          expect(rows.map((r) => r.brand_id)).toEqual([
            brandId(5),
            brandId(9),
            brandId(9),
            brandId(6),
          ]);
        });
      });

      describe('holdDuplicates', () => {
        const seed = () =>
          harness.store(
            'offers',
            offer(32, { source: 'involve', offer_id: CAMPAIGN }),
            { ...offer(33, { offer_id: CAMPAIGN }), source: undefined },
            offer(34, {
              source: 'involve',
              offer_id: CAMPAIGN + 1,
              brand_id: oid(brandId(7)),
            }),
            offer(35, {
              source: 'accesstrade',
              offer_id: CAMPAIGN,
              brand_id: oid(brandId(7)),
            }),
            offer(36, { source: 'involve', offer_id: CAMPAIGN + 2 }),
            {
              ...offer(37, {
                offer_id: CAMPAIGN + 2,
                brand_id: oid(brandId(2)),
              }),
              source: undefined,
            },
          );
        const rowsFor = (
          n: number,
          campaign: number,
          source: string | null | undefined,
        ) => involveRow({ ...offer(n, { offer_id: campaign }), source });

        it('holds a duplicate in no brand, touching its updatedAt only, and no other row', async () => {
          await seed();
          const before = await harness.stored('offers');
          const [held, window] = await timed(() =>
            port.holdDuplicates(
              [rowsFor(32, CAMPAIGN, 'involve')],
              brandId(2),
              null,
            ),
          );

          expect(held).toBe(true);
          const rows = await harness.stored('offers');
          withinWindow(
            rows.find((r) => r._id === offerId(33))!.updatedAt,
            window,
          );
          expect({
            ...rows.find((r) => r._id === offerId(33)),
            updatedAt: 0,
          }).toEqual({
            ...before.find((r) => r._id === offerId(33)),
            updatedAt: 0,
          });
          // The decoys (another partner's row, another campaign) are not touched.
          for (const n of [32, 34, 35, 36, 37]) {
            expect(rows.find((r) => r._id === offerId(n))).toEqual(
              before.find((r) => r._id === offerId(n)),
            );
          }
        });

        it('holds a duplicate already in the same brand', async () => {
          await seed();
          expect(
            await port.holdDuplicates(
              [rowsFor(36, CAMPAIGN + 2, 'involve')],
              brandId(2),
              null,
            ),
          ).toBe(true);
        });

        it('holds every duplicate of every listed row, touching nothing else', async () => {
          // Campaign 8001's duplicate is in no brand; campaign +2's is in
          // brand 2 already. Both are held for brand 2.
          await seed();
          const before = await harness.stored('offers');
          const [held, window] = await timed(() =>
            port.holdDuplicates(
              [
                rowsFor(32, CAMPAIGN, 'involve'),
                rowsFor(36, CAMPAIGN + 2, 'involve'),
              ],
              brandId(2),
              null,
            ),
          );

          expect(held).toBe(true);
          const rows = await harness.stored('offers');
          for (const n of [33, 37]) {
            withinWindow(
              rows.find((r) => r._id === offerId(n))!.updatedAt,
              window,
            );
          }
          for (const n of [32, 34, 35, 36]) {
            expect(rows.find((r) => r._id === offerId(n))).toEqual(
              before.find((r) => r._id === offerId(n)),
            );
          }
        });

        it('answers false, writing nothing to it, for a duplicate in another brand', async () => {
          await seed();
          const before = await harness.stored('offers');
          expect(
            await port.holdDuplicates(
              [rowsFor(36, CAMPAIGN + 2, 'involve')],
              brandId(5),
              null,
            ),
          ).toBe(false);
          expect(await harness.stored('offers')).toEqual(before);
        });

        it('[source $in] holds the duplicate of a row stored with a null source, and refuses one held by another brand', async () => {
          // Campaign +5: the synced row is in no brand. Campaign +6: the
          // synced row is in brand 5.
          await harness.store(
            'offers',
            offer(50, { source: 'involve', offer_id: CAMPAIGN + 5 }),
            offer(51, { source: null, offer_id: CAMPAIGN + 5 }),
            offer(52, {
              source: 'involve',
              offer_id: CAMPAIGN + 6,
              brand_id: oid(brandId(5)),
            }),
            offer(53, { source: null, offer_id: CAMPAIGN + 6 }),
          );
          const before = await harness.stored('offers');

          const [held, window] = await timed(() =>
            port.holdDuplicates(
              [rowsFor(51, CAMPAIGN + 5, null)],
              brandId(2),
              null,
            ),
          );
          expect(held).toBe(true);
          const rows = await harness.stored('offers');
          withinWindow(
            rows.find((r) => r._id === offerId(50))!.updatedAt,
            window,
          );
          for (const n of [51, 52, 53]) {
            expect(rows.find((r) => r._id === offerId(n))).toEqual(
              before.find((r) => r._id === offerId(n)),
            );
          }

          expect(
            await port.holdDuplicates(
              [rowsFor(53, CAMPAIGN + 6, null)],
              brandId(2),
              null,
            ),
          ).toBe(false);
          expect(
            (await harness.stored('offers')).find((r) => r._id === offerId(52)),
          ).toEqual(before.find((r) => r._id === offerId(52)));
        });

        it('holds a duplicate stored with a null brand, touching its updatedAt only', async () => {
          await harness.store(
            'offers',
            offer(54, { source: 'involve', offer_id: CAMPAIGN + 7 }),
            {
              ...offer(55, { offer_id: CAMPAIGN + 7, brand_id: null }),
              source: undefined,
            },
          );
          const before = await harness.stored('offers');
          const [held, window] = await timed(() =>
            port.holdDuplicates(
              [rowsFor(54, CAMPAIGN + 7, 'involve')],
              brandId(2),
              null,
            ),
          );

          expect(held).toBe(true);
          const rows = await harness.stored('offers');
          const touched = rows.find((r) => r._id === offerId(55))!;
          withinWindow(touched.updatedAt, window);
          expect({ ...touched, updatedAt: 0 }).toEqual({
            ...before.find((r) => r._id === offerId(55)),
            updatedAt: 0,
          });
          expect(rows.find((r) => r._id === offerId(54))).toEqual(
            before.find((r) => r._id === offerId(54)),
          );
        });

        it('answers false at a refused duplicate and writes to no duplicate after it, in a run or not', async () => {
          // Campaign +10's duplicate is in brand 3 and is stored, and found,
          // first: it refuses the hold for brand 5. Campaign +11's duplicate
          // is in no brand and is eligible: it is not written to.
          await harness.store(
            'offers',
            offer(61, { source: 'involve', offer_id: CAMPAIGN + 10 }),
            {
              ...offer(62, {
                offer_id: CAMPAIGN + 10,
                brand_id: oid(brandId(3)),
              }),
              source: undefined,
            },
            offer(63, { source: 'involve', offer_id: CAMPAIGN + 11 }),
            { ...offer(64, { offer_id: CAMPAIGN + 11 }), source: undefined },
          );
          const before = await harness.stored('offers');
          const rows = [
            rowsFor(61, CAMPAIGN + 10, 'involve'),
            rowsFor(63, CAMPAIGN + 11, 'involve'),
          ];

          expect(await port.holdDuplicates(rows, brandId(5), null)).toBe(false);
          expect(await harness.stored('offers')).toEqual(before);

          await run(async (tx) => {
            expect(await port.holdDuplicates(rows, brandId(5), tx)).toBe(false);
          });
          expect(await harness.stored('offers')).toEqual(before);
        });

        it('rejects with the store error, never answering false, when the write fails after the lookup succeeded', async () => {
          await seed();
          const before = await harness.stored('offers');
          const refusing = harness.portRefusingOfferWrites();

          await expect(
            settle(() =>
              refusing.holdDuplicates(
                [rowsFor(32, CAMPAIGN, 'involve')],
                brandId(2),
                null,
              ),
            ),
          ).rejects.toThrow();
          expect(await harness.stored('offers')).toEqual(before);
        });

        it('rejects the run when the write fails after an earlier write of the run, which is then gone', async () => {
          await seed();
          await harness.store('offers', offer(60));
          const before = await harness.stored('offers');
          const refusing = harness.portRefusingOfferWrites();

          await expect(
            run(async (tx) => {
              await port.moveLink(offerId(60), null, brandId(2), tx);
              await refusing.holdDuplicates(
                [rowsFor(32, CAMPAIGN, 'involve')],
                brandId(2),
                tx,
              );
            }),
          ).rejects.toThrow();
          expect(await harness.stored('offers')).toEqual(before);
        });

        it('answers true for rows with no duplicate, and for rows with no Involve campaign', async () => {
          await seed();
          const before = await harness.stored('offers');
          expect(
            await port.holdDuplicates(
              [rowsFor(34, CAMPAIGN + 1, 'involve')],
              brandId(2),
              null,
            ),
          ).toBe(true);
          expect(
            await port.holdDuplicates(
              [rowsFor(35, CAMPAIGN, 'accesstrade')],
              brandId(2),
              null,
            ),
          ).toBe(true);
          expect(await port.holdDuplicates([], brandId(2), null)).toBe(true);
          expect(await harness.stored('offers')).toEqual(before);
        });

        it('[source $in] holds the synced Involve row of a legacy row with no source, found through the involve value alone', async () => {
          // Campaign +3: the synced row and the legacy row, both in no brand.
          // Campaign +4: the synced row is in brand 5. Decoy: another partner's
          // row of campaign +3, in brand 7 (it holds nothing back).
          await harness.store(
            'offers',
            offer(38, { source: 'involve', offer_id: CAMPAIGN + 3 }),
            { ...offer(39, { offer_id: CAMPAIGN + 3 }), source: undefined },
            offer(40, {
              source: 'accesstrade',
              offer_id: CAMPAIGN + 3,
              brand_id: oid(brandId(7)),
            }),
            offer(41, {
              source: 'involve',
              offer_id: CAMPAIGN + 4,
              brand_id: oid(brandId(5)),
            }),
            { ...offer(42, { offer_id: CAMPAIGN + 4 }), source: undefined },
          );
          const before = await harness.stored('offers');

          const [held, window] = await timed(() =>
            port.holdDuplicates(
              [rowsFor(39, CAMPAIGN + 3, undefined)],
              brandId(2),
              null,
            ),
          );
          expect(held).toBe(true);
          const rows = await harness.stored('offers');
          withinWindow(
            rows.find((r) => r._id === offerId(38))!.updatedAt,
            window,
          );
          for (const n of [39, 40, 41, 42]) {
            expect(rows.find((r) => r._id === offerId(n))).toEqual(
              before.find((r) => r._id === offerId(n)),
            );
          }

          // The synced row of campaign +4 is in another brand: refused, untouched.
          expect(
            await port.holdDuplicates(
              [rowsFor(42, CAMPAIGN + 4, undefined)],
              brandId(2),
              null,
            ),
          ).toBe(false);
          expect(
            (await harness.stored('offers')).find((r) => r._id === offerId(41)),
          ).toEqual(before.find((r) => r._id === offerId(41)));
        });
      });

      describe('touchLiveBrand', () => {
        it('[_id AND disabled] touches that brand only while it is not switched off', async () => {
          const bare = brand(5);
          delete bare.disabled;
          await harness.store(
            'brands',
            brand(2),
            brand(3, { disabled: true }),
            brand(4, { disabled: false }),
            bare,
          );
          const before = await harness.stored('brands');
          const [touched, window] = await timed(() =>
            port.touchLiveBrand(brandId(4), null),
          );

          expect(touched).toBe(true);
          const rows = await harness.stored('brands');
          withinWindow(
            rows.find((r) => r._id === brandId(4))!.updatedAt,
            window,
          );
          expect({
            ...rows.find((r) => r._id === brandId(4)),
            updatedAt: 0,
          }).toEqual({
            ...before.find((r) => r._id === brandId(4)),
            updatedAt: 0,
          });
          for (const n of [2, 3, 5]) {
            expect(rows.find((r) => r._id === brandId(n))).toEqual(
              before.find((r) => r._id === brandId(n)),
            );
          }
          // A switched-off brand matches nothing; a brand with no flag matches.
          expect(await port.touchLiveBrand(brandId(3), null)).toBe(false);
          expect(await port.touchLiveBrand(brandId(5), null)).toBe(true);
          expect(await port.touchLiveBrand(brandId(30), null)).toBe(false);
          expect((await rowOf('brands', brandId(3)))!.updatedAt).toEqual(
            SEEDED,
          );
        });
      });

      describe('revertLink', () => {
        it('[_id AND brand_id] puts that link back only while it is still in the grouped brand', async () => {
          await harness.store(
            'offers',
            offer(2, { brand_id: oid(brandId(5)) }),
            offer(3, { brand_id: oid(brandId(5)) }),
            offer(4, { brand_id: oid(brandId(6)) }),
          );
          expect(
            await port.revertLink(offerId(3), brandId(5), brandId(8), null),
          ).toBe(true);
          expect(
            await port.revertLink(offerId(4), brandId(5), brandId(8), null),
          ).toBe(false);
          expect(
            await port.revertLink(offerId(30), brandId(5), brandId(8), null),
          ).toBe(false);
          const rows = await harness.stored('offers');
          expect(rows.map((r) => r.brand_id)).toEqual([
            brandId(5),
            brandId(8),
            brandId(6),
          ]);
        });

        it('with no brand to go back to, removes the field', async () => {
          await harness.store(
            'offers',
            offer(2, { brand_id: oid(brandId(5)) }),
            offer(3, { brand_id: oid(brandId(5)) }),
          );
          expect(
            await port.revertLink(offerId(3), brandId(5), null, null),
          ).toBe(true);
          const rows = await harness.stored('offers');
          expect(Object.keys(rows[1])).not.toContain('brand_id');
          expect(rows[0].brand_id).toBe(brandId(5));
        });
      });

      describe('deleteBrand', () => {
        it('[_id] deletes the brand of that id only, and nothing for an unknown id', async () => {
          await harness.store('brands', brand(1), brand(2), brand(3));
          await port.deleteBrand(brandId(2), null);
          expect((await harness.stored('brands')).map((r) => r._id)).toEqual([
            brandId(1),
            brandId(3),
          ]);
          await port.deleteBrand(brandId(30), null);
          expect(await harness.stored('brands')).toHaveLength(2);
        });
      });

      describe('a brand held whole', () => {
        it('is put back exactly as it was, every field, one the schema does not name included', async () => {
          const original = brand(2, {
            legacy_flag: 'kept',
            legacy_nested: { list: [1, 2, { deep: true }], at: SEEDED },
            former_slugs: ['old_one'],
            main_links: [{ country: 'TH', offer_id: oid(offerId(3)) }],
          });
          await harness.store('brands', brand(1), original, brand(3));
          const copy = await port.copyBrand(brandId(2), null);

          await port.deleteBrand(brandId(2), null);
          expect(await rowOf('brands', brandId(2))).toBeUndefined();
          await port.reinsertBrand(copy!, null);

          expect(await rowOf('brands', brandId(2))).toEqual(normRow(original));
          expect(
            (await harness.stored('brands')).map((r) => r._id).sort(),
          ).toEqual([brandId(1), brandId(2), brandId(3)]);
        });

        it('is put back by the put-back after a legacy failure, exactly as it was', async () => {
          const original = brand(2, {
            legacy_flag: 'kept',
            legacy_nested: { at: SEEDED },
          });
          await harness.store('brands', original);
          const copy = await port.copyBrand(brandId(2), null);
          await port.deleteBrand(brandId(2), null);
          await port.putBrandBack(copy!);
          expect(await rowOf('brands', brandId(2))).toEqual(normRow(original));
        });

        it('is not put back over a brand that is there: the store refuses it', async () => {
          await harness.store('brands', brand(2));
          const copy = await port.copyBrand(brandId(2), null);
          await expect(
            settle(() => port.reinsertBrand(copy!, null)),
          ).rejects.toBeDefined();
          await expect(
            settle(() => port.putBrandBack(copy!)),
          ).rejects.toBeDefined();
          expect(await harness.stored('brands')).toHaveLength(1);
        });
      });

      describe('restoreBrandMedia', () => {
        it('[_id] restores the media of that brand only, removing a field the snapshot lacks, stamping updatedAt', async () => {
          await harness.store(
            'brands',
            brand(21, {
              logo: TO_MEDIA.logo,
              logo_asset: TO_MEDIA.logo_asset,
              banner: TO_MEDIA.banner,
            }),
            brand(22, {
              logo: TO_MEDIA.logo,
              logo_asset: TO_MEDIA.logo_asset,
              banner: TO_MEDIA.banner,
            }),
          );
          const twin = await rowOf('brands', brandId(21));
          const restore = snapshotOf('x', {
            logo: `${MEDIA}/back.png`,
            logo_asset: asset('back.png'),
          });
          // `banner` and `banner_asset` are null in the snapshot: both are removed.
          const [matched, window] = await timed(() =>
            port.restoreBrandMedia(
              brandId(22),
              ['logo', 'banner'],
              TO_MEDIA,
              restore,
              null,
            ),
          );

          expect(matched).toBe(true);
          const row = await rowOf('brands', brandId(22));
          expect(row).toMatchObject({
            logo: `${MEDIA}/back.png`,
            logo_asset: asset('back.png'),
          });
          expect(Object.keys(row!)).not.toContain('banner');
          expect(Object.keys(row!)).not.toContain('banner_asset');
          withinWindow(row!.updatedAt, window);
          expect(await rowOf('brands', brandId(21))).toEqual(twin);
        });

        it('[logo] answers false and writes nothing when the logo is no longer the grouped one', async () => {
          await harness.store(
            'brands',
            brand(22, { logo: `${MEDIA}/other.png`, banner: TO_MEDIA.banner }),
          );
          const before = await everything();
          expect(
            await port.restoreBrandMedia(
              brandId(22),
              ['logo', 'banner'],
              TO_MEDIA,
              FROM_MEDIA,
              null,
            ),
          ).toBe(false);
          expect(await everything()).toEqual(before);
        });

        it('a snapshot that lacks a field matches a brand that lacks it, as a null one does', async () => {
          await harness.store('brands', brand(23));
          const expected = { brand_name: 'x', brand_slug: 'x' };
          const restore = snapshotOf('x', {
            logo: `${MEDIA}/back.png`,
            logo_asset: asset('back.png'),
          });

          expect(
            await port.restoreBrandMedia(
              brandId(23),
              ['logo'],
              expected,
              restore,
              null,
            ),
          ).toBe(true);
          expect(await rowOf('brands', brandId(23))).toMatchObject({
            logo: `${MEDIA}/back.png`,
          });
        });

        it('[banner] answers false and writes nothing when the banner is no longer the grouped one', async () => {
          await harness.store(
            'brands',
            brand(22, { logo: TO_MEDIA.logo, banner: `${MEDIA}/other.png` }),
          );
          const before = await everything();
          expect(
            await port.restoreBrandMedia(
              brandId(22),
              ['logo', 'banner'],
              TO_MEDIA,
              FROM_MEDIA,
              null,
            ),
          ).toBe(false);
          expect(await everything()).toEqual(before);
        });
      });

      describe('markUndone', () => {
        const result = {
          reverted: [offerId(1)],
          skipped: [],
          source_deleted: [],
          brand_removed: false,
          media_restored: true,
          notes: ['kept'],
        };
        const by = { id: 'admin-2', label: 'two@example.invalid' };

        it('[_id AND status] marks that applied grouping undone and answers it as it is then', async () => {
          await harness.store(
            'groupings',
            grouping(1),
            grouping(2, { request_id: 'req-twin' }),
            grouping(3, { request_id: 'req-undone', status: 'undone' }),
          );
          const before = await harness.stored('groupings');
          const [done, window] = await timed(() =>
            port.markUndone(groupingId(2), by, at(21), result, null),
          );

          expect(done).toMatchObject({
            _id: groupingId(2),
            status: 'undone',
            undone_by: by,
            undone_at: at(21),
            undo_result: result,
          });
          expectExactPortRow(done, normDoneKeys(grouping(2)));
          const rows = await harness.stored('groupings');
          const stored = rows.find((r) => r._id === groupingId(2))!;
          expect(done).toEqual(stored);
          withinWindow(stored.updatedAt, window);
          for (const n of [1, 3]) {
            expect(rows.find((r) => r._id === groupingId(n))).toEqual(
              before.find((r) => r._id === groupingId(n)),
            );
          }
        });

        it('answers null, writing nothing, for a grouping that is already undone or not there', async () => {
          await harness.store(
            'groupings',
            grouping(1),
            grouping(2, { request_id: 'req-undone', status: 'undone' }),
          );
          const before = await everything();
          await expect(
            port.markUndone(groupingId(2), by, at(21), result, null),
          ).resolves.toBeNull();
          await expect(
            port.markUndone(groupingId(9), by, at(21), result, null),
          ).resolves.toBeNull();
          expect(await everything()).toEqual(before);
        });
      });
    });

    // -------------------------------------------------------------------
    describe('put-backs after a legacy failure', () => {
      it('discardBrand deletes the brand of that id only', async () => {
        await harness.store('brands', brand(1), brand(2), brand(3));
        await port.discardBrand(brandId(2));
        expect((await harness.stored('brands')).map((r) => r._id)).toEqual([
          brandId(1),
          brandId(3),
        ]);
        await port.discardBrand(brandId(30));
        expect(await harness.stored('brands')).toHaveLength(2);
      });

      it('discardGrouping deletes the grouping of that id only', async () => {
        await harness.store('groupings', grouping(1), grouping(2), grouping(3));
        await port.discardGrouping(groupingId(2));
        expect((await harness.stored('groupings')).map((r) => r._id)).toEqual([
          groupingId(1),
          groupingId(3),
        ]);
        await port.discardGrouping(groupingId(30));
        expect(await harness.stored('groupings')).toHaveLength(2);
      });

      it('putBrandMediaBack sets the snapshot on that brand only, whatever it holds, removing what the snapshot lacks', async () => {
        await harness.store(
          'brands',
          brand(21, { logo: `${MEDIA}/a.png`, banner: `${MEDIA}/b.png` }),
          brand(22, { logo: `${MEDIA}/x.png`, banner: `${MEDIA}/y.png` }),
        );
        const twin = await rowOf('brands', brandId(21));
        const snapshot = snapshotOf('x', {
          logo: `${MEDIA}/back.png`,
          logo_asset: asset('back.png'),
        });

        expect(
          await port.putBrandMediaBack(
            brandId(22),
            ['logo', 'banner'],
            snapshot,
          ),
        ).toBe(true);

        const row = await rowOf('brands', brandId(22));
        expect(row).toMatchObject({
          logo: `${MEDIA}/back.png`,
          logo_asset: asset('back.png'),
        });
        expect(Object.keys(row!)).not.toContain('banner');
        expect(await rowOf('brands', brandId(21))).toEqual(twin);
        expect(
          await port.putBrandMediaBack(brandId(30), ['logo'], snapshot),
        ).toBe(false);
      });

      it('putLinkBack moves a link out of the grouped brand only while it is there, and with no brand removes the field', async () => {
        await harness.store(
          'offers',
          offer(2, { brand_id: oid(brandId(5)) }),
          offer(3, { brand_id: oid(brandId(5)) }),
          offer(4, { brand_id: oid(brandId(6)) }),
          offer(5, { brand_id: oid(brandId(5)) }),
        );
        expect(await port.putLinkBack(offerId(3), brandId(5), brandId(8))).toBe(
          true,
        );
        expect(await port.putLinkBack(offerId(4), brandId(5), brandId(8))).toBe(
          false,
        );
        expect(await port.putLinkBack(offerId(5), brandId(5), null)).toBe(true);
        const rows = await harness.stored('offers');
        expect(rows.map((r) => r.brand_id)).toEqual([
          brandId(5),
          brandId(8),
          brandId(6),
          undefined,
        ]);
        expect(Object.keys(rows[3])).not.toContain('brand_id');
      });

      it('[_id AND brand_id] regroupLink moves that link only, into the grouped brand, and only while it is in the brand it went back to', async () => {
        const bare = (n: number) => {
          const row = offer(n);
          delete row.brand_id;
          return row;
        };
        await harness.store(
          'offers',
          // Twins of the two links below, stored before them: one in the brand
          // the link went back to, one with no brand at all.
          bare(7),
          offer(5, { brand_id: oid(brandId(6)) }),
          offer(2, { brand_id: oid(brandId(5)) }),
          offer(3, { brand_id: oid(brandId(6)) }),
          bare(4),
        );
        expect(await port.regroupLink(offerId(3), brandId(6), brandId(9))).toBe(
          true,
        );
        expect(await port.regroupLink(offerId(2), brandId(6), brandId(9))).toBe(
          false,
        );
        expect(await port.regroupLink(offerId(4), null, brandId(9))).toBe(true);
        expect(await port.regroupLink(offerId(30), null, brandId(9))).toBe(
          false,
        );
        const rows = await harness.stored('offers');
        expect(rows.map((r) => r._id)).toEqual([
          offerId(7),
          offerId(5),
          offerId(2),
          offerId(3),
          offerId(4),
        ]);
        expect(rows.map((r) => r.brand_id)).toEqual([
          undefined,
          brandId(6),
          brandId(5),
          brandId(9),
          brandId(9),
        ]);
      });

      it('reopenGrouping marks that grouping applied again and removes who undid it, when and the result', async () => {
        await harness.store(
          'groupings',
          grouping(1, { request_id: 'req-twin' }),
          grouping(2, {
            status: 'undone',
            undone_by: { id: 'admin-2', label: 'two@example.invalid' },
            undone_at: at(21),
            undo_result: {
              reverted: [],
              skipped: [],
              brand_removed: false,
              media_restored: false,
              notes: [],
            },
          }),
        );
        const twin = await rowOf('groupings', groupingId(1));
        const [matched, window] = await timed(() =>
          port.reopenGrouping(groupingId(2)),
        );

        expect(matched).toBe(true);
        const row = await rowOf('groupings', groupingId(2));
        expect(row).toMatchObject({ status: 'applied' });
        for (const key of ['undone_by', 'undone_at', 'undo_result']) {
          expect(Object.keys(row!)).not.toContain(key);
        }
        withinWindow(row!.updatedAt, window);
        expect(await rowOf('groupings', groupingId(1))).toEqual(twin);
        expect(await port.reopenGrouping(groupingId(30))).toBe(false);
      });
    });

    // -------------------------------------------------------------------
    describe('a store that is down', () => {
      it('every method rejects, and none throws at once', async () => {
        await harness.store('brands', brand(2));
        await harness.store('offers', offer(1));
        const copy = await port.copyBrand(brandId(2), null);
        const broken = harness.brokenPort();
        const BROKEN_CALLS: Array<[string, () => Promise<unknown>]> = [
          [
            'findGroupingByRequest',
            () => broken.findGroupingByRequest('req-1'),
          ],
          ['findGrouping', () => broken.findGrouping(groupingId(1))],
          [
            'listGroupings',
            () => broken.listGroupings({ by: 'every-market' }, 5),
          ],
          ['offersByIds', () => broken.offersByIds([offerId(1)], 'planner')],
          ['offersOfBrand', () => broken.offersOfBrand(brandId(2), 'markets')],
          ['offersOfBrands', () => broken.offersOfBrands([brandId(2)])],
          ['brandById', () => broken.brandById(brandId(2))],
          ['brandsByIds', () => broken.brandsByIds([brandId(2)])],
          ['brandBySlug', () => broken.brandBySlug('synthetic_brand_2')],
          [
            'routesBetween',
            () => broken.routesBetween([brandId(2)], [offerId(1)]),
          ],
          [
            'offersSplitFromDuplicate',
            () =>
              broken.offersSplitFromDuplicate(
                [involveRow(offer(1, { source: 'involve' }))],
                null,
              ),
          ],
          [
            'countRoutesToLink',
            () => broken.countRoutesToLink(brandId(2), offerId(1), null),
          ],
          ['countRoutes', () => broken.countRoutes(brandId(2), null)],
          ['countLinks', () => broken.countLinks(brandId(2), null)],
          [
            'countGroupingsMovingOut',
            () => broken.countGroupingsMovingOut(brandId(2), null),
          ],
          ['involveFieldsOf', () => broken.involveFieldsOf([offerId(1)], null)],
          ['copyBrand', () => broken.copyBrand(brandId(2), null)],
          [
            'duplicateHeldElsewhere',
            () =>
              broken.duplicateHeldElsewhere(
                [involveRow(offer(1, { source: 'involve' }))],
                brandId(2),
                null,
              ),
          ],
          ['createBrand', () => broken.createBrand(newBrandOf(), null)],
          [
            'setBrandMedia',
            () =>
              broken.setBrandMedia(
                brandId(2),
                ['logo'],
                FROM_MEDIA,
                TO_MEDIA,
                null,
              ),
          ],
          [
            'moveLink',
            () => broken.moveLink(offerId(1), null, brandId(2), null),
          ],
          [
            'holdDuplicates',
            () =>
              broken.holdDuplicates(
                [involveRow(offer(1, { source: 'involve' }))],
                brandId(2),
                null,
              ),
          ],
          ['touchLiveBrand', () => broken.touchLiveBrand(brandId(2), null)],
          ['createGrouping', () => broken.createGrouping(groupingOf(), null)],
          [
            'revertLink',
            () => broken.revertLink(offerId(1), brandId(2), null, null),
          ],
          ['deleteBrand', () => broken.deleteBrand(brandId(2), null)],
          ['reinsertBrand', () => broken.reinsertBrand(copy!, null)],
          [
            'restoreBrandMedia',
            () =>
              broken.restoreBrandMedia(
                brandId(2),
                ['logo'],
                TO_MEDIA,
                FROM_MEDIA,
                null,
              ),
          ],
          [
            'markUndone',
            () =>
              broken.markUndone(
                groupingId(1),
                { id: 'a', label: 'b' },
                at(21),
                {
                  reverted: [],
                  skipped: [],
                  brand_removed: false,
                  media_restored: false,
                  notes: [],
                },
                null,
              ),
          ],
          ['discardBrand', () => broken.discardBrand(brandId(2))],
          [
            'putBrandMediaBack',
            () => broken.putBrandMediaBack(brandId(2), ['logo'], FROM_MEDIA),
          ],
          [
            'putLinkBack',
            () => broken.putLinkBack(offerId(1), brandId(2), null),
          ],
          ['discardGrouping', () => broken.discardGrouping(groupingId(1))],
          [
            'regroupLink',
            () => broken.regroupLink(offerId(1), null, brandId(2)),
          ],
          ['putBrandBack', () => broken.putBrandBack(copy!)],
          ['reopenGrouping', () => broken.reopenGrouping(groupingId(1))],
        ];

        const outcomes = await Promise.allSettled(
          BROKEN_CALLS.map(([, call]) => settle(call)),
        );

        expect(
          outcomes.map((outcome, i) => [BROKEN_CALLS[i][0], outcome.status]),
        ).toEqual(BROKEN_CALLS.map(([callName]) => [callName, 'rejected']));
      });
    });
  });
}

/** A brand and a record for the broken-port calls: the values do not matter, the store is down. */
function newBrandOf() {
  return {
    _id: brandId(40),
    brand_name: 'Created Brand',
    brand_slug: 'created_brand',
    default_country: 'TH',
  };
}
function groupingOf() {
  return {
    request_id: 'req-created',
    payload_hash: 'hash-created',
    country: 'TH',
    brand_id: brandId(40),
    brand_created: true,
    links: [{ offer_id: offerId(1), before_brand_id: null }],
    brand_before: null,
    brand_after: snapshotOf('Created Brand'),
    status: 'applied' as const,
    applied_by: { id: 'admin-1', label: 'ops@example.invalid' },
    applied_at: at(20),
  };
}

/** An image record as a read answers it: the dates are dates, nothing else changes. */
function asText(value: unknown): unknown {
  return value === null || value === undefined ? value : textIds(value as Row);
}
