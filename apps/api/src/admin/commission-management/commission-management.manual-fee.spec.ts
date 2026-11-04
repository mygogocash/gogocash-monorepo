import { CommissionManagementController } from './commission-management.controller';
import { CommissionManagementService } from './commission-management.service';

/**
 * #4969 (BE-26 fee) on Fetch best. Founder decision A: a partner resync never
 * overwrites a Manual member rate, and ops are flagged when the partner's new
 * rate puts the typed rate above the member-rate limit. Fetch best saves the
 * partner's rate on the program, so on a Manual program it is flagged like a
 * scheduled resync, and the next sync cannot miss the change.
 */

const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';
const OFFER_ID = '6720d0c0ffee000000004972';
const ADMIN = { id: 'admin-7', label: 'ploy.k' };

/** Typed 3.00% while the partner paid 5% (limit 3.50 at a 30% fee). */
function storedProgram(feeMode: 'manual' | 'auto') {
  return {
    _id: OFFER_ID,
    brand_id: '6720d0c0ffee00000000b004',
    offer_id: 4972,
    offer_name: 'Shop A',
    source: 'involve',
    fee_mode: feeMode,
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
    currency: 'THB',
  };
}

function setup(feeMode: 'manual' | 'auto') {
  const offerModel = {
    find: jest.fn(),
    findById: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue(storedProgram(feeMode)),
    })),
    updateOne: jest.fn().mockResolvedValue({}),
  };
  // The partner now pays 4% (limit 2.80); a member rate it sends is dropped.
  const provider = {
    source: 'involve',
    isEnabled: jest.fn(() => true),
    refreshOffer: jest.fn().mockResolvedValue({
      commissions: [{ Commission: '4%' }],
      commission_store: 2.8,
    }),
  };
  const registry = { providerFor: jest.fn(() => provider) };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue({ system: 30 }),
    })),
  };
  const service = new CommissionManagementService(
    offerModel as never,
    registry as never,
    adminActivity as never,
    feeRateModel as never,
  );
  return { service, offerModel, adminActivity, feeRateModel };
}

function flags(adminActivity: { append: jest.Mock }) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === 'offer.member_rate.above_partner');
}

describe('Fetch best and the Manual GoGoCash fee (#4969)', () => {
  const OLD = process.env[SWITCH];
  afterEach(() => {
    if (OLD === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = OLD;
  });

  describe('with PROGRAM_MANUAL_FEE_ENABLED=1', () => {
    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    it('saves the partner rate only, and flags the Manual program for the admin who fetched it', async () => {
      const { service, offerModel, adminActivity } = setup('manual');

      await service.fetchBest(
        { offerId: OFFER_ID, affiliateNetworkId: 'involve_asia' },
        ADMIN,
      );

      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: OFFER_ID },
        { $set: { commissions: [{ Commission: '4%' }] } },
      );
      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-7',
          actor_label: 'ploy.k',
          entity_id: OFFER_ID,
          metadata: expect.objectContaining({
            trigger: 'partner_sync',
            fee_mode: 'manual',
            findings: [
              { field: 'commission_store', member: '3%', ceiling: '2.8%' },
            ],
          }),
        }),
      ]);
    });

    it('names Fetch best when the session carries no admin identity', async () => {
      const { service, adminActivity } = setup('manual');

      await service.fetchBest({
        offerId: OFFER_ID,
        affiliateNetworkId: 'involve_asia',
      });

      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({
          actor_type: 'system',
          actor_id: 'commission-management:fetch-best',
        }),
      ]);
    });

    it('flags nothing on an Auto program', async () => {
      const { service, adminActivity } = setup('auto');

      await service.fetchBest(
        { offerId: OFFER_ID, affiliateNetworkId: 'involve_asia' },
        ADMIN,
      );

      expect(flags(adminActivity)).toEqual([]);
    });
  });

  it('with the switch off, reads no fee and flags nothing', async () => {
    delete process.env[SWITCH];
    const { service, adminActivity, feeRateModel } = setup('manual');

    await service.fetchBest(
      { offerId: OFFER_ID, affiliateNetworkId: 'involve_asia' },
      ADMIN,
    );

    expect(feeRateModel.findOne).not.toHaveBeenCalled();
    expect(flags(adminActivity)).toEqual([]);
  });

  it('the route hands the signed-in admin to the service', async () => {
    const service = { fetchBest: jest.fn().mockResolvedValue({}) };
    const controller = new CommissionManagementController(service as never);

    await controller.fetchBest(
      { offerId: OFFER_ID, affiliateNetworkId: 'involve_asia' },
      { user: { sub: 'admin-7', username: 'ploy.k' } } as never,
    );

    expect(service.fetchBest).toHaveBeenCalledWith(
      { offerId: OFFER_ID, affiliateNetworkId: 'involve_asia' },
      expect.objectContaining({ id: 'admin-7', label: 'ploy.k' }),
    );
  });
});
