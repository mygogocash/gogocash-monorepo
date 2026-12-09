import { Types } from 'mongoose';

import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type {
  AdminTopBrandsPort,
  TopBrandConfigRow,
  TopBrandListEntry,
  TopBrandScope,
} from './admin-top-brands.port';

/**
 * The contract every `AdminTopBrandsPort` adapter keeps (#6402 Part 27c). In
 * CI the real MongoDB adapter runs it over in-memory models
 * (`admin-top-brands.port.contract.fake.spec.ts`); a real replica set runs it
 * with `npm run test:mongo` (`admin-top-brands.port.contract.mongo.spec.ts`),
 * which also pins the three collection names. Data is synthetic.
 *
 * - Every clause of every read and write has a decoy: a row that differs from
 *   the wanted row in that clause alone, stored BEFORE it. A market's decoys
 *   sort below and above it, and include a lower-case twin, a config with no
 *   market and one with a null market.
 * - Each scope is also read and written where no config matches it, with
 *   configs stored on both sides of it, so a clause widened upward or downward
 *   (`$gte`, `$lte`), or dropped, reaches a stored row.
 * - The any-market scope takes the first config STORED, not the lowest id and
 *   not the first market: its tests store the configs in an order that
 *   disagrees with both.
 * - Each value of an id list keeps a row through that value alone, so a list
 *   that loses its first or its last value loses a row. An id no row has sorts
 *   between stored ids, so a list widened either way reaches a row; an id's
 *   twin sorts next to it and is stored before it.
 * - Each read of one collection stores rows in the others that would match
 *   it, so an adapter that reads the wrong collection fails.
 * - Every read answers its rows as stored (lean: no default, no cast, no
 *   hydration) and only the fields its list names, each pinned through its own
 *   name, `brand_name` included.
 * - Every method rejects on a store that is down, and none throws at once.
 */
export interface AdminTopBrandsContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminTopBrandsPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: TopBrandStore, ...rows: Row[]): Promise<void>;
  /** Every row of a store as stored, read outside the port in the order stored, its ids as text at any depth. */
  stored(kind: TopBrandStore): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminTopBrandsPort;
}

export type TopBrandStore = 'configs' | 'offers' | 'brands';

type Row = Record<string, unknown>;
type Window = { from: number; to: number };

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A config's `_id`. */
const configKey = (n: number) => hexOf('6427e1', n);
/** An offer's id, as the port takes and answers it. */
const offerId = (n: number) => hexOf('6427e2', n);
/** A brand's id, as the port takes and answers it. */
const brandId = (n: number) => hexOf('6427e3', n);

const at = (iso: string) => new Date(`2026-11-${iso}Z`);
const SEEDED = at('01T05:00:00.000');
const CDN = 'https://media.example.invalid';

/** A list entry as a save stores it: an offer id and an empty cashback label (a stored label is `'9%'` in the seeds). */
const entry = (n: number, cashback = ''): TopBrandListEntry => ({
  offerId: offerId(n),
  cashback,
});
/** An entry that also names the offer's canonical brand. */
const linked = (n: number, b: number): TopBrandListEntry => ({
  offerId: offerId(n),
  brandId: brandId(b),
  cashback: '',
});

/**
 * A stored config with every field a save writes, and the stamps. It has no
 * market unless the test gives one: an untagged (pre-market) config.
 */
