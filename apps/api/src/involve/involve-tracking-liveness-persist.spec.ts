import { Types } from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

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

function portFromUpdateOne(updateOne: jest.Mock) {
  return {
    persistHopFieldsOnly: jest.fn(async (offerId, hopFields) => {
      await updateOne({ _id: offerId }, { $set: hopFields });
    }),
    tryHideLiveOnPausedHop: jest.fn(async (offerId, hideSet, partnerHidden) => {
      const result = await updateOne(
        {
          _id: offerId,
          tracking_liveness_skip_auto_hide: { $ne: true },
          ...ACTIVE_OFFER_FILTER,
        },
        { $set: { ...hideSet, ...partnerHidden } },
      );
      return result ?? { matchedCount: 0 };
    }),
    tryHideNotYetUnavailableOnPausedHop: jest.fn(
      async (offerId, hideSet, partnerHidden) => {
        const result = await updateOne(
          {
            _id: offerId,
            tracking_liveness_skip_auto_hide: { $ne: true },
            partner_availability: { $ne: 'unavailable' },
          },
          { $set: { ...hideSet, ...partnerHidden } },
        );
        return result ?? { matchedCount: 0 };
      },
    ),
    tryHideWhenAutoHideAllowed: jest.fn(async (offerId, hideSet) => {
      const result = await updateOne(
        {
          _id: offerId,
          tracking_liveness_skip_auto_hide: { $ne: true },
        },
        { $set: hideSet },
      );
      return result ?? { matchedCount: 0 };
    }),
    persistHopFieldsFallback: jest.fn(async (offerId, hopFields) => {
      await updateOne({ _id: offerId }, { $set: hopFields });
    }),
  } as never;
}

