import { Types } from 'mongoose';

import { MongoCampaignInboxItemAdapter } from './campaign-inbox-item.mongo.adapter';

/**
 * #6400 Part 7: what the adapter sends, call for call, checked in CI with no
 * database. The real-MongoDB contract is
 * `campaign-inbox-item.port.contract.mongo.spec.ts` and stays the authority.
 */
const USER = new Types.ObjectId('64b000000000000000000001');

function chain(rows: unknown) {
  const query = {
    select: jest.fn(() => query),
    sort: jest.fn(() => query),
    lean: jest.fn(() => Promise.resolve(rows)),
  };
  return query;
}

describe('MongoCampaignInboxItemAdapter', () => {
  it('lists the member rows with the old find, projection, sort and lean', async () => {
    const rows = [{ _id: 'a', campaign_id: 'c', created_at: new Date(0) }];
    const query = chain(rows);
    const model = { find: jest.fn(() => query) };

    await expect(
      new MongoCampaignInboxItemAdapter(model as never).listForMember(USER),
    ).resolves.toBe(rows);

    expect(model.find).toHaveBeenCalledWith({ user_id: USER });
    expect(query.select).toHaveBeenCalledWith({
      campaign_id: 1,
      created_at: 1,
    });
    expect(query.sort).toHaveBeenCalledWith({ created_at: -1, _id: -1 });
    expect(query.lean).toHaveBeenCalledWith();
  });

  it('erases with one deleteMany on the member and answers its count, 0 when the count is absent', async () => {
    const model = {
      deleteMany: jest
        .fn()
        .mockResolvedValueOnce({ deletedCount: 4 })
        .mockResolvedValueOnce({}),
    };
    const adapter = new MongoCampaignInboxItemAdapter(model as never);

    await expect(adapter.deleteForMember(USER)).resolves.toBe(4);
    await expect(adapter.deleteForMember(USER)).resolves.toBe(0);
    expect(model.deleteMany).toHaveBeenCalledTimes(2);
    expect(model.deleteMany).toHaveBeenCalledWith({ user_id: USER });
  });

  it('lets a store error through, for the erasure and for the read', async () => {
    const boom = new Error('mongo unreachable');
    const model = {
      find: jest.fn(() => ({
        select: () => ({ sort: () => ({ lean: () => Promise.reject(boom) }) }),
      })),
      deleteMany: jest.fn().mockRejectedValue(boom),
    };
    const adapter = new MongoCampaignInboxItemAdapter(model as never);

    await expect(adapter.deleteForMember(USER)).rejects.toBe(boom);
    await expect(adapter.listForMember(USER)).rejects.toBe(boom);
  });
});
