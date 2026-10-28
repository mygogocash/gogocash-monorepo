import {
  assertPurchaseTermsApplyAllowed,
  formatPurchaseTermsBackfillCsv,
  parsePurchaseTermsBackfillArgs,
  purchaseTermsApplyKey,
} from '../../scripts/backfill-purchase-terms-snapshot';
import type { PurchaseTermsBackfillListRow } from './purchase-terms-backfill';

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

describe('backfill-purchase-terms-snapshot CLI (#3106)', () => {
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
        _id: 'c',
        status: '=hyperlink("x")',
        currency: 'THB',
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
        `skip,c,"'=hyperlink(""x"")",THB,,offer_missing,,,`,
      ]);
    });

    it('leaves the header out for a later batch', () => {
      expect(formatPurchaseTermsBackfillCsv(rows.slice(0, 1), false)).toBe(
        'change,a,approved,THB,2026-09-01T00:00:00.000Z,,35.654500,35.65,-0.004500',
      );
    });
  });
});
