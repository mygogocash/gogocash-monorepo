import {
  assertPurchaseTermsApplyAllowed,
  formatPurchaseTermsBackfillCsv,
  parsePurchaseTermsBackfillArgs,
  purchaseTermsApplyKey,
  runPurchaseTermsBackfill,
  type PurchaseTermsBackfillCollections,
} from '../../scripts/backfill-purchase-terms-snapshot';
import type {
  PurchaseTermsBackfillListRow,
  PurchaseTermsBackfillReport,
} from './purchase-terms-backfill';
import { DEFAULT_MAX_CAP_ENFORCE_FROM } from './withdraw-conversion-cap';

/*
 * #3106 / D4: the purchase-terms backfill is a dry run unless told to apply,
 * and an apply only writes what a dry run of the same database and the same
 * terms reported (its apply_key).
 */

const INPUTS = {
  target: 'cluster0.example.net/gogocash',
  fee_system_percent: 30,
  fee_max_cap: 100,
  max_cap_enforce_from: '2026-07-26T16:02:40.000Z',
  upsize_max_cap_enforce_from: null,
};

const TARGET = { hosts: ['cluster0.example.net'], database: 'gogocash' };

const UPSIZE_FROM = '2026-10-01T03:00:00.000Z';
// The inputs a run with UPSIZE_FROM set makes its apply key over.
const RUN_INPUTS = { ...INPUTS, upsize_max_cap_enforce_from: UPSIZE_FROM };

