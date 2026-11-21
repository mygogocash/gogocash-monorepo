import { Types } from 'mongoose';

import type { NormalizedLandingRail } from 'src/offer/landing-rail.contract';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminCuratedListsPort,
  RailScope,
  RailWriteResult,
} from './admin-curated-lists.port';

/**
 * The contract every `AdminCuratedListsPort` adapter keeps (#6402 Part 27b).
 * In CI the real MongoDB adapter runs it over in-memory models
 * (`admin-curated-lists.port.contract.fake.spec.ts`); a real replica set runs
 * it with `npm run test:mongo` (`admin-curated-lists.port.contract.mongo.spec.ts`),
 * which also pins the collection names and the rails' unique index. Data is
 * synthetic.
 *
 * - Every clause of every read, delete and write has a decoy: a row that
 *   differs from the wanted rows in that clause alone, stored BEFORE them. A
 *   market's decoys sort below and above it, and include a lower-case twin, a
 *   rail with no market and one with a null market; a rail id's decoys sort
 *   below and above it.
 * - Each scope is also read, deleted and written where no rail matches it,
 *   with rails stored on both sides of it, so a clause widened upward or
 *   downward (`$gte`, `$lte`), or dropped, reaches a stored row.
 * - Each value of an id list keeps a row through that value alone, so a list
 *   that loses its first or its last value loses a row. An id no row has
 *   sorts between stored ids, so a list widened either way reaches a row; an
 *   id's twin sorts next to it and is stored before it.
 * - Each read of one collection stores rows in the other that would match
 *   it, so an adapter that reads the wrong collection fails.
 * - Every method rejects on a store that is down, and none throws at once.
 */
export interface AdminCuratedListsContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminCuratedListsPort;
  /** Empties both stores. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: CuratedStore, ...rows: Row[]): Promise<void>;
  /** Every row of a store as stored, read outside the port in the order stored, its ids as text at any depth. */
  stored(kind: CuratedStore): Promise<Row[]>;
  /**
   * A stored offer as the offer schema reads it back: the schema's defaults
   * for the paths the row lacks, each value cast to its path's type, every
   * other stored field kept, its ids as text at any depth.
   */
  offerAsRead(row: Row): Row;
  /**
   * Makes the store refuse, as a second row of a unique key, a rail that
   * would hold this title beside another (a test-only unique rule: no
   * sequence of saves makes a rail write meet a duplicate key on its own, so
   * the rule stands in for two saves racing to insert one rail). Answers how
   * to take the rule away.
   */
  refuseDuplicateTitle(title: string): Promise<() => Promise<void>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminCuratedListsPort;
}

export type CuratedStore = 'rails' | 'offers';

type Row = Record<string, unknown>;
type Window = { from: number; to: number };

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A rail's `_id`. */
const railKey = (n: number) => hexOf('6427d1', n);
/** An offer's id, as the port takes and answers it. */
const offerId = (n: number) => hexOf('6427d2', n);
/** A brand's id, stored on an offer. */
const brandId = (n: number) => hexOf('6427d3', n);

const at = (iso: string) => new Date(`2026-11-${iso}Z`);
const SEEDED = at('01T05:00:00.000');
const SHOP = 'https://shop.example.invalid';

/** A stored rail entry: an offer id and a cashback label, as saves store them. */
const entry = (n: number, cashback = '') => ({ offerId: offerId(n), cashback });

