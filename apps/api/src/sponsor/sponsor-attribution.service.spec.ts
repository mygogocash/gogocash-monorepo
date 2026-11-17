import { Types } from 'mongoose';

import { SponsorAttributionService } from './sponsor-attribution.service';
import { MongoSponsorAttributionAdapter } from './sponsor-attribution.mongo.adapter';

/**
 * Callers: Jest. Schemas: mocked attribution_events.
 * User instruction: billable confirm idempotent.
 */
describe('SponsorAttributionService', () => {
  const userId = new Types.ObjectId().toHexString();
  const missionId = new Types.ObjectId();
  const campaignId = new Types.ObjectId();
  const linkId = new Types.ObjectId();

  function build() {
    const click = {
      type: 'click',
      link_id: linkId,
      click_id: 'clk_abc',
      quest_id: 'quest_1',
      mission_id: missionId,
      sponsor_campaign_id: campaignId,
      user_id_internal: userId,
      occurred_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    };

    const findOne = jest.fn().mockReturnValue({
      sort: () => ({
        lean: () => ({
          exec: async () => click,
        }),
      }),
    });

    const findOneAndUpdate = jest.fn().mockResolvedValue({
      type: 'confirm',
      billable: true,
    });
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });

    const eventModel = {
      findOne,
      findOneAndUpdate,
      updateOne,
    };
    const campaignModel = {
      findById: jest.fn().mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: async () => ({
              attr_window_days: 7,
              offer_id: 101,
              merchant_id: 202,
            }),
          }),
        }),
      }),
    };

    const service = new SponsorAttributionService(
      new MongoSponsorAttributionAdapter(
        eventModel as never,
        campaignModel as never,
      ),
    );
    return { service, findOneAndUpdate, updateOne, eventModel };
  }

  it('approved + click in window → billable confirm', async () => {
    const { service, findOneAndUpdate } = build();
    await service.observeConversion({
      conversion_id: 'conv_1',
      conversion_status: 'approved',
      aff_sub1: `user_id:${userId}`,
      offer_id: 101,
      merchant_id: 202,
      datetime_conversion: new Date().toISOString(),
    });
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'confirm', conversion_id: 'conv_1' },
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({ type: 'confirm' }),
        $set: expect.objectContaining({
          billable: true,
          billable_reason: 'confirmed',
        }),
      }),
      expect.any(Object),
    );
  });

  it('never names one path in both $setOnInsert and $set, which MongoDB refuses (#6714)', async () => {
    const { service, findOneAndUpdate } = build();
    await service.observeConversion({
      conversion_id: 'conv_1',
      conversion_status: 'approved',
      aff_sub1: `user_id:${userId}`,
      offer_id: 101,
      merchant_id: 202,
      datetime_conversion: new Date().toISOString(),
    });
    const update = findOneAndUpdate.mock.calls[0]?.[1] as {
      $setOnInsert: Record<string, unknown>;
      $set: Record<string, unknown>;
    };
    expect(Object.keys(update.$set).sort()).toEqual([
      'billable',
      'billable_reason',
      'occurred_at',
      'received_at',
    ]);
    expect(
      Object.keys(update.$setOnInsert).filter((path) => path in update.$set),
    ).toEqual([]);
  });

  it('confirm idempotent — duplicate key does not throw', async () => {
    const { service, findOneAndUpdate, updateOne } = build();
    findOneAndUpdate.mockRejectedValueOnce(
      Object.assign(new Error('E11000'), { code: 11000 }),
    );
    await expect(
      service.observeConversion({
        conversion_id: 'conv_dup',
        conversion_status: 'approved',
        aff_sub1: `user_id:${userId}`,
        offer_id: 101,
        merchant_id: 202,
        datetime_conversion: new Date().toISOString(),
      }),
    ).resolves.toBeUndefined();
    expect(updateOne).toHaveBeenCalled();
  });

  it('quest_synthetic_reward → no event write', async () => {
    const { service, findOneAndUpdate, eventModel } = build();
    await service.observeConversion({
      conversion_id: 'conv_syn',
      conversion_status: 'approved',
      quest_synthetic_reward: true,
      aff_sub1: `user_id:${userId}`,
    });
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(eventModel.findOne).not.toHaveBeenCalled();
  });

  it('pending → track not billable', async () => {
    const { service, findOneAndUpdate } = build();
    await service.observeConversion({
      conversion_id: 'conv_pending',
      conversion_status: 'pending',
      aff_sub1: `user_id:${userId}`,
      offer_id: 101,
      merchant_id: 202,
      datetime_conversion: new Date().toISOString(),
    });
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'track', conversion_id: 'conv_pending' },
      expect.objectContaining({
        $set: expect.objectContaining({ billable: false, type: 'track' }),
      }),
      expect.any(Object),
    );
  });

  it('cross-merchant conversion does not join sponsored click', async () => {
    const { service, findOneAndUpdate, eventModel } = build();
    await service.observeConversion({
      conversion_id: 'conv_other_merchant',
      conversion_status: 'approved',
      aff_sub1: `user_id:${userId}`,
      offer_id: 999,
      merchant_id: 888,
      datetime_conversion: new Date().toISOString(),
    });
    expect(eventModel.findOne).toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('stores the order value in satang cut, never rounded (#3106)', async () => {
    const { service, findOneAndUpdate } = build();
    await service.observeConversion({
      conversion_id: 'conv_gmv_cut',
      conversion_status: 'approved',
      aff_sub1: `user_id:${userId}`,
      offer_id: 101,
      merchant_id: 202,
      datetime_conversion: new Date().toISOString(),
      sale_amount: 99.999,
    });
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'confirm', conversion_id: 'conv_gmv_cut' },
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({ gmv_satang: 9999 }),
      }),
      expect.any(Object),
    );
  });

  it('settles float noise in the order value, so a whole satang is never lost (#3106)', async () => {
    const { service, findOneAndUpdate } = build();
    await service.observeConversion({
      conversion_id: 'conv_gmv_noise',
      conversion_status: 'approved',
      aff_sub1: `user_id:${userId}`,
      offer_id: 101,
      merchant_id: 202,
      datetime_conversion: new Date().toISOString(),
      // 1.15 x 100 is 114.99999999999999 in binary: a bare Math.trunc gives 114.
      sale_amount: 1.15,
    });
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'confirm', conversion_id: 'conv_gmv_noise' },
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({ gmv_satang: 115 }),
      }),
      expect.any(Object),
    );
  });

  it('stores a non-finite order value as 0 satang, never NaN (#3106)', async () => {
    const { service, findOneAndUpdate } = build();
    await service.observeConversion({
      conversion_id: 'conv_gmv_nan',
      conversion_status: 'approved',
      aff_sub1: `user_id:${userId}`,
      offer_id: 101,
      merchant_id: 202,
      datetime_conversion: new Date().toISOString(),
      sale_amount: Number.NaN,
    });
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'confirm', conversion_id: 'conv_gmv_nan' },
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({ gmv_satang: 0 }),
      }),
      expect.any(Object),
    );
  });
});
