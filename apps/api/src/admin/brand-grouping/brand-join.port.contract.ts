import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  BrandJoinPort,
  NewJoin,
  ProgramAsRead,
  ProgramStatus,
} from './brand-join.port';

/**
 * The contract every `BrandJoinPort` adapter keeps (#6402 Part 38). In CI the
 * real MongoDB adapter runs it over in-memory models
 * (`brand-join.port.contract.fake.spec.ts`); a real replica set runs it with
 * `npm run test:mongo` (`brand-join.port.contract.mongo.spec.ts`), which also
 * pins the collection names and the indexes. Data is synthetic.
 *
 * - Every clause of every read, write and delete has a decoy: a row that
 *   differs from the wanted row in that clause alone, stored BEFORE it (a
 *   write acts on the first row it matches, so a dropped clause lands on the
 *   decoy). A by-id call also has twins whose ids differ in their last
 *   character, stored before the target, and probes with ids that sort below
 *   and above the stored rows.
 * - Each value of the Involve source list (`involve`, and no source: missing
 *   or null) finds a row through that value alone, and another partner's
 *   read finds neither of the others.
 * - A guarded write compares each field as read; a field read as none (null
 *   or left out) matches a program with no such field or a null one, and not
 *   an empty list, an empty text or false.
 * - A read answers the fields it names and no other: rows hold fields the
 *   projections leave out, and the exact keys of every row are asserted.
 * - A call that takes a transaction token runs in it: a write with the token
 *   is seen by a read with the token and not by a read without it, and is gone
 *   when the run throws; a write with `null` survives it.
 * - `createJoin` rejects with `DuplicateKeyError`, in a run (which then
 *   rejects after one attempt) and outside one.
 * - Every method rejects on a store that is down, and none throws at once.
 */
export interface BrandJoinContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): BrandJoinPort;
  /** A transaction port over the same stores. */
  transactions(): TransactionPort;
  /** Empties the four stores. */
  reset(): Promise<void>;
  /**
   * Writes rows exactly as given, outside the port, in the order given. A key
   * whose value is `undefined` is dropped first: the driver stores it as null
   * and a fake keeps no value, so a "no such field" row leaves the key out.
   */
  store(kind: JoinStore, ...rows: Row[]): Promise<void>;
  /** Writes rows inside the run of `tx`, outside the port: they commit with the run. */
  storeIn(tx: TransactionToken, kind: JoinStore, ...rows: Row[]): Promise<void>;
  /** Every row of a store as stored, read outside the port in the order stored, its ids as text at any depth. */
  stored(kind: JoinStore): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): BrandJoinPort;
  /** Optional Postgres flag: omit Mongoose `__v` on returned/stored rows. */
  readonly omitVersion?: boolean;
  /**
   * Optional Postgres flag (`0052` `brand_joins` stores `undone_by` and
   * `undone_at` as SQL `NULL` so unset fields are omitted).
   */
  readonly omitNullUndoneFields?: boolean;
  /**
   * Optional Postgres flags (`0033` `offers` has `bigint` `offer_id`, `text`
   * `brand_id`, and no `source_is_null` marker). Default to `true`.
   */
  readonly supportsBsonMixedIdShapes?: boolean;
  readonly supportsExplicitNullSource?: boolean;
}

export type JoinStore = 'offers' | 'brands' | 'joins' | 'routes';

type Row = Record<string, unknown>;
type Window = { from: number; to: number };

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const offerId = (n: number) => hexOf('6438a1', n);
const brandId = (n: number) => hexOf('6438b2', n);
const joinId = (n: number) => hexOf('6438c3', n);
const routeId = (n: number) => hexOf('6438d4', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const at = (day: number) =>
  new Date(`2026-11-${String(day).padStart(2, '0')}T05:00:00.000Z`);
const SEEDED = at(1);
const UNDONE_AT = at(20);
const ACTOR = { id: 'admin-1', label: 'ops@example.invalid' };
const ROLLBACK = new Error('the run is rolled back');

/** What a join reads of a campaign row. */
const CAMPAIGN_FIELDS = [
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'brand_id',
  'countries',
  'countries_iso',
  'is_global',
  'status',
  'disabled',
];
const BRAND_FIELDS = [
  'brand_name',
  'is_global',
  'default_country',
  'disabled',
  'switched_off',
];
const PROGRAM_FIELDS = [
  'brand_id',
  'status',
  'disabled',
  'countries',
  'countries_iso',
  'is_global',
];
const STATE_FIELDS = ['brand_id', 'status', 'disabled'];
const MARKET_FIELDS = ['countries', 'countries_iso'];

/**
 * A stored offer: an Involve campaign row in no brand, pending and hidden,
 * with fields the reads name and fields none of them names.
 */
function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(offerId(n)),
    source: 'involve',
    offer_id: 7000 + n,
    offer_name: `Synthetic Offer ${n}`,
    offer_name_display: `Offer ${n}`,
    countries: 'Thailand, Singapore',
    countries_iso: ['TH', 'SG'],
    is_global: false,
    status: 'pending_review',
    disabled: true,
    // No read names these.
    commission_store: 4.2,
    tracking_link: `https://shop.example.invalid/offer/${n}`,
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
    is_global: false,
    default_country: 'TH',
    disabled: false,
    switched_off: false,
    // The brand read does not name these.
    brand_slug: `synthetic_brand_${n}`,
    description: `stored description ${n}`,
    categories: [],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored join record, as a join writes it. */
function join(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(joinId(n)),
    request_id: `join-req-${n}`,
    payload_hash: `hash-${n}`,
    partner: 'involve',
    campaign_id: String(7000 + n),
    program_id: oid(offerId(1)),
    brand_id: oid(brandId(1)),
    brand_name: 'Synthetic Brand 1',
    countries: ['TH', 'SG'],
    program_before: {
      brand_id: null,
      status: 'pending_review',
      disabled: true,
    },
    status: 'joined',
    joined_by: ACTOR,
    joined_at: at(n),
    undone_by: null,
    undone_at: null,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored brand route: a route of a brand to a program in one country. */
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

/** A value with every ObjectId turned into its text, at any depth; undefined keys dropped. */
function textIds(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => textIds(item));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, textIds(item)]),
  );
}
const asRow = (row: Row): Row => textIds(row) as Row;
const rawRow = asRow;

/** The fields of a stored row a projection names, `_id` first, as a read answers them. */
function pick(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(
    Object.entries(asRow(row)).filter(
      ([key]) => key === '_id' || fields.includes(key),
    ),
  );
}

/** The program state a join or an Undo reads off a stored row. */
const asReadOf = (row: Row): ProgramAsRead => ({
  status: row.status,
  disabled: row.disabled,
  countries_iso: row.countries_iso,
  countries: row.countries,
  is_global: row.is_global,
});
const statusOf = (row: Row): ProgramStatus => ({
  status: row.status,
  disabled: row.disabled,
});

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

