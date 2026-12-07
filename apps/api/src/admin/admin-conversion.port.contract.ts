import { Types } from 'mongoose';

import {
  expectPlainRow,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';

import type {
  AdminConversionPort,
  ConversionListFee,
} from './admin-conversion.port';
import {
  mainConversionExportPipeline,
  mainConversionPagePipeline,
} from './testing/admin-conversion-main-pipelines';

/**
 * The contract every `AdminConversionPort` adapter keeps (#6405 Part 32b,
 * the list and export reads). In CI the real MongoDB adapter runs it over
 * in-memory models (`admin-conversion.port.contract.fake.spec.ts`); a real
 * replica set runs it with `npm run test:mongo`
 * (`admin-conversion.port.contract.mongo.spec.ts`). Data is synthetic.
 *
 * - Every read stores a decoy its filter must miss, and the rows of a sorted
 *   read are stored oldest first, so a dropped filter or sort changes the
 *   answer. Rows that share a `datetime_conversion` are compared as a set.
 * - The joined reads (`conversionPage`, `conversionExportRows`) are compared
 *   with the answer of main's own pipeline over the same rows
 *   (`aggregateOutsidePort`), and the member cashback each row gets is
 *   pinned by number: an offer of the conversion's own source and id caps
 *   it, a same-id offer of another network does not, and a conversion with
 *   no offer keeps the global cap.
 * - The counts count by the aggregate's uncast `$match` (a Conversion ID as
 *   text counts nothing), and the `find` reads and `countCreatedConversions`
 *   cast their filter (the same text finds the row).
 * - Every method rejects on a store that is down with the store's own
 *   error, and none throws at once. The summary count sends the time limit
 *   it is given and gives up at it.
 */
export interface AdminConversionContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminConversionPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: AdminConversionStore, ...rows: Row[]): Promise<void>;
  /** Runs a pipeline over the conversions outside the port, as main's own aggregate. */
  aggregateOutsidePort(pipeline: unknown[]): Promise<Row[]>;
  /** A port whose database fails every read. */
  brokenPort(): AdminConversionPort;
  /**
   * Asserts that `error` is the error the broken store's read failed with,
   * unchanged: not a wrapper or a new error in its place.
   */
  expectStoreError(error: unknown): void;
  /**
   * A port whose conversions take over 6 seconds of server time to read (six
   * rows, a second each), so a read bounded at 5 seconds stops.
   */
  slowPort(): AdminConversionPort;
  /**
   * A port over the stores `reset` empties, and the `maxTimeMS` of every
   * aggregate it sends (`undefined` for an aggregate with none), in order.
   */
  recordingPort(): {
    port: AdminConversionPort;
    maxTimeMSSent(): Array<number | undefined>;
  };
}

export type AdminConversionStore = 'conversions' | 'offers';

type Row = Record<string, unknown>;

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const oid = (hex: string) => new Types.ObjectId(hex);
const conversionKey = (n: number) => oid(hexOf('64053b', n));
const offerKey = (n: number) => oid(hexOf('64053c', n));
/** A stored `conversion_id`: a plain safe integer, as ingest stores it. */
const conversionId = (n: number) => 640_532_000 + n;

/** 1 to 30 November 2026, 12:00 Bangkok: after the default Max cap start. */
const NOV = (day: number) =>
  new Date(`2026-11-${String(day).padStart(2, '0')}T05:00:00.000Z`);
const STAMPED = new Date('2026-12-01T05:00:00.000Z');
const PAID_ONLY_FROM = new Date('2026-10-01T00:00:00.000Z');

/** The fee the list prices with: GoGoCash keeps 20%, the global cap is 300. */
const FEE: ConversionListFee = { system: 20, max_cap: 300 };

/**
 * A stored Involve conversion with every column the list projects, a `raw`
 * with the two fields the list reads from it and two it does not, and fields
 * the list does not project.
 */
