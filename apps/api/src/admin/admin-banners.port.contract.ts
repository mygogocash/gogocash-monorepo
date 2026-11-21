import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminBannersPort,
  BannerFields,
  BannerRow,
} from './admin-banners.port';

/**
 * The contract every `AdminBannersPort` adapter keeps (#6402 Part 27). In CI
 * the real MongoDB adapter runs it over in-memory models
 * (`admin-banners.port.contract.fake.spec.ts`); a real replica set runs it
 * with `npm run test:mongo` (`admin-banners.port.contract.mongo.spec.ts`),
 * which also pins the collection names and their unique indexes. Data is
 * synthetic.
 *
 * - Every clause of every read and write has a decoy: a row that differs
 *   from the wanted row in that clause alone, stored BEFORE the wanted row,
 *   so a call that loses the clause reaches the decoy first. A market's
 *   decoys sort below and above it, and include a lower-case twin; an
 *   untagged slot's decoys include a stored null market.
 * - Each slot is also read and written where no row matches it, with rows
 *   stored on both sides of it, so a clause widened upward or downward
 *   (`$gte`, `$lte`), or dropped, reaches a stored row.
 * - An id no row has sorts below every stored row of its store (#6858
 *   review L1); each id read and write has a twin stored before the wanted
 *   row whose id sorts below it.
 * - Each read of one collection stores rows in the other two that would
 *   match it, so an adapter that reads the wrong collection fails.
 * - A write sets exactly the given fields (one given as undefined is left as
 *   stored; null is stored), stamps `updatedAt`, and inserts where nothing
 *   matches; a write the store refuses rejects and changes nothing.
 * - Every method rejects on a store that is down, and none throws at once.
 */
export interface AdminBannersContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminBannersPort;
  /** Empties the three stores. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: BannerStore, ...rows: Row[]): Promise<void>;
  /** Every row of a store as stored, read outside the port in the order stored, its id as text. */
  stored(kind: BannerStore): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminBannersPort;
}

export type BannerStore = 'home' | 'page' | 'legacy';

type Row = Record<string, unknown>;
type Window = { from: number; to: number };

const at = (iso: string) => new Date(`2026-11-${iso}Z`);
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A home banner's id, as the port takes and answers it. */
const homeId = (n: number) => hexOf('6427b1', n);
/** A page banner's id. */
const pageId = (n: number) => hexOf('6427b2', n);
/** A legacy all-brand banner's id. */
const legacyId = (n: number) => hexOf('6427b3', n);
/**
 * An id no stored row has. It sorts below every stored row of every store,
 * so an adapter that widens an id clause upward (`_id: { $gte: id }`)
 * reaches a stored row (#6858 review L1).
 */
const NO_SUCH_ID = hexOf('6427b0', 1);

const MEDIA = 'https://media.example.invalid';
const SHOP = 'https://shop.example.invalid';

/** The schema's defaults, which a read applies to the paths a row lacks. */
const READ_DEFAULTS: Readonly<Row> = {
  link_1: '',
  link_2: '',
  link_3: '',
  link_4: '',
  link_5: '',
  link_kind_1: 'external',
  link_kind_2: 'external',
  link_kind_3: 'external',
  link_kind_4: 'external',
  link_kind_5: 'external',
};

/** A stored banner's slot fields: slot 1 set, slots 2 to 5 left out. */
function slotOne(label: string): Row {
  return {
    image_1: `${MEDIA}/banner/${label}-1.png`,
    link_1: `${SHOP}/${label}/1`,
    link_kind_1: 'external',
    enabled_1: true,
    start_date_1: '2026-11-01',
    end_date_1: '2026-11-30',
  };
}

/** A stored home banner. */
function home(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(homeId(n)),
    ...slotOne(`home-${n}`),
    createdAt: at(`01T0${n % 10}:00:00.000`),
    updatedAt: at(`02T0${n % 10}:00:00.000`),
    __v: 0,
    ...overrides,
  };
}

/** A stored page banner of `target`. */
function page(n: number, target: string, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(pageId(n)),
    target,
    ...slotOne(`page-${n}`),
    createdAt: at(`03T0${n % 10}:00:00.000`),
    updatedAt: at(`04T0${n % 10}:00:00.000`),
    __v: 0,
    ...overrides,
  };
}

