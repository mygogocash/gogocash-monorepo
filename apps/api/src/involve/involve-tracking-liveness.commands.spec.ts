import { Types } from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

import { MongoInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.mongo.adapter';

const OFFER = new Types.ObjectId('aaaaaaaaaaaaaaaaaaaaaaa1');

describe('Involve tracking liveness command replay (#6398 Part 4 PR B)', () => {
  it('replays main’s tryHideLiveOnPausedHop filter and $set', async () => {
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    await new MongoInvolveTrackingLivenessAdapter(
      { updateOne } as never,
      {} as never,
    ).tryHideLiveOnPausedHop(
      OFFER,
      { tracking_hop_class: 'paused_interstitial' },
      { partner_availability: 'unavailable' },
    );
    expect(updateOne).toHaveBeenCalledWith(
      {
        _id: OFFER,
        tracking_liveness_skip_auto_hide: { $ne: true },
        ...ACTIVE_OFFER_FILTER,
      },
      {
        $set: {
          tracking_hop_class: 'paused_interstitial',
          partner_availability: 'unavailable',
        },
      },
    );
  });

  it('replays main’s createIndexes on startRunIndexSetup', async () => {
    const createIndexes = jest.fn().mockResolvedValue(undefined);
    const adapter = new MongoInvolveTrackingLivenessAdapter(
      {} as never,
      { createIndexes } as never,
    );
    await adapter.startRunIndexSetup();
    expect(createIndexes).toHaveBeenCalled();
  });
});