describe('persistHopObservationAndMaybeHide', () => {
  const offerId = new Types.ObjectId();

  it('hides paused hops only when skip_auto_hide is not set', async () => {
    const updateOne = jest
      .fn()
      .mockResolvedValueOnce({ matchedCount: 1, n: 1 });
    const result = await persistHopObservationAndMaybeHide({
      port: portFromUpdateOne(updateOne),
      offerId,
      observation: paused,
      actor,
    });
    expect(result.hidden).toBe(true);
    expect(updateOne).toHaveBeenCalledTimes(1);
    // #3112 S1: the first write is the fresh hide, which saves why. #4108 N1:
    // it matches only a row that is customer-live when it lands, so a live
    // row is marked as live by the write itself.
    expect(updateOne.mock.calls[0][0]).toEqual({
      _id: offerId,
      tracking_liveness_skip_auto_hide: { $ne: true },
      ...ACTIVE_OFFER_FILTER,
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
      // #3112 S1 and #4108 N1: the live hide, the not-live hide and the re-hide
      // all miss (skip set).
      .mockResolvedValueOnce({ matchedCount: 0, n: 0 })
      .mockResolvedValueOnce({ matchedCount: 0, n: 0 })
      .mockResolvedValueOnce({ matchedCount: 0, n: 0 })
      .mockResolvedValueOnce({ matchedCount: 1 });
    const result = await persistHopObservationAndMaybeHide({
      port: portFromUpdateOne(updateOne),
      offerId,
      observation: paused,
      actor,
    });
    expect(result.hidden).toBe(false);
    expect(updateOne).toHaveBeenCalledTimes(4);
    expect(updateOne.mock.calls[3][1].$set.tracking_hop_class).toBe(
      'paused_interstitial',
    );
    expect(
      updateOne.mock.calls[3][1].$set.partner_availability,
    ).toBeUndefined();
  });

  describe('#3112 S1 saved hide reason', () => {
    const now = new Date('2026-10-21T22:00:00.000Z');
    const system = {
      type: 'system' as const,
      id: 'cron:offer-sync',
      label: 'monthly-findAll',
    };

    it('saves why, who, when and that it was live on a fresh hide of a live row', async () => {
      const updateOne = jest.fn().mockResolvedValueOnce({ matchedCount: 1 });
      const result = await persistHopObservationAndMaybeHide({
        port: portFromUpdateOne(updateOne),
        offerId,
        observation: paused,
        actor,
        now,
      });
      expect(result).toEqual(
        expect.objectContaining({ hidden: true, newlyHidden: true }),
      );
      expect(updateOne.mock.calls[0][1].$set).toEqual(
        expect.objectContaining({
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
          partner_hidden_at: now,
          partner_hidden_by_type: 'admin',
          partner_hidden_by_id: 'admin-1',
          partner_hidden_by_label: 'ops',
          partner_hidden_was_live: true,
        }),
      );
    });

    // #4108 N1: a draft the probe hides is not customer-live, so its marker is
    // false. The live write misses, and the not-live write makes the hide.
    it('marks a fresh hide of a row that is not customer-live as not live', async () => {
      const updateOne = jest
        .fn()
        .mockResolvedValueOnce({ matchedCount: 0 })
        .mockResolvedValueOnce({ matchedCount: 1 });
      const append = jest.fn().mockResolvedValue(undefined);
      const result = await persistHopObservationAndMaybeHide({
        port: portFromUpdateOne(updateOne),
        offerId,
        observation: paused,
        actor: system,
        now,
        activity: { append },
        label: 'Draft Shop',
      });
      expect(result).toEqual(
        expect.objectContaining({ hidden: true, newlyHidden: true }),
      );
      expect(updateOne.mock.calls[1][0]).toEqual({
        _id: offerId,
        tracking_liveness_skip_auto_hide: { $ne: true },
        partner_availability: { $ne: 'unavailable' },
      });
      expect(updateOne.mock.calls[1][1].$set).toEqual(
        expect.objectContaining({
          partner_hidden_reason: 'link_paused',
          partner_hidden_was_live: false,
        }),
      );
      expect(append.mock.calls[0][0].metadata).toEqual(
        expect.objectContaining({ was_live: false }),
      );
    });

    it('keeps the older reason on a row that was hidden already', async () => {
      const updateOne = jest
        .fn()
        .mockResolvedValueOnce({ matchedCount: 0 })
        .mockResolvedValueOnce({ matchedCount: 0 })
        .mockResolvedValueOnce({ matchedCount: 1 });
      const result = await persistHopObservationAndMaybeHide({
        port: portFromUpdateOne(updateOne),
        offerId,
        observation: paused,
        actor,
        now,
      });
      expect(result).toEqual(
        expect.objectContaining({ hidden: true, newlyHidden: false }),
      );
      expect(updateOne.mock.calls[2][0]).toEqual({
        _id: offerId,
        tracking_liveness_skip_auto_hide: { $ne: true },
      });
      expect(updateOne.mock.calls[2][1].$set.partner_availability).toBe(
        'unavailable',
      );
      expect(updateOne.mock.calls[2][1].$set).not.toHaveProperty(
        'partner_hidden_reason',
      );
      expect(updateOne.mock.calls[2][1].$set).not.toHaveProperty(
        'partner_hidden_was_live',
      );
    });

    it('audits a system hide once, and leaves an admin probe to its caller', async () => {
      const append = jest.fn().mockResolvedValue(undefined);
      await persistHopObservationAndMaybeHide({
        port: portFromUpdateOne(
          jest.fn().mockResolvedValueOnce({ matchedCount: 1 }),
        ),
        offerId,
        observation: paused,
        actor: system,
        now,
        activity: { append },
        label: 'Double A Thailand',
      });
      expect(append).toHaveBeenCalledTimes(1);
      expect(append.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          actor_type: 'system',
          actor_id: 'cron:offer-sync',
          action: 'catalogue.brand_hidden',
          entity_id: String(offerId),
          summary: 'monthly-findAll hid Double A Thailand · Partner sync',
          metadata: expect.objectContaining({
            reason: 'link_paused',
            was_live: true,
          }),
        }),
      );

      const adminAppend = jest.fn();
      await persistHopObservationAndMaybeHide({
        port: portFromUpdateOne(
          jest.fn().mockResolvedValueOnce({ matchedCount: 1 }),
        ),
        offerId,
        observation: paused,
        actor,
        now,
        activity: { append: adminAppend },
      });
      expect(adminAppend).not.toHaveBeenCalled();
    });
  });

  it('never hides a merchant hop', async () => {
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    const result = await persistHopObservationAndMaybeHide({
      port: portFromUpdateOne(updateOne),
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
