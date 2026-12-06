import { MongoOptimiseAdapter } from './optimise.mongo.adapter';
import { OptimiseService } from './optimise.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

/**
 * #4969 (BE-26 fee) on the Optimise catalogue sync. Founder decision A: a
 * resync never overwrites a Manual member rate, and ops are flagged when the
 * partner's new rate puts the typed rate above the member-rate limit.
 */

const STORED_ID = '6720d0c0ffee000000004970';

/** Typed 3.00% while the partner paid 5% (limit 3.50 at a 30% fee). */
function storedProgram(feeMode: 'manual' | 'auto') {
  return {
    _id: STORED_ID,
    brand_id: '6720d0c0ffee00000000b002',
    source: 'optimise',
    offer_id: 4970,
    offer_name: 'Optimise campaign',
    fee_mode: feeMode,
    commission_store: 3,
    commissions: [{ commission: '5%' }],
  };
}

/** The partner now pays 4% (limit 2.80). */
const CAMPAIGN = {
  productId: 4970,
  name: 'Optimise campaign',
  status: 'live',
  advertiserId: '778',
  commission: { value: '4%', type: 'CPS' },
};

function makeService(stored: Record<string, unknown> | null) {
  const offerModel = {
    updateOne: jest.fn().mockResolvedValue({ upsertedId: null }),
    updateMany: jest.fn().mockResolvedValue({}),
    find: jest.fn(() => ({ lean: () => Promise.resolve([]) })),
    findOne: jest.fn(() => {
      const query = {
        select: jest.fn(() => query),
        lean: jest.fn(() => ({ exec: () => Promise.resolve(stored) })),
      };
      return query;
    }),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue({ system: 30 }),
    })),
  };
  const service = new OptimiseService(
    new MongoOptimiseAdapter(
      offerModel as never,
      {} as never,
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      feeRateModel as never,
    ),
    adminActivity as never,
    undefined,
  );
  jest
    .spyOn(service, 'fetchCampaignFeed')
    .mockResolvedValue({ campaigns: [CAMPAIGN], complete: false } as never);
  return { service, offerModel, adminActivity, feeRateModel };
}

function flags(adminActivity: { append: jest.Mock }) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === 'offer.member_rate.above_partner');
}

describe('Optimise catalogue sync and the Manual GoGoCash fee (#4969)', () => {
  const OLD = process.env.PROGRAM_MANUAL_FEE_ENABLED;
  afterEach(() => {
    if (OLD === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    else process.env.PROGRAM_MANUAL_FEE_ENABLED = OLD;
  });

  it('with the switch on, flags a Manual program the new partner rate puts above the limit', async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    const { service, offerModel, adminActivity } = makeService(
      storedProgram('manual'),
    );

    await service.syncOffers();

    const write = offerModel.updateOne.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(write.$set).toEqual(
      expect.objectContaining({ commissions: [{ commission: '4%' }] }),
    );
    expect(write.$set).not.toHaveProperty('commission_store');
    expect(flags(adminActivity)).toEqual([
      expect.objectContaining({
        actor_type: 'system',
        actor_id: 'catalogue-sync:optimise',
        entity_id: STORED_ID,
        metadata: expect.objectContaining({
          fee_mode: 'manual',
          source: 'optimise',
          findings: [
            { field: 'commission_store', member: '3%', ceiling: '2.8%' },
          ],
        }),
      }),
    ]);
    // The before-read carries what the flag needs.
    const select = String(
      (offerModel.findOne.mock.results[0].value as { select: jest.Mock }).select
        .mock.calls[0][0],
    ).split(' ');
    expect(select).toEqual(
      expect.arrayContaining(['fee_mode', 'commission_store', 'commissions']),
    );
  });

  it('with the switch on, does not flag an Auto program', async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    const { service, adminActivity } = makeService(storedProgram('auto'));

    await service.syncOffers();

    expect(flags(adminActivity)).toEqual([]);
  });

  it('with the switch off, flags nothing and reads no fee', async () => {
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    const { service, adminActivity, feeRateModel } = makeService(
      storedProgram('manual'),
    );

    await service.syncOffers();

    expect(flags(adminActivity)).toEqual([]);
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
  });
});
