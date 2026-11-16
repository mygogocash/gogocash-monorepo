import { Types } from 'mongoose';

import { MongoCampaignInboxCursorAdapter } from './campaign-inbox-cursor.mongo.adapter';

/**
 * #6400 Part 7: what the adapter sends, call for call, checked in CI with no
 * database. The real-MongoDB contract is
 * `campaign-inbox-cursor.port.contract.mongo.spec.ts` and stays the authority.
 */
const USER = new Types.ObjectId('64b000000000000000000001');

describe('MongoCampaignInboxCursorAdapter', () => {
  it('finds the member cursor with the old findOne, projection and lean', async () => {
    const row = {
      _id: 'a',
      read_through_at: new Date(0),
      updatedAt: new Date(1),
    };
    const query = {
      select: jest.fn(() => query),
      lean: jest.fn(() => Promise.resolve(row)),
    };
    const model = { findOne: jest.fn(() => query) };

    await expect(
      new MongoCampaignInboxCursorAdapter(model as never).findForMember(USER),
    ).resolves.toBe(row);

    expect(model.findOne).toHaveBeenCalledWith({ user_id: USER });
    expect(query.select).toHaveBeenCalledWith({
      read_through_at: 1,
      updatedAt: 1,
    });
    expect(query.lean).toHaveBeenCalledWith();
  });

  it('erases with one deleteMany on the member and answers its count, 0 when the count is absent', async () => {
    const model = {
      deleteMany: jest
        .fn()
        .mockResolvedValueOnce({ deletedCount: 1 })
        .mockResolvedValueOnce({}),
    };
    const adapter = new MongoCampaignInboxCursorAdapter(model as never);

    await expect(adapter.deleteForMember(USER)).resolves.toBe(1);
    await expect(adapter.deleteForMember(USER)).resolves.toBe(0);
    expect(model.deleteMany).toHaveBeenCalledTimes(2);
    expect(model.deleteMany).toHaveBeenCalledWith({ user_id: USER });
  });

  it('lets a store error through, for the erasure and for the read', async () => {
    const boom = new Error('mongo unreachable');
    const model = {
      findOne: jest.fn(() => ({
        select: () => ({ lean: () => Promise.reject(boom) }),
      })),
      deleteMany: jest.fn().mockRejectedValue(boom),
    };
    const adapter = new MongoCampaignInboxCursorAdapter(model as never);

    await expect(adapter.deleteForMember(USER)).rejects.toBe(boom);
    await expect(adapter.findForMember(USER)).rejects.toBe(boom);
  });
});
