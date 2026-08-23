import { Types } from 'mongoose';

import { relinkMissingInvolveTrackingIdentities } from './involve-tracking-relink-apply';

describe('relinkMissingInvolveTrackingIdentities', () => {
  it('does not GET and applies the in-place patch on a unique host match', async () => {
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    const catalogId = new Types.ObjectId();
    const claimed = await relinkMissingInvolveTrackingIdentities(
      { updateOne },
      [
        {
          _id: catalogId,
          offer_id: 4216,
          offer_name: 'Trip.com',
          preview_url: 'https://www.trip.com/',
          tracking_link: 'https://invl.me/old',
        },
      ],
      [
        {
          offer_id: 5103,
          merchant_id: 103949,
          offer_name: 'Trip.com',
          preview_url: 'https://www.trip.com/',
          tracking_link: 'https://invl.app/new',
        },
      ],
      new Date('2026-08-22T00:00:00.000Z'),
    );
    expect(claimed).toEqual(new Set([5103]));
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls[0][0]).toEqual({ _id: catalogId });
    expect(updateOne.mock.calls[0][1].$set.offer_id).toBeUndefined();
    expect(updateOne.mock.calls[0][1].$set.provider_offer_id).toBe(5103);
    expect(updateOne.mock.calls[0][1].$set.tracking_link).toBe(
      'https://invl.app/new',
    );
  });

  it('includes unavailable catalog rows in the unique-match set', async () => {
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    await relinkMissingInvolveTrackingIdentities(
      { updateOne },
      [
        {
          _id: new Types.ObjectId(),
          offer_id: 4216,
          offer_name: 'Trip.com',
          preview_url: 'https://www.trip.com/',
          tracking_link: 'https://invl.me/old',
        },
      ],
      [
        {
          offer_id: 5103,
          merchant_id: 103949,
          offer_name: 'Trip.com',
          preview_url: 'https://www.trip.com/',
          tracking_link: 'https://invl.app/new',
        },
      ],
      new Date(),
    );
    expect(updateOne).toHaveBeenCalled();
  });

  it('passes the integrity session through to updateOne', async () => {
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    const session = { id: 'txn' } as never;
    await relinkMissingInvolveTrackingIdentities(
      { updateOne },
      [
        {
          _id: new Types.ObjectId(),
          offer_id: 1,
          offer_name: 'A',
          preview_url: 'https://a.example/',
          tracking_link: 'https://invl.me/a',
        },
      ],
      [
        {
          offer_id: 2,
          merchant_id: 2,
          offer_name: 'A',
          preview_url: 'https://a.example/',
          tracking_link: 'https://invl.app/a',
        },
      ],
      new Date(),
      session,
    );
    expect(updateOne.mock.calls[0][2]).toEqual({ session });
  });
});