describe('backfill-purchase-terms-snapshot CLI (#3106)', () => {
  it('does not run the CLI when a spec imports it', () => {
    // main() sets process.exitCode on every run, even an aborted one.
    expect(process.exitCode ?? 0).toBe(0);
  });

  describe('parsePurchaseTermsBackfillArgs', () => {
    it('is a dry run without flags', () => {
      expect(parsePurchaseTermsBackfillArgs([])).toEqual({
        apply: false,
        list: false,
        confirm: null,
      });
    });

    it('reads --list, and --apply with its --confirm key', () => {
      expect({
        list: parsePurchaseTermsBackfillArgs(['--list']),
        apply: parsePurchaseTermsBackfillArgs(['--apply', '--confirm=abc123']),
      }).toEqual({
        list: { apply: false, list: true, confirm: null },
        apply: { apply: true, list: false, confirm: 'abc123' },
      });
    });

    it('lets --dry-run win over --apply', () => {
      expect(
        parsePurchaseTermsBackfillArgs([
          '--apply',
          '--confirm=abc123',
          '--dry-run',
        ]),
      ).toEqual({ apply: false, list: false, confirm: 'abc123' });
    });

    it('refuses --apply without --confirm', () => {
      expect(() => parsePurchaseTermsBackfillArgs(['--apply'])).toThrow(
        '--apply needs --confirm=<apply_key> from a dry run of the same database and terms.',
      );
    });

    it('refuses --list together with --apply', () => {
      expect(() =>
        parsePurchaseTermsBackfillArgs([
          '--apply',
          '--confirm=abc123',
          '--list',
        ]),
      ).toThrow('--list writes nothing; run --apply without --list.');
    });

    it('refuses an unknown or empty argument, so a typo never runs', () => {
      expect(() => parsePurchaseTermsBackfillArgs(['--aply'])).toThrow(
        'Unknown argument: --aply',
      );
      expect(() => parsePurchaseTermsBackfillArgs(['--confirm='])).toThrow(
        'Unknown argument: --confirm=',
      );
    });
  });

  describe('purchaseTermsApplyKey', () => {
    it('is 12 hex characters, the same for the same inputs', () => {
      const key = purchaseTermsApplyKey(INPUTS);
      expect(key).toMatch(/^[0-9a-f]{12}$/);
      expect(purchaseTermsApplyKey({ ...INPUTS })).toBe(key);
    });

    it('changes when the database or any term changes', () => {
      const key = purchaseTermsApplyKey(INPUTS);
      const variants = [
        { ...INPUTS, target: 'cluster0.example.net/gogocash-staging' },
        { ...INPUTS, fee_system_percent: 25 },
        { ...INPUTS, fee_max_cap: 150 },
        { ...INPUTS, max_cap_enforce_from: '2026-08-01T00:00:00.000Z' },
        { ...INPUTS, upsize_max_cap_enforce_from: '2026-10-01T03:00:00.000Z' },
      ];
      expect(
        variants
          .map((inputs, index) => ({
            index,
            key: purchaseTermsApplyKey(inputs),
          }))
          .filter((variant) => variant.key === key),
      ).toEqual([]);
    });
  });

  describe('assertPurchaseTermsApplyAllowed', () => {
    const key = purchaseTermsApplyKey(INPUTS);

    it('lets a dry run through without a key or a named database', () => {
      expect(() =>
        assertPurchaseTermsApplyAllowed(
          { apply: false, list: false, confirm: null },
          null,
          key,
        ),
      ).not.toThrow();
    });

    it('lets an apply through when it repeats the dry run key', () => {
      expect(() =>
        assertPurchaseTermsApplyAllowed(
          { apply: true, list: false, confirm: key },
          TARGET,
          key,
        ),
      ).not.toThrow();
    });

    it('refuses an apply whose key is not this run', () => {
      expect(() =>
        assertPurchaseTermsApplyAllowed(
          { apply: true, list: false, confirm: 'a'.repeat(12) },
          TARGET,
          key,
        ),
      ).toThrow(/does not match this database and these terms/);
    });

    it('refuses an apply against an unnamed or unreadable database', () => {
      expect(() =>
        assertPurchaseTermsApplyAllowed(
          { apply: true, list: false, confirm: key },
          { hosts: ['cluster0.example.net'], database: null },
          key,
        ),
      ).toThrow(/name its database/);
      expect(() =>
        assertPurchaseTermsApplyAllowed(
          { apply: true, list: false, confirm: key },
          null,
          key,
        ),
      ).toThrow(/name its database/);
    });
  });

  describe('formatPurchaseTermsBackfillCsv', () => {
    const rows: PurchaseTermsBackfillListRow[] = [
      {
        kind: 'change',
        _id: 'a',
        status: 'approved',
        currency: 'THB',
        stored_at: '2026-09-01T00:00:00.000Z',
        reason: null,
        current_micro: 35654500,
        after_minor: 3565,
        change_micro: -4500,
      },
      {
        kind: 'change',
        _id: 'b',
        status: 'pending',
        currency: 'THB',
        stored_at: null,
        reason: null,
        current_micro: -7003500,
        after_minor: -700,
        change_micro: 3500,
      },
      {
        kind: 'skip',
        _id: '-1+1',
        status: '=hyperlink("x")',
        currency: '@SUM(A1)',
        stored_at: null,
        reason: 'offer_missing',
        current_micro: null,
        after_minor: null,
        change_micro: null,
      },
    ];

    it('prints exact amounts and keeps partner text from running as a formula', () => {
      expect(formatPurchaseTermsBackfillCsv(rows, true).split('\n')).toEqual([
        'kind,order_id,status,currency,stored_at,reason,current,after,change',
        'change,a,approved,THB,2026-09-01T00:00:00.000Z,,35.654500,35.65,-0.004500',
        'change,b,pending,THB,,,-7.003500,-7.00,0.003500',
        `skip,'-1+1,"'=hyperlink(""x"")",'@SUM(A1),,offer_missing,,,`,
      ]);
    });

    it('leaves the header out for a later batch', () => {
      expect(formatPurchaseTermsBackfillCsv(rows.slice(0, 1), false)).toBe(
        'change,a,approved,THB,2026-09-01T00:00:00.000Z,,35.654500,35.65,-0.004500',
      );
    });
  });

  describe('runPurchaseTermsBackfill (the run guards, #3106 D4)', () => {
    const NOW = new Date('2026-10-28T00:00:00.000Z');
    const AFTER_DISCLOSURE = new Date('2026-09-01T00:00:00.000Z');
    const ROW_A = {
      _id: 'a',
      payout: 50.935,
      currency: 'THB',
      source: 'involve',
      offer_id: 42,
      conversion_status: 'approved',
      createdAt: AFTER_DISCLOSURE,
      datetime_conversion: AFTER_DISCLOSURE,
      user_id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    };
    // Offer 77 is not in the offers read, so the stamp skips this order.
    const ROW_C = { ...ROW_A, _id: 'c', payout: 10, offer_id: 77 };

    // The Fee Structure document; the run reads only `system` and `max_cap`.
    const FEE_DOCUMENT = { system: 30, max_cap: 100 };

    // The exact fields a run reads from `conversions`. Written out here, not
    // imported from the script: a field dropped from its PROJECTION would
    // otherwise read as 0 or null in the dry run and still pass.
    const EXPECTED_PROJECTION = {
      _id: 1,
      payout: 1,
      currency: 1,
      original_currency: 1,
      conversion_status: 1,
      createdAt: 1,
      user_id: 1,
      aff_sub1: 1,
      offer_name: 1,
      quest_synthetic_reward: 1,
      catalog_currency: 1,
      catalog_policy_version: 1,
      terms_fee_percent: 1,
      offer_id: 1,
      source: 1,
      catalog_offer_id: 1,
      catalog_offer_source: 1,
      attribution_source: 1,
      catalog_max_cap: 1,
      datetime_conversion: 1,
      upsize_window_matched: 1,
      upsize_max_cap_snapshot: 1,
    };

    async function* rowsOf(rows: Record<string, unknown>[]) {
      for (const row of rows) yield row;
    }

    /** What a Mongo inclusion projection returns: only the projected fields. */
    function projected(
      doc: Record<string, unknown>,
      projection: Record<string, unknown>,
    ): Record<string, unknown> {
      return Object.fromEntries(
        Object.entries(doc).filter(([field]) => projection[field] === 1),
      );
    }

    function fakeCollections(
      modifiedCount = 1,
      rows: Record<string, unknown>[] = [ROW_A, ROW_C],
    ) {
      // Each fake returns only the fields its projection asks for, as Mongo does.
      const conversionsFind = jest.fn(
        (
          _filter: Record<string, unknown>,
          options: { projection: Record<string, unknown> },
        ) => rowsOf(rows.map((row) => projected(row, options.projection))),
      );
      const conversionsUpdateOne = jest.fn(async () => ({ modifiedCount }));
      const offersFind = jest.fn(() => ({
        toArray: async () => [{ offer_id: 42, source: 'involve', max_cap: 50 }],
      }));
      const feeFindOne = jest.fn(
        async (
          _filter: Record<string, unknown>,
          options: { projection: Record<string, 1> },
        ) => projected(FEE_DOCUMENT, options.projection),
      );
      const collections: PurchaseTermsBackfillCollections = {
        conversions: {
          find: conversionsFind,
          updateOne: conversionsUpdateOne,
          estimatedDocumentCount: jest.fn(async () => rows.length),
        },
        offers: { find: offersFind },
        feerates: { findOne: feeFindOne },
      };
      return {
        collections,
        conversionsFind,
        conversionsUpdateOne,
        offersFind,
        feeFindOne,
      };
    }

    function run(
      collections: PurchaseTermsBackfillCollections,
      args: { apply: boolean; list: boolean; confirm: string | null },
      out: string[],
    ): Promise<void> {
      return runPurchaseTermsBackfill({
        collections,
        args,
        target: TARGET,
        cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
        upsizeFrom: new Date(UPSIZE_FROM),
        now: NOW,
        out: (line) => out.push(line),
        err: () => undefined,
      });
    }

    it('a dry run writes nothing and prints one JSON summary, then the DRY RUN line', async () => {
      const { collections, conversionsFind, conversionsUpdateOne, feeFindOne } =
        fakeCollections();
      const out: string[] = [];
      await run(collections, { apply: false, list: false, confirm: null }, out);
      expect({
        writes: conversionsUpdateOne.mock.calls.length,
        reads: conversionsFind.mock.calls,
        fee_reads: feeFindOne.mock.calls,
        lines: out.length,
        summary: JSON.parse(out[0]),
        last_line: out[1],
      }).toEqual({
        writes: 0,
        reads: [
          [
            {
              terms_fee_percent: { $exists: false },
              $or: [
                { createdAt: { $lt: NOW } },
                { createdAt: { $exists: false } },
              ],
            },
            { projection: EXPECTED_PROJECTION, batchSize: 1000 },
          ],
        ],
        fee_reads: [[{}, { projection: { system: 1, max_cap: 1 } }]],
        lines: 2,
        summary: {
          mode: 'dry_run',
          run_started_at: '2026-10-28T00:00:00.000Z',
          target: 'cluster0.example.net/gogocash',
          conversions_total_estimate: 2,
          fee_system_percent: 30,
          fee_max_cap: 100,
          max_cap_enforce_from: '2026-07-26T16:02:40.000Z',
          upsize_max_cap_enforce_from: UPSIZE_FROM,
          apply_key: purchaseTermsApplyKey(RUN_INPUTS),
          note: expect.any(String),
          scanned: 2,
          would_stamp: 1,
          would_stamp_stored_from_2026_10_21: 0,
          skipped: { offer_missing: 1 },
          by_currency: {
            THB: {
              orders: 1,
              orders_changed: 1,
              current_total: 35.6545,
              after_total: 35.65,
              change: -0.0045,
              largest_order_change: -0.0045,
              approved_orders_changed: 1,
              approved_change: -0.0045,
            },
          },
          approved_members: {
            THB: { members_changed: 1, largest_member_change: -0.0045 },
          },
        },
        last_line:
          '[backfill-purchase-terms-snapshot] DRY RUN: nothing written.',
      });
    });

    it('sums a run over more than one batch into one summary', async () => {
      // 2,500 orders: every fifth is for offer 77 (skipped), and the other
      // 2,000 are stamped, each moving down by 0.0045. The run reads them in
      // batches of 1,000, 1,000 and 500, so the summary must add all three up.
      const rows = Array.from({ length: 2500 }, (_, i) =>
        i % 5 === 0 ? { ...ROW_C, _id: `c${i}` } : { ...ROW_A, _id: `a${i}` },
      );
      const { collections, offersFind } = fakeCollections(1, rows);
      const out: string[] = [];
      await run(collections, { apply: false, list: false, confirm: null }, out);
      const summary = JSON.parse(out[0]) as PurchaseTermsBackfillReport;
      expect({
        offer_reads: offersFind.mock.calls.length,
        scanned: summary.scanned,
        would_stamp: summary.would_stamp,
        skipped: summary.skipped,
        orders_changed: summary.by_currency.THB.orders_changed,
        change: summary.by_currency.THB.change,
      }).toEqual({
        offer_reads: 3,
        scanned: 2500,
        would_stamp: 2000,
        skipped: { offer_missing: 500 },
        orders_changed: 2000,
        change: -9,
      });
    });

    it('--list writes nothing and prints the CSV header and the two order rows, with no JSON summary', async () => {
      const { collections, conversionsUpdateOne } = fakeCollections();
      const out: string[] = [];
      await run(collections, { apply: false, list: true, confirm: null }, out);
      expect({
        writes: conversionsUpdateOne.mock.calls.length,
        lines: out.join('\n').split('\n'),
      }).toEqual({
        writes: 0,
        lines: [
          'kind,order_id,status,currency,stored_at,reason,current,after,change',
          'change,a,approved,THB,2026-09-01T00:00:00.000Z,,35.654500,35.65,-0.004500',
          'skip,c,approved,THB,2026-09-01T00:00:00.000Z,offer_missing,,,',
        ],
      });
    });

    it('--apply with a key that is not this dry run reads no purchase and writes none', async () => {
      const { collections, conversionsFind, conversionsUpdateOne } =
        fakeCollections();
      await expect(
        run(
          collections,
          { apply: true, list: false, confirm: 'a'.repeat(12) },
          [],
        ),
      ).rejects.toThrow(/does not match/);
      expect({
        reads: conversionsFind.mock.calls.length,
        writes: conversionsUpdateOne.mock.calls.length,
      }).toEqual({ reads: 0, writes: 0 });
    });

    it('--apply with the dry run key writes each planned order once, guarded, and reports the count', async () => {
      // The database changed none: a racing ingest saved the terms first.
      const { collections, conversionsUpdateOne } = fakeCollections(0);
      const out: string[] = [];
      await run(
        collections,
        {
          apply: true,
          list: false,
          confirm: purchaseTermsApplyKey(RUN_INPUTS),
        },
        out,
      );
      expect({
        writes: conversionsUpdateOne.mock.calls,
        mode: (JSON.parse(out[0]) as { mode: string }).mode,
        applied: JSON.parse(out[out.length - 1]),
      }).toEqual({
        writes: [
          [
            { _id: 'a', terms_fee_percent: { $exists: false } },
            {
              $set: {
                terms_fee_percent: 30,
                terms_max_cap: 50,
                terms_snapshot_at: NOW,
              },
            },
          ],
        ],
        mode: 'apply',
        applied: { applied: 'purchase_terms', planned: 1, modified: 0 },
      });
    });
  });
});
