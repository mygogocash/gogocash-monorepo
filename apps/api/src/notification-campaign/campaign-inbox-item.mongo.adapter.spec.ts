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

  describe('the feed (#6400 Part 9)', () => {
    const AFTER = { createdAt: new Date(5), id: new Types.ObjectId() };
    const feedChain = (rows: unknown) => {
      const query = {
        sort: jest.fn(() => query),
        limit: jest.fn((_n: number) => query),
        lean: jest.fn(() => Promise.resolve(rows)),
      };
      return query;
    };

    it('reads the first page with the member filter, the old sort, the limit and lean, and no projection', async () => {
      const rows = [{ _id: 'a' }];
      const query = feedChain(rows);
      const model = { find: jest.fn((_filter: unknown) => query) };

      await expect(
        new MongoCampaignInboxItemAdapter(model as never).listFeedPage(USER, {
          after: null,
          deliveredAfter: null,
          limit: 60,
        }),
      ).resolves.toBe(rows);

      expect(model.find).toHaveBeenCalledWith({ user_id: USER });
      expect(Object.keys(model.find.mock.calls[0][0] as object)).toEqual([
        'user_id',
      ]);
      expect(query.sort).toHaveBeenCalledWith({ created_at: -1, _id: -1 });
      expect(query.limit).toHaveBeenCalledWith(60);
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('resumes after a place with the old $or, and after an instant with the old $gt on created_at', async () => {
      const query = feedChain([]);
      const model = { find: jest.fn((_filter: unknown) => query) };
      const adapter = new MongoCampaignInboxItemAdapter(model as never);
      const since = new Date(3);

      await adapter.listFeedPage(USER, {
        after: AFTER,
        deliveredAfter: null,
        limit: 61,
      });
      await adapter.listFeedPage(USER, {
        after: null,
        deliveredAfter: since,
        limit: 1,
      });
      await adapter.listFeedPage(USER, {
        after: AFTER,
        deliveredAfter: since,
        limit: 2,
      });

      expect(model.find.mock.calls.map(([filter]) => filter)).toEqual([
        {
          user_id: USER,
          $or: [
            { created_at: { $lt: AFTER.createdAt } },
            { created_at: AFTER.createdAt, _id: { $lt: AFTER.id } },
          ],
        },
        { user_id: USER, created_at: { $gt: since } },
        {
          user_id: USER,
          $or: [
            { created_at: { $lt: AFTER.createdAt } },
            { created_at: AFTER.createdAt, _id: { $lt: AFTER.id } },
          ],
          created_at: { $gt: since },
        },
      ]);
      expect(query.limit.mock.calls.map(([n]) => n)).toEqual([61, 1, 2]);
    });

    it('reads one item with the old findOne on campaign and member, and lean', async () => {
      const campaign = new Types.ObjectId();
      const row = { _id: 'a' };
      const query = { lean: jest.fn(() => Promise.resolve(row)) };
      const model = { findOne: jest.fn((_filter: unknown) => query) };

      await expect(
        new MongoCampaignInboxItemAdapter(
          model as never,
        ).findForMemberAndCampaign(USER, campaign),
      ).resolves.toBe(row);

      expect(model.findOne).toHaveBeenCalledWith({
        campaign_id: campaign,
        user_id: USER,
      });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('lets a store error through', async () => {
      const boom = new Error('mongo unreachable');
      const model = {
        find: jest.fn(() => ({
          sort: () => ({ limit: () => ({ lean: () => Promise.reject(boom) }) }),
        })),
        findOne: jest.fn(() => ({ lean: () => Promise.reject(boom) })),
      };
      const adapter = new MongoCampaignInboxItemAdapter(model as never);

      await expect(
        adapter.listFeedPage(USER, {
          after: null,
          deliveredAfter: null,
          limit: 1,
        }),
      ).rejects.toBe(boom);
      await expect(
        adapter.findForMemberAndCampaign(USER, new Types.ObjectId()),
      ).rejects.toBe(boom);
    });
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
