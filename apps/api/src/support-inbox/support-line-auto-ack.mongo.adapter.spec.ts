import { Types } from 'mongoose';

import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';

/**
 * #6468 Part 6: what `MongoSupportLineAutoAckAdapter` sends to its models, call
 * for call, and what it does with what they answer, over stand-in models, so CI
 * (which skips the replica-set specs) pins them. Each call is the one
 * `SupportInboxService` made before the move: the same filter and update with
 * their keys in the same order (`JSON.stringify` keeps the order, `toStrictEqual`
 * does not), a plain `await` on the thread read (no `.lean()`, no `.exec()`), and
 * a `findById().select().lean()` chain for the member.
 *
 * The port contract (fake store and real MongoDB) pins what a caller sees; the
 * recorded webhook steps pin the commands on a real server, in a spec that CI
 * skips. This pins the same calls here.
 */

const THREAD = '64f100000000000000000001';
const MEMBER = '64f000000000000000000001';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const EARLIER = new Date('2026-11-14T16:00:00.000Z');
const RETAIN = new Date('2028-11-14T05:00:00.000Z');

type Call = { method: string; args: unknown[] };

type Answers = {
  threadRow?: unknown;
  matched?: number;
  memberRow?: unknown;
  fail?: unknown;
};

/** Stand-in models that write each call down, in order, and answer as `answers` says. */
function standIns(answers: Answers = {}) {
  const calls: Call[] = [];
  const settle = <T>(value: T): Promise<T> =>
    'fail' in answers && answers.fail !== undefined
      ? Promise.reject(answers.fail)
      : Promise.resolve(value);
  const threads = {
    // A plain promise: a `.lean()` or `.exec()` on it would be a TypeError.
    findOne: (...args: unknown[]) => {
      calls.push({ method: 'threads.findOne', args });
      return settle(answers.threadRow ?? null);
    },
    updateOne: (...args: unknown[]) => {
      calls.push({ method: 'threads.updateOne', args });
      return settle({ matchedCount: answers.matched ?? 1 });
    },
  };
  const messages = {
    create: (...args: unknown[]) => {
      calls.push({ method: 'messages.create', args });
      return settle({});
    },
  };
  const users = {
    findById: (...args: unknown[]) => {
      calls.push({ method: 'users.findById', args });
      return {
        select: (...selected: unknown[]) => {
          calls.push({ method: 'users.select', args: selected });
          return {
            lean: (...lean: unknown[]) => {
              calls.push({ method: 'users.lean', args: lean });
              return settle(answers.memberRow ?? null);
            },
          };
        },
      };
    },
  };
  const adapter = new MongoSupportLineAutoAckAdapter(
    threads as never,
    messages as never,
    users as never,
  );
  return { adapter, calls };
}

/** The calls as text, so a key moved from its place is a different string. */
const text = (calls: Call[]) => JSON.stringify(calls);