function conversion(n: number, overrides: Row = {}): Row {
  return {
    _id: conversionKey(n),
    conversion_id: conversionId(n),
    offer_id: 7_000 + n,
    offer_name: `Synthetic Shop ${n}`,
    merchant_id: `synthetic-merchant-${n}`,
    source: 'involve',
    conversion_status: 'pending',
    datetime_conversion: NOV(n),
    payout: 1_000,
    sale_amount: 20_000 + n,
    base_payout: 900,
    bonus_payout: 100,
    currency: 'THB',
    market: 'TH',
    adv_sub1: `adv1-${n}`,
    adv_sub2: `ORDER-${n}`,
    adv_sub3: `adv3-${n}`,
    adv_sub4: `adv4-${n}`,
    adv_sub5: `adv5-${n}`,
    aff_sub1: `user_id:64053d00000000000000000${n % 10}`,
    aff_sub2: `aff2-${n}`,
    aff_sub3: `aff3-${n}`,
    aff_sub4: `aff4-${n}`,
    aff_sub5: `aff5-${n}`,
    affiliate_remarks: `remark ${n}`,
    flag_reason: `flag ${n}`,
    raw: {
      original_conversion_status: 'approved',
      release_refused_reason: `refused ${n}`,
      source: 'involve',
      admin_email: `synthetic-admin-${n}@example.test`,
    },
    original_currency: 'VND',
    original_sale_amount: 500_000 + n,
    original_payout: 25_000,
    original_base_payout: 22_000,
    original_bonus_payout: 3_000,
    ingest_fx_rate: 0.0013,
    ingest_fx_at: NOV(n),
    ingest_fx_source: 'synthetic-rates',
    ingest_fx_bot_day: '2026-11-01',
    ingest_fx_last_good: false,
    add_point: 10 + n,
    payoutNew: 1,
    catalog_policy_resolved: false,
    partner_reversal_open_at: NOV(28),
    partner_status: 'paid',
    partner_paid_at: NOV(27),
    user_id: new Types.ObjectId('64053d000000000000000001'),
    createdAt: STAMPED,
    updatedAt: STAMPED,
    __v: 0,
    ...overrides,
  };
}

/** A conversion with only the fields ingest always sets: every optional column absent. */
function bareConversion(n: number, overrides: Row = {}): Row {
  return {
    _id: conversionKey(n),
    conversion_id: conversionId(n),
    offer_id: 7_000 + n,
    conversion_status: 'pending',
    datetime_conversion: NOV(n),
    payout: 1_000,
    ...overrides,
  };
}

/** A catalogue offer: `offer_id` and `source` are its identity, `max_cap` the shop cap. */
function offer(n: number, offerId: number, overrides: Row = {}): Row {
  return {
    _id: offerKey(n),
    offer_id: offerId,
    offer_name: `Synthetic Offer ${n}`,
    source: 'involve',
    max_cap: 50,
    ...overrides,
  };
}

/** Every key a page row keeps of a full `conversion(n)`. */
const PAGE_KEYS = [
  '_id',
  'conversion_id',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'affiliate_remarks',
  'base_payout',
  'bonus_payout',
  'conversion_status',
  'flag_reason',
  'original_conversion_status',
  'release_refused_reason',
  'currency',
  'datetime_conversion',
  'merchant_id',
  'offer_id',
  'offer_name',
  'payout',
  'sale_amount',
  'market',
  'original_currency',
  'original_sale_amount',
  'original_payout',
  'original_base_payout',
  'original_bonus_payout',
  'ingest_fx_rate',
  'ingest_fx_at',
  'ingest_fx_source',
  'ingest_fx_bot_day',
  'ingest_fx_last_good',
  'add_point',
  'payoutNew',
  'catalog_policy_resolved',
  'admin_partner_reversal_open_at',
].sort();

/** The ids of rows, as hex text, in the order answered. */
const idsOf = (rows: readonly Row[]) =>
  rows.map((row) => (row._id as Types.ObjectId).toHexString());
const hex = (n: number) => conversionKey(n).toHexString();

/** The member cashback of each row, by its `conversion_id`. */
const payoutNewById = (rows: readonly Row[]) =>
  Object.fromEntries(
    rows.map((row) => [String(row.conversion_id), row.payoutNew]),
  );

