import { MongoAccesstradeAdapter } from './accesstrade.mongo.adapter';
import { AccesstradeService } from './accesstrade.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

/**
 * #4969 (BE-26 fee) on the AccessTrade catalogue sync. Founder decision A: a
 * resync never overwrites a Manual member rate, and ops are flagged when the
 * partner's new rate puts the typed rate above the member-rate limit. The
 * sync reads a stored program only while the switch is on, and only a Manual
 * one, so an off run makes exactly the reads and writes it made before.
 */

const STORED_ID = '6720d0c0ffee000000004971';

/** Typed 3.00% while the partner paid 5% (limit 3.50 at a 30% fee). */
const MANUAL_PROGRAM = {
  _id: STORED_ID,
  brand_id: '6720d0c0ffee00000000b003',
  source: 'accesstrade',
  offer_id: 4971,
  fee_mode: 'manual',
  commission_store: 3,
  commissions: [{ CPS: '5%' }],
};

/** The partner now pays 4% (limit 2.80). */
const CAMPAIGN = {
  id: 4971,
  name: 'Shopee',
  status: 'RUNNING',
  defaultRewards: [{ type: 'CPS', reward: '4%' }],
};

function makeService(manualStored: Record<string, unknown> | null) {
  /** What each before-read selects. */
  const selected: unknown[] = [];
  const findOne = jest.fn(() => {
    const query = {
      select: jest.fn((fields: unknown) => {
        selected.push(fields);
        return query;
      }),
      lean: jest.fn(() => ({ exec: () => Promise.resolve(manualStored) })),
    };
    return query;
  });
  const offerModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
    find: jest.fn().mockReturnValue({
      limit: () => ({ lean: () => Promise.resolve([]) }),
      lean: () => Promise.resolve([]),
    }),
    findOne,
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue({ system: 30 }),
    })),
  };
  const service = new AccesstradeService(
    new MongoAccesstradeAdapter(
      offerModel as never,
      {} as never,
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      feeRateModel as never,
    ),
    adminActivity as never,
  );
  jest
    .spyOn(
      service as never as Record<string, jest.Mock>,
      'fetchAllCampaigns' as never,
    )
    .mockResolvedValue([CAMPAIGN] as never);
  return { service, offerModel, adminActivity, feeRateModel, selected };
}

function flags(adminActivity: { append: jest.Mock }) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === 'offer.member_rate.above_partner');
}

describe('AccessTrade catalogue sync and the Manual GoGoCash fee (#4969)', () => {
  const OLD = { ...process.env };
  afterEach(() => {
    process.env = { ...OLD };
  });

  it('with the switch on, never writes the member rate and flags the Manual program the new partner rate puts above the limit', async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    const { service, offerModel, adminActivity, selected } =
      makeService(MANUAL_PROGRAM);

    await service.syncOffers();

    // Only a Manual program is read, by the same identity the write uses.
    expect(offerModel.findOne).toHaveBeenCalledWith({
      source: 'accesstrade',
      offer_id: 4971,
      fee_mode: 'manual',
    });
    // Review round 1, finding 6 (mutant A): the read selects every field the
    // flag reads. A stored program read without its mode is never Manual, so
    // a narrower read would silence the flag.
    expect(String(selected[0]).split(' ')).toEqual(
      expect.arrayContaining([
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
      ]),
    );
    const write = offerModel.updateOne.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(write.$set).toEqual(
      expect.objectContaining({ commissions: [{ CPS: '4%' }] }),
    );
    expect(write.$set).not.toHaveProperty('commission_store');
    expect(flags(adminActivity)).toEqual([
      expect.objectContaining({
        actor_type: 'system',
        actor_id: 'catalogue-sync:accesstrade',
        actor_label: 'AccessTrade catalogue sync',
        entity_id: STORED_ID,
        metadata: expect.objectContaining({
          fee_mode: 'manual',
          source: 'accesstrade',
          findings: [
            { field: 'commission_store', member: '3%', ceiling: '2.8%' },
          ],
        }),
      }),
    ]);
  });

  it('with the switch on, flags nothing for a program that is not Manual', async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    const { service, adminActivity } = makeService(null);

    await service.syncOffers();

    expect(flags(adminActivity)).toEqual([]);
  });

  it('with the switch off, reads no stored program and no fee, and flags nothing', async () => {
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    const { service, offerModel, adminActivity, feeRateModel } =
      makeService(MANUAL_PROGRAM);

    await service.syncOffers();

    expect(offerModel.findOne).not.toHaveBeenCalled();
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
    expect(flags(adminActivity)).toEqual([]);
  });
});
