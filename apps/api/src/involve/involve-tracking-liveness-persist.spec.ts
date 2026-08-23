import { Types } from 'mongoose';

import { persistHopObservationAndMaybeHide } from './involve-tracking-liveness-persist';
import type { InvolveTrackingHopObservation } from './involve-tracking-hop';

const actor = {
  type: 'admin' as const,
  id: 'admin-1',
  label: 'ops',
};

const paused: InvolveTrackingHopObservation = {
  class: 'paused_interstitial',
  status: 200,
  host: 'invl.me',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

const merchant: InvolveTrackingHopObservation = {
  class: 'merchant',
  status: 302,
  host: 'www.trip.com',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

function offerModel(updateOne: jest.Mock) {
  return { updateOne } as never;
}

describe('persistHopObservationAndMaybeHide', () => {
  const offerId = new Types.ObjectId();

  it('hides paused hops only when skip_auto_hide is not set', async () => {
    const updateOne = jest
      .fn()
      .mockResolvedValueOnce({ matchedCount: 1, n: 1 });
    const result = await persistHopObservationAndMaybeHide({
      offerModel: offerModel(updateOne),
      offerId,
      observation: paused,
      actor,
    });
    expect(result.hidden).toBe(true);
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls[0][0]).toEqual({
      _id: offerId,
      tracking_liveness_skip_auto_hide: { $ne: true },
    });
    expect(updateOne.mock.calls[0][1].$set.partner_availability).toBe(
      'unavailable',
    );
    expect(updateOne.mock.calls[0][1].$set.tracking_hop_class).toBe(
      'paused_interstitial',
    );
  });

  it('writes hop fields only when the hide predicate matches nothing', async () => {
    const updateOne = jest
      .fn()
      .mockResolvedValueOnce({ matchedCount: 0, n: 0 })
      .mockResolvedValueOnce({ matchedCount: 1 });
    const result = await persistHopObservationAndMaybeHide({
      offerModel: offerModel(updateOne),
      offerId,
      observation: paused,
      actor,
    });
    expect(result.hidden).toBe(false);
    expect(updateOne).toHaveBeenCalledTimes(2);
    expect(updateOne.mock.calls[1][1].$set.tracking_hop_class).toBe(
      'paused_interstitial',
    );
    expect(
      updateOne.mock.calls[1][1].$set.partner_availability,
    ).toBeUndefined();
  });

  it('never hides a merchant hop', async () => {
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    const result = await persistHopObservationAndMaybeHide({
      offerModel: offerModel(updateOne),
      offerId,
      observation: merchant,
      actor,
    });
    expect(result.hidden).toBe(false);
    expect(updateOne.mock.calls[0][0]).toEqual({ _id: offerId });
    expect(
      updateOne.mock.calls[0][1].$set.partner_availability,
    ).toBeUndefined();
  });
});
