import { Logger } from '@nestjs/common';

import { MongoImpactAdapter } from './impact.mongo.adapter';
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

function setup(
  stored: Record<string, unknown>[],
  /** Each program as its write finds it; by default, as the run read it. */
  current: Record<string, unknown>[] = stored,
) {
  const findChain = {
    select: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(stored),
  };
  // Review round 1, finding 3: the flag's read just before each write.
  let found: Record<string, unknown> | null = null;
  const flagSelect = jest.fn((_fields: string) => ({
    lean: () => Promise.resolve(found),
  }));
  const offerModel = {
    find: jest.fn().mockReturnValue(findChain),
    findOne: jest.fn((filter: { offer_id?: unknown }) => {
      found = current.find((row) => row.offer_id === filter.offer_id) ?? null;
      return { select: flagSelect };
    }),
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
    new MongoImpactAdapter(
      offerModel as never,
      {} as never,
      feeRateModel as never,
    ),
    impactService as never,
    adminActivity as never,
  );
  return {
    provider,
    offerModel,
    findChain,
    flagSelect,
    adminActivity,
    feeRateModel,
  };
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

    it('reads the program just before its write, with the mode and typed rates, and flags the Manual program the new terms put above the limit', async () => {
      const { provider, offerModel, findChain, flagSelect, adminActivity } =
        setup([storedProgram('manual')]);

      await expect(provider.syncOffers()).resolves.toEqual({ upserted: 1 });

      // The plan's read is as before; the flag reads the program by the
      // write's own filter, just before the write.
      expect(findChain.select).toHaveBeenCalledWith('offer_id commissions');
      const writeFilter = offerModel.updateOne.mock.calls[0][0];
      expect(offerModel.findOne).toHaveBeenCalledWith(writeFilter);
      expect(offerModel.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        offerModel.updateOne.mock.invocationCallOrder[0],
      );
      expect(String(flagSelect.mock.calls[0][0]).split(' ')).toEqual(
        expect.arrayContaining([
          '_id',
          'brand_id',
          'offer_id',
          'commissions',
          'fee_mode',
          'commission_store',
          'product_type',
          'countries_iso',
          'countries',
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

    // Review round 1, finding 3: the run reads its programs once, then
    // writes them one by one, while another writer (a Sync now, a second
    // run) may save the same terms. Each write is judged against the
    // program as it is just before that write.
    it('does not flag again new terms another writer already saved during the run', async () => {
      const { provider, adminActivity } = setup(
        [storedProgram('manual')],
        [{ ...storedProgram('manual'), commissions: [{ Commission: '4%' }] }],
      );

      await provider.syncOffers();

      expect(flags(adminActivity)).toEqual([]);
    });

    it('flags a program an admin set to Manual after the run read it', async () => {
      const { provider, adminActivity } = setup(
        [storedProgram('auto')],
        [storedProgram('manual')],
      );

      await provider.syncOffers();

      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({ entity_id: STORED_ID }),
      ]);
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
    const { provider, offerModel, findChain, adminActivity, feeRateModel } =
      setup([storedProgram('manual')]);

    await provider.syncOffers();

    expect(findChain.select).toHaveBeenCalledWith('offer_id commissions');
    expect(offerModel.findOne).not.toHaveBeenCalled();
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
    expect(flags(adminActivity)).toEqual([]);
  });
});
