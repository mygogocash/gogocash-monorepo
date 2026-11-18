import { Types } from 'mongoose';

import { MongoSupportChatAdapter } from './support-chat.mongo.adapter';
import type { NewMemberMessage } from './support-chat.port';

/**
 * #6468 Part 4: the chat adapter on stand-in models, which see every call it
 * makes. The contract proves what the adapter answers, on a fake store and on
 * a real MongoDB. This pins what the contract cannot see from the port: the
 * exact filter, key order, sort and limit of each command, a lean read with no
 * `.exec()`, no options, and the way a store error escapes. The recordings
 * pin the commands on a real replica set, which CI does not run.
 */

const THREAD = '64b100000000000000000001';
const CURSOR_ID = '64b200000000000000000032';
const AT = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '64b000000000000000000001';

const isObjectId = (value: unknown, hex: string) =>
  value instanceof Types.ObjectId && value.toHexString() === hex;

/** `find().sort().limit().lean()` that records each step and answers `rows`. */
function findChain(rows: unknown[]) {
  const steps: string[] = [];
  const chain = {
    steps,
    sort: jest.fn((spec: unknown) => {
      steps.push(`sort ${JSON.stringify(spec)}`);
      return chain;
    }),
    limit: jest.fn((n: unknown) => {
      steps.push(`limit ${String(n)}`);
      return chain;
    }),
    lean: jest.fn(async () => {
      steps.push('lean');
      return rows;
    }),
  };
  return chain;
}

/** `findOne().lean()` that answers `row`. */
function findOneChain(row: unknown) {
  return { lean: jest.fn(async () => row) };
}

function stubs() {
  const messages = {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    deleteOne: jest.fn(),
    countDocuments: jest.fn(),
  };
  const threads = {
    updateOne: jest.fn(),
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };
  const adapter = new MongoSupportChatAdapter(
    threads as never,
    messages as never,
  );
  return { adapter, messages, threads };
}

const storedRow = (n: number, over: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(`64b2${n.toString(16).padStart(20, '0')}`),
  thread_id: new Types.ObjectId(THREAD),
  direction: 'inbound',
  body: `stored ${n}`,
  createdAt: AT,
  // Never crossing the port:
  sent_by_admin_id: 'admin-7',
  provider_message_id: `key-${n}`,
  delivery_state: 'sent',
  ...over,
});

function newMessage(over: Partial<NewMemberMessage> = {}): NewMemberMessage {
  return {
    threadId: THREAD,
    providerMessageId: `in_app:${MEMBER}:client-1`,
    body: 'member words',
    kind: 'text',
    topic: null,
    context: null,
    outcome: null,
    ...over,
  };
}

