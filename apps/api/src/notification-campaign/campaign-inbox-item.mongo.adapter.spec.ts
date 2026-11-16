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

  describe('the delivery (#6400 Part 9)', () => {
    const CAMPAIGN = new Types.ObjectId('64c000000000000000000001');
    const OTHER = new Types.ObjectId('64b000000000000000000002');
    const NOW = new Date('2026-11-15T05:00:00.000Z');
    const duplicate = (extra: object = {}) =>
      Object.assign(new Error('E11000 duplicate key'), extra);

    it('sends one unordered bulkWrite of upserts, each a $setOnInsert on the campaign and member pair', async () => {
      const model = {
        bulkWrite: jest.fn((_ops: unknown, _options: unknown) =>
          Promise.resolve({ upsertedCount: 2 }),
        ),
      };

      await expect(
        new MongoCampaignInboxItemAdapter(model as never).deliver(
          CAMPAIGN,
          [USER, OTHER],
          NOW,
        ),
      ).resolves.toBe(2);

      expect(model.bulkWrite).toHaveBeenCalledTimes(1);
      const [ops, options] = model.bulkWrite.mock.calls[0];
      expect(options).toStrictEqual({ ordered: false });
      expect(ops).toStrictEqual(
        [USER, OTHER].map((user) => ({
          updateOne: {
            filter: { campaign_id: CAMPAIGN, user_id: user },
            update: {
              $setOnInsert: {
                campaign_id: CAMPAIGN,
                user_id: user,
                created_at: NOW,
              },
            },
            upsert: true,
          },
        })),
      );
    });

    it('answers 0 when the result carries no count', async () => {
      const model = { bulkWrite: jest.fn().mockResolvedValue({}) };
      await expect(
        new MongoCampaignInboxItemAdapter(model as never).deliver(
          CAMPAIGN,
          [USER],
          NOW,
        ),
      ).resolves.toBe(0);
    });

    it.each([
      [
        'every write error a duplicate',
        { writeErrors: [{ code: 11000 }, { code: 11000 }] },
      ],
      [
        'no write errors listed and the error itself a duplicate',
        { code: 11000, writeErrors: [] },
      ],
      ['the error itself a duplicate', { code: 11000 }],
    ])(
      'treats %s as already delivered and answers the count that call wrote',
      async (_name, shape) => {
        const model = {
          bulkWrite: jest
            .fn()
            .mockRejectedValue(
              duplicate({ ...shape, result: { upsertedCount: 3 } }),
            ),
        };
        await expect(
          new MongoCampaignInboxItemAdapter(model as never).deliver(
            CAMPAIGN,
            [USER],
            NOW,
          ),
        ).resolves.toBe(3);
      },
    );

    it('answers 0 for a duplicate failure that carries no result', async () => {
      const model = {
        bulkWrite: jest.fn().mockRejectedValue(duplicate({ code: 11000 })),
      };
      await expect(
        new MongoCampaignInboxItemAdapter(model as never).deliver(
          CAMPAIGN,
          [USER],
          NOW,
        ),
      ).resolves.toBe(0);
    });

    it.each([
      [
        'a write error that is not a duplicate',
        { writeErrors: [{ code: 11000 }, { code: 121 }] },
      ],
      ['an error with another code', { code: 13 }],
      ['an error with no code', {}],
      [
        'a failure that mixes a duplicate with another code at the top',
        { code: 11000, writeErrors: [{ code: 166 }] },
      ],
    ])('rethrows %s as it came', async (_name, shape) => {
      const boom = duplicate({ ...shape, result: { upsertedCount: 1 } });
      const model = { bulkWrite: jest.fn().mockRejectedValue(boom) };
      await expect(
        new MongoCampaignInboxItemAdapter(model as never).deliver(
          CAMPAIGN,
          [USER],
          NOW,
        ),
      ).rejects.toBe(boom);
    });

    it('builds the indexes with one createIndexes, and lets its failure through', async () => {
      const boom = new Error('index build failed');
      const model = {
        createIndexes: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockRejectedValueOnce(boom),
      };
      const adapter = new MongoCampaignInboxItemAdapter(model as never);

      await expect(adapter.ensureIndexes()).resolves.toBeUndefined();
      await expect(adapter.ensureIndexes()).rejects.toBe(boom);
      expect(model.createIndexes).toHaveBeenCalledWith();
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