/**
 * The error a call rejects with. A call that answers instead, even with an
 * error object, fails here: `{ rejected: false, answer }` is not
 * `{ rejected: true }`.
 */
async function rejection(pending: Promise<unknown>): Promise<unknown> {
  const outcome = await pending.then(
    (answer: unknown) => ({ rejected: false, answer, error: undefined }),
    (error: unknown) => ({ rejected: true, answer: undefined, error }),
  );
  expect(outcome).toMatchObject({ rejected: true });
  return outcome.error;
}

/** The environment switches the payout stages read when a call is built. */
const PAYOUT_SWITCHES = [
  'MAX_CAP_ENFORCE_FROM',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
  'CASHBACK_LOCK_ENABLED',
] as const;

/** Runs `fn` with an environment variable set, then restores it. */
async function withEnv<T>(
  name: string,
  value: string,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = process.env[name];
  process.env[name] = value;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  }
}

export function describeAdminConversionPortContract(
  name: string,
  harness: () => AdminConversionContractHarness,
): void {
  describe(`AdminConversionPort contract: ${name}`, () => {
    let h: AdminConversionContractHarness;

    // Every case starts with the payout switches unset (their documented
    // defaults), whatever the process inherited; a case that needs one sets
    // it with `withEnv`.
    let savedSwitches: Record<string, string | undefined> = {};
    beforeEach(() => {
      savedSwitches = Object.fromEntries(
        PAYOUT_SWITCHES.map((key) => [key, process.env[key]]),
      );
      for (const key of PAYOUT_SWITCHES) delete process.env[key];
    });
    afterEach(() => {
      for (const [key, value] of Object.entries(savedSwitches)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** Is the call a function that rejects, never one that throws at once? */
    const rejectsLater = (call: () => Promise<unknown>) => {
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = call();
      }).not.toThrow();
      return rejection(pending!);
    };

    describe('conversionPage', () => {
      const PENDING = { conversion_status: 'pending' };

      it('answers an empty list when no conversion matches the filter', async () => {
        await h.store(
          'conversions',
          conversion(1, { conversion_status: 'approved' }),
        );
        await expect(
          h.port().conversionPage(PENDING, { skip: 0, limit: 10 }, FEE, null),
        ).resolves.toEqual([]);
      });

      it('answers the matching rows newest first, skip passed and limit kept, as main does', async () => {
        // Stored oldest first; the newest row is a decoy of another status.
        await h.store(
          'conversions',
          conversion(1),
          conversion(2),
          conversion(3),
          conversion(4),
          conversion(5, { conversion_status: 'approved' }),
        );

        const rows = await h
          .port()
          .conversionPage(PENDING, { skip: 1, limit: 2 }, FEE, null);

        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual([hex(3), hex(2)]);
        expect(rows).toStrictEqual(
          await h.aggregateOutsidePort(
            mainConversionPagePipeline(PENDING, 1, 2, FEE, null),
          ),
        );
      });

      it('answers one row for a limit of one and none for a skip past the end', async () => {
        await h.store('conversions', conversion(1), conversion(2));
        const port = h.port();

        expect(
          idsOf(
            await port.conversionPage(
              PENDING,
              { skip: 0, limit: 1 },
              FEE,
              null,
            ),
          ),
        ).toEqual([hex(2)]);
        await expect(
          port.conversionPage(PENDING, { skip: 2, limit: 10 }, FEE, null),
        ).resolves.toEqual([]);
      });

      it('answers rows that share a datetime_conversion, in either order', async () => {
        await h.store(
          'conversions',
          conversion(1),
          conversion(2, { datetime_conversion: NOV(9) }),
          conversion(3, { datetime_conversion: NOV(9) }),
        );

        const rows = await h
          .port()
          .conversionPage(PENDING, { skip: 0, limit: 10 }, FEE, null);

        expect(new Set(idsOf(rows.slice(0, 2)))).toEqual(
          new Set([hex(2), hex(3)]),
        );
        expect(idsOf(rows.slice(2))).toEqual([hex(1)]);
      });

      it("caps each row's member cashback by the offer of its own source and id, not a same-id offer of another network", async () => {
        await h.store(
          'conversions',
          // Involve 7001 joins the Involve offer (cap 50); Optimise 7001 the
          // Optimise offer (cap 40); a legacy row with no source reads as
          // Involve; 7004 has no offer and keeps the global cap (300).
          conversion(1, { offer_id: 7_001 }),
          conversion(2, { offer_id: 7_001, source: 'optimise' }),
          bareConversion(3, { offer_id: 7_001 }),
          conversion(4, { offer_id: 7_004 }),
        );
        await h.store(
          'offers',
          offer(1, 7_001, { source: 'optimise', max_cap: 40 }),
          offer(2, 7_001, { max_cap: 50 }),
          offer(3, 7_004, { source: 'accesstrade', max_cap: 7 }),
        );

        const rows = await h
          .port()
          .conversionPage(PENDING, { skip: 0, limit: 10 }, FEE, null);

        expect(payoutNewById(rows)).toEqual({
          [conversionId(1)]: 50,
          [conversionId(2)]: 40,
          [conversionId(3)]: 50,
          [conversionId(4)]: 300,
        });
        expect(rows).toStrictEqual(
          await h.aggregateOutsidePort(
            mainConversionPagePipeline(PENDING, 0, 10, FEE, null),
          ),
        );
      });

      it('prices with the fee it is given: its percentage and its global cap', async () => {
        await h.store(
          'conversions',
          conversion(1, { payout: 100 }),
          conversion(2, { offer_id: 7_999 }),
        );
        const port = h.port();

        const asked = await port.conversionPage(
          PENDING,
          { skip: 0, limit: 10 },
          { system: 30, max_cap: 500 },
          null,
        );
        const usual = await port.conversionPage(
          PENDING,
          { skip: 0, limit: 10 },
          FEE,
          null,
        );

        expect(payoutNewById(asked)).toEqual({
          [conversionId(1)]: 70,
          [conversionId(2)]: 500,
        });
        expect(payoutNewById(usual)).toEqual({
          [conversionId(1)]: 80,
          [conversionId(2)]: 300,
        });
      });

      it('caps only from MAX_CAP_ENFORCE_FROM, read when the page is read', async () => {
        await h.store('conversions', conversion(1, { offer_id: 7_999 }));

        const rows = await withEnv(
          'MAX_CAP_ENFORCE_FROM',
          '2026-12-31T00:00:00.000Z',
          () =>
            h.port().conversionPage(PENDING, { skip: 0, limit: 10 }, FEE, null),
        );

        expect(payoutNewById(rows)).toEqual({ [conversionId(1)]: 800 });
      });

      it('keeps the list columns, the two raw fields and the take-back marker, and nothing else', async () => {
        await h.store('conversions', conversion(1));

        const [row] = await h
          .port()
          .conversionPage(PENDING, { skip: 0, limit: 10 }, FEE, null);

        expectPlainRow(row);
        expect(Object.keys(row).sort()).toEqual(PAGE_KEYS);
        expect(row).toMatchObject({
          _id: conversionKey(1),
          original_conversion_status: 'approved',
          release_refused_reason: 'refused 1',
          admin_partner_reversal_open_at: NOV(28),
          datetime_conversion: NOV(1),
          catalog_policy_resolved: true,
          payoutNew: 300,
        });
        expect(row._id).toBeInstanceOf(Types.ObjectId);
      });

      it('leaves out each field a legacy row lacks, never a null', async () => {
        await h.store('conversions', bareConversion(1));

        const [row] = await h
          .port()
          .conversionPage(PENDING, { skip: 0, limit: 10 }, FEE, null);

        expect(row).toStrictEqual({
          _id: conversionKey(1),
          conversion_id: conversionId(1),
          offer_id: 7_001,
          conversion_status: 'pending',
          datetime_conversion: NOV(1),
          payout: 1_000,
          payoutNew: 300,
          catalog_policy_resolved: true,
        });
      });

      it('adds the paid-only facts only when paidOnlyFrom is set', async () => {
        await h.store('conversions', conversion(1));
        const port = h.port();

        const [withFacts] = await port.conversionPage(
          PENDING,
          { skip: 0, limit: 10 },
          FEE,
          PAID_ONLY_FROM,
        );
        const [without] = await port.conversionPage(
          PENDING,
          { skip: 0, limit: 10 },
          FEE,
          null,
        );

        expect(withFacts.admin_paid_only).toStrictEqual({
          conversion_status: 'pending',
          source: 'involve',
          offer_name: 'Synthetic Shop 1',
          datetime_conversion: NOV(1),
          partner_status: 'paid',
          partner_paid_at: NOV(27),
          partner_reversal_open_at: NOV(28),
        });
        expect(without).not.toHaveProperty('admin_paid_only');
        expect(withFacts).toStrictEqual({
          ...without,
          admin_paid_only: withFacts.admin_paid_only,
        });
      });

      it("rejects on a failing store with the store's own error instead of answering an empty list", async () => {
        h.expectStoreError(
          await rejectsLater(() =>
            h
              .brokenPort()
              .conversionPage(PENDING, { skip: 0, limit: 10 }, FEE, null),
          ),
        );
      });
    });

    describe('countConversions', () => {
      it('answers zero, not a missing count, when no conversion matches', async () => {
        await h.store('conversions', conversion(1));
        await expect(
          h.port().countConversions({ conversion_status: 'approved' }),
        ).resolves.toBe(0);
      });

      it('counts the conversions that match, not the decoy', async () => {
        await h.store(
          'conversions',
          conversion(1),
          conversion(2, { conversion_status: 'approved' }),
          conversion(3),
        );
        await expect(
          h.port().countConversions({ conversion_status: 'pending' }),
        ).resolves.toBe(2);
      });

      it('counts by the uncast $match: a Conversion ID as text counts nothing', async () => {
        await h.store('conversions', conversion(1));
        const port = h.port();

        await expect(
          port.countConversions({ conversion_id: String(conversionId(1)) }),
        ).resolves.toBe(0);
        await expect(
          port.countConversions({ conversion_id: conversionId(1) }),
        ).resolves.toBe(1);
      });

      it('sends no time limit', async () => {
        const { port, maxTimeMSSent } = h.recordingPort();
        await port.countConversions({ conversion_status: 'pending' });
        expect(maxTimeMSSent()).toEqual([undefined]);
      });

      it("rejects on a failing store with the store's own error instead of answering zero", async () => {
        h.expectStoreError(
          await rejectsLater(() =>
            h.brokenPort().countConversions({ conversion_status: 'pending' }),
          ),
        );
      });
    });

    describe('countConversionsInFrame', () => {
      it('answers zero when no conversion matches, and the count when some do', async () => {
        await h.store(
          'conversions',
          conversion(1),
          conversion(2, { conversion_status: 'approved' }),
        );
        const port = h.port();

        await expect(
          port.countConversionsInFrame(
            { conversion_status: 'rejected' },
            5_000,
          ),
        ).resolves.toBe(0);
        await expect(
          port.countConversionsInFrame(
            { conversion_status: 'approved' },
            5_000,
          ),
        ).resolves.toBe(1);
      });

      it('counts by the uncast $match: a Conversion ID as text counts nothing', async () => {
        await h.store('conversions', conversion(1));
        await expect(
          h
            .port()
            .countConversionsInFrame(
              { conversion_id: String(conversionId(1)) },
              5_000,
            ),
        ).resolves.toBe(0);
      });

      it('sends the time limit it is given as the aggregate maxTimeMS', async () => {
        const { port, maxTimeMSSent } = h.recordingPort();
        await port.countConversionsInFrame(
          { conversion_status: 'pending' },
          5_000,
        );
        await port.countConversionsInFrame(
          { conversion_status: 'pending' },
          4_321,
        );
        expect(maxTimeMSSent()).toEqual([5_000, 4_321]);
      });

      it('gives up and rejects with the time-limit error once the read has run for its limit', async () => {
        const error = await rejection(
          h.slowPort().countConversionsInFrame({}, 5_000),
        );
        expect(isMaxTimeMSExpired(error)).toBe(true);
      });

      it("rejects on a failing store with the store's own error instead of answering zero", async () => {
        h.expectStoreError(
          await rejectsLater(() =>
            h
              .brokenPort()
              .countConversionsInFrame({ conversion_status: 'pending' }, 5_000),
          ),
        );
      });
    });

    describe('conversionExportRows', () => {
      const PENDING = { conversion_status: 'pending' };

      it('answers an empty list when no conversion matches the filter', async () => {
        await h.store(
          'conversions',
          conversion(1, { conversion_status: 'approved' }),
        );
        await expect(
          h.port().conversionExportRows(PENDING, 3, FEE),
        ).resolves.toEqual([]);
      });

      it('answers at most limit rows, newest first, cut to the export fields and priced, as main does', async () => {
        await h.store(
          'conversions',
          conversion(1, { offer_id: 7_001 }),
          conversion(2, { offer_id: 7_002, payout: 100 }),
          conversion(3, { offer_id: 7_003 }),
          conversion(4, { conversion_status: 'approved' }),
        );
        await h.store('offers', offer(1, 7_003, { max_cap: 60 }));

        const rows = await h.port().conversionExportRows(PENDING, 2, FEE);

        expectPlainRow(rows);
        expect(rows).toStrictEqual([
          {
            conversion_id: conversionId(3),
            datetime_conversion: NOV(3),
            offer_name: 'Synthetic Shop 3',
            offer_id: 7_003,
            merchant_id: 'synthetic-merchant-3',
            market: 'TH',
            aff_sub1: 'user_id:64053d000000000000000003',
            adv_sub1: 'adv1-3',
            adv_sub2: 'ORDER-3',
            adv_sub3: 'adv3-3',
            adv_sub4: 'adv4-3',
            currency: 'THB',
            sale_amount: 20_003,
            payout: 1_000,
            payoutNew: 60,
            conversion_status: 'pending',
          },
          {
            conversion_id: conversionId(2),
            datetime_conversion: NOV(2),
            offer_name: 'Synthetic Shop 2',
            offer_id: 7_002,
            merchant_id: 'synthetic-merchant-2',
            market: 'TH',
            aff_sub1: 'user_id:64053d000000000000000002',
            adv_sub1: 'adv1-2',
            adv_sub2: 'ORDER-2',
            adv_sub3: 'adv3-2',
            adv_sub4: 'adv4-2',
            currency: 'THB',
            sale_amount: 20_002,
            payout: 100,
            payoutNew: 80,
            conversion_status: 'pending',
          },
        ]);
        expect(rows).toStrictEqual(
          await h.aggregateOutsidePort(
            mainConversionExportPipeline(PENDING, 2, FEE),
          ),
        );
      });

      it('answers every matching row when limit is one past them (the cap plus one)', async () => {
        await h.store(
          'conversions',
          conversion(1),
          conversion(2),
          conversion(3),
        );
        const port = h.port();

        await expect(
          port.conversionExportRows(PENDING, 4, FEE),
        ).resolves.toHaveLength(3);
        await expect(
          port.conversionExportRows(PENDING, 3, FEE),
        ).resolves.toHaveLength(3);
        expect(
          (await port.conversionExportRows(PENDING, 1, FEE)).map(
            (row) => row.conversion_id,
          ),
        ).toEqual([conversionId(3)]);
      });

      it('prices with the fee it is given, and caps only from MAX_CAP_ENFORCE_FROM', async () => {
        await h.store('conversions', conversion(1, { offer_id: 7_999 }));
        const port = h.port();

        const [asked] = await port.conversionExportRows(PENDING, 3, {
          system: 30,
          max_cap: 500,
        });
        const [uncapped] = await withEnv(
          'MAX_CAP_ENFORCE_FROM',
          '2026-12-31T00:00:00.000Z',
          () => port.conversionExportRows(PENDING, 3, FEE),
        );

        expect(asked.payoutNew).toBe(500);
        expect(uncapped.payoutNew).toBe(800);
      });

      it('leaves out each export field a legacy row lacks, never a null', async () => {
        await h.store('conversions', bareConversion(1));
        await expect(
          h.port().conversionExportRows(PENDING, 3, FEE),
        ).resolves.toStrictEqual([
          {
            conversion_id: conversionId(1),
            datetime_conversion: NOV(1),
            offer_id: 7_001,
            payout: 1_000,
            payoutNew: 300,
            conversion_status: 'pending',
          },
        ]);
      });

      it("rejects on a failing store with the store's own error instead of answering an empty list", async () => {
        h.expectStoreError(
          await rejectsLater(() =>
            h.brokenPort().conversionExportRows(PENDING, 3, FEE),
          ),
        );
      });
    });

    describe('findConversionsByIds', () => {
      it('answers an empty list when no conversion matches', async () => {
        await h.store('conversions', conversion(1));
        await expect(
          h.port().findConversionsByIds({
            conversion_id: { $in: [conversionId(9)] },
          }),
        ).resolves.toEqual([]);
      });

      it('answers each matching row whole as stored, newest first, not the decoy', async () => {
        const first = conversion(1);
        const decoy = conversion(2);
        const third = conversion(3, { market: 'VN' });
        await h.store('conversions', first, decoy, third);

        const rows = await h.port().findConversionsByIds({
          conversion_id: { $in: [conversionId(1), conversionId(3)] },
        });

        expectPlainRow(rows);
        expect(rows).toStrictEqual([third, first]);
        expect(rows[0]._id).toBeInstanceOf(Types.ObjectId);
      });

      it('applies every clause of the filter: a scope clause leaves out a row of another market', async () => {
        await h.store(
          'conversions',
          conversion(1, { market: 'TH' }),
          conversion(2, { market: 'VN' }),
        );
        const rows = await h.port().findConversionsByIds({
          conversion_id: { $in: [conversionId(1), conversionId(2)] },
          market: { $in: ['VN'] },
        });
        expect(idsOf(rows)).toEqual([hex(2)]);
      });

      it('casts the filter to the schema: a Conversion ID as text finds the stored number', async () => {
        await h.store('conversions', conversion(1));
        const rows = await h.port().findConversionsByIds({
          conversion_id: { $in: [String(conversionId(1))] },
        });
        expect(idsOf(rows)).toEqual([hex(1)]);
      });

      it("rejects on a failing store with the store's own error instead of answering an empty list", async () => {
        h.expectStoreError(
          await rejectsLater(() =>
            h.brokenPort().findConversionsByIds({
              conversion_id: { $in: [conversionId(1)] },
            }),
          ),
        );
      });
    });

    describe('createdConversionPage', () => {
      const CREATED = {
        $or: [
          { 'raw.source': 'admin_manual' },
          { offer_name: 'reward_conversion_quest' },
        ],
      };
      const manual = (n: number, overrides: Row = {}) =>
        conversion(n, {
          raw: { source: 'admin_manual', admin_email: 'admin@example.test' },
          ...overrides,
        });
      const withoutRaw = (row: Row) => {
        const { raw: _raw, ...rest } = row;
        return rest;
      };

      it('answers an empty list when no conversion matches', async () => {
        await h.store('conversions', conversion(1));
        await expect(
          h.port().createdConversionPage(CREATED, { skip: 0, limit: 10 }),
        ).resolves.toEqual([]);
      });

      it('answers the matching rows without raw, newest first, skip passed and limit kept', async () => {
        const one = manual(1);
        const two = conversion(2, { offer_name: 'reward_conversion_quest' });
        const three = manual(3);
        const four = manual(4);
        // The newest row is an ingest decoy.
        await h.store('conversions', one, two, three, four, conversion(5));

        const rows = await h
          .port()
          .createdConversionPage(CREATED, { skip: 1, limit: 2 });

        expectPlainRow(rows);
        expect(rows).toStrictEqual([withoutRaw(three), withoutRaw(two)]);
      });

      it('answers one row for a limit of one and none for a skip past the end', async () => {
        await h.store('conversions', manual(1), manual(2));
        const port = h.port();

        expect(
          idsOf(
            await port.createdConversionPage(CREATED, { skip: 0, limit: 1 }),
          ),
        ).toEqual([hex(2)]);
        await expect(
          port.createdConversionPage(CREATED, { skip: 2, limit: 10 }),
        ).resolves.toEqual([]);
      });

      it("rejects on a failing store with the store's own error instead of answering an empty list", async () => {
        h.expectStoreError(
          await rejectsLater(() =>
            h
              .brokenPort()
              .createdConversionPage(CREATED, { skip: 0, limit: 10 }),
          ),
        );
      });
    });

    describe('countCreatedConversions', () => {
      it('answers zero when no conversion matches', async () => {
        await h.store('conversions', conversion(1));
        await expect(
          h.port().countCreatedConversions({ 'raw.source': 'admin_manual' }),
        ).resolves.toBe(0);
      });

      it('counts the conversions that match, not the decoy', async () => {
        await h.store(
          'conversions',
          conversion(1, { offer_name: 'reward_conversion_quest' }),
          conversion(2),
          conversion(3, { offer_name: 'reward_conversion_quest' }),
        );
        await expect(
          h
            .port()
            .countCreatedConversions({ offer_name: 'reward_conversion_quest' }),
        ).resolves.toBe(2);
      });

      it('casts the filter to the schema: a Conversion ID as text counts the stored number', async () => {
        await h.store('conversions', conversion(1));
        await expect(
          h.port().countCreatedConversions({
            conversion_id: String(conversionId(1)),
          }),
        ).resolves.toBe(1);
      });

      it("rejects on a failing store with the store's own error instead of answering zero", async () => {
        h.expectStoreError(
          await rejectsLater(() =>
            h
              .brokenPort()
              .countCreatedConversions({ 'raw.source': 'admin_manual' }),
          ),
        );
      });
    });

    describe('storedInvolveMarket', () => {
      it('answers null when no conversion has the id', async () => {
        await h.store('conversions', conversion(1, { market: 'VN' }));
        await expect(
          h.port().storedInvolveMarket(conversionId(2)),
        ).resolves.toBeNull();
      });

      it('answers the market only of the Involve conversion with the id', async () => {
        await h.store(
          'conversions',
          conversion(1, { market: 'LA' }),
          conversion(2, { market: 'VN' }),
        );

        const row = await h.port().storedInvolveMarket(conversionId(2));

        expectPlainRow(row);
        expect(row).toStrictEqual({ market: 'VN' });
      });

      it('reads a legacy row with no source, or a null source, as Involve', async () => {
        const legacy = conversion(1, { market: 'PH' });
        delete legacy.source;
        await h.store(
          'conversions',
          legacy,
          conversion(2, { source: null, market: 'LA' }),
        );
        const port = h.port();

        await expect(
          port.storedInvolveMarket(conversionId(1)),
        ).resolves.toStrictEqual({
          market: 'PH',
        });
        await expect(
          port.storedInvolveMarket(conversionId(2)),
        ).resolves.toStrictEqual({
          market: 'LA',
        });
      });

      it('answers null for a row of another network with the id', async () => {
        await h.store(
          'conversions',
          conversion(1, { source: 'optimise', market: 'VN' }),
        );
        await expect(
          h.port().storedInvolveMarket(conversionId(1)),
        ).resolves.toBeNull();
      });

      it('answers an empty row when the stored row has no market', async () => {
        const marketless = conversion(1);
        delete marketless.market;
        await h.store('conversions', marketless);
        await expect(
          h.port().storedInvolveMarket(conversionId(1)),
        ).resolves.toStrictEqual({});
      });

      it("rejects on a failing store with the store's own error instead of answering null", async () => {
        h.expectStoreError(
          await rejectsLater(() =>
            h.brokenPort().storedInvolveMarket(conversionId(1)),
          ),
        );
      });
    });
  });
}
