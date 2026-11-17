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

  describe('the feed read position (#6400 Part 9)', () => {
    const THROUGH = new Date(9);

    it('reads the instant with the old findOne, a projection of read_through_at only, and lean', async () => {
      const row = { _id: 'a', read_through_at: new Date(0) };
      const query = {
        select: jest.fn(() => query),
        lean: jest.fn(() => Promise.resolve(row)),
      };
      const model = { findOne: jest.fn(() => query) };

      await expect(
        new MongoCampaignInboxCursorAdapter(
          model as never,
        ).findReadThroughForMember(USER),
      ).resolves.toBe(row);

      expect(model.findOne).toHaveBeenCalledWith({ user_id: USER });
      expect(query.select).toHaveBeenCalledWith({ read_through_at: 1 });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('advances with one $max upsert on the member, and no $set', async () => {
      const model = { updateOne: jest.fn().mockResolvedValue({}) };

      await new MongoCampaignInboxCursorAdapter(
        model as never,
      ).advanceReadThrough(USER, THROUGH);

      expect(model.updateOne).toHaveBeenCalledTimes(1);
      expect(model.updateOne).toHaveBeenCalledWith(
        { user_id: USER },
        { $max: { read_through_at: THROUGH } },
        { upsert: true },
      );
    });

    it('runs the write once more when the first use lost the race to create the row (11000), and then answers', async () => {
      const model = {
        updateOne: jest
          .fn()
          .mockRejectedValueOnce(
            Object.assign(new Error('dup'), { code: 11000 }),
          )
          .mockResolvedValueOnce({}),
      };

      await expect(
        new MongoCampaignInboxCursorAdapter(model as never).advanceReadThrough(
          USER,
          THROUGH,
        ),
      ).resolves.toBeUndefined();

      expect(model.updateOne).toHaveBeenCalledTimes(2);
      expect(model.updateOne.mock.calls[1]).toEqual(
        model.updateOne.mock.calls[0],
      );
    });

    it('surfaces a second duplicate and any other error, with no further write', async () => {
      const dup = Object.assign(new Error('dup'), { code: 11000 });
      const other = Object.assign(new Error('not a duplicate'), { code: 13 });
      const twice = { updateOne: jest.fn().mockRejectedValue(dup) };
      const once = { updateOne: jest.fn().mockRejectedValue(other) };

      await expect(
        new MongoCampaignInboxCursorAdapter(twice as never).advanceReadThrough(
          USER,
          THROUGH,
        ),
      ).rejects.toBe(dup);
      expect(twice.updateOne).toHaveBeenCalledTimes(2);
      await expect(
        new MongoCampaignInboxCursorAdapter(once as never).advanceReadThrough(
          USER,
          THROUGH,
        ),
      ).rejects.toBe(other);
      expect(once.updateOne).toHaveBeenCalledTimes(1);
    });

    it('builds the indexes with one createIndexes, and lets its failure through', async () => {
      const boom = new Error('index build failed');
      const model = {
        createIndexes: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockRejectedValueOnce(boom),
      };
      const adapter = new MongoCampaignInboxCursorAdapter(model as never);

      await expect(adapter.ensureIndexes()).resolves.toBeUndefined();
      await expect(adapter.ensureIndexes()).rejects.toBe(boom);
      expect(model.createIndexes).toHaveBeenCalledWith();
    });

    it('lets a store error through on the read', async () => {
      const boom = new Error('mongo unreachable');
      const model = {
        findOne: jest.fn(() => ({
          select: () => ({ lean: () => Promise.reject(boom) }),
        })),
      };

      await expect(
        new MongoCampaignInboxCursorAdapter(
          model as never,
        ).findReadThroughForMember(USER),
      ).rejects.toBe(boom);
    });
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
