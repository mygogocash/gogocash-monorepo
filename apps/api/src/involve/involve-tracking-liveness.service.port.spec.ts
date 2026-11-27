import { Types } from 'mongoose';

import { MongoInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';

describe('InvolveTrackingLivenessService on the port (#6398 Part 4 PR B)', () => {
  it('ensureIndexReady calls through the port', async () => {
    const createIndexes = jest.fn().mockResolvedValue(undefined);
    const port = new MongoInvolveTrackingLivenessAdapter(
      {} as never,
      { createIndexes } as never,
    );
    const service = new InvolveTrackingLivenessService(
      port,
      {
        peekWarmOfferIndex: () => null,
        loadOfferIndex: async () => new Map(),
      } as never,
      { appendRequired: jest.fn() } as never,
      { dispatch: jest.fn() } as never,
      { assertGoLiveAllowed: jest.fn() } as never,
    );
    await port.startRunIndexSetup();
    await expect(service.ensureIndexReady()).resolves.toBeUndefined();
    expect(createIndexes).toHaveBeenCalled();
  });

  it('loadInvolveOffer reads through findOfferById', async () => {
    const offer = {
      _id: new Types.ObjectId('68ffba1ab92bdb08196e7ba1'),
      source: 'involve',
      offer_id: 1,
      countries_iso: ['TH'],
    };
    const port = new MongoInvolveTrackingLivenessAdapter(
      {
        findById: () => ({
          lean: () => Promise.resolve(offer),
        }),
      } as never,
      {} as never,
    );
    const service = new InvolveTrackingLivenessService(
      port,
      {
        peekWarmOfferIndex: () => null,
        loadOfferIndex: async () => new Map(),
      } as never,
      { appendRequired: jest.fn() } as never,
      { dispatch: jest.fn() } as never,
      { assertGoLiveAllowed: jest.fn() } as never,
    );
    const row = await service.getOne(String(offer._id), {
      scope: { kind: 'hq' },
      countrySet: 'all',
    });
    expect(row.offer_id).toBe(1);
  });
});
