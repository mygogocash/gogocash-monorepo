import {
  buildManagedAffiliateRefreshPatch,
  buildManagedAffiliateSyncUpdate,
  fenceAffiliateSyncPatch,
  keepStoredPayoutCap,
} from './affiliate-commercial-sync';

/**
 * #4969 (BE-26 fee), founder decision A: a partner resync never overwrites a
 * Manual member rate. With PROGRAM_MANUAL_FEE_ENABLED=1 no partner sync write
 * carries `commission_store` at all: the catalogue syncs, an admin's Sync now
 * and the multi-link rate refresh (all through the commercial allowlist), and
 * Fetch best (through the fence). No partner feed sends GoGoCash's member
 * rate today, so the drop is enforced in the write shape itself, with no
 * read before the write that a concurrent admin save could race.
 */

const SYNCED_AT = new Date('2026-11-04T05:00:00.000Z');

/** A feed row that carries a member rate, as the allowlist would let in. */
const FEED_ROW = {
  offer_id: 4969,
  merchant_id: 49690,
  offer_name: 'Partner campaign',
  currency: 'THB',
  commissions: [{ Commission: '4%' }],
  commission_store: 2.8,
  max_cap: 500,
};

const SOURCES = ['involve', 'accesstrade', 'optimise', 'impact'] as const;

describe('a partner resync never writes the member rate (#4969)', () => {
  const OLD = process.env.PROGRAM_MANUAL_FEE_ENABLED;
  afterEach(() => {
    if (OLD === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    else process.env.PROGRAM_MANUAL_FEE_ENABLED = OLD;
  });

  describe('with PROGRAM_MANUAL_FEE_ENABLED=1', () => {
    beforeEach(() => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    });

    it.each(SOURCES)(
      'a %s catalogue sync refreshes the partner rate and never sets the member rate',
      (source) => {
        const update = buildManagedAffiliateSyncUpdate(
          source,
          FEED_ROW,
          SYNCED_AT,
        );

        expect(update?.$set).toEqual(
          expect.objectContaining({
            commissions: [{ Commission: '4%' }],
            currency: 'THB',
            max_cap: 500,
          }),
        );
        expect(update?.$set).not.toHaveProperty('commission_store');
        // Nor on insert: the member rate is the admin's from the first save.
        expect(update?.$setOnInsert).not.toHaveProperty('commission_store');
      },
    );

    it('the daily run keeps the stored cap and still sets no member rate', () => {
      const built = buildManagedAffiliateSyncUpdate(
        'involve',
        FEED_ROW,
        SYNCED_AT,
      );
      const update = keepStoredPayoutCap(built!);

      expect(update.$set).not.toHaveProperty('commission_store');
      expect(update.$set).not.toHaveProperty('max_cap');
      expect(update.$setOnInsert).toEqual(
        expect.objectContaining({ max_cap: 500 }),
      );
      expect(update.$setOnInsert).not.toHaveProperty('commission_store');
    });

    it("an admin's Sync now and the multi-link refresh write the partner rate only", () => {
      const patch = buildManagedAffiliateRefreshPatch(FEED_ROW, SYNCED_AT);

      expect(patch).toEqual(
        expect.objectContaining({ commissions: [{ Commission: '4%' }] }),
      );
      expect(patch).not.toHaveProperty('commission_store');
    });

    it('Fetch best drops a member rate a provider refresh returns', () => {
      expect(
        fenceAffiliateSyncPatch({
          commissions: [{ Commission: '4%' }],
          commission_store: 2.8,
          commission_tracking: 'CPS',
        }),
      ).toEqual({
        commissions: [{ Commission: '4%' }],
        commission_tracking: 'CPS',
      });
    });
  });

  describe.each([
    ['unset', undefined],
    ['0', '0'],
    ['true', 'true'],
  ])('with PROGRAM_MANUAL_FEE_ENABLED %s (off: as before)', (_label, value) => {
    beforeEach(() => {
      if (value === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      else process.env.PROGRAM_MANUAL_FEE_ENABLED = value;
    });

    it('the allowlist still lets a feed member rate through, exactly as today', () => {
      expect(
        buildManagedAffiliateSyncUpdate('involve', FEED_ROW, SYNCED_AT)?.$set,
      ).toEqual(expect.objectContaining({ commission_store: 2.8 }));
      expect(buildManagedAffiliateRefreshPatch(FEED_ROW, SYNCED_AT)).toEqual(
        expect.objectContaining({ commission_store: 2.8 }),
      );
      expect(
        fenceAffiliateSyncPatch({
          commissions: [{ Commission: '4%' }],
          commission_store: 2.8,
        }),
      ).toEqual({ commissions: [{ Commission: '4%' }], commission_store: 2.8 });
    });
  });
});
