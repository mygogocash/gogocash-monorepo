import { Types } from 'mongoose';

import { MongoNotificationCampaignAdapter } from './notification-campaign.mongo.adapter';

/**
 * #6400 Part 7: what the adapter sends, call for call, checked in CI with no
 * database. The real-MongoDB contract is
 * `notification-campaign.port.contract.mongo.spec.ts` and stays the authority.
 */
describe('MongoNotificationCampaignAdapter', () => {
  const ids = [new Types.ObjectId(), new Types.ObjectId()];

  it('reads the copy with the old find on the id list, projection and lean', async () => {
    const rows = [{ _id: ids[0], category: 'service' }];
    const query = {
      select: jest.fn(() => query),
      lean: jest.fn(() => Promise.resolve(rows)),
    };
    const model = { find: jest.fn(() => query) };

    await expect(
      new MongoNotificationCampaignAdapter(model as never).listCopyByIds(ids),
    ).resolves.toBe(rows);

    expect(model.find).toHaveBeenCalledWith({ _id: { $in: ids } });
    expect(query.select).toHaveBeenCalledWith({ category: 1, copy: 1 });
    expect(query.lean).toHaveBeenCalledWith();
  });

  it('lets a store error through', async () => {
    const boom = new Error('mongo unreachable');
    const model = {
      find: jest.fn(() => ({
        select: () => ({ lean: () => Promise.reject(boom) }),
      })),
    };

    await expect(
      new MongoNotificationCampaignAdapter(model as never).listCopyByIds(ids),
    ).rejects.toBe(boom);
  });
});