describe('MongoSupportChatAdapter, call by call (#6468 Part 4)', () => {
  describe('the three page reads', () => {
    it('listNewerMessages finds with the thread, the visibility and the keyset in that key order, sorts ascending, and reads lean', async () => {
      const { adapter, messages } = stubs();
      const chain = findChain([storedRow(1)]);
      messages.find.mockReturnValue(chain);

      const rows = await adapter.listNewerMessages({
        threadId: THREAD,
        after: { at: AT, id: CURSOR_ID },
        limit: 30,
      });

      expect(messages.find).toHaveBeenCalledTimes(1);
      const [filter, ...options] = messages.find.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual([
        'thread_id',
        'delivery_state',
        '$or',
      ]);
      expect(isObjectId(filter.thread_id, THREAD)).toBe(true);
      expect(filter.delivery_state).toEqual({ $nin: ['pending', 'failed'] });
      expect(filter.$or).toHaveLength(2);
      expect(filter.$or[0]).toEqual({ createdAt: { $gt: AT } });
      expect(Object.keys(filter.$or[1])).toEqual(['createdAt', '_id']);
      expect(filter.$or[1].createdAt).toBe(AT);
      expect(isObjectId(filter.$or[1]._id.$gt, CURSOR_ID)).toBe(true);
      expect(chain.steps).toEqual([
        'sort {"createdAt":1,"_id":1}',
        'limit 30',
        'lean',
      ]);
      expect(rows.map((row) => row._id)).toEqual([String(storedRow(1)._id)]);
    });

    it('listOverlapMessages puts the time bound after the visibility and before the keyset, sorts descending, and reads lean', async () => {
      const { adapter, messages } = stubs();
      const chain = findChain([]);
      messages.find.mockReturnValue(chain);
      const notBefore = new Date(AT.getTime() - 2_000);

      await adapter.listOverlapMessages({
        threadId: THREAD,
        before: { at: AT, id: CURSOR_ID },
        notBefore,
        limit: 30,
      });

      const [filter, ...options] = messages.find.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual([
        'thread_id',
        'delivery_state',
        'createdAt',
        '$or',
      ]);
      expect(filter.createdAt).toEqual({ $gte: notBefore });
      expect(filter.createdAt.$gte).toBe(notBefore);
      expect(filter.$or[0]).toEqual({ createdAt: { $lt: AT } });
      expect(isObjectId(filter.$or[1]._id.$lt, CURSOR_ID)).toBe(true);
      expect(chain.steps).toEqual([
        'sort {"createdAt":-1,"_id":-1}',
        'limit 30',
        'lean',
      ]);
    });

    it('listMessagePage has no keyset without a cursor, one with it, and passes the limit it is given', async () => {
      const { adapter, messages } = stubs();
      const chain = findChain([]);
      messages.find.mockReturnValue(chain);

      await adapter.listMessagePage({
        threadId: THREAD,
        before: null,
        limit: 31,
      });
      await adapter.listMessagePage({
        threadId: THREAD,
        before: { at: AT, id: CURSOR_ID },
        limit: 8,
      });

      const [first] = messages.find.mock.calls[0];
      const [second] = messages.find.mock.calls[1];
      expect(Object.keys(first)).toEqual(['thread_id', 'delivery_state']);
      expect(Object.keys(second)).toEqual([
        'thread_id',
        'delivery_state',
        '$or',
      ]);
      expect(isObjectId(second.$or[1]._id.$lt, CURSOR_ID)).toBe(true);
      expect(chain.steps).toEqual([
        'sort {"createdAt":-1,"_id":-1}',
        'limit 31',
        'lean',
        'sort {"createdAt":-1,"_id":-1}',
        'limit 8',
        'lean',
      ]);
    });

    it('answers a plain row with ids as hex, and none of the staff, provider or delivery fields', async () => {
      const { adapter, messages } = stubs();
      messages.find.mockReturnValue(
        findChain([
          storedRow(1, {
            kind: 'context',
            context: {
              type: 'withdrawal',
              ref_id: new Types.ObjectId('64b300000000000000000009'),
              snapshot: { shop_name: null, currency: 'THB' },
            },
          }),
        ]),
      );

      const [row] = await adapter.listMessagePage({
        threadId: THREAD,
        before: null,
        limit: 5,
      });

      expect(row).toStrictEqual({
        _id: '64b200000000000000000001',
        thread_id: THREAD,
        direction: 'inbound',
        body: 'stored 1',
        kind: 'context',
        context: {
          type: 'withdrawal',
          ref_id: '64b300000000000000000009',
          snapshot: { shop_name: null, currency: 'THB' },
        },
        createdAt: AT,
      });
    });

    it('lets a store failure escape as the same error, and never answers an empty list for it', async () => {
      const { adapter, messages } = stubs();
      const error = new Error('the message store is down');
      messages.find.mockReturnValue({
        sort: () => ({ limit: () => ({ lean: () => Promise.reject(error) }) }),
      });

      await expect(
        adapter.listMessagePage({ threadId: THREAD, before: null, limit: 5 }),
      ).rejects.toBe(error);
    });
  });

  describe('findMessageByProviderId', () => {
    it('finds one with the channel and the provider id in that key order, lean, and no options', async () => {
      const { adapter, messages } = stubs();
      const chain = findOneChain(storedRow(3));
      messages.findOne.mockReturnValue(chain);

      const row = await adapter.findMessageByProviderId('in_app:m:c');

      const [filter, ...options] = messages.findOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual(['channel', 'provider_message_id']);
      expect(filter).toEqual({
        channel: 'in_app',
        provider_message_id: 'in_app:m:c',
      });
      expect(chain.lean).toHaveBeenCalledTimes(1);
      expect(row?._id).toBe('64b200000000000000000003');
    });

    it('answers null for no row', async () => {
      const { adapter, messages } = stubs();
      messages.findOne.mockReturnValue(findOneChain(null));

      await expect(adapter.findMessageByProviderId('x')).resolves.toBeNull();
    });
  });

  describe('insertMemberMessage', () => {
    it('creates with the fields in the order the send always wrote them, ids as ObjectIds, and answers the document s plain object', async () => {
      const { adapter, messages } = stubs();
      const stored = storedRow(4, { kind: 'text', topic: null, context: null });
      messages.create.mockResolvedValue({
        ...stored,
        toObject: () => ({ ...stored }),
      });
      const snapshot = {
        shop_name: 'A shop',
        source_status: 'under_review',
        amount_minor: null,
        currency: 'THB',
        occurred_at: AT,
      };

      const result = await adapter.insertMemberMessage(
        newMessage({
          kind: 'context',
          context: {
            type: 'missing_order',
            refId: '64b300000000000000000009',
            snapshot,
          },
        }),
      );

      expect(messages.create).toHaveBeenCalledTimes(1);
      const [doc, ...options] = messages.create.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(doc)).toEqual([
        'thread_id',
        'channel',
        'provider_message_id',
        'direction',
        'body',
        'sent_by_admin_id',
        'kind',
        'topic',
        'context',
        'outcome',
      ]);
      expect(isObjectId(doc.thread_id, THREAD)).toBe(true);
      expect(doc).toMatchObject({
        channel: 'in_app',
        direction: 'inbound',
        sent_by_admin_id: null,
        kind: 'context',
        topic: null,
        outcome: null,
      });
      expect(Object.keys(doc.context)).toEqual(['type', 'ref_id', 'snapshot']);
      expect(isObjectId(doc.context.ref_id, '64b300000000000000000009')).toBe(
        true,
      );
      expect(doc.context.snapshot).toBe(snapshot);
      expect(result).toEqual({
        outcome: 'inserted',
        message: expect.objectContaining({ _id: '64b200000000000000000004' }),
      });
    });

    it('stores no context for a plain message, and answers a created row that has no toObject as it is', async () => {
      const { adapter, messages } = stubs();
      messages.create.mockResolvedValue(storedRow(5));

      const result = await adapter.insertMemberMessage(newMessage());

      expect(messages.create.mock.calls[0][0].context).toBeNull();
      expect(result.outcome).toBe('inserted');
    });

    it('answers a duplicate with the winner it reads, with the same filter the first read used, once', async () => {
      const { adapter, messages } = stubs();
      messages.create.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );
      messages.findOne.mockReturnValue(findOneChain(storedRow(6)));

      const result = await adapter.insertMemberMessage(newMessage());

      expect(result).toEqual({
        outcome: 'duplicate',
        winner: expect.objectContaining({ _id: '64b200000000000000000006' }),
      });
      expect(messages.findOne).toHaveBeenCalledTimes(1);
      expect(messages.findOne.mock.calls[0][0]).toEqual({
        channel: 'in_app',
        provider_message_id: `in_app:${MEMBER}:client-1`,
      });
    });

    it('throws the store s own refusal, the same error, when the key is taken but its holder is gone', async () => {
      const { adapter, messages } = stubs();
      const refusal = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      messages.create.mockRejectedValue(refusal);
      messages.findOne.mockReturnValue(findOneChain(null));

      await expect(adapter.insertMemberMessage(newMessage())).rejects.toBe(
        refusal,
      );
    });

    it('lets a failure of the winner read escape, and not the refusal that led to it', async () => {
      const { adapter, messages } = stubs();
      const read = new Error('the winner read failed');
      messages.create.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );
      messages.findOne.mockReturnValue({ lean: () => Promise.reject(read) });

      await expect(adapter.insertMemberMessage(newMessage())).rejects.toBe(
        read,
      );
    });

    it.each([
      ['an ordinary error', new Error('the message store refused the write')],
      ['a write conflict', Object.assign(new Error('conflict'), { code: 112 })],
      // The check is the one the send made: code 11000 on the error itself,
      // not the wider key-refusal tests the layer offers elsewhere.
      ['code 11001', Object.assign(new Error('E11001'), { code: 11001 })],
      [
        'a bulk write error that lists a refusal',
        Object.assign(new Error('bulk'), {
          writeErrors: [{ err: { code: 11000 } }],
        }),
      ],
      [
        'a code kept as text',
        Object.assign(new Error('text'), { code: '11000' }),
      ],
    ])(
      'throws %s as the same error and reads no winner',
      async (_name, error) => {
        const { adapter, messages } = stubs();
        messages.create.mockRejectedValue(error);

        await expect(adapter.insertMemberMessage(newMessage())).rejects.toBe(
          error,
        );
        expect(messages.findOne).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['null', null],
      ['a string', 'E11000'],
      ['undefined', undefined],
    ])('throws %s as it is, never as a duplicate', async (_name, error) => {
      const { adapter, messages } = stubs();
      messages.create.mockRejectedValue(error);

      await expect(adapter.insertMemberMessage(newMessage())).rejects.toBe(
        error,
      );
      expect(messages.findOne).not.toHaveBeenCalled();
    });
  });

  describe('deleteMessage', () => {
    it('deletes by id alone, with no options, and answers whether a row went', async () => {
      const { adapter, messages } = stubs();
      messages.deleteOne
        .mockResolvedValueOnce({ deletedCount: 1 })
        .mockResolvedValueOnce({ deletedCount: 0 })
        .mockResolvedValueOnce({});

      await expect(
        adapter.deleteMessage('64b200000000000000000007'),
      ).resolves.toBe(true);
      await expect(
        adapter.deleteMessage('64b200000000000000000007'),
      ).resolves.toBe(false);
      await expect(
        adapter.deleteMessage('64b200000000000000000007'),
      ).resolves.toBe(false);

      const [filter, ...options] = messages.deleteOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual(['_id']);
      expect(isObjectId(filter._id, '64b200000000000000000007')).toBe(true);
    });

    it('lets a failure escape as the same error', async () => {
      const { adapter, messages } = stubs();
      const error = new Error('the message store is down');
      messages.deleteOne.mockRejectedValue(error);

      await expect(
        adapter.deleteMessage('64b200000000000000000007'),
      ).rejects.toBe(error);
    });
  });

  describe('advanceReadPosition', () => {
    const thread = { id: THREAD, memberId: MEMBER };

    it('sends one write when the position moves to a later millisecond, with the owner first and the time test last', async () => {
      const { adapter, threads } = stubs();
      threads.updateOne.mockResolvedValue({ matchedCount: 1 });

      await expect(
        adapter.advanceReadPosition(thread, { at: AT, id: CURSOR_ID }),
      ).resolves.toBe(true);

      expect(threads.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update, ...options] = threads.updateOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual([
        '_id',
        'channel',
        'channel_user_id',
        '$or',
      ]);
      expect(isObjectId(filter._id, THREAD)).toBe(true);
      expect(filter.channel).toBe('in_app');
      expect(filter.channel_user_id).toBe(MEMBER);
      expect(filter.$or).toEqual([
        { member_last_read_at: null },
        { member_last_read_at: { $lt: AT } },
      ]);
      expect(Object.keys(update)).toEqual(['$set']);
      expect(Object.keys(update.$set)).toEqual([
        'member_last_read_at',
        'member_last_read_id',
      ]);
      expect(update.$set.member_last_read_at).toBe(AT);
      expect(isObjectId(update.$set.member_last_read_id, CURSOR_ID)).toBe(true);
    });

    it('sends the second write only when the first matched nothing, for a larger id in the same millisecond', async () => {
      const { adapter, threads } = stubs();
      threads.updateOne
        .mockResolvedValueOnce({ matchedCount: 0 })
        .mockResolvedValueOnce({ matchedCount: 1 });

      await expect(
        adapter.advanceReadPosition(thread, { at: AT, id: CURSOR_ID }),
      ).resolves.toBe(true);

      expect(threads.updateOne).toHaveBeenCalledTimes(2);
      const [filter, update, ...options] = threads.updateOne.mock.calls[1];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual([
        '_id',
        'channel',
        'channel_user_id',
        'member_last_read_at',
        'member_last_read_id',
      ]);
      expect(filter.member_last_read_at).toBe(AT);
      expect(isObjectId(filter.member_last_read_id.$lt, CURSOR_ID)).toBe(true);
      expect(Object.keys(update)).toEqual(['$set']);
      expect(Object.keys(update.$set)).toEqual(['member_last_read_id']);
      expect(isObjectId(update.$set.member_last_read_id, CURSOR_ID)).toBe(true);
    });

    it('uses a not-null test for a position with no id, and sets the id to null in both writes', async () => {
      const { adapter, threads } = stubs();
      threads.updateOne.mockResolvedValue({ matchedCount: 0 });

      await expect(
        adapter.advanceReadPosition(thread, { at: AT, id: null }),
      ).resolves.toBe(false);

      expect(threads.updateOne.mock.calls[0][1]).toEqual({
        $set: { member_last_read_at: AT, member_last_read_id: null },
      });
      expect(threads.updateOne.mock.calls[1][0].member_last_read_id).toEqual({
        $ne: null,
      });
      expect(threads.updateOne.mock.calls[1][1]).toEqual({
        $set: { member_last_read_id: null },
      });
    });

    it('lets a failure of either write escape as the same error', async () => {
      const first = stubs();
      const down = new Error('the thread store is down');
      first.threads.updateOne.mockRejectedValue(down);
      await expect(
        first.adapter.advanceReadPosition(thread, { at: AT, id: null }),
      ).rejects.toBe(down);

      const second = stubs();
      second.threads.updateOne
        .mockResolvedValueOnce({ matchedCount: 0 })
        .mockRejectedValueOnce(down);
      await expect(
        second.adapter.advanceReadPosition(thread, { at: AT, id: null }),
      ).rejects.toBe(down);
    });
  });
});

