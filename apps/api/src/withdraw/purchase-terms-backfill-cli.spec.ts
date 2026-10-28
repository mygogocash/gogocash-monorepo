import {
  assertPurchaseTermsApplyAllowed,
  formatPurchaseTermsBackfillCsv,
  parsePurchaseTermsBackfillArgs,
  purchaseTermsApplyKey,
  runPurchaseTermsBackfill,
  type PurchaseTermsBackfillCollections,
} from '../../scripts/backfill-purchase-terms-snapshot';
import type { PurchaseTermsBackfillListRow } from './purchase-terms-backfill';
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

    async function* rowsOf(rows: Record<string, unknown>[]) {
      for (const row of rows) yield row;
    }

    function fakeCollections(modifiedCount = 1) {
      const conversionsFind = jest.fn(() => rowsOf([ROW_A, ROW_C]));
      const conversionsUpdateOne = jest.fn(async () => ({ modifiedCount }));
      const collections: PurchaseTermsBackfillCollections = {
        conversions: {
          find: conversionsFind,
          updateOne: conversionsUpdateOne,
          estimatedDocumentCount: jest.fn(async () => 2),
        },
        offers: {
          find: jest.fn(() => ({
            toArray: async () => [
              { offer_id: 42, source: 'involve', max_cap: 50 },
            ],
          })),
        },
        feerates: {
          findOne: jest.fn(async () => ({ system: 30, max_cap: 100 })),
        },
      };
      return { collections, conversionsFind, conversionsUpdateOne };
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
      const { collections, conversionsFind, conversionsUpdateOne } =
        fakeCollections();
      const out: string[] = [];
      await run(collections, { apply: false, list: false, confirm: null }, out);
      expect({
        writes: conversionsUpdateOne.mock.calls.length,
        reads: conversionsFind.mock.calls,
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
            expect.objectContaining({
              batchSize: 1000,
              projection: expect.objectContaining({
                user_id: 1,
                aff_sub1: 1,
                terms_fee_percent: 1,
              }),
            }),
          ],
        ],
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
