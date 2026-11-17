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
  };
  const threads = { updateOne: jest.fn() };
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
