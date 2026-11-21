import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { CommissionManagementPort } from './commission-management.port';

/**
 * The contract every `CommissionManagementPort` adapter keeps (#6402 Part
 * 41). The in-memory models run it in CI
 * (`commission-management.port.contract.fake.spec.ts`); a real replica set
 * runs it with `npm run test:mongo`
 * (`commission-management.port.contract.mongo.spec.ts`), which also pins the
 * collection names. Data is synthetic.
 *
 * Each filter clause has a decoy that differs from a wanted row in that
 * clause alone, and each branch of a `$in` or `$or` has a row that matches
 * through it alone: the brand list's switch flag, status, sources (each
 * default network, a named one) and markets (worldwide by the flag, by each
 * token, a country of the set; a mixed set; head office; none). Each sort key
 * and the cap have rows that the store's natural order would get wrong. Each
 * write names one programme: a decoy is stored before it, so a write that
 * lost its id changes the decoy. Every read pins the exact keys of its rows,
 * and every method that may reject rejects on a store that is down.
 */
type Row = Record<string, unknown>;

export interface CommissionManagementContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): CommissionManagementPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes programmes exactly as given, outside the port. */
  storeProgrammes(...rows: Row[]): Promise<void>;
  /** Writes Fee Structure rows exactly as given, outside the port. */
  storeFeeRates(...rows: Row[]): Promise<void>;
  /** The programme with this id as stored now, read outside the port. */
  storedProgramme(id: Types.ObjectId): Promise<Row | null>;
  /** A port whose every call fails, as a database that is down. */
  brokenPort(): CommissionManagementPort;
  /** A port with no Fee Structure store (its model is optional). */
  portWithoutFeeStructure(): CommissionManagementPort;
}

const PROGRAMME = 6;
const BRAND = 7;
const FEE = 8;

/** A fixed 24-hex id: `640241`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640241${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');

/** An approved, live Involve programme in Thailand. */
const programme = (n: number, over: Row = {}): Row => ({
  _id: idOf(PROGRAMME, n),
  source: 'involve',
  offer_id: 8000 + n,
  merchant_id: 8000 + n,
  offer_name: `Synthetic ${String(n).padStart(3, '0')}`,
  status: 'approved',
  disabled: false,
  countries_iso: ['TH'],
  currency: 'THB',
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
  ...over,
});

/** A stored row without its `undefined` fields: "no such field" stores none. */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const ids = (rows: Row[]) => rows.map((row) => row._id);
const idsOf = (...ns: number[]) => ns.map((n) => hexOf(PROGRAMME, n));

const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';

/** The fields the Manual fee flag's read just before the write asks for. */
const BEFORE_FIELDS = [
  '_id',
  'brand_id',
  'source',
  'offer_id',
  'fee_mode',
  'commission_store',
  'commissions',
  'product_type',
  'upsize_special_commission',
  'upsize_product_types',
  'countries_iso',
  'countries',
];

