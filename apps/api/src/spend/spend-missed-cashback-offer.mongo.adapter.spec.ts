import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

import { MongoSpendMissedCashbackOfferAdapter } from './spend-missed-cashback-offer.mongo.adapter';

describe('MongoSpendMissedCashbackOfferAdapter', () => {
  it('uses ACTIVE_OFFER_FILTER, projection, sort and cap', async () => {
    const chain: Record<string, jest.Mock> = {};
    for (const step of ['select', 'sort', 'limit', 'lean']) {
      chain[step] = jest.fn(() => chain);
    }
    chain.lean.mockResolvedValue([]);
    const offerModel = { find: jest.fn(() => chain) };
    const adapter = new MongoSpendMissedCashbackOfferAdapter(
      offerModel as never,
    );
    await adapter.listActiveOffersForMatch();
    expect(offerModel.find).toHaveBeenCalledWith({ ...ACTIVE_OFFER_FILTER });
    expect(chain.select).toHaveBeenCalledWith({
      offer_name: 1,
      merchant_id: 1,
    });
    expect(chain.sort).toHaveBeenCalledWith({ _id: 1 });
    expect(chain.limit).toHaveBeenCalledWith(2000);
    expect(chain.lean).toHaveBeenCalled();
  });
});