/** A stored rail with every field a save writes, and the stamps. */
function rail(n: number, railId: string, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(railKey(n)),
    railId,
    title: `Stored ${railId} ${n}`,
    emoji: '',
    link: `/stored/${railId}/${n}`,
    cardVariant: 'brandLogoBadge',
    position: n,
    enabled: true,
    brands: [entry(1, '9%')],
    brandsDesktop: [entry(1, '9%')],
    brandsMobile: [entry(2, '9%')],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored offer: a few fields of each kind the offer schema names. */
function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(offerId(n)),
    offer_id: 7000 + n,
    offer_name: `Synthetic Offer ${n}`,
    disabled: false,
    status: 'approved',
    countries_iso: ['TH'],
    countries: 'Thailand',
    commission_store: 4,
    tracking_link: `${SHOP}/offer/${n}`,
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

/** Rows in id order, for the reads that promise no order. */
const byId = <T extends { readonly _id: unknown }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

/** The two offer reads, which take the same ids and answer rows keyed by `_id`. */
type OfferRead = (
  port: AdminCuratedListsPort,
) => (
  ids: readonly string[],
) => Promise<ReadonlyArray<{ readonly _id: string }>>;
const OFFER_READS: ReadonlyArray<[string, OfferRead]> = [
  ['railOffers', (p) => (ids) => p.railOffers(ids)],
  ['curatableOffers', (p) => (ids) => p.curatableOffers(ids)],
];

/** The rail a save sends: all ten fields, each unlike the stored rail's. */
function sent(railId: string, overrides: Partial<NormalizedLandingRail> = {}) {
  const rail: NormalizedLandingRail = {
    railId,
    title: `Written ${railId}`,
    emoji: 'W',
    link: `/written/${railId}`,
    cardVariant: 'written-variant',
    position: 40,
    enabled: false,
    brands: [entry(3)],
    brandsDesktop: [entry(3)],
    brandsMobile: [entry(4), entry(5)],
    ...overrides,
  };
  return rail;
}

/** The fields a rail write sets, as stored. */
function writtenFields(rail: NormalizedLandingRail): Row {
  return {
    railId: rail.railId,
    title: rail.title,
    emoji: rail.emoji,
    link: rail.link,
    cardVariant: rail.cardVariant,
    position: rail.position,
    enabled: rail.enabled,
    brands: rail.brands,
    brandsDesktop: rail.brandsDesktop,
    brandsMobile: rail.brandsMobile,
  };
}

const SG: RailScope = { by: 'market', market: 'SG' };
const EVERY: RailScope = { by: 'every-market' };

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

export function describeAdminCuratedListsPortContract(
  name: string,
  makeHarness: () => AdminCuratedListsContractHarness,
): void {
  describe(`AdminCuratedListsPort contract (${name})`, () => {
    const harness = makeHarness();
    let port: AdminCuratedListsPort;

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    /** Asserts the rails store holds `before` with only the rail of `n` changed by `rail`. */
    async function expectOnlyWritten(
      before: Row[],
      n: number,
      rail: NormalizedLandingRail,
      window: Window,
    ): Promise<void> {
      const after = await harness.stored('rails');
      const id = railKey(n);
      expect(after).toEqual(
        before.map((row) =>
          (row._id as Types.ObjectId).toHexString() === id
            ? {
                ...asRow(row),
                ...writtenFields(rail),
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

    /** Asserts the rails store holds `before` unchanged, then one inserted rail. */
    async function expectInserted(
      before: Row[],
      rail: NormalizedLandingRail,
      market: string,
      window: Window,
    ): Promise<void> {
      const after = await harness.stored('rails');
      expect(after).toHaveLength(before.length + 1);
      expect(after.slice(0, before.length)).toEqual(before.map(asRow));
      const inserted = after[before.length];
      expect(inserted).toEqual({
        _id: expect.stringMatching(/^[0-9a-f]{24}$/),
        ...writtenFields(rail),
        market,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        __v: 0,
      });
      expectWrittenWithin(inserted.createdAt, window);
      expectWrittenWithin(inserted.updatedAt, window);
    }

    describe('landingRails', () => {
      it("market: answers that market's rails in stored order, past rails of markets on both sides, a lower-case twin, an untagged and a null-market rail stored first", async () => {
        const wanted = [
          rail(5, 'trending', { market: 'SG', position: 2 }),
          rail(7, 'alpha', { market: 'SG', position: 1 }),
        ];
        await harness.store(
          'rails',
          rail(1, 'alpha', { market: 'MY' }),
          rail(2, 'alpha', { market: 'TH' }),
          rail(3, 'alpha', { market: 'sg' }),
          rail(4, 'alpha'),
          rail(6, 'beta', { market: null }),
          wanted[0],
          wanted[1],
        );
        await harness.store('offers', offer(1, { market: 'SG' }));

        await expect(port.landingRails(SG)).resolves.toEqual(wanted.map(asRow));
      });

      it('market: a market no rail has answers an empty list, with rails of markets on both sides, a lower-case twin, an untagged and a null-market rail', async () => {
        await harness.store(
          'rails',
          rail(1, 'alpha', { market: 'MY' }),
          rail(2, 'alpha', { market: 'TH' }),
          rail(3, 'alpha', { market: 'sg' }),
          rail(4, 'alpha'),
          rail(6, 'beta', { market: null }),
        );

        await expect(port.landingRails(SG)).resolves.toEqual([]);
      });

      it('every market: answers every rail in stored order, an untagged and a null-market rail included, whatever their ids and rail ids sort as', async () => {
        const rows = [
          rail(9, 'zeta', { market: 'VN' }),
          rail(3, 'alpha'),
          rail(8, 'beta', { market: 'TH' }),
          rail(1, 'gamma', { market: null }),
          rail(5, 'alpha', { market: 'MY' }),
        ];
        await harness.store('rails', ...rows);
        await harness.store('offers', offer(1));

        await expect(port.landingRails(EVERY)).resolves.toEqual(
          rows.map(asRow),
        );
      });

      it('answers a rail as stored: no default for a field it lacks, every stored field (one the schema does not name included), values uncast, the dates as dates and its ids as text, a stored id in a list included', async () => {
        const row = {
          _id: new Types.ObjectId(railKey(4)),
          railId: 'bare',
          market: 'SG',
          position: 'x',
          enabled: 'no',
          brands: [{ offerId: new Types.ObjectId(offerId(6)), cashback: 7 }],
          legacy_note: 'synthetic',
          createdAt: SEEDED,
        };
        await harness.store('rails', row);

        const [read] = await port.landingRails(SG);
        expectExactPortRow(read, Object.keys(row));
        expect(read).toEqual(asRow(row));
        expect(read.createdAt).toBeInstanceOf(Date);
      });

      it('an empty store answers an empty list in either scope', async () => {
        await harness.store('offers', offer(1, { market: 'SG' }));
        await expect(port.landingRails(SG)).resolves.toEqual([]);
        await expect(port.landingRails(EVERY)).resolves.toEqual([]);
      });

      it.each([
        ['market', SG],
        ['every market', EVERY],
      ])('%s: rejects on a store that is down', async (_label, scope) => {
        await expect(
          settle(() => harness.brokenPort().landingRails(scope)),
        ).rejects.toBeDefined();
      });
    });

    describe('removeLandingRailsExcept', () => {
      it("market: deletes the market's rails whose ids are not kept, keeps each kept rail through its own id, and every rail of another market, a lower-case twin, an untagged and a null-market rail", async () => {
        const others = [
          rail(1, 'travel', { market: 'MY' }),
          rail(2, 'travel', { market: 'TH' }),
          rail(3, 'travel', { market: 'sg' }),
          rail(4, 'travel'),
          rail(5, 'travel-null', { market: null }),
        ];
        const kept = [
          rail(6, 'trending', { market: 'SG' }),
          rail(7, 'makeup', { market: 'SG' }),
        ];
        await harness.store(
          'rails',
          ...others,
          kept[0],
          rail(8, 'travel', { market: 'SG' }),
          kept[1],
          rail(9, 'Trending', { market: 'SG' }),
          rail(10, 'trending-old', { market: 'SG' }),
        );

        await expect(
          port.removeLandingRailsExcept(SG, ['trending', 'makeup']),
        ).resolves.toBeUndefined();

        await expect(harness.stored('rails')).resolves.toEqual(
          [...others, ...kept].map(asRow),
        );
      });

      it('market: an empty keep list deletes every rail of the market and no other', async () => {
        const others = [
          rail(1, 'travel', { market: 'MY' }),
          rail(2, 'travel', { market: 'TH' }),
          rail(3, 'travel', { market: 'sg' }),
          rail(4, 'travel'),
          rail(5, 'travel-null', { market: null }),
        ];
        await harness.store(
          'rails',
          rail(6, 'travel', { market: 'SG' }),
          ...others,
          rail(7, 'trending', { market: 'SG' }),
        );

        await port.removeLandingRailsExcept(SG, []);

        await expect(harness.stored('rails')).resolves.toEqual(
          others.map(asRow),
        );
      });

      it('market: deletes nothing when the market holds only kept rails, with unkept rails of markets on both sides', async () => {
        const rows = [
          rail(1, 'travel', { market: 'MY' }),
          rail(2, 'travel', { market: 'TH' }),
          rail(3, 'trending', { market: 'SG' }),
        ];
        await harness.store('rails', ...rows);

        await port.removeLandingRailsExcept(SG, ['trending']);

        await expect(harness.stored('rails')).resolves.toEqual(rows.map(asRow));
      });

      it('every market: deletes every rail whose id is not kept, in every market, untagged and null-market rails included, and keeps each kept rail of every market', async () => {
        const kept = [
          rail(1, 'trending', { market: 'MY' }),
          rail(4, 'makeup'),
          rail(7, 'trending', { market: 'VN' }),
        ];
        await harness.store(
          'rails',
          rail(2, 'travel', { market: 'MY' }),
          kept[0],
          rail(3, 'travel'),
          kept[1],
          rail(5, 'travel-null', { market: null }),
          rail(6, 'Trending', { market: 'TH' }),
          kept[2],
        );

        await port.removeLandingRailsExcept(EVERY, ['trending', 'makeup']);

        await expect(harness.stored('rails')).resolves.toEqual(kept.map(asRow));
      });

      it('every market: an empty keep list deletes every rail', async () => {
        await harness.store(
          'rails',
          rail(1, 'travel', { market: 'MY' }),
          rail(2, 'travel'),
          rail(3, 'travel-null', { market: null }),
        );
        const offers = [offer(1)];
        await harness.store('offers', ...offers);

        await port.removeLandingRailsExcept(EVERY, []);

        await expect(harness.stored('rails')).resolves.toEqual([]);
        await expect(harness.stored('offers')).resolves.toEqual(
          offers.map(asRow),
        );
      });

      it.each([
        ['market', SG],
        ['every market', EVERY],
      ])('%s: rejects on a store that is down', async (_label, scope) => {
        await expect(
          settle(() =>
            harness.brokenPort().removeLandingRailsExcept(scope, ['trending']),
          ),
        ).rejects.toBeDefined();
      });
    });

    describe('writeLandingRail', () => {
      it("market: sets the fields on the market's rail of that id, past rails of that id in markets on both sides, a lower-case twin and an untagged one, and the market's rails of ids on both sides, all stored first", async () => {
        const before = [
          rail(1, 'trending'),
          rail(3, 'trending', { market: 'MY' }),
          rail(4, 'trending', { market: 'TH' }),
          rail(5, 'trending', { market: 'sg' }),
          rail(6, 'alpha', { market: 'SG' }),
          rail(7, 'zeta', { market: 'SG' }),
          rail(8, 'trending', {
            market: 'SG',
            legacy_note: 'synthetic',
          }),
        ];
        await harness.store('rails', ...before);
        const written = sent('trending');

        const [result, window] = await timed(() =>
          port.writeLandingRail(SG, written),
        );

        expect(result).toBe<RailWriteResult>('written');
        await expectOnlyWritten(before, 8, written, window);
      });

      it('market: with no rail of that id in the market, inserts one holding the fields and the market, past rails of that id in markets on both sides, a twin and a null-market one, and rails of the market with ids on both sides', async () => {
        const before = [
          rail(2, 'trending', { market: null }),
          rail(3, 'trending', { market: 'MY' }),
          rail(4, 'trending', { market: 'TH' }),
          rail(5, 'trending', { market: 'sg' }),
          rail(6, 'alpha', { market: 'SG' }),
          rail(7, 'zeta', { market: 'SG' }),
        ];
        await harness.store('rails', ...before);
        const written = sent('trending');

        const [result, window] = await timed(() =>
          port.writeLandingRail(SG, written),
        );

        expect(result).toBe<RailWriteResult>('written');
        await expectInserted(before, written, 'SG', window);
      });

      it('every market: writes the rail of that id with no market before the others, past rails of other markets of that id stored first, and does not set a market', async () => {
        const before = [
          rail(1, 'trending', { market: 'VN' }),
          rail(2, 'trending', { market: 'TH' }),
          rail(3, 'alpha'),
          rail(4, 'trending'),
          rail(5, 'zeta'),
        ];
        await harness.store('rails', ...before);
        const written = sent('trending');

        const [result, window] = await timed(() =>
          port.writeLandingRail(EVERY, written),
        );

        expect(result).toBe<RailWriteResult>('written');
        await expectOnlyWritten(before, 4, written, window);
      });

      it("every market: with no untagged rail of that id, writes the Thai rail before the Vietnamese one stored first, and keeps the Thai rail's market", async () => {
        const before = [
          rail(1, 'trending', { market: 'VN' }),
          rail(2, 'alpha', { market: 'MY' }),
          rail(3, 'trending', { market: 'TH' }),
          rail(4, 'zeta', { market: 'AA' }),
        ];
        await harness.store('rails', ...before);
        const written = sent('trending');

        const [, window] = await timed(() =>
          port.writeLandingRail(EVERY, written),
        );

        await expectOnlyWritten(before, 3, written, window);
      });

      it('every market: a rail of that id in one market alone is written, and keeps that market', async () => {
        const before = [
          rail(1, 'alpha'),
          rail(2, 'trending', { market: 'VN' }),
          rail(3, 'zeta', { market: 'TH' }),
        ];
        await harness.store('rails', ...before);
        const written = sent('trending');

        const [, window] = await timed(() =>
          port.writeLandingRail(EVERY, written),
        );

        await expectOnlyWritten(before, 2, written, window);
      });

      it('every market: with no rail of that id, inserts a Thai rail, past rails of ids on both sides of it in every market', async () => {
        const before = [
          rail(1, 'alpha'),
          rail(2, 'alpha', { market: 'TH' }),
          rail(3, 'zeta', { market: 'VN' }),
          rail(4, 'Trending', { market: 'TH' }),
        ];
        await harness.store('rails', ...before);
        const written = sent('trending');

        const [result, window] = await timed(() =>
          port.writeLandingRail(EVERY, written),
        );

        expect(result).toBe<RailWriteResult>('written');
        await expectInserted(before, written, 'TH', window);
      });

      it('replaces the lists entry for entry, an empty list included, and writes no offer', async () => {
        const before = [
          rail(1, 'trending', {
            market: 'SG',
            brands: [entry(1), entry(2)],
            brandsDesktop: [entry(1), entry(2)],
            brandsMobile: [entry(2), entry(1)],
          }),
        ];
        await harness.store('rails', ...before);
        const offers = [offer(3), offer(4)];
        await harness.store('offers', ...offers);
        const written = sent('trending', {
          brands: [entry(2)],
          brandsDesktop: [entry(2)],
          brandsMobile: [],
        });

        const [, window] = await timed(() =>
          port.writeLandingRail(SG, written),
        );

        await expectOnlyWritten(before, 1, written, window);
        await expect(harness.stored('offers')).resolves.toEqual(
          offers.map(asRow),
        );
      });

      it('two saves racing to insert one new rail leave one rail, and each answers written or duplicate', async () => {
        await harness.store('rails', rail(1, 'alpha', { market: 'TH' }));
        const written = sent('fresh');

        const results = await Promise.all(
          Array.from({ length: 6 }, () =>
            port.writeLandingRail(EVERY, written),
          ),
        );

        for (const result of results) {
          expect(['written', 'duplicate']).toContain(result);
        }
        expect(results).toContain('written');
        const fresh = (await harness.stored('rails')).filter(
          (row) => row.railId === 'fresh',
        );
        expect(fresh).toHaveLength(1);
        expect(fresh[0]).toMatchObject({ market: 'TH' });
      });

      it("answers 'duplicate', and writes nothing, when the store refuses the write as a second row of a unique key: an insert or an update, in either scope", async () => {
        const refused = 'Synthetic refused title';
        const before = [
          rail(1, 'alpha', { market: 'TH', title: refused }),
          rail(2, 'gamma', { market: 'TH', title: 'Gamma' }),
        ];
        await harness.store('rails', ...before);
        const removeRule = await harness.refuseDuplicateTitle(refused);
        try {
          const thailand: RailScope = { by: 'market', market: 'TH' };
          await expect(
            port.writeLandingRail(thailand, sent('beta', { title: refused })),
          ).resolves.toBe<RailWriteResult>('duplicate');
          await expect(
            port.writeLandingRail(thailand, sent('gamma', { title: refused })),
          ).resolves.toBe<RailWriteResult>('duplicate');
          await expect(
            port.writeLandingRail(EVERY, sent('beta', { title: refused })),
          ).resolves.toBe<RailWriteResult>('duplicate');

          await expect(harness.stored('rails')).resolves.toEqual(
            before.map(asRow),
          );
        } finally {
          await removeRule();
        }
      });

      it.each([
        ['market', SG],
        ['every market', EVERY],
      ])(
        '%s: rejects on a store that is down, never answering written or duplicate',
        async (_label, scope) => {
          await expect(
            settle(() =>
              harness.brokenPort().writeLandingRail(scope, sent('trending')),
            ),
          ).rejects.toBeDefined();
        },
      );
    });

    describe.each(OFFER_READS)('%s: which offers', (_method, read) => {
      it('answers the offer of each id, each kept through its own id, past an unlisted twin stored first next to each, and unlisted offers between and on both sides', async () => {
        await harness.store(
          'offers',
          offer(2),
          offer(4),
          offer(6),
          offer(5),
          offer(8),
          offer(7),
          offer(9),
        );

        const answered = await read(port)([offerId(5), offerId(7)]);

        expect(byId(answered).map((row) => row._id)).toEqual([
          offerId(5),
          offerId(7),
        ]);
      });

      it('answers each offer once, for an id given twice', async () => {
        await harness.store('offers', offer(4), offer(5), offer(6));

        const answered = await read(port)([offerId(5), offerId(5)]);

        expect(answered.map((row) => row._id)).toEqual([offerId(5)]);
      });

      it('an id no offer has answers nothing, with offers stored whose ids sort below and above it, and a rail stored with that id', async () => {
        await harness.store('offers', offer(4), offer(6));
        await harness.store(
          'rails',
          rail(1, 'trending', { _id: new Types.ObjectId(offerId(5)) }),
        );

        await expect(read(port)([offerId(5)])).resolves.toEqual([]);
      });

      it('an empty id list answers nothing', async () => {
        await harness.store('offers', offer(4), offer(6));

        await expect(read(port)([])).resolves.toEqual([]);
      });

      it('an upper-case id finds its offer, which answers its lower-case id', async () => {
        await harness.store('offers', offer(4), offer(10), offer(12));

        const answered = await read(port)([offerId(10).toUpperCase()]);

        expect(answered.map((row) => row._id)).toEqual([offerId(10)]);
      });

      it('an id that cannot be an offer id rejects the read, alone or beside a good one', async () => {
        await harness.store('offers', offer(4));

        await expect(
          settle(() => read(port)(['legacy-offer'])),
        ).rejects.toBeDefined();
        await expect(
          settle(() => read(port)([offerId(4), 'not-an-offer-id'])),
        ).rejects.toBeDefined();
      });

      it('rejects on a store that is down', async () => {
        await expect(
          settle(() => read(harness.brokenPort())([offerId(4)])),
        ).rejects.toBeDefined();
      });
    });

    describe('railOffers: the rows', () => {
      it('answers each offer as the offer schema reads it: every stored field (one the schema does not name included), the defaults of the paths it lacks, each value cast to its path, and its ids as text, nested ones included', async () => {
        const row = offer(11, {
          brand_id: new Types.ObjectId(brandId(1)),
          commission_store: '7',
          disabled: 'true',
          product_type: [{ name: 'synthetic', commission_store: '5' }],
          legacy_note: 'synthetic',
          datetime_created: at('03T04:00:00.000'),
        });
        await harness.store('offers', row);

        const [read] = await port.railOffers([offerId(11)]);
        const expected = harness.offerAsRead(row);

        expectExactPortRow(read, Object.keys(expected));
        expect(read).toEqual(expected);
        expect(read).toMatchObject({
          _id: offerId(11),
          brand_id: brandId(1),
          commission_store: 7,
          disabled: true,
          legacy_note: 'synthetic',
          datetime_created: at('03T04:00:00.000'),
          extra_point: 1,
          is_global: false,
          competitor_rates: [],
        });
        expect(read).not.toHaveProperty('id');
      });

      it('answers an offer stored with no field but its id with every default the schema has', async () => {
        const row = { _id: new Types.ObjectId(offerId(12)) };
        await harness.store('offers', row);

        const [read] = await port.railOffers([offerId(12)]);

        expect(read).toEqual(harness.offerAsRead(row));
        expect(read).toMatchObject({
          _id: offerId(12),
          extra_point: 1,
          marketplace_store_offer: false,
          competitor_rates: [],
        });
      });
    });

    describe('curatableOffers: the rows', () => {
      it('answers the id, disabled flag, status and markets only, as stored: values uncast, no default for a field the offer lacks', async () => {
        const full = offer(11, {
          disabled: 'true',
          status: ' Pending_Review ',
          countries_iso: ['VN', 'TH'],
          countries: 'Vietnam',
          brand_id: new Types.ObjectId(brandId(1)),
          commission_store: '7',
          legacy_note: 'synthetic',
        });
        const bare = { _id: new Types.ObjectId(offerId(12)), offer_id: 7012 };
        await harness.store('offers', full, bare);

        const answered = byId(
          await port.curatableOffers([offerId(11), offerId(12)]),
        );

        expectExactPortRow(answered[0], [
          '_id',
          'disabled',
          'status',
          'countries_iso',
          'countries',
        ]);
        expect(answered[0]).toEqual({
          _id: offerId(11),
          disabled: 'true',
          status: ' Pending_Review ',
          countries_iso: ['VN', 'TH'],
          countries: 'Vietnam',
        });
        expectExactPortRow(answered[1], ['_id']);
        expect(answered[1]).toEqual({ _id: offerId(12) });
      });

      it('answers each of the four fields through its own name', async () => {
        await harness.store(
          'offers',
          {
            _id: new Types.ObjectId(offerId(1)),
            offer_id: 7001,
            disabled: true,
          },
          {
            _id: new Types.ObjectId(offerId(2)),
            offer_id: 7002,
            status: 'rejected',
          },
          {
            _id: new Types.ObjectId(offerId(3)),
            offer_id: 7003,
            countries_iso: ['MY'],
          },
          {
            _id: new Types.ObjectId(offerId(4)),
            offer_id: 7004,
            countries: 'Malaysia',
          },
        );

        await expect(
          port
            .curatableOffers([offerId(1), offerId(2), offerId(3), offerId(4)])
            .then(byId),
        ).resolves.toEqual([
          { _id: offerId(1), disabled: true },
          { _id: offerId(2), status: 'rejected' },
          { _id: offerId(3), countries_iso: ['MY'] },
          { _id: offerId(4), countries: 'Malaysia' },
        ]);
      });
    });
  });
}
