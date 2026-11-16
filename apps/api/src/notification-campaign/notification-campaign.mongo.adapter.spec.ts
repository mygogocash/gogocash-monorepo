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

  it('reads the member feed view with the old find on the id list, the member projection and lean (#6400 Part 9)', async () => {
    const rows = [{ _id: ids[0], status: 'sent' }];
    const query = {
      select: jest.fn(() => query),
      lean: jest.fn(() => Promise.resolve(rows)),
    };
    const model = { find: jest.fn(() => query) };

    await expect(
      new MongoNotificationCampaignAdapter(model as never).listMemberViewByIds(
        ids,
      ),
    ).resolves.toBe(rows);

    expect(model.find).toHaveBeenCalledWith({ _id: { $in: ids } });
    expect(query.select).toHaveBeenCalledWith({
      status: 1,
      channels: 1,
      category: 1,
      copy: 1,
      path: 1,
      expires_at: 1,
      retracted_at: 1,
    });
    expect(query.lean).toHaveBeenCalledWith();
  });

  it('lets a store error through', async () => {
    const boom = new Error('mongo unreachable');
    const model = {
      find: jest.fn(() => ({
        select: () => ({ lean: () => Promise.reject(boom) }),
      })),
    };

    const adapter = new MongoNotificationCampaignAdapter(model as never);
    await expect(adapter.listCopyByIds(ids)).rejects.toBe(boom);
    await expect(adapter.listMemberViewByIds(ids)).rejects.toBe(boom);
  });
  describe('the send (#6400 Part 19)', () => {
    const id = new Types.ObjectId();
    const token = 'send-token-1';
    const at = new Date('2026-11-17T09:00:00.000Z');

    it('reads the send state with the old findById, the nine-field projection and lean, answering the row or null', async () => {
      const row = { _id: id, status: 'sending' };
      const query = {
        select: jest.fn(() => query),
        lean: jest.fn(() => Promise.resolve(row)),
      };
      const model = { findById: jest.fn(() => query) };
      const adapter = new MongoNotificationCampaignAdapter(model as never);

      await expect(adapter.readSendState(id)).resolves.toBe(row);

      expect(model.findById).toHaveBeenCalledTimes(1);
      expect(model.findById).toHaveBeenCalledWith(id);
      expect(query.select).toHaveBeenCalledTimes(1);
      expect(query.select).toHaveBeenCalledWith({
        status: 1,
        send_token: 1,
        market: 1,
        copy: 1,
        audience: 1,
        channels: 1,
        path: 1,
        category: 1,
        expires_at: 1,
      });
      expect(query.lean).toHaveBeenCalledWith();

      query.lean.mockImplementation(() => Promise.resolve(null as never));
      await expect(adapter.readSendState(id)).resolves.toBeNull();
    });

    it('adds the count with the old updateOne on the id and one $inc of dispatched_count, nothing else', async () => {
      const model = {
        updateOne: jest.fn(() => Promise.resolve({ matchedCount: 1 })),
      };

      await expect(
        new MongoNotificationCampaignAdapter(model as never).addDispatched(
          id,
          7,
        ),
      ).resolves.toBeUndefined();

      expect(model.updateOne).toHaveBeenCalledTimes(1);
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: id },
        { $inc: { dispatched_count: 7 } },
      );
    });

    it('finishes with the old updateOne: the filter holds the id, the sending status and the token, the update sets sent and the given time, and no option is passed', async () => {
      const model = {
        updateOne: jest.fn(() => Promise.resolve({ matchedCount: 1 })),
      };

      await expect(
        new MongoNotificationCampaignAdapter(model as never).finishSending(
          id,
          token,
          at,
        ),
      ).resolves.toBe('applied');

      expect(model.updateOne).toHaveBeenCalledTimes(1);
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: id, status: 'sending', send_token: token },
        { $set: { status: 'sent', sent_at: at } },
      );
      const [, , options] = model.updateOne.mock.calls[0] as unknown[];
      expect(options).toBeUndefined();
    });

    it.each([[{ matchedCount: 0 }], [{ matchedCount: 2 }], [{}], [undefined]])(
      'answers lost unless exactly one campaign matched (%j)',
      async (result) => {
        const model = { updateOne: jest.fn(() => Promise.resolve(result)) };
        await expect(
          new MongoNotificationCampaignAdapter(model as never).finishSending(
            id,
            token,
            at,
          ),
        ).resolves.toBe('lost');
      },
    );

    it('lets a store error through from each of the three', async () => {
      const boom = new Error('mongo unreachable');
      const model = {
        findById: jest.fn(() => ({
          select: () => ({ lean: () => Promise.reject(boom) }),
        })),
        updateOne: jest.fn(() => Promise.reject(boom)),
      };
      const adapter = new MongoNotificationCampaignAdapter(model as never);

      await expect(adapter.readSendState(id)).rejects.toBe(boom);
      await expect(adapter.addDispatched(id, 1)).rejects.toBe(boom);
      await expect(adapter.finishSending(id, token, at)).rejects.toBe(boom);
    });

    it('never reads the clock itself: the only date it writes is the one it was given', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      try {
        const query = {
          select: jest.fn(() => query),
          lean: jest.fn(() => Promise.resolve(null)),
        };
        const model = {
          findById: jest.fn(() => query),
          updateOne: jest.fn(() => Promise.resolve({ matchedCount: 1 })),
        };
        const adapter = new MongoNotificationCampaignAdapter(model as never);

        await adapter.readSendState(id);
        await adapter.addDispatched(id, 2);
        await adapter.finishSending(id, token, at);

        const sent = JSON.stringify(model.updateOne.mock.calls);
        expect(sent).not.toContain('2030');
        expect(sent).toContain(at.toISOString());
      } finally {
        jest.useRealTimers();
      }
    });
  });
  describe('the admin service reads, creation and index build (#6400 Part 21)', () => {
    const id = new Types.ObjectId();

    it('builds the indexes with createIndexes() and no argument, and rejects when it rejects', async () => {
      const model = { createIndexes: jest.fn(() => Promise.resolve([])) };
      const adapter = new MongoNotificationCampaignAdapter(model as never);

      await expect(adapter.ensureIndexes()).resolves.toBeUndefined();
      expect(model.createIndexes).toHaveBeenCalledTimes(1);
      expect(model.createIndexes).toHaveBeenCalledWith();

      const boom = new Error('index build refused');
      model.createIndexes.mockImplementation(() => Promise.reject(boom));
      await expect(adapter.ensureIndexes()).rejects.toBe(boom);
    });

    it('lists with the old find on the market, sorted newest first, limited, and lean, with nothing else chained', async () => {
      const rows = [{ _id: id }];
      const query = {
        sort: jest.fn(() => query),
        limit: jest.fn(() => query),
        lean: jest.fn(() => Promise.resolve(rows)),
        select: jest.fn(),
      };
      const model = { find: jest.fn(() => query) };

      await expect(
        new MongoNotificationCampaignAdapter(model as never).listNewestInMarket(
          'TH',
          200,
        ),
      ).resolves.toBe(rows);

      expect(model.find).toHaveBeenCalledTimes(1);
      expect(model.find).toHaveBeenCalledWith({ market: 'TH' });
      expect(query.sort).toHaveBeenCalledTimes(1);
      expect(query.sort).toHaveBeenCalledWith({ createdAt: -1 });
      expect(query.limit).toHaveBeenCalledTimes(1);
      expect(query.limit).toHaveBeenCalledWith(200);
      expect(query.lean).toHaveBeenCalledTimes(1);
      expect(query.lean).toHaveBeenCalledWith();
      expect(query.select).not.toHaveBeenCalled();
    });

    it('creates with the model create on exactly the given fields and answers the stored row through toObject() with no option', async () => {
      const fields = {
        name: 'Songkran',
        market: 'TH',
        status: 'draft',
        copy: { en: { title: 'EN', body: 'EN body' } },
        audience: { markets: ['TH'] },
        channels: ['push'],
        approval_required: true,
        scheduled_at: null,
      };
      const stored = { _id: id, ...fields };
      const toObject = jest.fn(() => stored);
      const model = {
        create: jest.fn(() => Promise.resolve({ toObject })),
      };

      await expect(
        new MongoNotificationCampaignAdapter(model as never).createCampaign(
          fields,
        ),
      ).resolves.toBe(stored);

      expect(model.create).toHaveBeenCalledTimes(1);
      expect(model.create).toHaveBeenCalledWith(fields);
      const [handed, ...extra] = model.create.mock.calls[0] as unknown[];
      expect(handed).toBe(fields);
      expect(extra).toEqual([]);
      expect(toObject).toHaveBeenCalledTimes(1);
      expect(toObject).toHaveBeenCalledWith();
    });

    it('lets the error of a refused create through, as the same object', async () => {
      const refused = new Error('validation failed');
      const model = { create: jest.fn(() => Promise.reject(refused)) };
      await expect(
        new MongoNotificationCampaignAdapter(model as never).createCampaign(
          {} as never,
        ),
      ).rejects.toBe(refused);
    });

    it('reads one campaign with the old findOne on the id and the market, and lean', async () => {
      const row = { _id: id, market: 'TH' };
      const query = {
        lean: jest.fn(() => Promise.resolve(row)),
        select: jest.fn(),
      };
      const model = { findOne: jest.fn(() => query) };
      const adapter = new MongoNotificationCampaignAdapter(model as never);

      await expect(adapter.findInMarket(id, 'TH')).resolves.toBe(row);

      expect(model.findOne).toHaveBeenCalledTimes(1);
      expect(model.findOne).toHaveBeenCalledWith({ _id: id, market: 'TH' });
      expect(query.lean).toHaveBeenCalledWith();
      expect(query.select).not.toHaveBeenCalled();

      query.lean.mockImplementation(() => Promise.resolve(null as never));
      await expect(adapter.findInMarket(id, 'TH')).resolves.toBeNull();
    });

    it('lets a store error through from the list and the read', async () => {
      const boom = new Error('mongo unreachable');
      const model = {
        find: jest.fn(() => ({
          sort: () => ({ limit: () => ({ lean: () => Promise.reject(boom) }) }),
        })),
        findOne: jest.fn(() => ({ lean: () => Promise.reject(boom) })),
      };
      const adapter = new MongoNotificationCampaignAdapter(model as never);

      await expect(adapter.listNewestInMarket('TH', 200)).rejects.toBe(boom);
      await expect(adapter.findInMarket(id, 'TH')).rejects.toBe(boom);
    });
  });
});