describe('MongoSupportLineAutoAckAdapter over stand-in models (#6468)', () => {
  describe('findLineThread', () => {
    it('sends findOne with the channel first and the sender second, and awaits it as it is', async () => {
      const { adapter, calls } = standIns();

      await adapter.findLineThread('U-1');

      expect(text(calls)).toBe(
        text([
          {
            method: 'threads.findOne',
            args: [{ channel: 'line_oa', channel_user_id: 'U-1' }],
          },
        ]),
      );
    });

    it('answers the id and the linked member as hex and the last ack as the document holds it, and nothing else', async () => {
      const { adapter } = standIns({
        threadRow: {
          _id: new Types.ObjectId(THREAD),
          channel: 'line_oa',
          channel_user_id: 'U-1',
          status: 'open',
          gogocash_user_id: new Types.ObjectId(MEMBER),
          last_auto_ack_at: EARLIER,
          last_message_at: NOW,
        },
      });

      const found = await adapter.findLineThread('U-1');

      expect(found).toStrictEqual({
        _id: THREAD,
        last_auto_ack_at: EARLIER,
        gogocash_user_id: MEMBER,
      });
    });

    it('answers null for a last ack the document does not hold: a stored value that did not cast reads as undefined, and the claim went against none', async () => {
      const { adapter } = standIns({
        threadRow: {
          _id: new Types.ObjectId(THREAD),
          last_auto_ack_at: undefined,
          gogocash_user_id: undefined,
        },
      });

      await expect(adapter.findLineThread('U-1')).resolves.toStrictEqual({
        _id: THREAD,
        last_auto_ack_at: null,
        gogocash_user_id: null,
      });
    });

    it('answers null when there is no document, and rethrows what the store throws, as the same error', async () => {
      await expect(
        standIns().adapter.findLineThread('U-1'),
      ).resolves.toBeNull();
      const failure = new Error('the thread read is down');
      await expect(
        standIns({ fail: failure }).adapter.findLineThread('U-1'),
      ).rejects.toBe(failure);
    });
  });

  describe('claimAckSlot and releaseAckSlot', () => {
    it.each<[string, Date | null]>([
      ['no earlier ack', null],
      ['an earlier ack', EARLIER],
    ])(
      'claimAckSlot sends the thread id and then the last ack in the filter, and one $set of the time: %s',
      async (_name, previous) => {
        const { adapter, calls } = standIns();

        await expect(
          adapter.claimAckSlot({ threadId: THREAD, previous, now: NOW }),
        ).resolves.toBe(true);

        expect(text(calls)).toBe(
          text([
            {
              method: 'threads.updateOne',
              args: [
                {
                  _id: new Types.ObjectId(THREAD),
                  last_auto_ack_at: previous,
                },
                { $set: { last_auto_ack_at: NOW } },
              ],
            },
          ]),
        );
        // The thread id reaches the driver as an ObjectId, not as text.
        const filter = (calls[0].args[0] as { _id: unknown })._id;
        expect(filter).toBeInstanceOf(Types.ObjectId);
      },
    );

    it('claimAckSlot answers whether a thread matched, and rethrows a store failure as the same error', async () => {
      const claim = { threadId: THREAD, previous: null, now: NOW };
      await expect(
        standIns({ matched: 0 }).adapter.claimAckSlot(claim),
      ).resolves.toBe(false);
      const failure = new Error('the claim is down');
      await expect(
        standIns({ fail: failure }).adapter.claimAckSlot(claim),
      ).rejects.toBe(failure);
    });

    it.each<[string, Date | null]>([
      ['none', null],
      ['an earlier ack', EARLIER],
    ])(
      'releaseAckSlot sends the thread id and then the claimed time in the filter, and one $set of what to put back: %s',
      async (_name, previous) => {
        const { adapter, calls } = standIns();

        await expect(
          adapter.releaseAckSlot({
            threadId: THREAD,
            claimedAt: NOW,
            previous,
          }),
        ).resolves.toBeUndefined();

        expect(text(calls)).toBe(
          text([
            {
              method: 'threads.updateOne',
              args: [
                {
                  _id: new Types.ObjectId(THREAD),
                  last_auto_ack_at: NOW,
                },
                { $set: { last_auto_ack_at: previous } },
              ],
            },
          ]),
        );
      },
    );

    it('releaseAckSlot rethrows a store failure as the same error', async () => {
      const failure = new Error('the release is down');
      await expect(
        standIns({ fail: failure }).adapter.releaseAckSlot({
          threadId: THREAD,
          claimedAt: NOW,
          previous: null,
        }),
      ).rejects.toBe(failure);
    });
  });

  describe('findMemberLocale', () => {
    it('sends findById with the member id, then select of the language only, then lean, and nothing else', async () => {
      const { adapter, calls } = standIns({ memberRow: { locale: 'th' } });

      await expect(adapter.findMemberLocale(MEMBER)).resolves.toBe('th');

      expect(text(calls)).toBe(
        text([
          { method: 'users.findById', args: [new Types.ObjectId(MEMBER)] },
          { method: 'users.select', args: [{ locale: 1 }] },
          { method: 'users.lean', args: [] },
        ]),
      );
      expect(calls[0].args[0]).toBeInstanceOf(Types.ObjectId);
    });

    it.each<[string, unknown, string | null]>([
      ['text', { locale: 'vi' }, 'vi'],
      ['an empty text', { locale: '' }, ''],
      ['no field', { _id: MEMBER }, null],
      ['a stored null', { locale: null }, null],
      ['a number', { locale: 7 }, null],
      ['an object', { locale: { text: 'en' } }, null],
      ['no member', null, null],
    ])('answers a language stored as %s', async (_name, row, expected) => {
      const { adapter } = standIns({ memberRow: row });

      await expect(adapter.findMemberLocale(MEMBER)).resolves.toBe(expected);
    });

    it('rethrows a store failure as the same error', async () => {
      const failure = new Error('the member read is down');
      await expect(
        standIns({ fail: failure }).adapter.findMemberLocale(MEMBER),
      ).rejects.toBe(failure);
    });
  });

  describe('insertAck', () => {
    const ack = {
      threadId: THREAD,
      providerMessageId: 'ack:message-1',
      body: 'Thanks, your message is with our team.',
      locale: 'en',
      hours: 'open',
    };

    it('creates the row with its fields in this order, and the variables locale before hours', async () => {
      const { adapter, calls } = standIns();

      await expect(adapter.insertAck(ack)).resolves.toBe('inserted');

      expect(text(calls)).toBe(
        text([
          {
            method: 'messages.create',
            args: [
              {
                thread_id: new Types.ObjectId(THREAD),
                channel: 'line_oa',
                provider_message_id: 'ack:message-1',
                direction: 'outbound',
                body: 'Thanks, your message is with our team.',
                sent_by_admin_id: null,
                kind: 'auto_reply',
                system_code: 'ack',
                system_vars: { locale: 'en', hours: 'open' },
                delivery_kind: 'line_reply',
                delivery_state: 'sent',
              },
            ],
          },
        ]),
      );
      expect(calls[0].args).toHaveLength(1);
      expect(
        (calls[0].args[0] as { thread_id: unknown }).thread_id,
      ).toBeInstanceOf(Types.ObjectId);
    });

    it('answers duplicate for MongoDB code 11000 only, and rethrows everything else as it came', async () => {
      await expect(
        standIns({ fail: { code: 11000 } }).adapter.insertAck(ack),
      ).resolves.toBe('duplicate');

      const refusals: unknown[] = [
        Object.assign(new Error('refused'), { code: 11001 }),
        Object.assign(new Error('refused'), { code: '11000' }),
        Object.assign(new Error('refused'), { code: 121 }),
        Object.assign(new Error('refused'), { code: undefined }),
        new Error('E11000 duplicate key error, but no code'),
        'E11000',
        7,
      ];
      for (const refusal of refusals) {
        await expect(
          standIns({ fail: refusal }).adapter.insertAck(ack),
        ).rejects.toBe(refusal);
      }
    });
  });

  describe('extendThreadActivity', () => {
    it('sends the thread id, then one $max with the last message time before the retention date', async () => {
      const { adapter, calls } = standIns();

      await expect(
        adapter.extendThreadActivity({
          threadId: THREAD,
          at: NOW,
          retainUntil: RETAIN,
        }),
      ).resolves.toBe(true);

      expect(text(calls)).toBe(
        text([
          {
            method: 'threads.updateOne',
            args: [
              { _id: new Types.ObjectId(THREAD) },
              { $max: { last_message_at: NOW, retain_until: RETAIN } },
            ],
          },
        ]),
      );
    });

    it('answers whether a thread matched, and rethrows a store failure as the same error', async () => {
      const move = { threadId: THREAD, at: NOW, retainUntil: RETAIN };
      await expect(
        standIns({ matched: 0 }).adapter.extendThreadActivity(move),
      ).resolves.toBe(false);
      const failure = new Error('the bump is down');
      await expect(
        standIns({ fail: failure }).adapter.extendThreadActivity(move),
      ).rejects.toBe(failure);
    });
  });

  it('refuses an id that is not 24 hex characters before any model is called', async () => {
    const { adapter, calls } = standIns();

    await expect(
      adapter.claimAckSlot({ threadId: 'nope', previous: null, now: NOW }),
    ).rejects.toThrow();
    await expect(
      adapter.releaseAckSlot({
        threadId: 'nope',
        claimedAt: NOW,
        previous: null,
      }),
    ).rejects.toThrow();
    await expect(adapter.findMemberLocale('nope')).rejects.toThrow();
    await expect(
      adapter.insertAck({
        threadId: 'nope',
        providerMessageId: 'ack:x',
        body: 'x',
        locale: 'en',
        hours: 'open',
      }),
    ).rejects.toThrow();
    await expect(
      adapter.extendThreadActivity({
        threadId: 'nope',
        at: NOW,
        retainUntil: RETAIN,
      }),
    ).rejects.toThrow();

    expect(calls).toEqual([]);
  });
});