// ---------------------------------------------------------------------------
// #6468 Part 5: the thread read, the counts, the status write, the ack claim,
// the auto-replies and the activity bump, call by call.
// ---------------------------------------------------------------------------

const LATER = new Date('2026-11-15T06:00:00.000Z');
const RETAIN = new Date('2028-11-14T05:00:00.000Z');

/** A thread row as the driver hands it back, with fields that never cross the port. */
const threadRow = (over: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(THREAD),
  channel: 'in_app',
  channel_user_id: MEMBER,
  gogocash_user_id: new Types.ObjectId(MEMBER),
  status: 'open',
  last_message_at: AT,
  member_last_read_at: AT,
  member_last_read_id: new Types.ObjectId(CURSOR_ID),
  staff_last_read_at: LATER,
  support_blocked_until: LATER,
  // Never crossing the port:
  linked_how: 'app_session',
  last_auto_ack_at: AT,
  closed_by_admin_id: 'admin-7',
  retain_until: RETAIN,
  support_block: { reason: 'a private reason', by_admin_id: 'admin-9' },
  ...over,
});

/** `findOneAndUpdate().lean()` that records `lean` and answers `row`. */
const findAndModifyChain = (row: unknown) => ({
  lean: jest.fn(async () => row),
});

describe('MongoSupportChatAdapter, the thread, the counts and the status, call by call (#6468 Part 5)', () => {
  describe('findMemberThread', () => {
    it('finds with the channel and the member in that key order, lean, with no options, and answers the plain row', async () => {
      const { adapter, threads } = stubs();
      const chain = findOneChain(threadRow());
      threads.findOne.mockReturnValue(chain);

      const row = await adapter.findMemberThread(MEMBER);

      expect(threads.findOne).toHaveBeenCalledTimes(1);
      const [filter, ...options] = threads.findOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual(['channel', 'channel_user_id']);
      expect(filter).toEqual({ channel: 'in_app', channel_user_id: MEMBER });
      expect(chain.lean).toHaveBeenCalledTimes(1);
      expect(row).toEqual({
        _id: THREAD,
        gogocash_user_id: MEMBER,
        status: 'open',
        last_message_at: AT,
        member_last_read_at: AT,
        member_last_read_id: CURSOR_ID,
        staff_last_read_at: LATER,
        support_blocked_until: LATER,
        support_blocked: true,
      });
      // Why the chat is blocked, and by whom, never cross.
      expect(JSON.stringify(row)).not.toContain('a private reason');
      expect(JSON.stringify(row)).not.toContain('admin-9');
    });

    it('keeps an owner stored as text as that text, a null owner as null, and reads a read position id that is not an ObjectId as none', async () => {
      const { adapter, threads } = stubs();
      threads.findOne.mockReturnValueOnce(
        findOneChain(
          threadRow({
            gogocash_user_id: MEMBER,
            member_last_read_id: CURSOR_ID,
          }),
        ),
      );
      await expect(adapter.findMemberThread(MEMBER)).resolves.toMatchObject({
        gogocash_user_id: MEMBER,
        member_last_read_id: null,
      });

      threads.findOne.mockReturnValueOnce(
        findOneChain(
          threadRow({ gogocash_user_id: null, support_block: null }),
        ),
      );
      await expect(adapter.findMemberThread(MEMBER)).resolves.toMatchObject({
        gogocash_user_id: null,
        support_blocked: false,
      });
    });

    it('leaves out a field the row lacks, and answers not blocked for a row with no block', async () => {
      const { adapter, threads } = stubs();
      threads.findOne.mockReturnValue(
        findOneChain({ _id: new Types.ObjectId(THREAD), status: 'closed' }),
      );

      await expect(adapter.findMemberThread(MEMBER)).resolves.toEqual({
        _id: THREAD,
        status: 'closed',
        support_blocked: false,
      });
    });

    it('answers null for no row, and lets a failure escape as the same error', async () => {
      const { adapter, threads } = stubs();
      threads.findOne.mockReturnValue(findOneChain(null));
      await expect(adapter.findMemberThread(MEMBER)).resolves.toBeNull();

      const down = new Error('the thread store is down');
      threads.findOne.mockReturnValue({ lean: () => Promise.reject(down) });
      await expect(adapter.findMemberThread(MEMBER)).rejects.toBe(down);
    });
  });

  describe('the two counts', () => {
    it('counts the unread with the thread, the direction and the visibility, then a keyset, in that key order, and the limit as the one option', async () => {
      const { adapter, messages } = stubs();
      messages.countDocuments.mockResolvedValue(4);

      await expect(
        adapter.countUnreadMessages({
          threadId: THREAD,
          readPosition: { at: AT, id: CURSOR_ID },
          limit: 99,
        }),
      ).resolves.toBe(4);

      const [filter, options, ...rest] = messages.countDocuments.mock.calls[0];
      expect(rest).toEqual([]);
      expect(options).toEqual({ limit: 99 });
      expect(Object.keys(filter)).toEqual([
        'thread_id',
        'direction',
        'delivery_state',
        '$or',
      ]);
      expect(isObjectId(filter.thread_id, THREAD)).toBe(true);
      expect(filter.direction).toBe('outbound');
      expect(filter.delivery_state).toEqual({ $nin: ['pending', 'failed'] });
      expect(filter.$or).toHaveLength(2);
      expect(filter.$or[0]).toEqual({ createdAt: { $gt: AT } });
      expect(Object.keys(filter.$or[1])).toEqual(['createdAt', '_id']);
      expect(filter.$or[1].createdAt).toBe(AT);
      expect(isObjectId(filter.$or[1]._id.$gt, CURSOR_ID)).toBe(true);
    });

    it('counts the unread after a time alone when the position has no id, and with no time test when there is no position', async () => {
      const { adapter, messages } = stubs();
      messages.countDocuments.mockResolvedValue(0);

      await adapter.countUnreadMessages({
        threadId: THREAD,
        readPosition: { at: AT, id: null },
        limit: 99,
      });
      await adapter.countUnreadMessages({
        threadId: THREAD,
        readPosition: null,
        limit: 99,
      });

      const timeOnly = messages.countDocuments.mock.calls[0][0];
      expect(Object.keys(timeOnly)).toEqual([
        'thread_id',
        'direction',
        'delivery_state',
        'createdAt',
      ]);
      expect(timeOnly.createdAt).toEqual({ $gt: AT });
      const none = messages.countDocuments.mock.calls[1][0];
      expect(Object.keys(none)).toEqual([
        'thread_id',
        'direction',
        'delivery_state',
      ]);
    });

    it('counts the member s own messages from a time, with the thread, the direction and the time in that key order, and the limit as the one option', async () => {
      const { adapter, messages } = stubs();
      messages.countDocuments.mockResolvedValue(200);

      await expect(
        adapter.countMemberMessagesSince({
          threadId: THREAD,
          since: AT,
          limit: 200,
        }),
      ).resolves.toBe(200);

      const [filter, options, ...rest] = messages.countDocuments.mock.calls[0];
      expect(rest).toEqual([]);
      expect(options).toEqual({ limit: 200 });
      expect(Object.keys(filter)).toEqual([
        'thread_id',
        'direction',
        'createdAt',
      ]);
      expect(isObjectId(filter.thread_id, THREAD)).toBe(true);
      expect(filter.direction).toBe('inbound');
      expect(filter.createdAt).toEqual({ $gte: AT });
    });

    it('lets a failure of either count escape as the same error', async () => {
      const { adapter, messages } = stubs();
      const down = new Error('the message store is down');
      messages.countDocuments.mockRejectedValue(down);

      await expect(
        adapter.countUnreadMessages({
          threadId: THREAD,
          readPosition: null,
          limit: 99,
        }),
      ).rejects.toBe(down);
      await expect(
        adapter.countMemberMessagesSince({
          threadId: THREAD,
          since: AT,
          limit: 200,
        }),
      ).rejects.toBe(down);
    });
  });

  describe('applyMemberMessage', () => {
    const stamp = { now: AT, retainUntil: RETAIN };
    const reopened = {
      closed_at: null,
      closed_by_admin_id: null,
      resolved_via: null,
    };
    function working() {
      const made = stubs();
      made.threads.updateOne.mockResolvedValue({ matchedCount: 1 });
      made.threads.findOneAndUpdate.mockReturnValue(
        findAndModifyChain(threadRow({ status: 'open' })),
      );
      return made;
    }

    it('open_for_staff writes the status by id alone, with the three close fields wiped, and no option', async () => {
      const { adapter, threads } = working();

      await adapter.applyMemberMessage(THREAD, 'open_for_staff', stamp);

      expect(threads.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update, ...options] = threads.updateOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual(['_id']);
      expect(isObjectId(filter._id, THREAD)).toBe(true);
      expect(Object.keys(update)).toEqual(['$set']);
      expect(Object.keys(update.$set)).toEqual([
        'status',
        'closed_at',
        'closed_by_admin_id',
        'resolved_via',
      ]);
      expect(update.$set).toEqual({ status: 'open', ...reopened });
    });

    it('close_as_self_served writes only where the status is not closed, as closed by no staff member and resolved by self-serve at the time of the message', async () => {
      const { adapter, threads } = working();

      await adapter.applyMemberMessage(THREAD, 'close_as_self_served', stamp);

      const [filter, update, ...options] = threads.updateOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual(['_id', 'status']);
      expect(filter.status).toEqual({ $ne: 'closed' });
      expect(Object.keys(update.$set)).toEqual([
        'status',
        'closed_at',
        'closed_by_admin_id',
        'resolved_via',
      ]);
      expect(update.$set.status).toBe('closed');
      expect(update.$set.closed_at).toBe(AT);
      expect(update.$set.closed_by_admin_id).toBeNull();
      expect(update.$set.resolved_via).toBe('self_serve');
    });

    it('keep_out_of_queue writes only where the status is closed, to self_serve with the close wiped', async () => {
      const { adapter, threads } = working();

      await adapter.applyMemberMessage(THREAD, 'keep_out_of_queue', stamp);

      const [filter, update, ...options] = threads.updateOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual(['_id', 'status']);
      expect(filter.status).toBe('closed');
      expect(update.$set).toEqual({ status: 'self_serve', ...reopened });
      expect(Object.keys(update.$set)).toEqual([
        'status',
        'closed_at',
        'closed_by_admin_id',
        'resolved_via',
      ]);
    });

    it('stamps with one find-and-modify by id, the set and the max in that key order, asking for the document after, lean, once and after the status write', async () => {
      const { adapter, threads } = working();

      await adapter.applyMemberMessage(THREAD, 'open_for_staff', stamp);

      expect(threads.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options, ...rest] =
        threads.findOneAndUpdate.mock.calls[0];
      expect(rest).toEqual([]);
      expect(Object.keys(filter)).toEqual(['_id']);
      expect(isObjectId(filter._id, THREAD)).toBe(true);
      expect(Object.keys(update)).toEqual(['$set', '$max']);
      expect(update.$set).toEqual({ last_inbound_at: AT });
      expect(Object.keys(update.$max)).toEqual([
        'last_message_at',
        'retain_until',
      ]);
      expect(update.$max.last_message_at).toBe(AT);
      expect(update.$max.retain_until).toBe(RETAIN);
      expect(options).toEqual({ returnDocument: 'after' });
      expect(threads.updateOne.mock.invocationCallOrder[0]).toBeLessThan(
        threads.findOneAndUpdate.mock.invocationCallOrder[0],
      );
      expect(
        threads.findOneAndUpdate.mock.results[0].value.lean,
      ).toHaveBeenCalledTimes(1);
    });

    it('answers the thread after the stamp as a plain row, and null when there is none', async () => {
      const { adapter, threads } = working();
      await expect(
        adapter.applyMemberMessage(THREAD, 'open_for_staff', stamp),
      ).resolves.toMatchObject({ _id: THREAD, status: 'open' });

      threads.findOneAndUpdate.mockReturnValue(findAndModifyChain(null));
      await expect(
        adapter.applyMemberMessage(THREAD, 'open_for_staff', stamp),
      ).resolves.toBeNull();
      // The status write was still sent, as it always was.
      expect(threads.updateOne).toHaveBeenCalledTimes(2);
    });

    it.each([
      'open_for_staff',
      'close_as_self_served',
      'keep_out_of_queue',
    ] as const)(
      'lets a failure of the status write of %s escape as the same error, and sends no stamp',
      async (rule) => {
        const { adapter, threads } = stubs();
        const down = new Error('the thread store is down');
        threads.updateOne.mockRejectedValue(down);

        await expect(
          adapter.applyMemberMessage(THREAD, rule, stamp),
        ).rejects.toBe(down);
        expect(threads.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('lets a failure of the stamp escape as the same error, after the status write was sent', async () => {
      const { adapter, threads } = stubs();
      const down = new Error('the thread store is down');
      threads.updateOne.mockResolvedValue({ matchedCount: 1 });
      threads.findOneAndUpdate.mockReturnValue({
        lean: () => Promise.reject(down),
      });

      await expect(
        adapter.applyMemberMessage(THREAD, 'keep_out_of_queue', stamp),
      ).rejects.toBe(down);
      expect(threads.updateOne).toHaveBeenCalledTimes(1);
    });
  });

  describe('claimAutoAck', () => {
    it('claims by id and a never-acked or earlier-than-the-cutoff test, in that key order, and sets the time of the ack', async () => {
      const { adapter, threads } = stubs();
      threads.updateOne.mockResolvedValue({ matchedCount: 1 });

      await expect(
        adapter.claimAutoAck({ threadId: THREAD, cutoff: AT, now: LATER }),
      ).resolves.toBe(true);

      expect(threads.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update, ...options] = threads.updateOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual(['_id', '$or']);
      expect(isObjectId(filter._id, THREAD)).toBe(true);
      expect(filter.$or).toEqual([
        { last_auto_ack_at: null },
        { last_auto_ack_at: { $lt: AT } },
      ]);
      expect(update).toEqual({ $set: { last_auto_ack_at: LATER } });
    });

    it('answers whether a thread matched, and lets a failure escape as the same error', async () => {
      const { adapter, threads } = stubs();
      threads.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      await expect(
        adapter.claimAutoAck({ threadId: THREAD, cutoff: AT, now: LATER }),
      ).resolves.toBe(false);

      const down = new Error('the thread store is down');
      threads.updateOne.mockRejectedValueOnce(down);
      await expect(
        adapter.claimAutoAck({ threadId: THREAD, cutoff: AT, now: LATER }),
      ).rejects.toBe(down);
    });
  });

  describe('insertAutoReply', () => {
    const reply = (over: Record<string, unknown> = {}) => ({
      threadId: THREAD,
      providerMessageId: 'auto:ack:64b200000000000000000009',
      body: 'Thanks, your message is with our team.',
      systemCode: 'ack',
      systemVars: { hours: 'open' },
      ...over,
    });
    const created = (over: Record<string, unknown> = {}) => ({
      ...storedRow(9, { direction: 'outbound', kind: 'auto_reply' }),
      toObject() {
        return { ...this };
      },
      ...over,
    });

    it('creates with the fields in the order the auto-reply always wrote them, the thread as an ObjectId, and no context or topic for an ack', async () => {
      const { adapter, messages, threads } = stubs();
      messages.create.mockResolvedValue(created());

      const result = await adapter.insertAutoReply(reply());

      expect(messages.create).toHaveBeenCalledTimes(1);
      const [doc, ...options] = messages.create.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(doc)).toEqual([
        'thread_id',
        'channel',
        'provider_message_id',
        'direction',
        'body',
        'sent_by_admin_id',
        'kind',
        'system_code',
        'system_vars',
        'delivery_kind',
      ]);
      expect(isObjectId(doc.thread_id, THREAD)).toBe(true);
      expect(doc.channel).toBe('in_app');
      expect(doc.direction).toBe('outbound');
      expect(doc.sent_by_admin_id).toBeNull();
      expect(doc.kind).toBe('auto_reply');
      expect(doc.system_code).toBe('ack');
      expect(doc.system_vars).toEqual({ hours: 'open' });
      expect(doc.delivery_kind).toBe('in_app');
      expect(result).toEqual({
        outcome: 'inserted',
        message: expect.objectContaining({ _id: '64b200000000000000000009' }),
      });
      // The thread is the caller's to move: this method writes none.
      expect(threads.updateOne).not.toHaveBeenCalled();
      expect(threads.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('puts the claim a status answer quotes after the delivery kind, with the claim id as an ObjectId, and a coupon card s topic there', async () => {
      const { adapter, messages } = stubs();
      messages.create.mockResolvedValue(created());
      const snapshot = {
        shop_name: 'Synthetic Shop',
        source_status: 'under_review',
        amount_minor: 100,
        currency: 'THB',
        occurred_at: AT,
      };

      await adapter.insertAutoReply(
        reply({
          context: { type: 'missing_order', refId: CURSOR_ID, snapshot },
        }),
      );
      await adapter.insertAutoReply(reply({ topic: 'coupon' }));

      const [withContext] = messages.create.mock.calls[0];
      expect(Object.keys(withContext).slice(-2)).toEqual([
        'delivery_kind',
        'context',
      ]);
      expect(Object.keys(withContext.context)).toEqual([
        'type',
        'ref_id',
        'snapshot',
      ]);
      expect(withContext.context.type).toBe('missing_order');
      expect(isObjectId(withContext.context.ref_id, CURSOR_ID)).toBe(true);
      expect(withContext.context.snapshot).toBe(snapshot);
      expect(withContext).not.toHaveProperty('topic');
      const [withTopic] = messages.create.mock.calls[1];
      expect(Object.keys(withTopic).slice(-2)).toEqual([
        'delivery_kind',
        'topic',
      ]);
      expect(withTopic.topic).toBe('coupon');
      expect(withTopic).not.toHaveProperty('context');
    });

    it('answers a created row that has no toObject as it is', async () => {
      const { adapter, messages } = stubs();
      messages.create.mockResolvedValue(storedRow(9));

      await expect(adapter.insertAutoReply(reply())).resolves.toMatchObject({
        outcome: 'inserted',
      });
    });

    it('answers duplicate for code 11000 on the error itself, and reads no winner', async () => {
      const { adapter, messages, threads } = stubs();
      messages.create.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      await expect(adapter.insertAutoReply(reply())).resolves.toEqual({
        outcome: 'duplicate',
      });
      expect(messages.findOne).not.toHaveBeenCalled();
      expect(threads.updateOne).not.toHaveBeenCalled();
    });

    it.each([
      ['an ordinary error', new Error('the message store refused the write')],
      ['a write conflict', Object.assign(new Error('conflict'), { code: 112 })],
      // The check is the one the auto-reply always made: code 11000 on the
      // error itself, not the wider key-refusal tests the layer offers elsewhere.
      ['code 11001', Object.assign(new Error('E11001'), { code: 11001 })],
      [
        'a bulk write error that lists a refusal',
        Object.assign(new Error('bulk'), {
          writeErrors: [{ err: { code: 11000 } }],
        }),
      ],
      [
        'a code kept as text',
        Object.assign(new Error('text'), { code: '11000' }),
      ],
      ['null', null],
      ['a string', 'E11000'],
      ['undefined', undefined],
    ])('throws %s as it is, never as a duplicate', async (_name, error) => {
      const { adapter, messages } = stubs();
      messages.create.mockRejectedValue(error);

      await expect(adapter.insertAutoReply(reply())).rejects.toBe(error);
    });
  });

  describe('extendThreadActivity', () => {
    it('moves the two times with one max, by id alone, in that key order, and no option', async () => {
      const { adapter, threads } = stubs();
      threads.updateOne.mockResolvedValue({ matchedCount: 1 });

      await expect(
        adapter.extendThreadActivity({
          threadId: THREAD,
          at: AT,
          retainUntil: RETAIN,
        }),
      ).resolves.toBe(true);

      expect(threads.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update, ...options] = threads.updateOne.mock.calls[0];
      expect(options).toEqual([]);
      expect(Object.keys(filter)).toEqual(['_id']);
      expect(isObjectId(filter._id, THREAD)).toBe(true);
      expect(Object.keys(update)).toEqual(['$max']);
      expect(Object.keys(update.$max)).toEqual([
        'last_message_at',
        'retain_until',
      ]);
      expect(update.$max.last_message_at).toBe(AT);
      expect(update.$max.retain_until).toBe(RETAIN);
    });

    it('answers whether a thread matched, and lets a failure escape as the same error', async () => {
      const { adapter, threads } = stubs();
      threads.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      await expect(
        adapter.extendThreadActivity({
          threadId: THREAD,
          at: AT,
          retainUntil: RETAIN,
        }),
      ).resolves.toBe(false);

      const down = new Error('the thread store is down');
      threads.updateOne.mockRejectedValueOnce(down);
      await expect(
        adapter.extendThreadActivity({
          threadId: THREAD,
          at: AT,
          retainUntil: RETAIN,
        }),
      ).rejects.toBe(down);
    });
  });
});
