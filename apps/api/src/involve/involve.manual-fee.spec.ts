import { InvolveService } from './involve.service';

/**
 * #4969 (BE-26 fee) on the Involve catalogue sync, the partner resync most
 * programs get (monthly, and daily at 05:00 with CATALOGUE_DAILY_RUN_ENABLED).
 * Founder decision A: a resync never overwrites a Manual member rate, and ops
 * are flagged when the partner's new rate puts the typed rate above the
 * member-rate limit.
 */

const STORED_ID = '6720d0c0ffee000000004969';
const BRAND_ID = '6720d0c0ffee00000000b001';

/** The stored program: typed 3.00% while the partner paid 5% (limit 3.50). */
function storedProgram(feeMode: 'manual' | 'auto' | undefined) {
  return {
    _id: STORED_ID,
    brand_id: BRAND_ID,
    source: 'involve',
    offer_id: 4969,
    offer_name: 'Partner campaign',
    currency: 'THB',
    ...(feeMode ? { fee_mode: feeMode } : {}),
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
  };
}

/** The partner now pays 4% (limit 2.80), and the row carries a member rate. */
const FEED_ROW = {
  offer_id: 4969,
  merchant_id: 49690,
  offer_name: 'Partner campaign',
  currency: 'THB',
  commissions: [{ Commission: '4%' }],
  commission_store: 2.8,
};

function setup(
  stored: Record<string, unknown> | null,
  /** Catalogue rows the relink step reads (a relinked card claims its feed id). */
  catalogue: Record<string, unknown>[] = [],
) {
  const offerModel = {
    find: jest.fn(() => {
      let projection = '';
      const query = {
        select: jest.fn((fields: string) => {
          projection = String(fields);
          return query;
        }),
        lean: jest.fn(() =>
          Promise.resolve(
            projection.includes('provider_merchant_id') ? catalogue : [],
          ),
        ),
      };
      return query;
    }),
    // #3982: the commercial before-read on each upsert.
    findOne: jest.fn(() => {
      const query = {
        select: jest.fn(() => query),
        session: jest.fn(() => query),
        lean: jest.fn(() => ({ exec: () => Promise.resolve(stored) })),
      };
      return query;
    }),
    updateOne: jest.fn().mockResolvedValue({ upsertedId: null }),
    updateMany: jest.fn().mockResolvedValue({}),
    exists: jest.fn().mockResolvedValue(null),
  };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue({ system: 30 }),
    })),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(({ legacy }: { legacy: () => unknown }) =>
      legacy(),
    ),
    withIntegrityMutation: jest.fn(),
  };
  const service = new InvolveService(
    { get: jest.fn(), set: jest.fn() } as never,
    offerModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    feeRateModel as never,
    {} as never,
    categoryIntegrity as never,
    undefined,
    undefined,
    adminActivity as never,
    undefined,
  );
  jest
    .spyOn(service, 'getOfferAll')
    .mockResolvedValue({ data: { data: [FEED_ROW], nextPage: null } } as never);
  return { service, offerModel, adminActivity, feeRateModel };
}

/** The sync's write for offer 4969: by its id, or through a claimed card's `$or`. */
function syncWrite(offerModel: { updateOne: jest.Mock }) {
  const call = offerModel.updateOne.mock.calls.find(([filter]) => {
    const f = filter as { offer_id?: unknown; $or?: unknown };
    return f.offer_id === 4969 || JSON.stringify(f.$or ?? '').includes('4969');
  });
  return call?.[1] as { $set: Record<string, unknown> } | undefined;
}

function flags(adminActivity: { append: jest.Mock }) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === 'offer.member_rate.above_partner');
}

describe('Involve catalogue sync and the Manual GoGoCash fee (#4969)', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
  });
  afterEach(() => {
    process.env = { ...OLD };
    jest.clearAllMocks();
  });

  describe('with PROGRAM_MANUAL_FEE_ENABLED=1', () => {
    beforeEach(() => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    });

    it('never overwrites the typed rate, and flags the program when the new partner rate puts it above the limit', async () => {
      const { service, offerModel, adminActivity } = setup(
        storedProgram('manual'),
      );

      await service.findAll();

      const write = syncWrite(offerModel);
      expect(write?.$set).toEqual(
        expect.objectContaining({ commissions: [{ Commission: '4%' }] }),
      );
      expect(write?.$set).not.toHaveProperty('commission_store');
      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({
          actor_type: 'system',
          actor_id: 'catalogue-sync:involve',
          entity_id: STORED_ID,
          metadata: expect.objectContaining({
            trigger: 'partner_sync',
            fee_mode: 'manual',
            brand_id: BRAND_ID,
            fee_percent: 30,
            findings: [
              { field: 'commission_store', member: '3%', ceiling: '2.8%' },
            ],
          }),
        }),
      ]);
    });

    it('reads the fee and the stored mode for the flag', async () => {
      const { service, offerModel, feeRateModel } = setup(
        storedProgram('manual'),
      );

      await service.findAll();

      expect(feeRateModel.findOne).toHaveBeenCalled();
      const selects = offerModel.findOne.mock.results.map(
        (result) =>
          (result.value as { select: jest.Mock }).select.mock.calls[0]?.[0],
      );
      expect(selects.length).toBeGreaterThan(0);
      for (const select of selects) {
        expect(String(select).split(' ')).toEqual(
          expect.arrayContaining([
            'fee_mode',
            'commission_store',
            'commissions',
            'product_type',
          ]),
        );
      }
    });

    it('does the same on a relinked card whose live campaign is the feed row', async () => {
      // The card keeps catalogue id 120045; its live campaign 4969 is in
      // provider_offer_id, so the sync refreshes the card it claims.
      const { service, offerModel, adminActivity } = setup(
        storedProgram('manual'),
        [{ _id: STORED_ID, offer_id: 120045, provider_offer_id: 4969 }],
      );

      await service.findAll();

      const claimed = offerModel.updateOne.mock.calls.find(([filter]) =>
        JSON.stringify((filter as { $or?: unknown }).$or ?? '').includes(
          '4969',
        ),
      );
      expect(claimed).toBeDefined();
      const claimedWrite = claimed?.[1] as
        { $set: Record<string, unknown> } | undefined;
      expect(claimedWrite?.$set).toBeDefined();
      expect(claimedWrite?.$set).not.toHaveProperty('commission_store');
      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({
          entity_id: STORED_ID,
          metadata: expect.objectContaining({ fee_mode: 'manual' }),
        }),
      ]);
    });

    it('does not flag an Auto program', async () => {
      const { service, adminActivity } = setup(storedProgram('auto'));

      await service.findAll();

      expect(flags(adminActivity)).toEqual([]);
    });
  });

  describe('with PROGRAM_MANUAL_FEE_ENABLED off', () => {
    it('writes and flags exactly as before', async () => {
      delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      const { service, offerModel, adminActivity, feeRateModel } = setup(
        storedProgram('manual'),
      );

      await service.findAll();

      expect(syncWrite(offerModel)?.$set).toEqual(
        expect.objectContaining({ commission_store: 2.8 }),
      );
      expect(flags(adminActivity)).toEqual([]);
      expect(feeRateModel.findOne).not.toHaveBeenCalled();
    });
  });
});