export function describeCommissionManagementPortContract(
  name: string,
  harness: () => CommissionManagementContractHarness,
): void {
  describe(`CommissionManagementPort contract: ${name}`, () => {
    let h: CommissionManagementContractHarness;
    const savedSwitch = process.env[SWITCH];
    beforeEach(async () => {
      delete process.env[SWITCH];
      h = harness();
      await h.reset();
    });
    afterEach(() => {
      if (savedSwitch === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = savedSwitch;
    });

    const store = (...rows: Row[]) => h.storeProgrammes(...rows.map(clean));
    const stored = (n: number) => h.storedProgramme(idOf(PROGRAMME, n));

    describe('findBrandRows', () => {
      it('reads Involve and Optimise when no network is named, each through its own value', async () => {
        await store(
          programme(7, { source: null }),
          programme(6, { source: undefined }),
          programme(5, { source: 'manual' }),
          programme(4, { source: 'impact' }),
          programme(3, { source: 'accesstrade' }),
          programme(2, { source: 'optimise' }),
          programme(1),
        );
        const rows = await h.port().findBrandRows(null, 'all');
        expect(ids(rows)).toEqual(idsOf(1, 2));
      });

      it('reads the named network alone: no Involve row and no legacy row', async () => {
        await store(
          programme(10),
          programme(11, { source: undefined }),
          programme(12, { source: 'accesstrade' }),
          programme(13, { source: 'optimise' }),
        );
        await expect(
          h.port().findBrandRows('accesstrade', 'all'),
        ).resolves.toMatchObject([{ _id: hexOf(PROGRAMME, 12) }]);
        const involve = await h.port().findBrandRows('involve', 'all');
        expect(ids(involve)).toEqual(idsOf(10));
      });

      it('does not read a switched-off programme; reads one whose flag is false or missing', async () => {
        await store(
          programme(22, { disabled: undefined }),
          programme(21),
          programme(20, { disabled: true }),
        );
        const rows = await h.port().findBrandRows(null, 'all');
        expect(ids(rows)).toEqual(idsOf(21, 22));
      });

      it('does not read a rejected programme; reads one approved, pending review or with no status', async () => {
        await store(
          programme(33, { status: undefined }),
          programme(32, { status: 'pending_review' }),
          programme(31),
          programme(30, { status: 'rejected' }),
        );
        const rows = await h.port().findBrandRows(null, 'all');
        expect(ids(rows)).toEqual(idsOf(31, 32, 33));
      });

      describe('the markets', () => {
        const markets = () =>
          store(
            // Worldwide by the flag alone (a Singapore token).
            programme(41, { is_global: true, countries_iso: ['SG'] }),
            // A country of the set alone (no flag).
            programme(42, { is_global: false, countries_iso: ['TH'] }),
            // Worldwide by each token alone.
            programme(43, { countries_iso: ['GLOBAL'] }),
            programme(44, { countries_iso: ['INTERNATIONAL'] }),
            // Another market of the set, and outside it.
            programme(45, { countries_iso: ['VN'] }),
            programme(46, { countries_iso: ['SG'] }),
            // No market stored.
            programme(47, { countries_iso: undefined }),
          );

        it('reads a country set: its country, and a worldwide programme by the flag or either token', async () => {
          await markets();
          const rows = await h.port().findBrandRows(null, ['TH']);
          expect(ids(rows)).toEqual(idsOf(41, 42, 43, 44));
        });

        it('reads a set of two countries: each through its own row', async () => {
          await markets();
          const rows = await h.port().findBrandRows(null, ['VN', 'TH']);
          expect(ids(rows)).toEqual(idsOf(41, 42, 43, 44, 45));
        });

        it('reads every market for head office', async () => {
          await markets();
          const rows = await h.port().findBrandRows(null, 'all');
          expect(ids(rows)).toEqual(idsOf(41, 42, 43, 44, 45, 46, 47));
        });

        it('reads nothing for a set with no country', async () => {
          await markets();
          await expect(h.port().findBrandRows(null, [])).resolves.toEqual([]);
        });
      });

      it('sorts by the shown name, then by the name, a missing shown name first', async () => {
        // Three rows tie on the shown name. They are stored in id order, and
        // their names put them in neither that order nor its reverse, so no
        // tie-break of the store's own gives the answer (MongoDB's capped
        // sort hands back tied rows in an order of its own).
        await store(
          programme(50, { offer_name: 'Synthetic B' }),
          programme(51, {
            offer_name_display: 'Synthetic A',
            offer_name: 'Synthetic Y',
          }),
          programme(52, {
            offer_name_display: 'Synthetic A',
            offer_name: 'Synthetic Z',
          }),
          programme(53, {
            offer_name_display: 'Synthetic A',
            offer_name: 'Synthetic X',
          }),
          programme(54, {
            offer_name_display: 'Synthetic C',
            offer_name: 'Synthetic A',
          }),
        );
        const rows = await h.port().findBrandRows(null, 'all');
        expect(ids(rows)).toEqual(idsOf(50, 53, 51, 52, 54));
      });

      it('answers at most 200 programmes, the first by name', async () => {
        await store(
          ...Array.from({ length: 201 }, (_, i) => programme(500 - i)),
        );
        const rows = await h.port().findBrandRows(null, 'all');
        expect(ids(rows)).toEqual(
          Array.from({ length: 200 }, (_, i) => hexOf(PROGRAMME, 300 + i)),
        );
      });

      it('answers every stored field, every id as text, nested ones too', async () => {
        const full = programme(60, {
          brand_id: idOf(BRAND, 60),
          offer_name_display: 'Synthetic Shown',
          commissions: [{ Commission: '5%', Note: 'Synthetic note' }],
          commission_store: 3.5,
          max_cap: 100,
          tracking_link: 'https://involve.example.invalid/60',
          app_deeplink: '  https://app.example.invalid/60  ',
          lookup_value: 'synthetic-60',
          deeplink_store_id: 'synthetic_60',
          logo_asset: {
            _id: idOf(BRAND, 61),
            url: 'https://media.example.invalid/60.png',
          },
          partner_last_synced_at: SEEDED_AT,
        });
        await store(full);
        const [row] = await h.port().findBrandRows(null, 'all');
        expectExactPortRow(row, Object.keys(full));
        expect(row).toStrictEqual({
          ...full,
          _id: hexOf(PROGRAMME, 60),
          brand_id: hexOf(BRAND, 60),
          logo_asset: {
            _id: hexOf(BRAND, 61),
            url: 'https://media.example.invalid/60.png',
          },
        });
      });

      it('rejects on a store that is down, never answers no programmes', async () => {
        await expect(
          h.brokenPort().findBrandRows(null, 'all'),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findProgramme', () => {
      it('reads the programme with the id, not another one', async () => {
        await store(programme(71), programme(70));
        await expect(
          h.port().findProgramme(hexOf(PROGRAMME, 70)),
        ).resolves.toMatchObject({ _id: hexOf(PROGRAMME, 70), offer_id: 8070 });
      });

      it('reads an id typed in capitals, and answers it in lower case', async () => {
        await store(programme(0xabc));
        const row = await h
          .port()
          .findProgramme(hexOf(PROGRAMME, 0xabc).toUpperCase());
        expect(row?._id).toBe(hexOf(PROGRAMME, 0xabc));
      });

      it('answers null for an id no programme has', async () => {
        await store(programme(72));
        await expect(
          h.port().findProgramme(hexOf(PROGRAMME, 73)),
        ).resolves.toBeNull();
      });

      it('answers null for a text that is not an id, and reads nothing', async () => {
        await expect(
          h.brokenPort().findProgramme('not-an-id'),
        ).resolves.toBeNull();
      });

      it('answers every stored field, every id as text, nested ones too', async () => {
        const full = programme(74, {
          brand_id: idOf(BRAND, 74),
          banner_asset: {
            _id: idOf(BRAND, 75),
            url: 'https://media.example.invalid/74',
          },
          commissions: [{ Commission: '6%' }],
          partner_last_synced_at: SEEDED_AT,
        });
        await store(full);
        const row = await h.port().findProgramme(hexOf(PROGRAMME, 74));
        expectExactPortRow(row, Object.keys(full));
        expect(row).toStrictEqual({
          ...full,
          _id: hexOf(PROGRAMME, 74),
          brand_id: hexOf(BRAND, 74),
          banner_asset: {
            _id: hexOf(BRAND, 75),
            url: 'https://media.example.invalid/74',
          },
        });
      });

      it('rejects on a store that is down, never answers null', async () => {
        await expect(
          h.brokenPort().findProgramme(hexOf(PROGRAMME, 70)),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('saveAppLink', () => {
      it('sets the app link of that programme only, and moves its update time', async () => {
        // The decoy goes in first: a write that lost its id would change it.
        await store(programme(81), programme(80));
        const before = await stored(80);
        await h
          .port()
          .saveAppLink(hexOf(PROGRAMME, 80), 'https://app.example.invalid/80');
        const after = await stored(80);
        const { updatedAt, ...rest } = after!;
        expect(rest).toStrictEqual({
          ...Object.fromEntries(
            Object.entries(before!).filter(([key]) => key !== 'updatedAt'),
          ),
          app_deeplink: 'https://app.example.invalid/80',
        });
        expect((updatedAt as Date).getTime()).toBeGreaterThan(
          SEEDED_AT.getTime(),
        );
        await expect(stored(81)).resolves.toStrictEqual(clean(programme(81)));
      });

      it('replaces an app link already set', async () => {
        await store(
          programme(82, { app_deeplink: 'https://app.example.invalid/old' }),
        );
        await h
          .port()
          .saveAppLink(hexOf(PROGRAMME, 82), 'https://app.example.invalid/new');
        await expect(stored(82)).resolves.toMatchObject({
          app_deeplink: 'https://app.example.invalid/new',
        });
      });

      it('writes nothing and does not reject for a programme that is gone', async () => {
        await store(programme(83));
        await expect(
          h
            .port()
            .saveAppLink(
              hexOf(PROGRAMME, 84),
              'https://app.example.invalid/84',
            ),
        ).resolves.toBeUndefined();
        await expect(stored(83)).resolves.toStrictEqual(clean(programme(83)));
        // #6850 review L1: nothing is written for the gone id either, so an
        // upsert fails here on every store.
        await expect(stored(84)).resolves.toBeNull();
      });

      it('rejects on a store that is down', async () => {
        await expect(
          h
            .brokenPort()
            .saveAppLink(
              hexOf(PROGRAMME, 80),
              'https://app.example.invalid/80',
            ),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('manualFeePercent', () => {
      it('answers no percent while the switch is off, and reads nothing', async () => {
        await h.storeFeeRates({ _id: idOf(FEE, 1), system: 20 });
        await expect(h.port().manualFeePercent()).resolves.toBeUndefined();
        await expect(
          h.brokenPort().manualFeePercent(),
        ).resolves.toBeUndefined();
      });

      it('answers the Fee Structure percent while the switch is on', async () => {
        process.env[SWITCH] = '1';
        await h.storeFeeRates({ _id: idOf(FEE, 2), system: 20 });
        await expect(h.port().manualFeePercent()).resolves.toBe(20);
      });

      it('answers the 30 percent fallback with no Fee Structure row', async () => {
        process.env[SWITCH] = '1';
        await expect(h.port().manualFeePercent()).resolves.toBe(30);
      });

      it('answers no percent when the read fails, and never rejects', async () => {
        process.env[SWITCH] = '1';
        await expect(
          h.brokenPort().manualFeePercent(),
        ).resolves.toBeUndefined();
      });

      it('answers no percent without a Fee Structure store', async () => {
        process.env[SWITCH] = '1';
        await h.storeFeeRates({ _id: idOf(FEE, 3), system: 20 });
        await expect(
          h.portWithoutFeeStructure().manualFeePercent(),
        ).resolves.toBeUndefined();
      });
    });

    describe('manualFeeBefore', () => {
      it('answers null without a fee, even for a programme that is there', async () => {
        await store(programme(90, { fee_mode: 'manual' }));
        await expect(
          h.port().manualFeeBefore(hexOf(PROGRAMME, 90), undefined),
        ).resolves.toBeNull();
      });

      it('reads that programme, not another one: who it is and the flag fields, the ids as text', async () => {
        const full = programme(91, {
          brand_id: idOf(BRAND, 91),
          fee_mode: 'manual',
          commission_store: 3,
          commissions: [{ Commission: '5%' }],
          product_type: [{ name: 'Synthetic product', commission: 2 }],
          upsize_special_commission: 4,
          upsize_product_types: [{ name: 'Synthetic upsize', commission: 1 }],
          countries: 'Thailand',
          // Never asked for.
          tracking_link: 'https://involve.example.invalid/91',
          app_deeplink: 'https://app.example.invalid/91',
        });
        await store(programme(92, { fee_mode: 'manual' }), full);
        const row = await h.port().manualFeeBefore(hexOf(PROGRAMME, 91), 30);
        expectExactPortRow(row, BEFORE_FIELDS);
        expect(row).toStrictEqual({
          _id: hexOf(PROGRAMME, 91),
          brand_id: hexOf(BRAND, 91),
          source: 'involve',
          offer_id: 8091,
          fee_mode: 'manual',
          commission_store: 3,
          commissions: [{ Commission: '5%' }],
          product_type: [{ name: 'Synthetic product', commission: 2 }],
          upsize_special_commission: 4,
          upsize_product_types: [{ name: 'Synthetic upsize', commission: 1 }],
          countries_iso: ['TH'],
          countries: 'Thailand',
        });
      });

      it('answers null for a programme that is gone', async () => {
        await store(programme(93));
        await expect(
          h.port().manualFeeBefore(hexOf(PROGRAMME, 94), 30),
        ).resolves.toBeNull();
      });

      it('answers null when the read fails, and never rejects', async () => {
        await expect(
          h.brokenPort().manualFeeBefore(hexOf(PROGRAMME, 90), 30),
        ).resolves.toBeNull();
      });
    });

    describe('savePartnerRefresh', () => {
      const PATCH = {
        commissions: [{ Commission: '4%' }],
        tracking_link: 'https://involve.example.invalid/refreshed',
        commission_tracking: 'CPA',
        commission_store: 2.8,
      };

      it('sets exactly the keys of the patch on that programme only, and moves its update time', async () => {
        // The decoy goes in first: a write that lost its id would change it.
        await store(
          programme(101),
          programme(100, {
            commissions: [{ Commission: '5%' }],
            commission_tracking: 'CPS',
            max_cap: 100,
          }),
        );
        const before = await stored(100);
        await h.port().savePartnerRefresh(hexOf(PROGRAMME, 100), PATCH);
        const { updatedAt, ...rest } = (await stored(100))!;
        expect(rest).toStrictEqual({
          ...Object.fromEntries(
            Object.entries(before!).filter(([key]) => key !== 'updatedAt'),
          ),
          ...PATCH,
        });
        expect((updatedAt as Date).getTime()).toBeGreaterThan(
          SEEDED_AT.getTime(),
        );
        await expect(stored(101)).resolves.toStrictEqual(clean(programme(101)));
      });

      it('writes nothing and does not reject for a programme that is gone', async () => {
        await store(programme(102));
        await expect(
          h.port().savePartnerRefresh(hexOf(PROGRAMME, 103), PATCH),
        ).resolves.toBeUndefined();
        await expect(stored(102)).resolves.toStrictEqual(clean(programme(102)));
        // #6850 review L1: nothing is written for the gone id either, so an
        // upsert fails here on every store.
        await expect(stored(103)).resolves.toBeNull();
      });

      it('rejects on a store that is down', async () => {
        await expect(
          h.brokenPort().savePartnerRefresh(hexOf(PROGRAMME, 100), PATCH),
        ).rejects.toBeInstanceOf(Error);
      });
    });
  });
}
