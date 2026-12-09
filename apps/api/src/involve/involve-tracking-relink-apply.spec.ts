import { Types } from 'mongoose';

import {
  relinkMissingInvolveTrackingIdentities,
  type OfferRelinkWriter,
} from './involve-tracking-relink-apply';

function makeFakeWriter() {
  const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
  const writer: OfferRelinkWriter = {
    applyRelinkPatch: (id, setFields, options) =>
      updateOne({ _id: id }, { $set: setFields }, options),
  };
  return { updateOne, writer };
}

describe('relinkMissingInvolveTrackingIdentities', () => {
  it('does not GET and applies the in-place patch on a unique host match', async () => {
    const { updateOne, writer } = makeFakeWriter();
    const catalogId = new Types.ObjectId();
    const claimed = await relinkMissingInvolveTrackingIdentities(
      writer,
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
    const { updateOne, writer } = makeFakeWriter();
    await relinkMissingInvolveTrackingIdentities(
      writer,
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
    const { updateOne, writer } = makeFakeWriter();
    const session = { id: 'txn' } as never;
    await relinkMissingInvolveTrackingIdentities(
      writer,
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

  // #3825: the bulk scan must not revive a row the go-live gates refuse. The
  // link is still repaired, and the provider id is still claimed.
  describe('mayRevive (#3825)', () => {
    const hiddenRow = {
      _id: new Types.ObjectId(),
      offer_id: 4216,
      offer_name: 'Trip.com',
      preview_url: 'https://www.trip.com/',
      tracking_link: 'https://invl.me/old',
      partner_availability: 'unavailable',
    };
    const liveFeed = [
      {
        offer_id: 5103,
        merchant_id: 103949,
        offer_name: 'Trip.com',
        preview_url: 'https://www.trip.com/',
        tracking_link: 'https://invl.app/new',
      },
    ];

    it('given mayRevive resolves false > then the link is written without partner_availability and the provider id is still claimed', async () => {
      const { updateOne, writer } = makeFakeWriter();
      const mayRevive = jest.fn().mockResolvedValue(false);
      const claimed = await relinkMissingInvolveTrackingIdentities(
        writer,
        [hiddenRow],
        liveFeed,
        new Date('2026-08-22T00:00:00.000Z'),
        undefined,
        mayRevive,
      );
      expect(mayRevive).toHaveBeenCalledWith(
        hiddenRow,
        expect.objectContaining({ provider_offer_id: 5103 }),
      );
      expect(claimed).toEqual(new Set([5103]));
      expect(updateOne).toHaveBeenCalledTimes(1);
      const set = updateOne.mock.calls[0][1].$set;
      expect(set.provider_offer_id).toBe(5103);
      expect(set.tracking_link).toBe('https://invl.app/new');
      expect(set).not.toHaveProperty('partner_availability');
    });

    it('given mayRevive resolves true > then the write sets partner_availability to available', async () => {
      const { updateOne, writer } = makeFakeWriter();
      const claimed = await relinkMissingInvolveTrackingIdentities(
        writer,
        [hiddenRow],
        liveFeed,
        new Date('2026-08-22T00:00:00.000Z'),
        undefined,
        jest.fn().mockResolvedValue(true),
      );
      expect(claimed).toEqual(new Set([5103]));
      expect(updateOne.mock.calls[0][1].$set.partner_availability).toBe(
        'available',
      );
    });

    it('given no mayRevive > then the write sets partner_availability to available, as before', async () => {
      const { updateOne, writer } = makeFakeWriter();
      await relinkMissingInvolveTrackingIdentities(
        writer,
        [hiddenRow],
        liveFeed,
        new Date('2026-08-22T00:00:00.000Z'),
      );
      expect(updateOne.mock.calls[0][1].$set.partner_availability).toBe(
        'available',
      );
    });

    // #4108 L2: a write that revives the row clears the saved hide reason with it.
    it('given mayRevive resolves true > then the same write clears the saved hide reason', async () => {
      const { updateOne, writer } = makeFakeWriter();
      await relinkMissingInvolveTrackingIdentities(
        writer,
        [hiddenRow],
        liveFeed,
        new Date('2026-08-22T00:00:00.000Z'),
        undefined,
        jest.fn().mockResolvedValue(true),
      );
      expect(updateOne.mock.calls[0][1].$set).toEqual(
        expect.objectContaining({
          partner_availability: 'available',
          partner_hidden_reason: null,
          partner_hidden_at: null,
          partner_hidden_by_type: null,
          partner_hidden_by_id: null,
          partner_hidden_by_label: null,
        }),
      );
    });

    it('given no mayRevive > then the same write clears the saved hide reason with the revive', async () => {
      const { updateOne, writer } = makeFakeWriter();
      await relinkMissingInvolveTrackingIdentities(
        writer,
        [hiddenRow],
        liveFeed,
        new Date('2026-08-22T00:00:00.000Z'),
      );
      expect(updateOne.mock.calls[0][1].$set).toEqual(
        expect.objectContaining({
          partner_availability: 'available',
          partner_hidden_reason: null,
          partner_hidden_by_label: null,
        }),
      );
    });

    // Guard: a write that keeps the row hidden leaves its saved reason alone.
    it('given mayRevive resolves false > then the saved hide reason is left as it is', async () => {
      const { updateOne, writer } = makeFakeWriter();
      await relinkMissingInvolveTrackingIdentities(
        writer,
        [hiddenRow],
        liveFeed,
        new Date('2026-08-22T00:00:00.000Z'),
        undefined,
        jest.fn().mockResolvedValue(false),
      );
      expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
        'partner_hidden_reason',
      );
    });
  });
});
