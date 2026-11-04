import { Logger } from '@nestjs/common';

import { ImpactAffiliateProvider } from './impact.provider';

/**
 * #4969 (BE-26 fee) on the refresh-only Impact catalogue sync. It never writes
 * a member rate (#3111 slice 3), but it does write the partner's new terms:
 * founder decision A flags a Manual program whose typed rate the new partner
 * rate puts above the member-rate limit.
 */

const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';
const STORED_ID = '6720d0c0ffee000000004973';

/** Typed 3.00% while the partner paid 5% (limit 3.50 at a 30% fee). */
function storedProgram(feeMode: 'manual' | 'auto') {
  return {
    _id: STORED_ID,
    brand_id: '6720d0c0ffee00000000b005',
    source: 'impact',
    offer_id: 50251,
    fee_mode: feeMode,
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
  };
}

/** Impact's ACTIVE contract now pays 4% (limit 2.80). */
const CONTRACT = {
  Id: 'C-50251',
  CampaignId: '50251',
  Status: 'ACTIVE',
  HasCampaignTerms: false,
  Terms: {
    Currency: 'USD',
    EventPayouts: [{ EventTypeName: 'Online Sale', DefaultPayoutRate: '4' }],
  },
};

function setup(stored: Record<string, unknown>[]) {
  const findChain = {
    select: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(stored),
  };
  const offerModel = {
    find: jest.fn().mockReturnValue(findChain),
    updateOne: jest
      .fn()
      .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
  };
  const impactService = {
    getActiveContracts: jest.fn().mockResolvedValue([CONTRACT]),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue({ system: 30 }),
    })),
  };
  const provider = new ImpactAffiliateProvider(
    offerModel as never,
    {} as never,
    impactService as never,
    adminActivity as never,
    feeRateModel as never,
  );
  return { provider, offerModel, findChain, adminActivity, feeRateModel };
}

function flags(adminActivity: { append: jest.Mock }) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === 'offer.member_rate.above_partner');
}

describe('Impact catalogue refresh and the Manual GoGoCash fee (#4969)', () => {
  const OLD_ENV = { ...process.env };
  beforeEach(() => {
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
    process.env.IMPACT_CATALOGUE_REFRESH_ENABLED = '1';
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...OLD_ENV };
    jest.restoreAllMocks();
  });

  describe('with PROGRAM_MANUAL_FEE_ENABLED=1', () => {
    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    it('reads the mode and typed rates, and flags the Manual program the new terms put above the limit', async () => {
      const { provider, offerModel, findChain, adminActivity } = setup([
        storedProgram('manual'),
      ]);

      await expect(provider.syncOffers()).resolves.toEqual({ upserted: 1 });

      expect(String(findChain.select.mock.calls[0][0]).split(' ')).toEqual(
        expect.arrayContaining([
          '_id',
          'brand_id',
          'offer_id',
          'commissions',
          'fee_mode',
          'commission_store',
          'product_type',
        ]),
      );
      // The refresh still writes the partner terms only.
      expect(offerModel.updateOne.mock.calls[0][1].$set).not.toHaveProperty(
        'commission_store',
      );
      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({
          actor_type: 'system',
          actor_id: 'catalogue-sync:impact',
          actor_label: 'Impact catalogue sync',
          entity_id: STORED_ID,
          metadata: expect.objectContaining({
            trigger: 'partner_sync',
            fee_mode: 'manual',
            source: 'impact',
            findings: [
              { field: 'commission_store', member: '3%', ceiling: '2.8%' },
            ],
          }),
        }),
      ]);
    });

    it('flags nothing on an Auto program', async () => {
      const { provider, adminActivity } = setup([storedProgram('auto')]);

      await provider.syncOffers();

      expect(flags(adminActivity)).toEqual([]);
    });

    it('flags nothing when the write matched no program (set to manual sync since the read)', async () => {
      const { provider, offerModel, adminActivity } = setup([
        storedProgram('manual'),
      ]);
      offerModel.updateOne.mockResolvedValue({
        matchedCount: 0,
        modifiedCount: 0,
      });

      await provider.syncOffers();

      expect(flags(adminActivity)).toEqual([]);
    });

    it('in dry-run, writes nothing and flags nothing', async () => {
      process.env.IMPACT_CATALOGUE_REFRESH_ENABLED = 'dry-run';
      const { provider, offerModel, adminActivity } = setup([
        storedProgram('manual'),
      ]);

      await provider.syncOffers();

      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(flags(adminActivity)).toEqual([]);
    });
  });

  it('with the switch off, reads exactly as before, no fee, and flags nothing', async () => {
    delete process.env[SWITCH];
    const { provider, findChain, adminActivity, feeRateModel } = setup([
      storedProgram('manual'),
    ]);

    await provider.syncOffers();

    expect(findChain.select).toHaveBeenCalledWith('offer_id commissions');
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
    expect(flags(adminActivity)).toEqual([]);
  });
});