const GONE = Symbol('removed');

/**
 * The row a write left: `before` (as stored) with `changes` (a `GONE` value
 * removes the field) and an `updatedAt` stamped inside `window`, every other
 * field as it was.
 */
function expectWrittenImpl(
  after: Row | undefined,
  before: Row,
  changes: Record<string, unknown>,
  window: Window,
  opts?: { omitVersion?: boolean; omitNullUndoneFields?: boolean },
): void {
  expect(after).toBeDefined();
  const { updatedAt, ...rest } = after!;
  withinWindow(updatedAt, window);
  const expected: Row = { ...rawRow(before) };
  if (opts?.omitVersion) delete expected.__v;
  if (opts?.omitNullUndoneFields) {
    if (expected.undone_by === null) delete expected.undone_by;
    if (expected.undone_at === null) delete expected.undone_at;
  }
  if (opts?.omitVersion) delete expected.__v;
  if (opts?.omitNullUndoneFields) {
    if (expected.undone_by === null) delete expected.undone_by;
    if (expected.undone_at === null) delete expected.undone_at;
  }
  delete expected.updatedAt;
  for (const [key, value] of Object.entries(changes)) {
    if (value === GONE) delete expected[key];
    else expected[key] = value;
  }
  expect(rest).toEqual(expected);
}

/** A new join record as the service builds it, its ids as text. */
const NEW_JOIN: NewJoin = {
  request_id: 'join-new-1',
  payload_hash: 'hash-new-1',
  partner: 'involve',
  campaign_id: '7005',
  program_id: offerId(5),
  brand_id: brandId(5),
  brand_name: 'Synthetic Brand 5',
  countries: ['TH', 'SG'],
  program_before: { brand_id: null, status: 'pending_review', disabled: true },
  status: 'joined',
  joined_by: { id: 'admin-2', label: 'lead@example.invalid' },
  joined_at: at(10),
};

/**
 * Each field a guarded program write compares, with a stored value that
 * differs from the value read in that field alone.
 */
const GUARDS: Array<
  [label: string, field: string, read: unknown, now: unknown]
> = [
  ['status', 'status', 'pending_review', 'approved'],
  ['disabled', 'disabled', true, false],
  [
    'countries_iso (a code added)',
    'countries_iso',
    ['TH', 'SG'],
    ['TH', 'SG', 'VN'],
  ],
  [
    'countries_iso (the same codes in another order)',
    'countries_iso',
    ['TH', 'SG'],
    ['SG', 'TH'],
  ],
  [
    'countries',
    'countries',
    'Thailand, Singapore',
    'Thailand, Singapore, Vietnam',
  ],
  ['is_global', 'is_global', false, true],
];

/**
 * A field read as none, or as a value, against what a program can hold in
 * it: `LEFT_OUT` is a field the program row did not have. Each says whether
 * the write matches.
 */
const LEFT_OUT = Symbol('left out');
const NONE_CASES: Array<
  [field: string, read: unknown, now: unknown, matches: boolean]
> = [
  ['countries_iso', null, LEFT_OUT, true],
  ['countries_iso', null, null, true],
  ['countries_iso', null, [], false],
  ['countries_iso', [], [], true],
  ['countries_iso', [], LEFT_OUT, false],
  ['countries', null, LEFT_OUT, true],
  ['countries', null, null, true],
  ['countries', null, '', false],
  ['is_global', null, LEFT_OUT, true],
  ['is_global', null, null, true],
  ['is_global', null, false, false],
  ['is_global', false, LEFT_OUT, false],
  ['status', null, LEFT_OUT, true],
  ['status', null, null, true],
  ['status', null, '', false],
  ['disabled', null, LEFT_OUT, true],
  ['disabled', null, null, true],
  ['disabled', null, false, false],
];
const STATUS_NONE_CASES = NONE_CASES.filter(
  ([field]) => field === 'status' || field === 'disabled',
);

/** A program row holding `now` in `field` (or no such field). */
const holding = (row: Row, field: string, now: unknown): Row =>
  now === LEFT_OUT ? { ...row, [field]: undefined } : { ...row, [field]: now };

