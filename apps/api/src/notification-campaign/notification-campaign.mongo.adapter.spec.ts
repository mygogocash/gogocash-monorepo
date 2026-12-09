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

  describe("the send's claims and the scheduler's marks (#6400 Part 23)", () => {
    const id = new Types.ObjectId();
    const at = new Date('2026-11-17T09:00:00.000Z');
    const shown = new Date('2026-11-16T08:00:00.000Z');
    const EDITABLE = ['draft', 'scheduled', 'review_required'];
    const PIN = { approvedBy: 'admin-2', approvedContentHash: 'hash-1' };
    const audit = { audience_count: 3, audited_at: at };
    const start = {
      status: 'sending' as const,
      sendToken: 'send-1',
      startedAt: at,
      recipientCount: 3,
      sentAt: null,
    };

    const findAnswering = (row: unknown) => {
      const query = { lean: jest.fn(() => Promise.resolve(row)) };
      return { query, model: { findOneAndUpdate: jest.fn(() => query) } };
    };
    const sentFind = (model: { findOneAndUpdate: jest.Mock }) => {
      expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options, ...extra] = model.findOneAndUpdate.mock
        .calls[0] as unknown[];
      expect(extra).toEqual([]);
      return { filter, update, options };
    };
    const updateAnswering = (matchedCount: number) => ({
      updateOne: jest.fn(() => Promise.resolve({ matchedCount })),
    });
    const sentUpdate = (model: { updateOne: jest.Mock }) => {
      expect(model.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update, ...extra] = model.updateOne.mock
        .calls[0] as unknown[];
      expect(extra).toEqual([]);
      return { filter, update };
    };

    it('claims an explicit send with the old filter, update and options, sender and audit given', async () => {
      const row = { _id: id };
      const { model, query } = findAnswering(row);
      await expect(
        new MongoNotificationCampaignAdapter(model as never).claimForSend(
          id,
          'TH',
          EDITABLE,
          shown,
          PIN,
          { ...start, sentBy: 'sender-1', audit },
        ),
      ).resolves.toBe(row);
      const { filter, update, options } = sentFind(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: { $in: EDITABLE },
        updatedAt: shown,
        approved_by: 'admin-2',
        approved_content_hash: 'hash-1',
      });
      expect(update).toStrictEqual({
        $set: {
          status: 'sending',
          send_token: 'send-1',
          send_started_at: at,
          recipient_count: 3,
          dispatched_count: 0,
          sent_at: null,
          cancelled_at: null,
          approval_required: true,
          sent_by: 'sender-1',
          audience_audit: audit,
        },
      });
      expect(options).toStrictEqual({ returnDocument: 'after' });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('claims an explicit send with no updatedAt, no sent_by and no audience_audit key when none is given, and an empty send as sent', async () => {
      const { model } = findAnswering(null);
      await new MongoNotificationCampaignAdapter(model as never).claimForSend(
        id,
        'TH',
        EDITABLE,
        undefined,
        PIN,
        { ...start, status: 'sent', recipientCount: 0, sentAt: at },
      );
      const { filter, update } = sentFind(model);
      expect(filter).toStrictEqual({
        _id: id,
        market: 'TH',
        status: { $in: EDITABLE },
        approved_by: 'admin-2',
        approved_content_hash: 'hash-1',
      });
      expect(update).toStrictEqual({
        $set: {
          status: 'sent',
          send_token: 'send-1',
          send_started_at: at,
          recipient_count: 0,
          dispatched_count: 0,
          sent_at: at,
          cancelled_at: null,
          approval_required: true,
        },
      });
    });

    it('copies the statuses it is given into the filter, without keeping the caller array', async () => {
      const { model } = findAnswering(null);
      const statuses = ['draft'];
      await new MongoNotificationCampaignAdapter(model as never).claimForSend(
        id,
        'TH',
        statuses,
        undefined,
        PIN,
        start,
      );
      const { filter } = sentFind(model);
      const sent = (filter as { status: { $in: string[] } }).status.$in;
      expect(sent).toEqual(['draft']);
      expect(sent).not.toBe(statuses);
    });

    it('leases the earliest due schedule with the old filter, update, options and sort', async () => {
      const row = { _id: id };
      const { model, query } = findAnswering(row);
      const ends = new Date(at.getTime() + 60_000);
      await expect(
        new MongoNotificationCampaignAdapter(model as never).leaseDueSchedule(
          at,
          'lease-1',
          ends,
        ),
      ).resolves.toBe(row);
      const { filter, update, options } = sentFind(model);
      expect(filter).toStrictEqual({
        status: 'scheduled',
        scheduled_at: { $lte: at },
        $or: [
          { schedule_lease_expires_at: { $lte: at } },
          { schedule_lease_expires_at: { $exists: false } },
        ],
      });
      expect(update).toStrictEqual({
        $set: {
          schedule_lease_token: 'lease-1',
          schedule_lease_expires_at: ends,
        },
        $inc: { schedule_attempts: 1 },
      });
      expect(options).toStrictEqual({
        returnDocument: 'after',
        sort: { scheduled_at: 1 },
      });
      expect(query.lean).toHaveBeenCalledWith();
    });

    it('claims a leased schedule with the old filter, update and options, audit given and absent', async () => {
      const row = { _id: id };
      const { model, query } = findAnswering(row);
      const adapter = new MongoNotificationCampaignAdapter(model as never);
      await expect(
        adapter.claimScheduledSend(id, 'lease-1', PIN, { ...start, audit }),
      ).resolves.toBe(row);
      const first = sentFind(model);
      expect(first.filter).toStrictEqual({
        _id: id,
        status: 'scheduled',
        schedule_lease_token: 'lease-1',
        approved_by: 'admin-2',
        approved_content_hash: 'hash-1',
      });
      expect(first.update).toStrictEqual({
        $set: {
          status: 'sending',
          send_token: 'send-1',
          send_started_at: at,
          recipient_count: 3,
          dispatched_count: 0,
          sent_at: null,
          approval_required: true,
          audience_audit: audit,
        },
        $unset: { schedule_lease_token: 1, schedule_lease_expires_at: 1 },
      });
      expect(first.options).toStrictEqual({ returnDocument: 'after' });
      expect(query.lean).toHaveBeenCalledWith();

      model.findOneAndUpdate.mockClear();
      await adapter.claimScheduledSend(id, 'lease-1', PIN, start);
      const second = sentFind(model);
      expect(second.update).toStrictEqual({
        $set: {
          status: 'sending',
          send_token: 'send-1',
          send_started_at: at,
          recipient_count: 3,
          dispatched_count: 0,
          sent_at: null,
          approval_required: true,
        },
        $unset: { schedule_lease_token: 1, schedule_lease_expires_at: 1 },
      });
    });

    it('marks a started send for review with the old updateOne, and answers applied or lost from matchedCount', async () => {
      const applied = updateAnswering(1);
      await expect(
        new MongoNotificationCampaignAdapter(
          applied as never,
        ).markSendNeedsReview(id, 'send-1', 'scheduler_error', 0),
      ).resolves.toBe('applied');
      const { filter, update } = sentUpdate(applied);
      expect(filter).toStrictEqual({
        _id: id,
        status: 'sending',
        send_token: 'send-1',
      });
      expect(update).toStrictEqual({
        $set: {
          status: 'review_required',
          schedule_review_reason: 'scheduler_error',
          schedule_actual_recipient_count: 0,
        },
      });
      await expect(
        new MongoNotificationCampaignAdapter(
          updateAnswering(0) as never,
        ).markSendNeedsReview(id, 'send-1', 'scheduler_error', 3),
      ).resolves.toBe('lost');
    });

    it('marks a leased schedule for review with the old updateOne, the count only when given (0 included)', async () => {
      const withCount = updateAnswering(1);
      await expect(
        new MongoNotificationCampaignAdapter(
          withCount as never,
        ).markScheduleNeedsReview(id, 'lease-1', 'audience_drift', 0),
      ).resolves.toBe('applied');
      const one = sentUpdate(withCount);
      expect(one.filter).toStrictEqual({
        _id: id,
        status: 'scheduled',
        schedule_lease_token: 'lease-1',
      });
      expect(one.update).toStrictEqual({
        $set: {
          status: 'review_required',
          schedule_review_reason: 'audience_drift',
          schedule_actual_recipient_count: 0,
        },
        $unset: { schedule_lease_token: 1, schedule_lease_expires_at: 1 },
      });
      const without = updateAnswering(0);
      await expect(
        new MongoNotificationCampaignAdapter(
          without as never,
        ).markScheduleNeedsReview(id, 'lease-1', 'missing_approval'),
      ).resolves.toBe('lost');
      expect(sentUpdate(without).update).toStrictEqual({
        $set: {
          status: 'review_required',
          schedule_review_reason: 'missing_approval',
        },
        $unset: { schedule_lease_token: 1, schedule_lease_expires_at: 1 },
      });
    });

    it('never reads the clock: every time written is the one given', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00Z'));
      try {
        const { model } = findAnswering(null);
        const adapter = new MongoNotificationCampaignAdapter({
          ...model,
          ...updateAnswering(0),
        } as never);
        await adapter.claimForSend(id, 'TH', EDITABLE, shown, PIN, start);
        await adapter.leaseDueSchedule(at, 'l', at);
        await adapter.claimScheduledSend(id, 'l', PIN, start);
        await adapter.markSendNeedsReview(id, 't', 'scheduler_error', 1);
        await adapter.markScheduleNeedsReview(id, 'l', 'audience_drift', 1);
        expect(
          JSON.stringify([
            model.findOneAndUpdate.mock.calls,
            (adapter as never as { campaignModel: { updateOne: jest.Mock } })
              .campaignModel.updateOne.mock.calls,
          ]),
        ).not.toContain('2030');
      } finally {
        jest.useRealTimers();
      }
    });

    it('lets the store error through as the same object, from each of the five', async () => {
      const boom = new Error('mongo unreachable');
      const model = {
        findOneAndUpdate: jest.fn(() => ({ lean: () => Promise.reject(boom) })),
        updateOne: jest.fn(() => Promise.reject(boom)),
      };
      const adapter = new MongoNotificationCampaignAdapter(model as never);
      await expect(
        adapter.claimForSend(id, 'TH', EDITABLE, shown, PIN, start),
      ).rejects.toBe(boom);
      await expect(adapter.leaseDueSchedule(at, 'l', at)).rejects.toBe(boom);
      await expect(
        adapter.claimScheduledSend(id, 'l', PIN, start),
      ).rejects.toBe(boom);
      await expect(
        adapter.markSendNeedsReview(id, 't', 'scheduler_error', 1),
      ).rejects.toBe(boom);
      await expect(
        adapter.markScheduleNeedsReview(id, 'l', 'audience_drift'),
      ).rejects.toBe(boom);
    });
  });

  describe('auditAudience', () => {
    const id = new Types.ObjectId();

    it('returns null when no underlying database handle is attached', async () => {
      const adapter = new MongoNotificationCampaignAdapter({} as never);
      await expect(adapter.auditAudience(String(id))).resolves.toBeNull();
    });

    it('delegates to auditNotificationCampaignAudience using the model database handle', async () => {
      const db = {
        collection: jest.fn((name: string) =>
          name === 'notification_campaigns'
            ? {
                findOne: jest.fn().mockResolvedValue({
                  market: 'TH',
                  audience: { countries: ['TH'] },
                }),
              }
            : {
                countDocuments: jest.fn().mockResolvedValue(2),
                aggregate: jest.fn(() => ({
                  toArray: jest.fn().mockResolvedValue([
                    {
                      by_market: [{ _id: 'TH', count: 2 }],
                      by_country: [{ _id: 'TH', count: 2 }],
                      by_tier: [{ _id: 'gold', count: 2 }],
                      cross_check: [{ count: 2 }],
                    },
                  ]),
                })),
              },
        ),
      };
      const adapter = new MongoNotificationCampaignAdapter({
        db: { db },
      } as never);

      await expect(adapter.auditAudience(String(id))).resolves.toEqual({
        audience_count: 2,
        cross_check_count: 2,
        counts_match: true,
        by_market: [{ value: 'TH', count: 2 }],
        by_country: [{ value: 'TH', count: 2 }],
        by_membership_tier: [{ value: 'gold', count: 2 }],
      });
    });
  });
});