/** A stored legacy all-brand banner: no target, five slots of artwork. */
function legacy(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(legacyId(n)),
    ...slotOne(`legacy-${n}`),
    image_4: `${MEDIA}/banner/legacy-${n}-4.png`,
    createdAt: at(`05T0${n % 10}:00:00.000`),
    updatedAt: at(`06T0${n % 10}:00:00.000`),
    __v: 0,
    ...overrides,
  };
}

const idText = (value: unknown): unknown =>
  value instanceof Types.ObjectId ? value.toHexString() : value;

/** What a read answers for a stored row: every field, the defaults of the paths it lacks, the id as text. */
function answered(row: Row): Row {
  const defaults = Object.entries(READ_DEFAULTS).filter(
    ([key]) => row[key] === undefined,
  );
  return { ...Object.fromEntries(defaults), ...row, _id: idText(row._id) };
}

/**
 * A row as stored, compared the way a read shows it: the id as text, the
 * defaults of the paths it lacks applied, and no `__v`, which the store
 * keeps for itself.
 */
function asStored(row: Row): Row {
  const { __v: _version, ...rest } = answered(row);
  return rest;
}

/** The fields a write would leave on a row: the defined ones, null included. */
function definedOf(fields: BannerFields): Row {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
}

/** Runs a write and answers the clock's bounds around it. */
async function timed(run: () => Promise<unknown>): Promise<Window> {
  const from = Date.now();
  await run();
  return { from, to: Date.now() };
}

function expectWrittenWithin(value: unknown, window: Window): void {
  expect(value).toBeInstanceOf(Date);
  const ms = (value as Date).getTime();
  expect(ms).toBeGreaterThanOrEqual(window.from);
  expect(ms).toBeLessThanOrEqual(window.to);
}

/** The fields one write sets: a new link, a cleared image, a flag, and one left undefined. */
const FIELDS: BannerFields = {
  image_1: null,
  link_1: `${SHOP}/written/1`,
  link_kind_1: 'external',
  enabled_1: false,
  start_date_1: undefined,
  link_2: 'wallet',
  link_kind_2: 'app',
};

/** The keys a read answers for a row: its own, and the defaults it lacks. */
const keysOf = (row: Row) => Object.keys(answered(row));