export function describeBrandJoinPortContract(
  name: string,
  makeHarness: () => BrandJoinContractHarness,
): void {
  describe(`BrandJoinPort contract (${name})`, () => {
    const harness = makeHarness();
    let port: BrandJoinPort;

    const normRow = (row: Row): Row => {
      let out = rawRow(row);
      if (harness.omitVersion) {
        const { __v: _v, ...rest } = out;
        out = rest;
      }
      if (harness.omitNullUndoneFields) {
        const copy = { ...out };
        if (copy.undone_by === null) delete copy.undone_by;
        if (copy.undone_at === null) delete copy.undone_at;
        out = copy;
      }
      return out;
    };
    const asRow = (row: Row): Row => normRow(row);
    const normKeys = (row: Row): string[] => Object.keys(normRow(row));
    const normDoneKeys = (row: Row): string[] => {
      const keys = Object.keys(row);
      return harness.omitVersion ? keys.filter((k) => k !== '__v') : keys;
    };
    const expectWritten = (
      after: Row | undefined,
      before: Row,
      changes: Record<string, unknown>,
      window: Window,
    ) => expectWrittenImpl(after, before, changes, window, harness);

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      harness.transactions().run(fn);
    const rowOf = async (kind: JoinStore, id: string) =>
      (await harness.stored(kind)).find((row) => row._id === id);
    const everything = async () => ({
      offers: await harness.stored('offers'),
      brands: await harness.stored('brands'),
      joins: await harness.stored('joins'),
      routes: await harness.stored('routes'),
    });

    // -------------------------------------------------------------------
    describe('join records', () => {
      it('[request_id] answers the join of that request id, whole, and no other; an unknown one answers null', async () => {
        await harness.store(
          'joins',
          join(1, { request_id: 'join-target-x' }),
          join(2, { request_id: 'JOIN-TARGET' }),
          join(3, { request_id: 'join-target' }),
          join(4, { request_id: 'join-target-2' }),
        );

        const found = await port.joinByRequest('join-target');

        expect(found).toEqual(normRow(join(3, { request_id: 'join-target' })));
        expectExactPortRow(found, normKeys(join(3)));
        await expect(port.joinByRequest('join-nobody')).resolves.toBeNull();
      });

      it('[_id] answers the join of that id, whole, and no other; unknown ids below and above answer null', async () => {
        await harness.store(
          'joins',
          join(4),
          join(6),
          join(5, {
            status: 'undone',
            undone_by: ACTOR,
            undone_at: UNDONE_AT,
          }),
          join(7),
        );

        const found = await port.joinById(joinId(5));

        expect(found).toEqual(
          normRow(
            join(5, {
              status: 'undone',
              undone_by: ACTOR,
              undone_at: UNDONE_AT,
            }),
          ),
        );
        expectExactPortRow(found, normDoneKeys(join(5)));
        await expect(port.joinById(joinId(1))).resolves.toBeNull();
        await expect(port.joinById(joinId(9))).resolves.toBeNull();
      });

      it('answers a record as stored: a field it lacks stays out', async () => {
        await harness.store(
          'joins',
          join(4, { undone_by: undefined, undone_at: undefined }),
        );

        const found = await port.joinById(joinId(4));

        expect(found).toEqual(
          normRow(join(4, { undone_by: undefined, undone_at: undefined })),
        );
        expect(found).not.toHaveProperty('undone_by');
        expect(found).not.toHaveProperty('undone_at');
      });
    });

    // -------------------------------------------------------------------
    describe('campaign rows', () => {
      it('[source] another partner answers its own row only: not Involve, not another partner, not a row with no source', async () => {
        await harness.store(
          'offers',
          offer(11, { source: 'optimise', offer_id: 8100 }),
          offer(12, { source: 'involve', offer_id: 8100 }),
          offer(13, { source: undefined, offer_id: 8100 }),
          offer(14, {
            source: 'accesstrade',
            offer_id: 8100,
            brand_id: oid(brandId(2)),
          }),
        );

        const rows = await port.campaignRows('accesstrade', 8100);

        expect(rows).toEqual([
          pick(
            offer(14, {
              source: 'accesstrade',
              offer_id: 8100,
              brand_id: oid(brandId(2)),
            }),
            CAMPAIGN_FIELDS,
          ),
        ]);
        expectExactPortRow(rows[0], ['_id', ...CAMPAIGN_FIELDS]);
      });

      it('[offer_id] answers the rows of that campaign id only, not of another id nor of the id as text', async () => {
        if (harness.supportsBsonMixedIdShapes === false) return;
        await harness.store(
          'offers',
          offer(21, { source: 'optimise', offer_id: 8201 }),
          offer(22, { source: 'optimise', offer_id: '8200' }),
          offer(23, { source: 'optimise', offer_id: 8200 }),
        );

        await expect(port.campaignRows('optimise', 8200)).resolves.toEqual([
          pick(
            offer(23, { source: 'optimise', offer_id: 8200 }),
            CAMPAIGN_FIELDS,
          ),
        ]);
      });

      it('[source $in: involve] for Involve, the synced row alone is found through the involve value', async () => {
        await harness.store(
          'offers',
          offer(31, { source: 'optimise', offer_id: 8300 }),
          offer(32, { source: 'involve', offer_id: 8300 }),
        );

        await expect(port.campaignRows('involve', 8300)).resolves.toEqual([
          pick(
            offer(32, { source: 'involve', offer_id: 8300 }),
            CAMPAIGN_FIELDS,
          ),
        ]);
      });

      it('[source $in: null] for Involve, a legacy row with no source field alone is found', async () => {
        await harness.store(
          'offers',
          offer(41, { source: 'accesstrade', offer_id: 8400 }),
          offer(42, { source: undefined, offer_id: 8400 }),
        );

        const rows = await port.campaignRows('involve', 8400);

        expect(rows).toEqual([
          pick(
            offer(42, { source: undefined, offer_id: 8400 }),
            CAMPAIGN_FIELDS,
          ),
        ]);
        expect(rows[0]).not.toHaveProperty('source');
      });

      it('[source $in: null] for Involve, a legacy row with a null source alone is found', async () => {
        await harness.store(
          'offers',
          offer(51, { source: 'optimise', offer_id: 8500 }),
          offer(52, { source: null, offer_id: 8500 }),
        );

        const expectedRow = pick(
          offer(52, { source: null, offer_id: 8500 }),
          CAMPAIGN_FIELDS,
        );
        if (harness.supportsExplicitNullSource === false) {
          delete expectedRow.source;
        }
        await expect(port.campaignRows('involve', 8500)).resolves.toEqual([
          expectedRow,
        ]);
      });

      it('answers both rows of an Involve campaign oldest first, whichever was stored first', async () => {
        // The legacy row is the newer: stored first, answered second.
        await harness.store(
          'offers',
          offer(62, { source: undefined, offer_id: 8600 }),
          offer(61, { source: 'involve', offer_id: 8600 }),
        );
        // The legacy row is the older: stored second, answered first.
        await harness.store(
          'offers',
          offer(72, { source: 'involve', offer_id: 8700 }),
          offer(71, { source: null, offer_id: 8700 }),
        );

        const expected71 = pick(
          offer(71, { source: null, offer_id: 8700 }),
          CAMPAIGN_FIELDS,
        );
        if (harness.supportsExplicitNullSource === false) {
          delete expected71.source;
        }
        await expect(port.campaignRows('involve', 8600)).resolves.toEqual([
          pick(
            offer(61, { source: 'involve', offer_id: 8600 }),
            CAMPAIGN_FIELDS,
          ),
          pick(
            offer(62, { source: undefined, offer_id: 8600 }),
            CAMPAIGN_FIELDS,
          ),
        ]);
        await expect(port.campaignRows('involve', 8700)).resolves.toEqual([
          expected71,
          pick(
            offer(72, { source: 'involve', offer_id: 8700 }),
            CAMPAIGN_FIELDS,
          ),
        ]);
      });

      it('answers no row for a campaign no partner row has', async () => {
        await harness.store('offers', offer(81, { offer_id: 8800 }));

        await expect(port.campaignRows('involve', 8801)).resolves.toEqual([]);
        await expect(port.campaignRows('optimise', 8800)).resolves.toEqual([]);
      });
    });

    // -------------------------------------------------------------------
    describe('brands', () => {
      it('[_id] answers the brand of that id with the fields a join checks, and no other; unknown ids answer null', async () => {
        await harness.store(
          'brands',
          brand(4),
          brand(6),
          brand(5, { is_global: true, disabled: true, switched_off: true }),
          brand(7),
        );

        const found = await port.brandById(brandId(5));

        expect(found).toEqual(
          pick(
            brand(5, { is_global: true, disabled: true, switched_off: true }),
            BRAND_FIELDS,
          ),
        );
        expectExactPortRow(found, ['_id', ...BRAND_FIELDS]);
        await expect(port.brandById(brandId(1))).resolves.toBeNull();
        await expect(port.brandById(brandId(9))).resolves.toBeNull();
      });

      it('answers a brand as stored: a field it lacks stays out', async () => {
        await harness.store(
          'brands',
          brand(4, { switched_off: undefined, default_country: undefined }),
        );

        await expect(port.brandById(brandId(4))).resolves.toEqual({
          _id: brandId(4),
          brand_name: 'Synthetic Brand 4',
          is_global: false,
          disabled: false,
        });
      });
    });

    // -------------------------------------------------------------------
    describe('programs of a brand', () => {
      it('[brand_id] answers the offers of that brand, each once, with their countries only', async () => {
        await harness.store(
          'offers',
          offer(11, { brand_id: oid(brandId(4)) }),
          offer(12),
          offer(13, { brand_id: null }),
          ...(harness.supportsBsonMixedIdShapes === false
            ? []
            : [offer(14, { brand_id: brandId(5) })]),
          offer(15, { brand_id: oid(brandId(5)) }),
          offer(16, { brand_id: oid(brandId(6)) }),
          offer(17, {
            brand_id: oid(brandId(5)),
            countries: undefined,
            countries_iso: undefined,
          }),
        );

        const rows = await port.programsOfBrand(brandId(5));

        expect(byId(rows)).toEqual([
          pick(offer(15), MARKET_FIELDS),
          { _id: offerId(17) },
        ]);
        for (const row of rows) {
          expectExactPortRow(row, Object.keys(row));
          expect(
            Object.keys(row).every((key) =>
              ['_id', ...MARKET_FIELDS].includes(key),
            ),
          ).toBe(true);
        }
        await expect(port.programsOfBrand(brandId(8))).resolves.toEqual([]);
      });
    });

    // -------------------------------------------------------------------
    describe('a program by id', () => {
      it('[_id] answers the offer of that id with the fields Undo checks, and no other; unknown ids answer null', async () => {
        await harness.store(
          'offers',
          offer(4),
          offer(6),
          offer(5, { brand_id: oid(brandId(3)), status: 'approved' }),
          offer(7),
        );

        const found = await port.programById(offerId(5));

        expect(found).toEqual(
          pick(
            offer(5, { brand_id: oid(brandId(3)), status: 'approved' }),
            PROGRAM_FIELDS,
          ),
        );
        expectExactPortRow(found, ['_id', ...PROGRAM_FIELDS]);
        await expect(port.programById(offerId(1))).resolves.toBeNull();
        await expect(port.programById(offerId(9))).resolves.toBeNull();
      });
    });

    // -------------------------------------------------------------------
    describe('routes to a program', () => {
      it('[brand_id AND integration_id] counts the routes of that brand to that program, in every country, and no other', async () => {
        await harness.store(
          'routes',
          route(1, 4, 5),
          route(2, 5, 4),
          route(3, 5, 6),
          route(4, 6, 5),
          route(5, 5, 5, 'TH'),
          route(6, 5, 5, 'SG'),
        );

        await expect(
          port.countRoutesToProgram(brandId(5), offerId(5), null),
        ).resolves.toBe(2);
        await expect(
          port.countRoutesToProgram(brandId(4), offerId(5), null),
        ).resolves.toBe(1);
        await expect(
          port.countRoutesToProgram(brandId(5), offerId(9), null),
        ).resolves.toBe(0);
      });

      it('in a run, counts the routes the run wrote with its token, and not without it; they are gone when the run throws', async () => {
        await harness.store('routes', route(5, 5, 5, 'TH'));

        await expect(
          run(async (tx) => {
            await harness.storeIn(tx, 'routes', route(6, 5, 5, 'SG'));
            expect(
              await port.countRoutesToProgram(brandId(5), offerId(5), tx),
            ).toBe(2);
            expect(
              await port.countRoutesToProgram(brandId(5), offerId(5), null),
            ).toBe(1);
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);
        await expect(
          port.countRoutesToProgram(brandId(5), offerId(5), null),
        ).resolves.toBe(1);
      });
    });

    // -------------------------------------------------------------------
    describe('program state', () => {
      it("[_id] answers that offer's brand, status and switch only; unknown ids answer null", async () => {
        await harness.store(
          'offers',
          offer(4, { brand_id: oid(brandId(4)) }),
          offer(6, { brand_id: oid(brandId(6)) }),
          offer(5, {
            brand_id: oid(brandId(5)),
            status: 'approved',
            disabled: false,
          }),
        );

        const found = await port.programState(offerId(5), null);

        expect(found).toEqual({
          _id: offerId(5),
          brand_id: brandId(5),
          status: 'approved',
          disabled: false,
        });
        expectExactPortRow(found, ['_id', ...STATE_FIELDS]);
        await expect(port.programState(offerId(1), null)).resolves.toBeNull();
        await expect(port.programState(offerId(9), null)).resolves.toBeNull();
      });

      it("in a run, answers the run's own write with its token, and the stored row without it", async () => {
        await harness.store('offers', offer(5));

        await expect(
          run(async (tx) => {
            await port.claimProgram(
              offerId(5),
              brandId(3),
              asReadOf(offer(5)),
              tx,
            );
            expect(await port.programState(offerId(5), tx)).toEqual({
              _id: offerId(5),
              brand_id: brandId(3),
              status: 'pending_review',
              disabled: true,
            });
            expect(await port.programState(offerId(5), null)).toEqual({
              _id: offerId(5),
              status: 'pending_review',
              disabled: true,
            });
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);
      });
    });

    // -------------------------------------------------------------------
    describe('claimProgram', () => {
      it('[_id AND brand_id null AND as read] puts that program, and no other, in the brand; only brand_id changes', async () => {
        await harness.store('offers', offer(4), offer(6), offer(5));

        const [claimed, window] = await timed(() =>
          port.claimProgram(offerId(5), brandId(9), asReadOf(offer(5)), null),
        );

        expect(claimed).toBe(true);
        expectWritten(
          await rowOf('offers', offerId(5)),
          offer(5),
          { brand_id: brandId(9) },
          window,
        );
        expect(await rowOf('offers', offerId(4))).toEqual(asRow(offer(4)));
        expect(await rowOf('offers', offerId(6))).toEqual(asRow(offer(6)));
      });

      it('[brand_id null] a program in a brand is not claimed; one whose brand is null is', async () => {
        await harness.store(
          'offers',
          offer(4, { brand_id: oid(brandId(3)) }),
          offer(5, { brand_id: null }),
        );
        const before = await everything();

        await expect(
          port.claimProgram(offerId(4), brandId(9), asReadOf(offer(4)), null),
        ).resolves.toBe(false);
        expect(await everything()).toEqual(before);

        const [claimed, window] = await timed(() =>
          port.claimProgram(offerId(5), brandId(9), asReadOf(offer(5)), null),
        );
        expect(claimed).toBe(true);
        expectWritten(
          await rowOf('offers', offerId(5)),
          offer(5, { brand_id: null }),
          { brand_id: brandId(9) },
          window,
        );
      });

      it.each(GUARDS)(
        '[%s] a program no longer as read is not claimed, and nothing is written',
        async (_label, field, read, now) => {
          await harness.store('offers', offer(5, { [field]: now }));
          const before = await everything();

          await expect(
            port.claimProgram(
              offerId(5),
              brandId(9),
              { ...asReadOf(offer(5)), [field]: read },
              null,
            ),
          ).resolves.toBe(false);
          expect(await everything()).toEqual(before);
        },
      );

      it.each(NONE_CASES)(
        '[%s] read as %j against a program holding %p: matches is %p',
        async (field, read, now, matched) => {
          const row = holding(offer(5), field, now);
          await harness.store('offers', row);
          const asRead = { ...asReadOf(offer(5)), [field]: read };

          await expect(
            port.claimProgram(offerId(5), brandId(9), asRead, null),
          ).resolves.toBe(matched);
          const after = await rowOf('offers', offerId(5));
          if (matched) expect(after?.brand_id).toBe(brandId(9));
          else expect(after).toEqual(asRow(row));
        },
      );

      it('a field left out of what was read matches as none, as null does', async () => {
        await harness.store(
          'offers',
          offer(5, {
            countries: undefined,
            countries_iso: undefined,
            is_global: undefined,
          }),
        );
        const asRead: ProgramAsRead = {
          status: 'pending_review',
          disabled: true,
        };

        await expect(
          port.claimProgram(offerId(5), brandId(9), asRead, null),
        ).resolves.toBe(true);
      });

      it('a field left out of what was read does not match a program that now holds a value in it', async () => {
        await harness.store('offers', offer(5));
        const before = await everything();
        const asRead: ProgramAsRead = {
          status: 'pending_review',
          disabled: true,
        };

        await expect(
          port.claimProgram(offerId(5), brandId(9), asRead, null),
        ).resolves.toBe(false);
        expect(await everything()).toEqual(before);
      });

      it('with the token, the claim is in the run: seen with the token, not without it, and gone when the run throws', async () => {
        await harness.store('offers', offer(5));

        await expect(
          run(async (tx) => {
            expect(
              await port.claimProgram(
                offerId(5),
                brandId(9),
                asReadOf(offer(5)),
                tx,
              ),
            ).toBe(true);
            expect((await port.programState(offerId(5), tx))?.brand_id).toBe(
              brandId(9),
            );
            expect(
              await port.programState(offerId(5), null),
            ).not.toHaveProperty('brand_id');
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);
        expect(await rowOf('offers', offerId(5))).toEqual(asRow(offer(5)));
      });

      it('with null inside a run, the claim is outside it and survives the run throwing', async () => {
        await harness.store('offers', offer(5));

        await expect(
          run(async () => {
            await port.claimProgram(
              offerId(5),
              brandId(9),
              asReadOf(offer(5)),
              null,
            );
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);
        expect((await rowOf('offers', offerId(5)))?.brand_id).toBe(brandId(9));
      });
    });

    // -------------------------------------------------------------------
    describe('holdCampaignRow', () => {
      it("[_id AND brand_id null] touches that row's updatedAt, and nothing else of it or of any other row", async () => {
        await harness.store('offers', offer(4), offer(6), offer(5));

        const [held, window] = await timed(() =>
          port.holdCampaignRow(offerId(5), null),
        );

        expect(held).toBe(true);
        expectWritten(await rowOf('offers', offerId(5)), offer(5), {}, window);
        expect(await rowOf('offers', offerId(4))).toEqual(asRow(offer(4)));
        expect(await rowOf('offers', offerId(6))).toEqual(asRow(offer(6)));
      });

      it('[brand_id null] a row in a brand is not held; one whose brand is null is', async () => {
        await harness.store(
          'offers',
          offer(4, { brand_id: oid(brandId(3)) }),
          offer(5, { brand_id: null }),
        );
        const before = await everything();

        await expect(port.holdCampaignRow(offerId(4), null)).resolves.toBe(
          false,
        );
        expect(await everything()).toEqual(before);
        await expect(port.holdCampaignRow(offerId(5), null)).resolves.toBe(
          true,
        );
      });

      it('with the token, the hold is in the run and gone when it throws; with null it stays', async () => {
        await harness.store('offers', offer(4), offer(5));

        await expect(
          run(async (tx) => {
            expect(await port.holdCampaignRow(offerId(4), tx)).toBe(true);
            expect(await port.holdCampaignRow(offerId(5), null)).toBe(true);
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);
        expect(await rowOf('offers', offerId(4))).toEqual(asRow(offer(4)));
        expect((await rowOf('offers', offerId(5)))?.updatedAt).not.toEqual(
          SEEDED,
        );
      });
    });

    // -------------------------------------------------------------------
    describe('touchLiveBrand', () => {
      it("[_id AND disabled not true] touches that brand's updatedAt, and nothing else of it or of any other brand", async () => {
        await harness.store('brands', brand(4), brand(6), brand(5));

        const [touched, window] = await timed(() =>
          port.touchLiveBrand(brandId(5), null),
        );

        expect(touched).toBe(true);
        expectWritten(await rowOf('brands', brandId(5)), brand(5), {}, window);
        expect(await rowOf('brands', brandId(4))).toEqual(asRow(brand(4)));
        expect(await rowOf('brands', brandId(6))).toEqual(asRow(brand(6)));
      });

      it.each([
        ['switched off (disabled true)', true, false],
        ['on (disabled false)', false, true],
        ['with no disabled field', LEFT_OUT, true],
        ['with a null disabled', null, true],
      ] as const)(
        '[disabled not true] a brand %s: touched is %p',
        async (_label, now, touched) => {
          const row = holding(brand(5), 'disabled', now);
          await harness.store('brands', row);

          await expect(port.touchLiveBrand(brandId(5), null)).resolves.toBe(
            touched,
          );
          if (!touched)
            expect(await rowOf('brands', brandId(5))).toEqual(asRow(row));
        },
      );

      it('with the token, the touch is in the run and gone when it throws; with null it stays', async () => {
        await harness.store('brands', brand(4), brand(5));

        await expect(
          run(async (tx) => {
            expect(await port.touchLiveBrand(brandId(4), tx)).toBe(true);
            expect(await port.touchLiveBrand(brandId(5), null)).toBe(true);
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);
        expect(await rowOf('brands', brandId(4))).toEqual(asRow(brand(4)));
        expect((await rowOf('brands', brandId(5)))?.updatedAt).not.toEqual(
          SEEDED,
        );
      });
    });

    // -------------------------------------------------------------------
    describe('createJoin', () => {
      it('stores the record with the fields the store adds and answers its id, which reads it back whole', async () => {
        const [id, window] = await timed(() => port.createJoin(NEW_JOIN, null));

        expect(id).toMatch(/^[0-9a-f]{24}$/);
        const [stored] = await harness.stored('joins');
        const { createdAt, updatedAt, ...rest } = stored;
        withinWindow(createdAt, window);
        expect(updatedAt).toEqual(createdAt);
        expect(rest).toEqual({
          _id: id,
          ...NEW_JOIN,
          ...(harness.omitNullUndoneFields
            ? {}
            : { undone_by: null, undone_at: null }),
          ...(harness.omitVersion ? {} : { __v: 0 }),
        });
        const read = await port.joinById(id);
        expect(read).toEqual(stored);
        expectExactPortRow(read, Object.keys(stored));
        await expect(port.joinByRequest(NEW_JOIN.request_id)).resolves.toEqual(
          stored,
        );
      });

      it('stores records of other request ids side by side', async () => {
        await harness.store('joins', join(1));

        await port.createJoin(NEW_JOIN, null);
        await port.createJoin({ ...NEW_JOIN, request_id: 'join-new-2' }, null);

        expect(
          (await harness.stored('joins')).map((row) => row.request_id),
        ).toEqual(['join-req-1', 'join-new-1', 'join-new-2']);
      });

      it('rejects with DuplicateKeyError for a second record of one request id, outside a run, and stores nothing', async () => {
        await harness.store(
          'joins',
          join(1, { request_id: NEW_JOIN.request_id }),
        );
        const before = await everything();

        const outcome = await Promise.allSettled([
          settle(() => port.createJoin(NEW_JOIN, null)),
        ]);

        expect(outcome[0].status).toBe('rejected');
        expect((outcome[0] as PromiseRejectedResult).reason).toBeInstanceOf(
          DuplicateKeyError,
        );
        expect(await everything()).toEqual(before);
      });

      it('in a run, a duplicate ends the run after one attempt with DuplicateKeyError, and nothing the run wrote is kept', async () => {
        await harness.store(
          'joins',
          join(1, { request_id: NEW_JOIN.request_id }),
        );
        await harness.store('offers', offer(5));
        const before = await everything();
        let attempts = 0;

        const outcome = await Promise.allSettled([
          run(async (tx) => {
            attempts += 1;
            await port.claimProgram(
              offerId(5),
              brandId(5),
              asReadOf(offer(5)),
              tx,
            );
            await port.createJoin(NEW_JOIN, tx);
          }),
        ]);

        expect(attempts).toBe(1);
        expect((outcome[0] as PromiseRejectedResult).reason).toBeInstanceOf(
          DuplicateKeyError,
        );
        expect(await everything()).toEqual(before);
      });

      it('in a run, a duplicate poisons the token: a later call on it rejects at once with the same error, and the run rejects with it even when fn swallows both', async () => {
        await harness.store(
          'joins',
          join(1, { request_id: NEW_JOIN.request_id }),
        );
        await harness.store('offers', offer(5));
        const before = await everything();
        let attempts = 0;
        let first: unknown;
        let second: unknown;

        const outcome = await Promise.allSettled([
          run(async (tx) => {
            attempts += 1;
            first = await port.createJoin(NEW_JOIN, tx).then(
              () => 'created',
              (error: unknown) => error,
            );
            second = await port
              .claimProgram(offerId(5), brandId(5), asReadOf(offer(5)), tx)
              .then(
                () => 'claimed',
                (error: unknown) => error,
              );
            return 'swallowed';
          }),
        ]);

        expect(attempts).toBe(1);
        expect(first).toBeInstanceOf(DuplicateKeyError);
        expect(second).toBe(first);
        expect(outcome[0].status).toBe('rejected');
        expect((outcome[0] as PromiseRejectedResult).reason).toBe(first);
        expect(await everything()).toEqual(before);
      });

      it('with the token, the record is in the run and gone when it throws; with null it stays', async () => {
        await expect(
          run(async (tx) => {
            await port.createJoin(NEW_JOIN, tx);
            await port.createJoin(
              { ...NEW_JOIN, request_id: 'join-outside' },
              null,
            );
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);

        expect(
          (await harness.stored('joins')).map((row) => row.request_id),
        ).toEqual(['join-outside']);
      });
    });

    // -------------------------------------------------------------------
    describe('releaseProgram', () => {
      const inBrand = (n: number, overrides: Row = {}) =>
        offer(n, { brand_id: oid(brandId(3)), ...overrides });

      it('[_id AND brand_id AND as read] takes that program, and no other, out of the brand; only brand_id goes', async () => {
        await harness.store('offers', inBrand(4), inBrand(6), inBrand(5));

        const [released, window] = await timed(() =>
          port.releaseProgram(
            offerId(5),
            brandId(3),
            asReadOf(inBrand(5)),
            null,
          ),
        );

        expect(released).toBe(true);
        expectWritten(
          await rowOf('offers', offerId(5)),
          inBrand(5),
          { brand_id: GONE },
          window,
        );
        expect(await rowOf('offers', offerId(4))).toEqual(asRow(inBrand(4)));
        expect(await rowOf('offers', offerId(6))).toEqual(asRow(inBrand(6)));
      });

      it.each([
        ['in another brand', oid(brandId(4))],
        ['in no brand', LEFT_OUT],
        ['with a null brand', null],
        ...(harness.supportsBsonMixedIdShapes === false
          ? []
          : ([['with the brand id as text', brandId(3)]] as const)),
      ] as const)(
        '[brand_id] a program %s is not released',
        async (_label, now) => {
          await harness.store('offers', holding(inBrand(5), 'brand_id', now));
          const before = await everything();

          await expect(
            port.releaseProgram(
              offerId(5),
              brandId(3),
              asReadOf(inBrand(5)),
              null,
            ),
          ).resolves.toBe(false);
          expect(await everything()).toEqual(before);
        },
      );

      it.each(GUARDS)(
        '[%s] a program no longer as read is not released, and nothing is written',
        async (_label, field, read, now) => {
          await harness.store('offers', inBrand(5, { [field]: now }));
          const before = await everything();

          await expect(
            port.releaseProgram(
              offerId(5),
              brandId(3),
              { ...asReadOf(inBrand(5)), [field]: read },
              null,
            ),
          ).resolves.toBe(false);
          expect(await everything()).toEqual(before);
        },
      );

      it.each(NONE_CASES)(
        '[%s] read as %j against a program holding %p: matches is %p',
        async (field, read, now, matched) => {
          const row = holding(inBrand(5), field, now);
          await harness.store('offers', row);
          const asRead = { ...asReadOf(inBrand(5)), [field]: read };

          await expect(
            port.releaseProgram(offerId(5), brandId(3), asRead, null),
          ).resolves.toBe(matched);
          const after = await rowOf('offers', offerId(5));
          if (matched) expect(after).not.toHaveProperty('brand_id');
          else expect(after).toEqual(asRow(row));
        },
      );

      it('a field left out of what was read matches as none: not a program that holds a value in it, and a program that has none', async () => {
        await harness.store(
          'offers',
          inBrand(4),
          inBrand(5, {
            countries: undefined,
            countries_iso: undefined,
            is_global: undefined,
          }),
        );
        const asRead: ProgramAsRead = {
          status: 'pending_review',
          disabled: true,
        };

        await expect(
          port.releaseProgram(offerId(4), brandId(3), asRead, null),
        ).resolves.toBe(false);
        expect(await rowOf('offers', offerId(4))).toEqual(asRow(inBrand(4)));
        await expect(
          port.releaseProgram(offerId(5), brandId(3), asRead, null),
        ).resolves.toBe(true);
      });

      it('with the token, the release is in the run and gone when it throws; with null it stays', async () => {
        await harness.store('offers', inBrand(4), inBrand(5));

        await expect(
          run(async (tx) => {
            expect(
              await port.releaseProgram(
                offerId(4),
                brandId(3),
                asReadOf(inBrand(4)),
                tx,
              ),
            ).toBe(true);
            expect(await port.programState(offerId(4), null)).toHaveProperty(
              'brand_id',
              brandId(3),
            );
            expect(
              await port.releaseProgram(
                offerId(5),
                brandId(3),
                asReadOf(inBrand(5)),
                null,
              ),
            ).toBe(true);
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);
        expect(await rowOf('offers', offerId(4))).toEqual(asRow(inBrand(4)));
        expect(await rowOf('offers', offerId(5))).not.toHaveProperty(
          'brand_id',
        );
      });
    });

    // -------------------------------------------------------------------
    describe('markJoinUndone', () => {
      it('[_id AND status joined] marks that record undone and answers it as it is then; no other record changes', async () => {
        await harness.store('joins', join(4), join(6), join(5));
        const by = { id: 'admin-9', label: 'undo@example.invalid' };

        const [done, window] = await timed(() =>
          port.markJoinUndone(joinId(5), by, UNDONE_AT, null),
        );

        const after = await rowOf('joins', joinId(5));
        expectWritten(
          after,
          join(5),
          { status: 'undone', undone_by: by, undone_at: UNDONE_AT },
          window,
        );
        expect(done).toEqual(after);
        expectExactPortRow(done, normDoneKeys(join(5)));
        expect(await rowOf('joins', joinId(4))).toEqual(asRow(join(4)));
        expect(await rowOf('joins', joinId(6))).toEqual(asRow(join(6)));
      });

      it('[status joined] answers null, writing nothing, for a record already undone, and for one that is not there', async () => {
        await harness.store(
          'joins',
          join(5, { status: 'undone', undone_by: ACTOR, undone_at: at(3) }),
        );
        const before = await everything();

        await expect(
          port.markJoinUndone(joinId(5), ACTOR, UNDONE_AT, null),
        ).resolves.toBeNull();
        await expect(
          port.markJoinUndone(joinId(1), ACTOR, UNDONE_AT, null),
        ).resolves.toBeNull();
        expect(await everything()).toEqual(before);
      });

      it('with the token, the mark is in the run and gone when it throws; with null it stays', async () => {
        await harness.store('joins', join(4), join(5));

        await expect(
          run(async (tx) => {
            expect(
              await port.markJoinUndone(joinId(4), ACTOR, UNDONE_AT, tx),
            ).not.toBeNull();
            expect((await port.joinById(joinId(4)))?.status).toBe('joined');
            expect(
              await port.markJoinUndone(joinId(5), ACTOR, UNDONE_AT, null),
            ).not.toBeNull();
            throw ROLLBACK;
          }),
        ).rejects.toBe(ROLLBACK);
        expect(await rowOf('joins', joinId(4))).toEqual(asRow(join(4)));
        expect((await rowOf('joins', joinId(5)))?.status).toBe('undone');
      });
    });

    // -------------------------------------------------------------------
    describe('put-backs after a legacy failure', () => {
      const inBrand = (n: number, overrides: Row = {}) =>
        offer(n, { brand_id: oid(brandId(3)), ...overrides });

      it('unclaimProgram [_id AND brand_id AND status AND disabled] takes that program, and no other, out of the brand', async () => {
        await harness.store('offers', inBrand(4), inBrand(6), inBrand(5));

        const [done, window] = await timed(() =>
          port.unclaimProgram(offerId(5), brandId(3), statusOf(inBrand(5))),
        );

        expect(done).toBe(true);
        expectWritten(
          await rowOf('offers', offerId(5)),
          inBrand(5),
          { brand_id: GONE },
          window,
        );
        expect(await rowOf('offers', offerId(4))).toEqual(asRow(inBrand(4)));
        expect(await rowOf('offers', offerId(6))).toEqual(asRow(inBrand(6)));
      });

      it.each([
        ['in another brand', 'brand_id', oid(brandId(4))],
        ['in no brand', 'brand_id', LEFT_OUT],
        ['approved since', 'status', 'approved'],
        ['switched on since', 'disabled', false],
      ] as const)(
        'unclaimProgram leaves a program %s as it is',
        async (_label, field, now) => {
          await harness.store('offers', holding(inBrand(5), field, now));
          const before = await everything();

          await expect(
            port.unclaimProgram(offerId(5), brandId(3), statusOf(inBrand(5))),
          ).resolves.toBe(false);
          expect(await everything()).toEqual(before);
        },
      );

      it.each(STATUS_NONE_CASES)(
        'unclaimProgram [%s] read as %j against a program holding %p: matches is %p',
        async (field, read, now, matched) => {
          await harness.store('offers', holding(inBrand(5), field, now));

          await expect(
            port.unclaimProgram(offerId(5), brandId(3), {
              ...statusOf(inBrand(5)),
              [field]: read,
            }),
          ).resolves.toBe(matched);
        },
      );

      it('unclaimProgram compares the brand, status and switch only: a program whose countries changed since is still put back', async () => {
        await harness.store(
          'offers',
          inBrand(5, {
            countries_iso: ['TH', 'SG', 'VN'],
            countries: 'Vietnam',
            is_global: true,
          }),
        );

        await expect(
          port.unclaimProgram(offerId(5), brandId(3), statusOf(inBrand(5))),
        ).resolves.toBe(true);
      });

      it('discardJoin [_id] deletes that record and no other; an unknown id deletes nothing', async () => {
        await harness.store('joins', join(4), join(6), join(5));

        await port.discardJoin(joinId(1));
        expect((await harness.stored('joins')).map((row) => row._id)).toEqual([
          joinId(4),
          joinId(6),
          joinId(5),
        ]);
        await port.discardJoin(joinId(5));
        expect(await harness.stored('joins')).toEqual([
          asRow(join(4)),
          asRow(join(6)),
        ]);
      });

      it('reclaimProgram [_id AND brand_id null AND status AND disabled] puts that program, and no other, back in the brand', async () => {
        await harness.store(
          'offers',
          offer(4),
          offer(6),
          offer(5, { brand_id: null }),
        );

        const [done, window] = await timed(() =>
          port.reclaimProgram(offerId(5), brandId(3), statusOf(offer(5))),
        );

        expect(done).toBe(true);
        expectWritten(
          await rowOf('offers', offerId(5)),
          offer(5, { brand_id: null }),
          { brand_id: brandId(3) },
          window,
        );
        expect(await rowOf('offers', offerId(4))).toEqual(asRow(offer(4)));
        expect(await rowOf('offers', offerId(6))).toEqual(asRow(offer(6)));
      });

      it.each([
        ['in a brand again', 'brand_id', oid(brandId(4))],
        ['approved since', 'status', 'approved'],
        ['switched on since', 'disabled', false],
      ] as const)(
        'reclaimProgram leaves a program %s as it is',
        async (_label, field, now) => {
          await harness.store('offers', holding(offer(5), field, now));
          const before = await everything();

          await expect(
            port.reclaimProgram(offerId(5), brandId(3), statusOf(offer(5))),
          ).resolves.toBe(false);
          expect(await everything()).toEqual(before);
        },
      );

      it.each(STATUS_NONE_CASES)(
        'reclaimProgram [%s] read as %j against a program holding %p: matches is %p',
        async (field, read, now, matched) => {
          await harness.store('offers', holding(offer(5), field, now));

          await expect(
            port.reclaimProgram(offerId(5), brandId(3), {
              ...statusOf(offer(5)),
              [field]: read,
            }),
          ).resolves.toBe(matched);
        },
      );

      it('reopenJoin [_id] marks that record joined again and removes who undid it and when; no other record changes', async () => {
        const undone = (n: number) =>
          join(n, { status: 'undone', undone_by: ACTOR, undone_at: at(3) });
        await harness.store('joins', undone(4), undone(6), undone(5));

        const [, window] = await timed(() => port.reopenJoin(joinId(5)));

        expectWritten(
          await rowOf('joins', joinId(5)),
          undone(5),
          { status: 'joined', undone_by: GONE, undone_at: GONE },
          window,
        );
        expect(await rowOf('joins', joinId(4))).toEqual(asRow(undone(4)));
        expect(await rowOf('joins', joinId(6))).toEqual(asRow(undone(6)));
        await port.reopenJoin(joinId(1));
        expect(await rowOf('joins', joinId(4))).toEqual(asRow(undone(4)));
      });
    });

    // -------------------------------------------------------------------
    describe('an id that is not text', () => {
      it('rejects, none throws at once, and nothing is written: a record with no id never reaches the store as a made-up id', async () => {
        await harness.store('offers', offer(5, { brand_id: oid(brandId(3)) }));
        await harness.store('joins', join(5));
        const before = await everything();
        const calls: Array<[string, () => Promise<unknown>]> = [
          ['joinById', () => port.joinById(null as never)],
          ['brandById', () => port.brandById(undefined as never)],
          ['programsOfBrand', () => port.programsOfBrand(null as never)],
          ['programById', () => port.programById(undefined as never)],
          [
            'countRoutesToProgram',
            () => port.countRoutesToProgram(null as never, offerId(5), null),
          ],
          ['programState', () => port.programState(12345 as never, null)],
          [
            'releaseProgram',
            () =>
              port.releaseProgram(
                offerId(5),
                null as never,
                asReadOf(offer(5)),
                null,
              ),
          ],
          [
            'reclaimProgram',
            () =>
              port.reclaimProgram(
                offerId(5),
                undefined as never,
                statusOf(offer(5)),
              ),
          ],
          [
            'markJoinUndone',
            () => port.markJoinUndone(null as never, ACTOR, UNDONE_AT, null),
          ],
          ['reopenJoin', () => port.reopenJoin(undefined as never)],
          [
            'createJoin',
            () =>
              port.createJoin({ ...NEW_JOIN, brand_id: null as never }, null),
          ],
        ];

        const outcomes = await Promise.allSettled(
          calls.map(([, call]) => settle(call)),
        );

        expect(
          outcomes.map((outcome, index) => [calls[index][0], outcome.status]),
        ).toEqual(calls.map(([method]) => [method, 'rejected']));
        expect(await everything()).toEqual(before);
      });
    });

    describe('a store that is down', () => {
      it('every method rejects, none throws at once, and a refused create is no duplicate', async () => {
        const broken = harness.brokenPort();
        const calls: Array<[string, () => Promise<unknown>]> = [
          ['joinByRequest', () => broken.joinByRequest('join-req-1')],
          ['joinById', () => broken.joinById(joinId(1))],
          ['campaignRows', () => broken.campaignRows('involve', 7001)],
          ['brandById', () => broken.brandById(brandId(1))],
          ['programsOfBrand', () => broken.programsOfBrand(brandId(1))],
          ['programById', () => broken.programById(offerId(1))],
          [
            'countRoutesToProgram',
            () => broken.countRoutesToProgram(brandId(1), offerId(1), null),
          ],
          ['programState', () => broken.programState(offerId(1), null)],
          [
            'claimProgram',
            () =>
              broken.claimProgram(
                offerId(1),
                brandId(1),
                asReadOf(offer(1)),
                null,
              ),
          ],
          ['holdCampaignRow', () => broken.holdCampaignRow(offerId(1), null)],
          ['touchLiveBrand', () => broken.touchLiveBrand(brandId(1), null)],
          ['createJoin', () => broken.createJoin(NEW_JOIN, null)],
          [
            'releaseProgram',
            () =>
              broken.releaseProgram(
                offerId(1),
                brandId(1),
                asReadOf(offer(1)),
                null,
              ),
          ],
          [
            'markJoinUndone',
            () => broken.markJoinUndone(joinId(1), ACTOR, UNDONE_AT, null),
          ],
          [
            'unclaimProgram',
            () =>
              broken.unclaimProgram(offerId(1), brandId(1), statusOf(offer(1))),
          ],
          ['discardJoin', () => broken.discardJoin(joinId(1))],
          [
            'reclaimProgram',
            () =>
              broken.reclaimProgram(offerId(1), brandId(1), statusOf(offer(1))),
          ],
          ['reopenJoin', () => broken.reopenJoin(joinId(1))],
        ];

        const outcomes = await Promise.allSettled(
          calls.map(([, call]) => settle(call)),
        );

        expect(
          outcomes.map((outcome, index) => [calls[index][0], outcome.status]),
        ).toEqual(calls.map(([method]) => [method, 'rejected']));
        for (const outcome of outcomes) {
          const reason = (outcome as PromiseRejectedResult).reason as Error;
          expect(String(reason?.message)).not.toMatch(/threw at once/);
          expect(reason).not.toBeInstanceOf(DuplicateKeyError);
        }
      });
    });
  });
}
