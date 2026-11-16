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

  describe("the admin's state changes (#6400 Part 22)", () => {
    const id = new Types.ObjectId();
    const at = new Date('2026-11-17T09:00:00.000Z');
    const shown = new Date('2026-11-16T08:00:00.000Z');
    const EDITABLE = ['draft', 'scheduled', 'review_required'];

    /** A model whose findOneAndUpdate answers `row` through `lean()`. */
    const modelAnswering = (row: unknown) => {
      const query = { lean: jest.fn(() => Promise.resolve(row)) };
      return {
        query,
        model: { findOneAndUpdate: jest.fn(() => query) },
      };
    };
    const sent = (model: { findOneAndUpdate: jest.Mock }) => {
      expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options, ...extra] = model.findOneAndUpdate.mock
        .calls[0] as unknown[];
      expect(extra).toEqual([]);
      return { filter, update, options };
    };

    const edit = {
      name: 'New name',
      copy: { en: { title: 'New', body: 'new body' } },
      audience: { markets: ['TH'] },
      channels: ['push'],
      path: '/new',
      status: 'scheduled' as const,
      scheduled_at: at,
    };
    const ALWAYS_UNSET = {
      approved_by: 1,
      approved_at: 1,
      approved_content_hash: 1,
      send_back: 1,
      schedule_actual_recipient_count: 1,
      schedule_review_reason: 1,
      schedule_lease_token: 1,
      schedule_lease_expires_at: 1,
    };

    it('saves an edit with the old filter, update and options, every optional field given, and answers the lean row', async () => {
      const row = { _id: id };
      const { model, query } = modelAnswering(row);
      const full = {
        ...edit,
        scheduled_recipient_count: 0,
        category: 'promotional',
        expires_at: shown,
        updated_by: 'writer-2',
      };

      await expect(
        new MongoNotificationCampaignAdapter(model as never).saveEdits(
          id,
          'TH',
          EDITABLE,
          full,
        ),
      ).resolves.toBe(row);

      const { filter, update, options } = sent(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: { $in: EDITABLE },
      });
      expect(update).toStrictEqual({
        $set: {
          name: 'New name',
          copy: edit.copy,
          audience: edit.audience,
          channels: ['push'],
          path: '/new',
          status: 'scheduled',
          scheduled_at: at,
          scheduled_recipient_count: 0,
          category: 'promotional',
          expires_at: shown,
          updated_by: 'writer-2',
          approval_required: true,
          schedule_attempts: 0,
        },
        $unset: ALWAYS_UNSET,
      });
      expect(options).toStrictEqual({ returnDocument: 'after' });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('saves an edit with every optional field absent: none is set, three are removed, updated_by is neither', async () => {
      const { model } = modelAnswering(null);

      await expect(
        new MongoNotificationCampaignAdapter(model as never).saveEdits(
          id,
          'TH',
          EDITABLE,
          { ...edit, status: 'draft', scheduled_at: null, path: '' },
        ),
      ).resolves.toBeNull();

      const { update } = sent(model);
      expect(update).toStrictEqual({
        $set: {
          name: 'New name',
          copy: edit.copy,
          audience: edit.audience,
          channels: ['push'],
          path: '',
          status: 'draft',
          scheduled_at: null,
          approval_required: true,
          schedule_attempts: 0,
        },
        $unset: {
          scheduled_recipient_count: 1,
          category: 1,
          expires_at: 1,
          ...ALWAYS_UNSET,
        },
      });
    });

    it('copies the statuses it is given into the filter, without keeping the caller array', async () => {
      const { model } = modelAnswering(null);
      const statuses = ['draft'];
      await new MongoNotificationCampaignAdapter(model as never).saveEdits(
        id,
        'TH',
        statuses,
        edit,
      );
      const { filter } = sent(model);
      expect((filter as { status: { $in: string[] } }).status.$in).toEqual([
        'draft',
      ]);
      expect((filter as { status: { $in: string[] } }).status.$in).not.toBe(
        statuses,
      );
    });

    it('cancels an unsent campaign with the old filter, update and options, stamping D5', async () => {
      const row = { _id: id };
      const { model, query } = modelAnswering(row);

      await expect(
        new MongoNotificationCampaignAdapter(model as never).cancelUnsent(
          id,
          'TH',
          EDITABLE,
          at,
        ),
      ).resolves.toBe(row);

      const { filter, update, options } = sent(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: { $in: EDITABLE },
      });
      expect(update).toStrictEqual({
        $set: {
          status: 'cancelled',
          cancelled_at: at,
          approval_required: true,
        },
      });
      expect(options).toStrictEqual({ returnDocument: 'after' });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('cancels an in-flight campaign with the old filter, update and options, with no D5 stamp', async () => {
      const row = { _id: id };
      const { model, query } = modelAnswering(row);

      await expect(
        new MongoNotificationCampaignAdapter(model as never).cancelInFlight(
          id,
          'TH',
          ['sending'],
          at,
        ),
      ).resolves.toBe(row);

      const { filter, update, options } = sent(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: { $in: ['sending'] },
      });
      expect(update).toStrictEqual({
        $set: { status: 'cancelled', cancelled_at: at },
      });
      expect(options).toStrictEqual({ returnDocument: 'after' });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('approves with the old filter pinned to the version, the old update and options', async () => {
      const row = { _id: id };
      const { model, query } = modelAnswering(row);

      await expect(
        new MongoNotificationCampaignAdapter(model as never).approve(
          id,
          'TH',
          EDITABLE,
          shown,
          { by: 'admin-9', at, contentHash: 'hash-1' },
        ),
      ).resolves.toBe(row);

      const { filter, update, options } = sent(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: { $in: EDITABLE },
        updatedAt: shown,
      });
      expect(update).toStrictEqual({
        $set: {
          approved_by: 'admin-9',
          approved_at: at,
          approved_content_hash: 'hash-1',
        },
        $unset: { send_back: 1 },
      });
      expect(options).toStrictEqual({ returnDocument: 'after' });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('approves with no updatedAt key in the filter when no version is given', async () => {
      const { model } = modelAnswering(null);
      await new MongoNotificationCampaignAdapter(model as never).approve(
        id,
        'TH',
        EDITABLE,
        undefined,
        { by: 'admin-9', at, contentHash: 'hash-1' },
      );
      const { filter } = sent(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: { $in: EDITABLE },
      });
      expect('updatedAt' in (filter as object)).toBe(false);
    });

    it('sends back with the old filter pinned to the version, the old update and options', async () => {
      const row = { _id: id };
      const { model, query } = modelAnswering(row);
      const note = { note: 'Fix the copy', by: 'admin-9', at };

      await expect(
        new MongoNotificationCampaignAdapter(model as never).sendBack(
          id,
          'TH',
          EDITABLE,
          shown,
          note,
        ),
      ).resolves.toBe(row);

      const { filter, update, options } = sent(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: { $in: EDITABLE },
        updatedAt: shown,
      });
      expect(update).toStrictEqual({
        $set: {
          status: 'draft',
          scheduled_at: null,
          schedule_attempts: 0,
          send_back: note,
        },
        $unset: {
          approved_by: 1,
          approved_at: 1,
          approved_content_hash: 1,
          scheduled_recipient_count: 1,
          schedule_actual_recipient_count: 1,
          schedule_review_reason: 1,
          schedule_lease_token: 1,
          schedule_lease_expires_at: 1,
        },
      });
      expect(options).toStrictEqual({ returnDocument: 'after' });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('sends back with no updatedAt key in the filter when no version is given', async () => {
      const { model } = modelAnswering(null);
      await new MongoNotificationCampaignAdapter(model as never).sendBack(
        id,
        'TH',
        EDITABLE,
        undefined,
        { note: 'n', by: 'admin-9', at },
      );
      const { filter } = sent(model);
      expect('updatedAt' in (filter as object)).toBe(false);
    });

    it('retracts with the old filter (sent, not yet retracted), update and options', async () => {
      const row = { _id: id };
      const { model, query } = modelAnswering(row);

      await expect(
        new MongoNotificationCampaignAdapter(model as never).retract(id, 'TH', {
          at,
          by: 'admin-9',
          reason: 'Wrong offer',
        }),
      ).resolves.toBe(row);

      const { filter, update, options } = sent(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: 'sent',
        retracted_at: null,
      });
      expect(update).toStrictEqual({
        $set: {
          retracted_at: at,
          retracted_by: 'admin-9',
          retract_reason: 'Wrong offer',
        },
      });
      expect(options).toStrictEqual({ returnDocument: 'after' });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('never reads the clock: every time written is the one given', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00Z'));
      try {
        const { model } = modelAnswering(null);
        const adapter = new MongoNotificationCampaignAdapter(model as never);
        await adapter.saveEdits(id, 'TH', EDITABLE, edit);
        await adapter.cancelUnsent(id, 'TH', EDITABLE, at);
        await adapter.cancelInFlight(id, 'TH', ['sending'], at);
        await adapter.approve(id, 'TH', EDITABLE, shown, {
          by: 'a',
          at,
          contentHash: 'h',
        });
        await adapter.sendBack(id, 'TH', EDITABLE, shown, {
          note: 'n',
          by: 'a',
          at,
        });
        await adapter.retract(id, 'TH', { at, by: 'a', reason: 'r' });
        expect(JSON.stringify(model.findOneAndUpdate.mock.calls)).not.toContain(
          '2030',
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('lets the store error through as the same object, from each of the six', async () => {
      const boom = new Error('mongo unreachable');
      const model = {
        findOneAndUpdate: jest.fn(() => ({ lean: () => Promise.reject(boom) })),
      };
      const adapter = new MongoNotificationCampaignAdapter(model as never);
      const pin = { by: 'a', at, contentHash: 'h' };

      await expect(adapter.saveEdits(id, 'TH', EDITABLE, edit)).rejects.toBe(
        boom,
      );
      await expect(adapter.cancelUnsent(id, 'TH', EDITABLE, at)).rejects.toBe(
        boom,
      );
      await expect(
        adapter.cancelInFlight(id, 'TH', ['sending'], at),
      ).rejects.toBe(boom);
      await expect(
        adapter.approve(id, 'TH', EDITABLE, shown, pin),
      ).rejects.toBe(boom);
      await expect(
        adapter.sendBack(id, 'TH', EDITABLE, shown, {
          note: 'n',
          by: 'a',
          at,
        }),
      ).rejects.toBe(boom);
      await expect(
        adapter.retract(id, 'TH', { at, by: 'a', reason: 'r' }),
      ).rejects.toBe(boom);
    });
  });
});