function config(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(configKey(n)),
    brands: [entry(1, '9%')],
    brandsDesktop: [entry(1, '9%')],
    brandsMobile: [entry(2, '9%')],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored offer: a few fields of each kind the offer schema names, and a brand. */
function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(offerId(n)),
    offer_id: 7000 + n,
    offer_name: `Synthetic Offer ${n}`,
    brand_id: new Types.ObjectId(brandId(n)),
    disabled: false,
    status: 'approved',
    countries_iso: ['TH'],
    commission_store: 4,
    tracking_link: `${CDN}/offer/${n}`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored brand: every field the editor's read names, and some it does not. */
function brand(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(brandId(n)),
    brand_name: `Synthetic Brand ${n}`,
    brand_slug: `synthetic-brand-${n}`,
    logo: `${CDN}/brand/${n}/logo.png`,
    logo_asset: { url: `${CDN}/brand/${n}/logo-asset.png`, mime: 'image/png' },
    logo_circle: `${CDN}/brand/${n}/circle.png`,
    logo_circle_asset: { url: `${CDN}/brand/${n}/circle-asset.png` },
    banner: `${CDN}/brand/${n}/banner.png`,
    banner_asset: { url: `${CDN}/brand/${n}/banner-asset.png` },
    description: 'Synthetic description',
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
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

/** A stored row as a read answers it unchanged: its ids as text. */
const asRow = (row: Row): Row => textIds(row) as Row;

/** Only the named fields of a stored row, its id always: a read's field list. */
const only = (row: Row, ...fields: string[]): Row =>
  asRow(
    Object.fromEntries(
      Object.entries(row).filter(
        ([key]) => key === '_id' || fields.includes(key),
      ),
    ),
  );

/** Rows in id order, for the reads that promise no order. */
const byId = <T extends { readonly _id: unknown }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

/** The id-list reads of one collection, which take the same ids and answer rows keyed by `_id`. */
type IdRead = (
  port: AdminTopBrandsPort,
) => (
  ids: readonly string[],
) => Promise<ReadonlyArray<{ readonly _id: string }>>;
const OFFER_READS: ReadonlyArray<[string, IdRead]> = [
  ['listedOffers', (p) => (ids) => p.listedOffers(ids)],
  ['offerBrandLinks', (p) => (ids) => p.offerBrandLinks(ids)],
  ['activityOffers', (p) => (ids) => p.activityOffers(ids)],
];
const BRAND_READS: ReadonlyArray<[string, IdRead]> = [
  ['listedBrands', (p) => (ids) => p.listedBrands(ids)],
  ['activityBrands', (p) => (ids) => p.activityBrands(ids)],
];

const SG: TopBrandScope = { by: 'market', market: 'SG' };
const ANY: TopBrandScope = { by: 'any-market' };

/** Runs a write and answers the clock's bounds around it. */
async function timed<T>(run: () => Promise<T>): Promise<[T, Window]> {
  const from = Date.now();
  const result = await run();
  return [result, { from, to: Date.now() }];
}

function expectWrittenWithin(value: unknown, window: Window): void {
  expect(value).toBeInstanceOf(Date);
  const ms = (value as Date).getTime();
  expect(ms).toBeGreaterThanOrEqual(window.from);
  expect(ms).toBeLessThanOrEqual(window.to);
}

/** A call's outcome, so a "rejects" test also sees a method that throws at once. */
function settle<T>(call: () => Promise<T>) {
  let promise: Promise<T>;
  try {
    promise = call();
  } catch (error) {
    throw new Error(`threw at once instead of rejecting: ${String(error)}`);
  }
  return promise;
}

/** The first offer id a config row's desktop list holds, to tell racing writes apart. */
const firstDesktopOffer = (row: Row | null): unknown =>
  ((row?.brandsDesktop as Array<{ offerId?: unknown }> | undefined) ?? [])[0]
    ?.offerId;

/**
 * The port with every answer checked, before a test sees it, to be plain rows
 * (`expectPlainRow`: no store document and no document method); a missing
 * config, `null`, is no row. It makes each method's answer self-checking, and
 * it keeps a failing comparison's details free of a store document, whose
 * circular parent links a jest report cannot serialise. A method that throws
 * at once still throws at once through it.
 */
function checked(port: AdminTopBrandsPort): AdminTopBrandsPort {
  return new Proxy(port, {
    get(target, key) {
      const member = (target as unknown as Record<string | symbol, unknown>)[
        key
      ];
      if (typeof member !== 'function') return member;
      return (...args: unknown[]) =>
        Promise.resolve(
          (member as (...given: unknown[]) => unknown).apply(target, args),
        ).then((answer) => {
          if (answer !== null && answer !== undefined) expectPlainRow(answer);
          return answer;
        });
    },
  });
}

export function describeAdminTopBrandsPortContract(
  name: string,
  makeHarness: () => AdminTopBrandsContractHarness,
): void {
  describe(`AdminTopBrandsPort contract (${name})`, () => {
    const harness = makeHarness();
    let port: AdminTopBrandsPort;

    beforeEach(async () => {
      await harness.reset();
      port = checked(harness.port());
    });

    describe('offer membership and flag writes (#6402 Part 44b)', () => {
      it('offer edit enabling Top Brand appends the offer to each device list', async () => {
        const first = config(1, {
          brands: [entry(4, '9%')],
          brandsDesktop: [entry(2, '3%')],
          brandsMobile: [entry(3, '5%')],
        });
        const otherMarket = config(2, { market: 'VN' });
        await harness.store('configs', first, otherMarket);

        await expect(
          port.syncOfferTopBrandMembership(offerId(1), true),
        ).resolves.toBeUndefined();

        const [written, untouched] = await harness.stored('configs');
        expect(written.brands).toStrictEqual([entry(2), entry(1)]);
        expect(written.brandsDesktop).toStrictEqual([entry(2), entry(1)]);
        expect(written.brandsMobile).toStrictEqual([entry(3), entry(1)]);
        expect(untouched).toStrictEqual(asRow(otherMarket));
      });

      it.each([
        ['offer edit clearing Top Brand', 1],
        ['offer edit switching the offer off', 2],
        ['offer rejection', 3],
      ])('%s pulls its offer from all three lists', async (_site, target) => {
        const first = config(1, {
          brands: [entry(target), entry(4, '9%')],
          brandsDesktop: [entry(5, '3%'), entry(target)],
          brandsMobile: [entry(target), entry(6, '5%')],
        });
        const otherMarket = config(2, {
          market: 'VN',
          brands: [entry(target)],
        });
        await harness.store('configs', first, otherMarket);

        await expect(
          port.syncOfferTopBrandMembership(offerId(target), false),
        ).resolves.toBeUndefined();

        const [written, untouched] = await harness.stored('configs');
        expect(written.brands).toStrictEqual([entry(4, '9%')]);
        expect(written.brandsDesktop).toStrictEqual([entry(5, '3%')]);
        expect(written.brandsMobile).toStrictEqual([entry(6, '5%')]);
        expect(untouched).toStrictEqual(asRow(otherMarket));
      });

      it.each([
        ['device lists', [1, 2], true],
        ['legacy list', [2], false],
      ] as const)(
        'saving %s mirrors the selected offer flags',
        async (_site, ids, firstOfferIsListed) => {
          await harness.store(
            'offers',
            offer(3, { extra_store: true, countries_iso: ['VN'] }),
            offer(1, { extra_store: false }),
            offer(2, { extra_store: false }),
            offer(4),
          );

          await expect(
            port.mirrorTopBrandExtraStoreFlags(ids.map(offerId)),
          ).resolves.toBeUndefined();

          const stored = (await harness.stored('offers')).sort(
            (a, b) => Number(a.offer_id) - Number(b.offer_id),
          );
          expect(stored[0].extra_store).toBe(firstOfferIsListed);
          expect(stored[1].extra_store).toBe(true);
          expect(stored[2].extra_store).toBe(false);
          expect(stored[3]).not.toHaveProperty('extra_store');
        },
      );

      it('refuses enabling an offer that would overflow a device list and writes nothing', async () => {
        const full = config(1, {
          brandsDesktop: Array.from({ length: 30 }, (_, n) => entry(n + 2)),
        });
        await harness.store('configs', full);

        await expect(
          port.syncOfferTopBrandMembership(offerId(1), true),
        ).rejects.toThrow(
          'Top brands is limited to 30 offers. Remove one from Top brands setup before enabling Top Brand.',
        );
        expect(await harness.stored('configs')).toStrictEqual([asRow(full)]);
      });

      it.each([
        [
          'membership pull',
          (p: AdminTopBrandsPort) =>
            p.syncOfferTopBrandMembership(offerId(1), false),
        ],
        [
          'offer flag mirror',
          (p: AdminTopBrandsPort) =>
            p.mirrorTopBrandExtraStoreFlags([offerId(1)]),
        ],
      ] as const)(
        'propagates the store refusal from the %s',
        async (_site, write) => {
          await expect(
            settle(() => write(harness.brokenPort())),
          ).rejects.toThrow(
            /^(database unavailable|Namespace .* is a view, not a collection)$/,
          );
        },
      );
    });

    const lists = (n: number) => ({
      desktop: [entry(n)],
      mobile: [entry(n + 1), entry(n + 2)],
    });

    /**
     * Asserts the configs store holds `before` with only the config of `n`
     * changed by `written` (and its market, when `market` is given).
     */
    async function expectOnlyWritten(
      before: Row[],
      n: number,
      written: { desktop: TopBrandListEntry[]; mobile: TopBrandListEntry[] },
      window: Window,
      market?: string,
    ): Promise<void> {
      const after = await harness.stored('configs');
      const id = configKey(n);
      expect(after).toEqual(
        before.map((row) =>
          (row._id as Types.ObjectId).toHexString() === id
            ? {
                ...asRow(row),
                brands: written.desktop,
                brandsDesktop: written.desktop,
                brandsMobile: written.mobile,
                ...(market === undefined ? {} : { market }),
                updatedAt: expect.any(Date),
              }
            : asRow(row),
        ),
      );
      expectWrittenWithin(
        after.find((row) => row._id === id)?.updatedAt,
        window,
      );
    }

    /** Asserts the configs store holds `before` unchanged, then one inserted config. */
    async function expectInserted(
      before: Row[],
      written: { desktop: TopBrandListEntry[]; mobile: TopBrandListEntry[] },
      market: string,
      window: Window,
    ): Promise<void> {
      const after = await harness.stored('configs');
      expect(after).toHaveLength(before.length + 1);
      expect(after.slice(0, before.length)).toEqual(before.map(asRow));
      const inserted = after[before.length];
      expect(inserted).toEqual({
        _id: expect.stringMatching(/^[0-9a-f]{24}$/),
        brands: written.desktop,
        brandsDesktop: written.desktop,
        brandsMobile: written.mobile,
        market,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        __v: 0,
      });
      expectWrittenWithin(inserted.createdAt, window);
      expectWrittenWithin(inserted.updatedAt, window);
    }

    describe('topBrandConfig', () => {
      it("any market: answers the first config STORED, even when it is Vietnam's, past a Thai, a Malaysian and an untagged config stored after it, and whatever the ids and markets sort as", async () => {
        const rows = [
          config(9, { market: 'VN' }),
          config(3, { market: 'TH' }),
          config(5, { market: 'MY' }),
          config(1),
        ];
        await harness.store('configs', ...rows);
        await harness.store('offers', offer(1));

        await expect(port.topBrandConfig(ANY)).resolves.toEqual(asRow(rows[0]));
      });

      it('any market: answers an untagged config stored first, then a null-market one, before a market config stored after them', async () => {
        const untagged = config(7);
        await harness.store('configs', untagged, config(2, { market: 'VN' }));
        await expect(port.topBrandConfig(ANY)).resolves.toEqual(
          asRow(untagged),
        );

        await harness.reset();
        const nulled = config(6, { market: null });
        await harness.store('configs', nulled, config(1, { market: 'SG' }));
        await expect(port.topBrandConfig(ANY)).resolves.toEqual(asRow(nulled));
      });

      it('any market: the first stored config is not the one with the highest id, and not the one with the lowest', async () => {
        const first = config(5, { market: 'TH' });
        await harness.store(
          'configs',
          first,
          config(9, { market: 'MY' }),
          config(1, { market: 'VN' }),
        );
        await expect(port.topBrandConfig(ANY)).resolves.toEqual(asRow(first));

        await harness.reset();
        const lowFirst = config(2, { market: 'VN' });
        await harness.store('configs', lowFirst, config(8, { market: 'TH' }));
        await expect(port.topBrandConfig(ANY)).resolves.toEqual(
          asRow(lowFirst),
        );
      });

      it("market: answers that market's config, past configs of markets below and above it, a lower-case twin, an untagged and a null-market config, all stored first", async () => {
        const wanted = config(8, {
          market: 'SG',
          legacy_note: 'synthetic',
        });
        await harness.store(
          'configs',
          config(1, { market: 'MY' }),
          config(2, { market: 'TH' }),
          config(3, { market: 'sg' }),
          config(4),
          config(5, { market: null }),
          config(6, { market: 'SGX' }),
          wanted,
          config(9, { market: 'SG', brandsDesktop: [entry(9)] }),
        );
        await harness.store('offers', offer(1, { market: 'SG' }));
        await harness.store('brands', brand(1, { market: 'SG' }));

        await expect(port.topBrandConfig(SG)).resolves.toEqual(asRow(wanted));
      });

      it('market: answers the first config of that market STORED, not the one with the lowest or the highest id, past a twin of the same market stored after it', async () => {
        const first = config(8, { market: 'SG' });
        await harness.store(
          'configs',
          first,
          config(9, { market: 'SG', brandsDesktop: [entry(9)] }),
        );
        await expect(port.topBrandConfig(SG)).resolves.toEqual(asRow(first));

        await harness.reset();
        const high = config(9, { market: 'SG' });
        await harness.store(
          'configs',
          high,
          config(3, { market: 'SG', brandsDesktop: [entry(3)] }),
        );
        await expect(port.topBrandConfig(SG)).resolves.toEqual(asRow(high));
      });

      it('market: a market no config has answers null, with configs of markets on both sides, a lower-case twin, an untagged and a null-market config', async () => {
        await harness.store(
          'configs',
          config(1, { market: 'MY' }),
          config(2, { market: 'TH' }),
          config(3, { market: 'sg' }),
          config(4),
          config(5, { market: null }),
          config(6, { market: 'SGX' }),
        );
        await harness.store('offers', offer(1, { market: 'SG' }));

        await expect(port.topBrandConfig(SG)).resolves.toBeNull();
      });

      it.each([
        ['market', SG],
        ['any market', ANY],
      ])(
        '%s: answers a config as stored: no default for a field it lacks, every stored field (one the schema does not name included), values uncast, the dates as dates and its ids as text, a stored id in a list included',
        async (_label, scope) => {
          const row = {
            _id: new Types.ObjectId(configKey(4)),
            market: 'SG',
            brands: [{ offerId: new Types.ObjectId(offerId(6)), cashback: 7 }],
            legacy_note: 'synthetic',
            createdAt: SEEDED,
          };
          await harness.store('configs', row);

          const read = await port.topBrandConfig(scope);

          expectExactPortRow(read, Object.keys(row));
          expect(read).toEqual(asRow(row));
          expect(read?.createdAt).toBeInstanceOf(Date);
        },
      );

      it.each([
        ['market', SG],
        ['any market', ANY],
      ])(
        '%s: an empty config store answers null, with offers and brands stored beside it',
        async (_label, scope) => {
          await harness.store('offers', offer(1, { market: 'SG' }));
          await harness.store('brands', brand(1, { market: 'SG' }));

          await expect(port.topBrandConfig(scope)).resolves.toBeNull();
        },
      );

      it.each([
        ['market', SG],
        ['any market', ANY],
      ])('%s: rejects on a store that is down', async (_label, scope) => {
        await expect(
          settle(() => harness.brokenPort().topBrandConfig(scope)),
        ).rejects.toBeDefined();
      });
    });

    describe('writeTopBrandLists', () => {
      it("market: sets the lists and the market on the market's config and answers the config as it was before, past configs of markets below and above it, a lower-case twin, an untagged and a null-market one, all stored first", async () => {
        const before = [
          config(1, { market: 'MY' }),
          config(2, { market: 'TH' }),
          config(3, { market: 'sg' }),
          config(4),
          config(5, { market: null }),
          config(6, { market: 'SGX' }),
          config(8, { market: 'SG', legacy_note: 'synthetic' }),
        ];
        await harness.store('configs', ...before);
        const written = lists(40);

        const [previous, window] = await timed(() =>
          port.writeTopBrandLists(SG, written.desktop, written.mobile),
        );

        expect(previous).toEqual(asRow(before[6]));
        await expectOnlyWritten(before, 8, written, window, 'SG');
      });

      it('market: writes the first config of that market STORED, not the one with the lowest or the highest id, and leaves a twin of the same market stored after it as it was', async () => {
        for (const [firstId, twinId] of [
          [8, 9],
          [9, 3],
        ]) {
          await harness.reset();
          const before = [
            config(firstId, { market: 'SG' }),
            config(twinId, { market: 'SG', brandsDesktop: [entry(twinId)] }),
          ];
          await harness.store('configs', ...before);
          const written = lists(40);

          const [, window] = await timed(() =>
            port.writeTopBrandLists(SG, written.desktop, written.mobile),
          );

          await expectOnlyWritten(before, firstId, written, window, 'SG');
        }
      });

      it('answers the replaced config as a plain row with every id as text, a stored id inside a list included', async () => {
        const before = [
          config(1, {
            market: 'SG',
            brands: [{ offerId: new Types.ObjectId(offerId(6)), cashback: 7 }],
            brandsDesktop: [
              {
                offerId: new Types.ObjectId(offerId(6)),
                brandId: new Types.ObjectId(brandId(6)),
                cashback: '',
              },
            ],
          }),
        ];
        await harness.store('configs', ...before);
        const written = lists(40);

        const previous = await port.writeTopBrandLists(
          SG,
          written.desktop,
          written.mobile,
        );

        expectExactPortRow(previous, Object.keys(before[0]));
        expect(previous).toEqual(asRow(before[0]));
      });

      it('market: with no config of that market, inserts one holding the lists and the market, and answers null, past configs of markets on both sides, a lower-case twin, an untagged and a null-market one', async () => {
        const before = [
          config(2, { market: 'MY' }),
          config(3, { market: 'TH' }),
          config(4, { market: 'sg' }),
          config(5),
          config(6, { market: null }),
        ];
        await harness.store('configs', ...before);
        const written = lists(40);

        const [previous, window] = await timed(() =>
          port.writeTopBrandLists(SG, written.desktop, written.mobile),
        );

        expect(previous).toBeNull();
        await expectInserted(before, written, 'SG', window);
      });

      it("any market: writes the first config stored, even a Vietnamese one stored before a Thai one, and leaves that config's market as it is", async () => {
        const before = [
          config(9, { market: 'VN' }),
          config(3, { market: 'TH' }),
          config(1),
        ];
        await harness.store('configs', ...before);
        const written = lists(40);

        const [previous, window] = await timed(() =>
          port.writeTopBrandLists(ANY, written.desktop, written.mobile),
        );

        expect(previous).toEqual(asRow(before[0]));
        await expectOnlyWritten(before, 9, written, window);
      });

      it('any market: writes an untagged first config and gives it no market, then a null-market one and keeps its null', async () => {
        const untagged = [config(7), config(2, { market: 'VN' })];
        await harness.store('configs', ...untagged);
        const written = lists(40);

        const [, window] = await timed(() =>
          port.writeTopBrandLists(ANY, written.desktop, written.mobile),
        );
        await expectOnlyWritten(untagged, 7, written, window);

        await harness.reset();
        const nulled = [
          config(6, { market: null }),
          config(1, { market: 'SG' }),
        ];
        await harness.store('configs', ...nulled);
        const [, window2] = await timed(() =>
          port.writeTopBrandLists(ANY, written.desktop, written.mobile),
        );
        await expectOnlyWritten(nulled, 6, written, window2);
      });

      it('any market: the first stored config is written, not the one with the highest id and not the one with the lowest', async () => {
        const high = [
          config(5, { market: 'TH' }),
          config(9, { market: 'MY' }),
          config(1, { market: 'VN' }),
        ];
        await harness.store('configs', ...high);
        const written = lists(40);
        const [, window] = await timed(() =>
          port.writeTopBrandLists(ANY, written.desktop, written.mobile),
        );
        await expectOnlyWritten(high, 5, written, window);

        await harness.reset();
        const low = [config(2, { market: 'VN' }), config(8, { market: 'TH' })];
        await harness.store('configs', ...low);
        const [, window2] = await timed(() =>
          port.writeTopBrandLists(ANY, written.desktop, written.mobile),
        );
        await expectOnlyWritten(low, 2, written, window2);
      });

      it("any market: with no config at all, inserts a Thai one (the schema's market default) and answers null", async () => {
        await harness.store('offers', offer(1));
        await harness.store('brands', brand(1));
        const written = lists(40);

        const [previous, window] = await timed(() =>
          port.writeTopBrandLists(ANY, written.desktop, written.mobile),
        );

        expect(previous).toBeNull();
        await expectInserted([], written, 'TH', window);
      });

      it('replaces the lists entry for entry: a brand id kept, an entry with none, an empty mobile list, and no offer or brand is written', async () => {
        const before = [
          config(1, {
            market: 'SG',
            brands: [entry(1), entry(2)],
            brandsDesktop: [entry(1), entry(2)],
            brandsMobile: [entry(2), entry(1)],
          }),
        ];
        await harness.store('configs', ...before);
        const offers = [offer(3), offer(4)];
        const brands = [brand(3)];
        await harness.store('offers', ...offers);
        await harness.store('brands', ...brands);
        const written = { desktop: [linked(3, 3), entry(4)], mobile: [] };

        const [, window] = await timed(() =>
          port.writeTopBrandLists(SG, written.desktop, written.mobile),
        );

        await expectOnlyWritten(before, 1, written, window, 'SG');
        const [stored] = await harness.stored('configs');
        expect(stored.brandsMobile).toEqual([]);
        expect(stored.brandsDesktop).toEqual([
          { offerId: offerId(3), brandId: brandId(3), cashback: '' },
          { offerId: offerId(4), cashback: '' },
        ]);
        await expect(harness.stored('offers')).resolves.toEqual(
          offers.map(asRow),
        );
        await expect(harness.stored('brands')).resolves.toEqual(
          brands.map(asRow),
        );
      });

      it('one list for both devices stores the same entries as brands, the desktop list and the mobile list', async () => {
        const before = [config(1, { market: 'SG' })];
        await harness.store('configs', ...before);
        const same = [entry(5), entry(6)];

        await port.writeTopBrandLists(SG, same, same);

        const [stored] = await harness.stored('configs');
        expect(stored.brands).toEqual(same);
        expect(stored.brandsDesktop).toEqual(same);
        expect(stored.brandsMobile).toEqual(same);
      });

      it('answers the config as it was BEFORE this write, its lists and its stamp: a second write answers the first write', async () => {
        const seed = config(1, { market: 'SG' });
        await harness.store('configs', seed);
        const first = lists(40);
        const second = lists(50);

        await port.writeTopBrandLists(SG, first.desktop, first.mobile);
        const previous = await port.writeTopBrandLists(
          SG,
          second.desktop,
          second.mobile,
        );

        expect(previous).toMatchObject({
          _id: configKey(1),
          market: 'SG',
          brands: first.desktop,
          brandsDesktop: first.desktop,
          brandsMobile: first.mobile,
        });
        expect(previous?.updatedAt).not.toEqual(SEEDED);
        expect(previous?.createdAt).toEqual(SEEDED);
      });

      it('writes racing each answer the config as it was when that write took it: no two answers hold the same lists, and with the final lists they are the seed and every write', async () => {
        await harness.store(
          'configs',
          config(1, {
            market: 'SG',
            brands: [entry(1)],
            brandsDesktop: [entry(1)],
            brandsMobile: [entry(1)],
          }),
        );
        const writes = [2, 3, 4, 5, 6, 7].map((n) => ({
          desktop: [entry(n)],
          mobile: [entry(n)],
        }));

        const answers = await Promise.all(
          writes.map((each) =>
            port.writeTopBrandLists(SG, each.desktop, each.mobile),
          ),
        );

        const answered = answers.map((row) => firstDesktopOffer(row));
        expect(new Set(answered).size).toBe(writes.length);
        const [final] = await harness.stored('configs');
        expect(new Set([...answered, firstDesktopOffer(final)])).toEqual(
          new Set([
            offerId(1),
            ...writes.map((each) => each.desktop[0].offerId),
          ]),
        );
      });

      it.each([
        ['market', SG],
        ['any market', ANY],
      ])(
        '%s: rejects on a store that is down, never answering a config or null',
        async (_label, scope) => {
          await expect(
            settle(() =>
              harness
                .brokenPort()
                .writeTopBrandLists(scope, [entry(1)], [entry(2)]),
            ),
          ).rejects.toBeDefined();
        },
      );
    });

    /**
     * The id-list reads of one collection. Each is checked alike: every value
     * of the list on its own, twins and unlisted rows around, the empty list,
     * an upper-case id, an id that cannot be an id, a store that is down.
     */
    function describeIdReads(
      kind: 'offers' | 'brands',
      reads: ReadonlyArray<[string, IdRead]>,
      rowOf: (n: number, overrides?: Row) => Row,
      idOf: (n: number) => string,
      badId: string,
    ): void {
      const other = kind === 'offers' ? 'brands' : 'offers';
      const otherRowOf = kind === 'offers' ? brand : offer;
      const label = kind === 'offers' ? 'offers' : 'brands';

      describe.each(reads)(`%s: which ${label}`, (_method, read) => {
        it(`answers the ${kind === 'offers' ? 'offer' : 'brand'} of each id, each kept through its own id, past an unlisted twin stored first next to each, and unlisted rows between and on both sides`, async () => {
          await harness.store(
            kind,
            rowOf(2),
            rowOf(4),
            rowOf(6),
            rowOf(5),
            rowOf(8),
            rowOf(7),
            rowOf(9),
          );
          await harness.store(other, otherRowOf(5), otherRowOf(7));

          const answered = await read(port)([idOf(5), idOf(7)]);

          expect(byId(answered).map((row) => row._id)).toEqual([
            idOf(5),
            idOf(7),
          ]);
        });

        it('answers the row of each of three ids, the middle one included, past unlisted rows between them and on both sides', async () => {
          await harness.store(
            kind,
            rowOf(1),
            rowOf(2),
            rowOf(3),
            rowOf(4),
            rowOf(5),
            rowOf(6),
            rowOf(7),
            rowOf(8),
          );

          const answered = await read(port)([idOf(3), idOf(5), idOf(7)]);

          expect(byId(answered).map((row) => row._id)).toEqual([
            idOf(3),
            idOf(5),
            idOf(7),
          ]);
        });

        it('answers each row once, for an id given twice', async () => {
          await harness.store(kind, rowOf(4), rowOf(5), rowOf(6));

          const answered = await read(port)([idOf(5), idOf(5)]);

          expect(answered.map((row) => row._id)).toEqual([idOf(5)]);
        });

        it(`an id no ${kind === 'offers' ? 'offer' : 'brand'} has answers nothing, with rows stored whose ids sort below and above it, and a row of the other collection stored with that id`, async () => {
          await harness.store(kind, rowOf(4), rowOf(6));
          await harness.store(other, {
            ...otherRowOf(1),
            _id: new Types.ObjectId(idOf(5)),
          });
          await harness.store('configs', config(1, { market: 'SG' }));

          await expect(read(port)([idOf(5)])).resolves.toEqual([]);
        });

        it('an empty id list answers nothing', async () => {
          await harness.store(kind, rowOf(4), rowOf(6));

          await expect(read(port)([])).resolves.toEqual([]);
        });

        it('an upper-case id finds its row, which answers its lower-case id', async () => {
          await harness.store(kind, rowOf(4), rowOf(10), rowOf(12));

          const answered = await read(port)([idOf(10).toUpperCase()]);

          expect(answered.map((row) => row._id)).toEqual([idOf(10)]);
        });

        it('an id that cannot be an id rejects the read, alone or beside a good one', async () => {
          await harness.store(kind, rowOf(4));

          await expect(settle(() => read(port)([badId]))).rejects.toBeDefined();
          await expect(
            settle(() => read(port)([idOf(4), 'not-an-id'])),
          ).rejects.toBeDefined();
        });

        it('rejects on a store that is down', async () => {
          await expect(
            settle(() => read(harness.brokenPort())([idOf(4)])),
          ).rejects.toBeDefined();
        });
      });
    }

    describeIdReads('offers', OFFER_READS, offer, offerId, 'legacy-offer');
    describeIdReads('brands', BRAND_READS, brand, brandId, 'legacy-brand');

    describe('listedOffers: the rows', () => {
      it('answers each offer as stored: every stored field (one the schema does not name included), no default for a path it lacks, values uncast, the dates as dates and its ids as text, nested ones included', async () => {
        const row = offer(11, {
          commission_store: '7',
          disabled: 'true',
          product_type: [{ name: 'synthetic', commission_store: '5' }],
          legacy_note: 'synthetic',
          datetime_created: at('03T04:00:00.000'),
          nested: { brand: new Types.ObjectId(brandId(1)) },
        });
        await harness.store('offers', row);

        const [read] = await port.listedOffers([offerId(11)]);

        expectExactPortRow(read, Object.keys(row));
        expect(read).toEqual(asRow(row));
        expect(read).toMatchObject({
          _id: offerId(11),
          brand_id: brandId(11),
          commission_store: '7',
          disabled: 'true',
          legacy_note: 'synthetic',
          datetime_created: at('03T04:00:00.000'),
          nested: { brand: brandId(1) },
        });
        expect(read.datetime_created).toBeInstanceOf(Date);
      });

      it('answers an offer stored with no field but its id with none of the schema defaults', async () => {
        const row = { _id: new Types.ObjectId(offerId(12)) };
        await harness.store('offers', row);

        const [read] = await port.listedOffers([offerId(12)]);

        expectExactPortRow(read, ['_id']);
        expect(read).toEqual({ _id: offerId(12) });
      });
    });

    describe('listedBrands: the rows', () => {
      it('answers the id and the seven presentation fields only, as stored: a field outside the list (slug, description, stamps, a field the schema does not name) is left out', async () => {
        const full = brand(11, { legacy_note: 'synthetic', logo: 7 });
        const bare = {
          _id: new Types.ObjectId(brandId(12)),
          brand_slug: 'bare',
        };
        await harness.store('brands', full, bare);

        const answered = byId(
          await port.listedBrands([brandId(11), brandId(12)]),
        );

        expectExactPortRow(answered[0], [
          '_id',
          'brand_name',
          'logo',
          'logo_asset',
          'logo_circle',
          'logo_circle_asset',
          'banner',
          'banner_asset',
        ]);
        expect(answered[0]).toEqual({
          _id: brandId(11),
          brand_name: 'Synthetic Brand 11',
          logo: 7,
          logo_asset: asRow(full).logo_asset,
          logo_circle: asRow(full).logo_circle,
          logo_circle_asset: asRow(full).logo_circle_asset,
          banner: asRow(full).banner,
          banner_asset: asRow(full).banner_asset,
        });
        expectExactPortRow(answered[1], ['_id']);
        expect(answered[1]).toEqual({ _id: brandId(12) });
      });

      it.each([
        'brand_name',
        'logo',
        'logo_asset',
        'logo_circle',
        'logo_circle_asset',
        'banner',
        'banner_asset',
      ])('answers %s through its own name', async (field) => {
        const stored = brand(13);
        await harness.store('brands', {
          _id: stored._id,
          [field]: stored[field],
          brand_slug: 'only-one-field',
        });

        await expect(port.listedBrands([brandId(13)])).resolves.toEqual([
          only(stored, field),
        ]);
      });
    });

    describe('offerBrandLinks: the rows', () => {
      it('answers the id and brand id only, as stored: a brand id stored as text stays text, a null one stays null, and an offer with none answers its id alone', async () => {
        const linkedOffer = offer(11, {
          brand_id: new Types.ObjectId(brandId(5)),
          legacy_note: 'synthetic',
        });
        const textBrand = offer(12, { brand_id: 'legacy-brand-text' });
        const nullBrand = offer(13, { brand_id: null });
        const noBrand = {
          _id: new Types.ObjectId(offerId(14)),
          offer_id: 7014,
        };
        await harness.store(
          'offers',
          linkedOffer,
          textBrand,
          nullBrand,
          noBrand,
        );

        const answered = byId(
          await port.offerBrandLinks([
            offerId(11),
            offerId(12),
            offerId(13),
            offerId(14),
          ]),
        );

        expectExactPortRow(answered[0], ['_id', 'brand_id']);
        expect(answered).toEqual([
          { _id: offerId(11), brand_id: brandId(5) },
          { _id: offerId(12), brand_id: 'legacy-brand-text' },
          { _id: offerId(13), brand_id: null },
          { _id: offerId(14) },
        ]);
      });
    });

    describe('activityOffers: the rows', () => {
      it('answers the id, name and brand id only, as stored, and an offer with none of the two answers its id alone', async () => {
        const full = offer(11, {
          offer_name: 'Synthetic Offer',
          brand_id: new Types.ObjectId(brandId(5)),
          legacy_note: 'synthetic',
        });
        const bare = { _id: new Types.ObjectId(offerId(12)), offer_id: 7012 };
        await harness.store('offers', full, bare);

        const answered = byId(
          await port.activityOffers([offerId(11), offerId(12)]),
        );

        expectExactPortRow(answered[0], ['_id', 'offer_name', 'brand_id']);
        expect(answered).toEqual([
          {
            _id: offerId(11),
            offer_name: 'Synthetic Offer',
            brand_id: brandId(5),
          },
          { _id: offerId(12) },
        ]);
      });

      it.each(['offer_name', 'brand_id'])(
        'answers %s through its own name',
        async (field) => {
          const stored = offer(13);
          await harness.store('offers', {
            _id: stored._id,
            [field]: stored[field],
            offer_id: 7013,
          });

          await expect(port.activityOffers([offerId(13)])).resolves.toEqual([
            only(stored, field),
          ]);
        },
      );
    });

    describe('activityBrands: the rows', () => {
      it('answers the id and name only, as stored, and a brand with no name answers its id alone', async () => {
        const full = brand(11, { legacy_note: 'synthetic' });
        const bare = {
          _id: new Types.ObjectId(brandId(12)),
          brand_slug: 'bare',
        };
        await harness.store('brands', full, bare);

        const answered = byId(
          await port.activityBrands([brandId(11), brandId(12)]),
        );

        expectExactPortRow(answered[0], ['_id', 'brand_name']);
        expect(answered).toEqual([
          { _id: brandId(11), brand_name: 'Synthetic Brand 11' },
          { _id: brandId(12) },
        ]);
      });
    });

    it('a stored config row is an object row: no document method and no BSON value in any answer', async () => {
      await harness.store(
        'configs',
        config(1, {
          market: 'SG',
          brands: [{ offerId: new Types.ObjectId(offerId(1)), cashback: '' }],
        }),
      );

      const read = (await port.topBrandConfig(SG)) as TopBrandConfigRow;

      expectExactPortRow(read, [
        '_id',
        'market',
        'brands',
        'brandsDesktop',
        'brandsMobile',
        'createdAt',
        'updatedAt',
        '__v',
      ]);
      expect(read.brands).toEqual([{ offerId: offerId(1), cashback: '' }]);
    });
  });
}