export function describeAdminBannersPortContract(
  name: string,
  makeHarness: () => AdminBannersContractHarness,
): void {
  describe(`AdminBannersPort contract (${name})`, () => {
    const harness = makeHarness();
    let port: AdminBannersPort;

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    /** Asserts the store holds `before` with only the row of `id` changed by `fields`. */
    async function expectOnlyChanged(
      kind: BannerStore,
      before: Row[],
      id: string,
      fields: BannerFields,
      window: Window,
    ): Promise<void> {
      const after = await harness.stored(kind);
      expect(after.map(asStored)).toEqual(
        before.map((row) =>
          row._id === id
            ? asStored({
                ...row,
                ...definedOf(fields),
                updatedAt: expect.any(Date),
              })
            : asStored(row),
        ),
      );
      expectWrittenWithin(
        after.find((row) => row._id === id)?.updatedAt,
        window,
      );
    }

    /** Asserts the store holds `before` unchanged, then one inserted row. */
    async function expectInserted(
      kind: BannerStore,
      before: Row[],
      inserted: Row,
      window: Window,
    ): Promise<void> {
      const after = await harness.stored(kind);
      expect(after).toHaveLength(before.length + 1);
      expect(after.slice(0, before.length).map(asStored)).toEqual(
        before.map(asStored),
      );
      const row = after[before.length];
      expect(asStored(row)).toEqual(
        asStored({
          _id: expect.stringMatching(/^[0-9a-f]{24}$/),
          ...inserted,
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        }),
      );
      expectWrittenWithin(row.createdAt, window);
      expectWrittenWithin(row.updatedAt, window);
    }

    async function storedText(kind: BannerStore): Promise<Row[]> {
      return harness.stored(kind);
    }

    describe('homeBanner', () => {
      it('by market: answers that market only, past rows of other markets, a lower-case twin, an untagged and a null row stored first', async () => {
        await harness.store(
          'home',
          home(1, { market: 'MY' }),
          home(2, { market: 'TH' }),
          home(3, { market: 'sg' }),
          home(4),
          home(5, { market: null }),
          home(6, { market: 'SG' }),
        );
        await harness.store('page', page(1, 'all-shops', { market: 'SG' }));
        await harness.store('legacy', legacy(1, { market: 'SG' }));

        await expect(
          port.homeBanner({ by: 'market', market: 'SG' }),
        ).resolves.toEqual(answered(home(6, { market: 'SG' })));
      });

      it('by market: a market no row has answers null, with markets stored on both sides of it, a lower-case twin, an untagged and a null row', async () => {
        await harness.store(
          'home',
          home(1, { market: 'MY' }),
          home(2, { market: 'TH' }),
          home(3, { market: 'sg' }),
          home(4),
          home(5, { market: null }),
        );
        await harness.store('page', page(1, 'all-shops', { market: 'SG' }));
        await harness.store('legacy', legacy(1, { market: 'SG' }));

        await expect(
          port.homeBanner({ by: 'market', market: 'SG' }),
        ).resolves.toBeNull();
      });

      it('answers every stored field, one the schema does not name included, the defaults of the links and kinds the row lacks, and the id as text', async () => {
        const row = home(7, {
          market: 'TH',
          image_2: `${MEDIA}/banner/home-7-2.png`,
          link_kind_1: 'app',
          link_1: 'wallet',
          enabled_2: false,
          start_date: '2026-09-01',
          end_date: '2026-10-31',
          legacy_note: 'synthetic',
        });
        await harness.store('home', row);

        const read = await port.homeBanner({ by: 'market', market: 'TH' });
        expectExactPortRow(read, keysOf(row));
        expect(read).toEqual(answered(row));
      });

      it('untagged: answers the first stored row with no market, past market rows and a null row stored first, not the later one whose id sorts below it', async () => {
        await harness.store(
          'home',
          home(1, { market: 'TH' }),
          home(2, { market: null }),
          home(9),
          home(3),
        );
        await harness.store('page', page(1, 'all-shops'));
        await harness.store('legacy', legacy(1));

        await expect(port.homeBanner({ by: 'untagged' })).resolves.toEqual(
          answered(home(9)),
        );
      });

      it('untagged: answers null when every row has a market, a stored null included', async () => {
        await harness.store(
          'home',
          home(1, { market: 'TH' }),
          home(2, { market: null }),
          home(3, { market: 'VN' }),
        );
        await harness.store('page', page(1, 'all-shops'));
        await harness.store('legacy', legacy(1));

        await expect(port.homeBanner({ by: 'untagged' })).resolves.toBeNull();
      });

      it('by id: answers that row, a market row, past a twin stored first whose id sorts below it', async () => {
        await harness.store('home', home(2), home(5, { market: 'VN' }));

        await expect(
          port.homeBanner({ by: 'id', id: homeId(5) }),
        ).resolves.toEqual(answered(home(5, { market: 'VN' })));
      });

      it('by id: an id no row has answers null, with rows stored whose ids sort above it', async () => {
        await harness.store('home', home(2), home(5, { market: 'VN' }));

        await expect(
          port.homeBanner({ by: 'id', id: NO_SUCH_ID }),
        ).resolves.toBeNull();
      });
    });

    describe('writeHomeBanner', () => {
      const decoys = () => [
        home(1, { market: 'MY' }),
        home(2, { market: 'TH' }),
        home(3, { market: 'sg' }),
        home(4),
        home(5, { market: null }),
      ];

      it('by market: sets the fields on that market only, keeps its other fields, and inserts nothing', async () => {
        await harness.store('home', ...decoys(), home(6, { market: 'SG' }));
        const before = await storedText('home');

        const window = await timed(() =>
          port.writeHomeBanner({ by: 'market', market: 'SG' }, FIELDS),
        );

        await expectOnlyChanged('home', before, homeId(6), FIELDS, window);
      });

      it('by market: with no row of that market, inserts one holding the market and the fields, past every decoy', async () => {
        await harness.store('home', ...decoys(), home(7, { market: 'VN' }));
        const before = await storedText('home');

        const window = await timed(() =>
          port.writeHomeBanner({ by: 'market', market: 'SG' }, FIELDS),
        );

        await expectInserted(
          'home',
          before,
          { market: 'SG', ...definedOf(FIELDS) },
          window,
        );
      });

      it('untagged: sets the fields on the first stored untagged row only, past market rows and a null row stored first', async () => {
        await harness.store(
          'home',
          home(1, { market: 'TH' }),
          home(2, { market: null }),
          home(9),
          home(3),
        );
        const before = await storedText('home');

        const window = await timed(() =>
          port.writeHomeBanner({ by: 'untagged' }, FIELDS),
        );

        await expectOnlyChanged('home', before, homeId(9), FIELDS, window);
      });

      it('untagged: with no untagged row, inserts a row with no market and leaves the null row', async () => {
        await harness.store(
          'home',
          home(1, { market: 'TH' }),
          home(2, { market: null }),
        );
        const before = await storedText('home');

        const window = await timed(() =>
          port.writeHomeBanner({ by: 'untagged' }, FIELDS),
        );

        await expectInserted('home', before, definedOf(FIELDS), window);
        const after = await storedText('home');
        expect(after[before.length]).not.toHaveProperty('market');
      });

      it('by id: sets the fields on that row only, past a twin stored first whose id sorts below it', async () => {
        await harness.store('home', home(2), home(5, { market: 'VN' }));
        const before = await storedText('home');

        const window = await timed(() =>
          port.writeHomeBanner({ by: 'id', id: homeId(5) }, FIELDS),
        );

        await expectOnlyChanged('home', before, homeId(5), FIELDS, window);
      });

      it('by id: an id no row has inserts a row with that id, and the rows whose ids sort above it stay', async () => {
        await harness.store('home', home(2), home(5, { market: 'VN' }));
        const before = await storedText('home');

        const window = await timed(() =>
          port.writeHomeBanner({ by: 'id', id: NO_SUCH_ID }, FIELDS),
        );

        await expectInserted(
          'home',
          before,
          { _id: NO_SUCH_ID, ...definedOf(FIELDS) },
          window,
        );
      });

      it('a write the store refuses (a second row of one market) rejects and changes nothing', async () => {
        await harness.store('home', home(1, { market: 'TH' }), home(2));
        const before = await storedText('home');

        await expect(
          port.writeHomeBanner({ by: 'id', id: homeId(2) }, { market: 'TH' }),
        ).rejects.toBeDefined();

        expect((await storedText('home')).map(asStored)).toEqual(
          before.map(asStored),
        );
      });
    });

    describe('pageBanner', () => {
      it('by market: answers that target and market only, past another target in that market, the target in other markets, a lower-case twin and the target untagged, stored first', async () => {
        await harness.store(
          'page',
          page(1, 'product-discovery', { market: 'SG' }),
          page(2, 'all-shops', { market: 'MY' }),
          page(3, 'all-shops', { market: 'TH' }),
          page(4, 'all-shops', { market: 'sg' }),
          page(5, 'all-shops'),
          page(6, 'all-brands', { market: 'SG' }),
          page(7, 'all-shops', { market: 'SG' }),
        );
        await harness.store('home', home(1, { market: 'SG' }));
        await harness.store('legacy', legacy(1, { market: 'SG' }));

        await expect(
          port.pageBanner({ by: 'market', target: 'all-shops', market: 'SG' }),
        ).resolves.toEqual(answered(page(7, 'all-shops', { market: 'SG' })));
      });

      it('by market: a target and market no row has answers null, with targets and markets stored on both sides of it', async () => {
        await harness.store(
          'page',
          page(1, 'all-brands', { market: 'SG' }),
          page(2, 'product-discovery', { market: 'SG' }),
          page(3, 'all-shops', { market: 'MY' }),
          page(4, 'all-shops', { market: 'TH' }),
          page(5, 'all-shops', { market: 'sg' }),
          page(6, 'all-shops', { market: null }),
        );
        await harness.store('home', home(1, { market: 'SG' }));
        await harness.store('legacy', legacy(1, { market: 'SG' }));

        await expect(
          port.pageBanner({ by: 'market', target: 'all-shops', market: 'SG' }),
        ).resolves.toBeNull();
      });

      it('answers every stored field, the defaults of the links and kinds the row lacks, and the id as text', async () => {
        const row = page(8, 'all-brands', {
          market: 'VN',
          image_3: `${MEDIA}/banner/page-8-3.png`,
          link_3: `${SHOP}/page-8/3`,
          link_kind_3: 'external',
          enabled_3: true,
          legacy_note: 'synthetic',
        });
        await harness.store('page', row);

        const read = await port.pageBanner({
          by: 'market',
          target: 'all-brands',
          market: 'VN',
        });
        expectExactPortRow(read, keysOf(row));
        expect(read).toEqual(answered(row));
      });

      it("untagged: answers the target's row with no market, past its market rows and other targets' untagged rows stored first", async () => {
        await harness.store(
          'page',
          page(1, 'all-shops', { market: 'TH' }),
          page(2, 'all-brands'),
          page(3, 'product-discovery'),
          page(4, 'all-shops', { market: 'VN' }),
          page(9, 'all-shops'),
        );
        await harness.store('home', home(1));
        await harness.store('legacy', legacy(1));

        await expect(
          port.pageBanner({ by: 'untagged', target: 'all-shops' }),
        ).resolves.toEqual(answered(page(9, 'all-shops')));
      });

      it('untagged: answers null when the target has only a stored null market and market rows, and other targets are untagged', async () => {
        await harness.store(
          'page',
          page(1, 'all-brands'),
          page(2, 'all-shops', { market: null }),
          page(3, 'all-shops', { market: 'TH' }),
          page(4, 'product-discovery'),
        );
        await harness.store('home', home(1));
        await harness.store('legacy', legacy(1));

        await expect(
          port.pageBanner({ by: 'untagged', target: 'all-shops' }),
        ).resolves.toBeNull();
      });

      it('by id: answers that row, whatever its target, past a twin stored first whose id sorts below it', async () => {
        await harness.store(
          'page',
          page(2, 'all-shops', { market: 'VN' }),
          page(5, 'product-discovery', { market: 'TH' }),
        );

        await expect(
          port.pageBanner({ by: 'id', id: pageId(5) }),
        ).resolves.toEqual(
          answered(page(5, 'product-discovery', { market: 'TH' })),
        );
      });

      it('by id: an id no row has answers null, with rows stored whose ids sort above it', async () => {
        await harness.store(
          'page',
          page(2, 'all-shops', { market: 'VN' }),
          page(5, 'product-discovery', { market: 'TH' }),
        );

        await expect(
          port.pageBanner({ by: 'id', id: NO_SUCH_ID }),
        ).resolves.toBeNull();
      });
    });

    describe('writePageBanner', () => {
      const decoys = () => [
        page(1, 'product-discovery', { market: 'SG' }),
        page(2, 'all-shops', { market: 'MY' }),
        page(3, 'all-shops', { market: 'TH' }),
        page(4, 'all-shops', { market: 'sg' }),
        page(5, 'all-shops'),
        page(6, 'all-brands', { market: 'SG' }),
      ];

      it('by market: sets the fields on that target and market only, and inserts nothing', async () => {
        await harness.store(
          'page',
          ...decoys(),
          page(7, 'all-shops', { market: 'SG' }),
        );
        const before = await storedText('page');

        const window = await timed(() =>
          port.writePageBanner(
            { by: 'market', target: 'all-shops', market: 'SG' },
            FIELDS,
          ),
        );

        await expectOnlyChanged('page', before, pageId(7), FIELDS, window);
      });

      it('by market: with no row of that target and market, inserts one holding both and the fields, past every decoy', async () => {
        await harness.store('page', ...decoys());
        const before = await storedText('page');

        const window = await timed(() =>
          port.writePageBanner(
            { by: 'market', target: 'all-shops', market: 'SG' },
            FIELDS,
          ),
        );

        await expectInserted(
          'page',
          before,
          { target: 'all-shops', market: 'SG', ...definedOf(FIELDS) },
          window,
        );
      });

      it("untagged: sets the fields on the target's untagged row only, past its market rows and other targets' untagged rows stored first", async () => {
        await harness.store(
          'page',
          page(1, 'all-shops', { market: 'TH' }),
          page(2, 'all-brands'),
          page(3, 'product-discovery'),
          page(9, 'all-shops'),
        );
        const before = await storedText('page');

        const window = await timed(() =>
          port.writePageBanner({ by: 'untagged', target: 'all-shops' }, FIELDS),
        );

        await expectOnlyChanged('page', before, pageId(9), FIELDS, window);
      });

      it("untagged: with no untagged row of the target, inserts one holding the target and no market, past other targets' untagged rows", async () => {
        await harness.store(
          'page',
          page(1, 'all-shops', { market: 'TH' }),
          page(2, 'all-brands'),
          page(3, 'product-discovery'),
        );
        const before = await storedText('page');

        const window = await timed(() =>
          port.writePageBanner({ by: 'untagged', target: 'all-shops' }, FIELDS),
        );

        await expectInserted(
          'page',
          before,
          { target: 'all-shops', ...definedOf(FIELDS) },
          window,
        );
        const after = await storedText('page');
        expect(after[before.length]).not.toHaveProperty('market');
      });

      it('untagged: beside a stored null market of the target, the insert is refused: it rejects and changes nothing', async () => {
        await harness.store(
          'page',
          page(1, 'all-brands'),
          page(2, 'all-shops', { market: null }),
        );
        const before = await storedText('page');

        await expect(
          port.writePageBanner({ by: 'untagged', target: 'all-shops' }, FIELDS),
        ).rejects.toBeDefined();

        expect((await storedText('page')).map(asStored)).toEqual(
          before.map(asStored),
        );
      });

      it('by id: sets the fields on that row only, whatever its target, past a twin stored first whose id sorts below it', async () => {
        await harness.store(
          'page',
          page(2, 'all-shops', { market: 'VN' }),
          page(5, 'product-discovery', { market: 'TH' }),
        );
        const before = await storedText('page');

        const window = await timed(() =>
          port.writePageBanner({ by: 'id', id: pageId(5) }, FIELDS),
        );

        await expectOnlyChanged('page', before, pageId(5), FIELDS, window);
      });

      it('by id: an id no row has inserts a row with that id, and the rows whose ids sort above it stay', async () => {
        await harness.store(
          'page',
          page(2, 'all-shops', { market: 'VN' }),
          page(5, 'product-discovery', { market: 'TH' }),
        );
        const before = await storedText('page');

        const window = await timed(() =>
          port.writePageBanner(
            { by: 'id', id: NO_SUCH_ID },
            { target: 'all-brands', ...FIELDS },
          ),
        );

        await expectInserted(
          'page',
          before,
          { _id: NO_SUCH_ID, target: 'all-brands', ...definedOf(FIELDS) },
          window,
        );
      });
    });

    describe('legacyAllBrandBanner', () => {
      it('answers the first stored legacy row, a market row, with every field, the defaults it lacks and the id as text, not the later untagged one whose id sorts below it', async () => {
        const first = legacy(9, {
          market: 'VN',
          start_date: '2026-09-01',
          end_date: '',
        });
        await harness.store('legacy', first, legacy(3));
        await harness.store('home', home(1));
        await harness.store('page', page(1, 'all-brands'));

        const read = await port.legacyAllBrandBanner();
        expectExactPortRow(read, keysOf(first));
        expect(read).toEqual(answered(first));
      });

      it('answers the fields its schema does not name as stored, a target and a note, since the all-brands GET answers the row whole (#6868 review L1)', async () => {
        const first = legacy(8, {
          target: 'all-brands',
          legacy_note: 'synthetic',
        });
        await harness.store('legacy', first, legacy(2));
        await harness.store('page', page(2, 'all-brands'));

        const read = await port.legacyAllBrandBanner();
        expectExactPortRow(read, keysOf(first));
        expect(read).toEqual(answered(first));
        expect(read).toMatchObject({
          target: 'all-brands',
          legacy_note: 'synthetic',
        });
      });

      it('answers null when there is no legacy row, while home and page rows are stored', async () => {
        await harness.store('home', home(1));
        await harness.store('page', page(1, 'all-brands'));

        await expect(port.legacyAllBrandBanner()).resolves.toBeNull();
      });
    });

    describe('a store that is down', () => {
      const calls: Array<
        [string, (port: AdminBannersPort) => Promise<BannerRow | null | void>]
      > = [
        [
          'homeBanner by market',
          (p) => p.homeBanner({ by: 'market', market: 'TH' }),
        ],
        ['homeBanner untagged', (p) => p.homeBanner({ by: 'untagged' })],
        ['homeBanner by id', (p) => p.homeBanner({ by: 'id', id: homeId(1) })],
        [
          'writeHomeBanner',
          (p) => p.writeHomeBanner({ by: 'market', market: 'TH' }, FIELDS),
        ],
        [
          'pageBanner',
          (p) => p.pageBanner({ by: 'untagged', target: 'all-shops' }),
        ],
        [
          'writePageBanner',
          (p) =>
            p.writePageBanner({ by: 'untagged', target: 'all-shops' }, FIELDS),
        ],
        ['legacyAllBrandBanner', (p) => p.legacyAllBrandBanner()],
      ];

      it.each(calls)(
        '%s rejects, and does not throw at once',
        async (_label, call) => {
          const broken = harness.brokenPort();
          let answer: Promise<unknown> | undefined;
          expect(() => {
            answer = call(broken);
          }).not.toThrow();
          expect(answer).toBeInstanceOf(Promise);
          await expect(answer).rejects.toBeDefined();
        },
      );
    });
  });
}
