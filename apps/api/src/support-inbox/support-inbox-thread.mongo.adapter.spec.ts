import { Types } from 'mongoose';

import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import {
  fakeSupportInboxThreadStore,
  type FakeSupportInboxThreadStore,
} from './testing/fake-support-inbox-thread-store';

/**
 * #6468 Part 8: what `MongoSupportInboxThreadAdapter` sends, pinned in CI on
 * the fake store's call log, where no answer shows it: each call's filter,
 * update and options with their keys in the order the service sent them, the
 * lean reads (messages and members) and the hydrated ones (the member's own
 * chat, which was never lean), the projections, sorts and limits, and one call
 * per method. The replica-set recordings pin the same on the wire. It also
 * pins the duplicate rule on a stand-in model: only MongoDB's own 11000 is a
 * duplicate; 11001, the text `'11000'` and any other failure are thrown.
 */

const hex = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const THREAD = hex('64eb', 1);
const MEMBER = hex('64ec', 1);
const MESSAGE = hex('64ed', 1);
const NOW = new Date('2026-11-15T05:00:00.000Z');
const LATER = new Date('2028-11-14T05:00:00.000Z');

/**
 * A value as the wire would carry it, keys in order, with an id and a date
 * tagged so neither reads as text. The holder's own value is read, because
 * `JSON.stringify` hands the replacer an ObjectId and a Date already turned
 * into text by their `toJSON`.
 */
function ordered(value: unknown): string {
  return JSON.stringify(
    value,
    function (this: Record<string, unknown>, key: string, inner: unknown) {
      const original = this[key];
      if (original instanceof Types.ObjectId) {
        return { $oid: original.toHexString() };
      }
      if (original instanceof Date) return { $date: original.toISOString() };
      return inner;
    },
  );
}

const at = (date: Date) => date;

let store: FakeSupportInboxThreadStore;
let adapter: MongoSupportInboxThreadAdapter;

beforeEach(() => {
  store = fakeSupportInboxThreadStore();
  adapter = new MongoSupportInboxThreadAdapter(
    store.threads as never,
    store.messages as never,
    store.users as never,
  );
});

const onlyCall = () => {
  expect(store.calls).toHaveLength(1);
  return store.calls[0]!;
};

describe('MongoSupportInboxThreadAdapter: what it sends (#6468 Part 8)', () => {
  it('reads the delivered messages lean, by the chat id, oldest first, with no limit', async () => {
    await adapter.listDeliveredMessages(THREAD);

    const call = onlyCall();
    expect(call).toMatchObject({ model: 'messages', op: 'find', lean: true });
    expect(ordered(call.filter)).toBe(
      ordered({
        thread_id: new Types.ObjectId(THREAD),
        delivery_state: { $nin: ['pending', 'failed'] },
      }),
    );
    expect(ordered(call.sort)).toBe(ordered({ createdAt: 1 }));
    expect(call.limit).toBeUndefined();
  });

  it('reads a page of messages lean, newest first then by id, at most the limit, with the cursor after the chat', async () => {
    await adapter.listMessagePage({ threadId: THREAD, limit: 4 });
    await adapter.listMessagePage({
      threadId: THREAD,
      before: { at: NOW, id: MESSAGE },
      limit: 4,
    });

    expect(store.calls).toHaveLength(2);
    const [first, after] = store.calls;
    for (const call of [first!, after!]) {
      expect(call).toMatchObject({
        model: 'messages',
        op: 'find',
        lean: true,
        limit: 4,
      });
      expect(ordered(call.sort)).toBe(ordered({ createdAt: -1, _id: -1 }));
    }
    expect(ordered(first!.filter)).toBe(
      ordered({ thread_id: new Types.ObjectId(THREAD) }),
    );
    expect(ordered(after!.filter)).toBe(
      ordered({
        thread_id: new Types.ObjectId(THREAD),
        $or: [
          { createdAt: { $lt: at(NOW) } },
          { createdAt: at(NOW), _id: { $lt: new Types.ObjectId(MESSAGE) } },
        ],
      }),
    );
  });

  it('reads the member of the market scope lean, by the link as text, with the market filter after it, its id only', async () => {
    await adapter.isMemberInMarkets({ memberId: MEMBER, countrySet: ['TH'] });

    const call = onlyCall();
    expect(call).toMatchObject({ model: 'users', op: 'findOne', lean: true });
    expect(ordered(call.filter)).toBe(
      ordered({ _id: MEMBER, market: { $in: ['TH', null] } }),
    );
    expect(typeof call.filter!._id).toBe('string');
    expect(call.select).toEqual({ _id: 1 });
  });

  it('reads the member of a link lean, by id as given, its id only', async () => {
    await adapter.findMemberId(MEMBER.toUpperCase());

    const call = onlyCall();
    expect(call).toMatchObject({
      model: 'users',
      op: 'findById',
      lean: true,
      filter: { _id: MEMBER.toUpperCase() },
    });
    expect(call.select).toEqual({ _id: 1 });
  });

  it('links with the chat, the channel and the missing link in the filter, and the member stored as an id', async () => {
    await adapter.linkMember({ threadId: THREAD, memberId: MEMBER });

    const call = onlyCall();
    expect(call).toMatchObject({ model: 'threads', op: 'updateOne' });
    expect(ordered(call.filter)).toBe(
      ordered({
        _id: new Types.ObjectId(THREAD),
        channel: { $ne: 'in_app' },
        gogocash_user_id: null,
      }),
    );
    expect(ordered(call.update)).toBe(
      ordered({
        $set: {
          gogocash_user_id: new Types.ObjectId(MEMBER),
          linked_how: 'admin',
        },
      }),
    );
    expect(
      (call.update!.$set as { gogocash_user_id: unknown }).gogocash_user_id,
    ).toBeInstanceOf(Types.ObjectId);
  });

  it('opens the member chat in one upsert on its key, answering the chat after the write, hydrated', async () => {
    await adapter.openMemberThread({
      memberId: MEMBER,
      now: NOW,
      retainUntil: LATER,
    });

    const call = onlyCall();
    expect(call).toMatchObject({ model: 'threads', op: 'findOneAndUpdate' });
    expect(ordered(call.filter)).toBe(
      ordered({ channel: 'in_app', channel_user_id: MEMBER }),
    );
    expect(ordered(call.update)).toBe(
      ordered({
        $setOnInsert: {
          channel: 'in_app',
          channel_user_id: MEMBER,
          gogocash_user_id: new Types.ObjectId(MEMBER),
          linked_how: 'app_session',
          status: 'self_serve',
          last_inbound_at: at(NOW),
          messaging_window_ends_at: null,
          last_message_at: at(NOW),
        },
        $max: { retain_until: at(LATER) },
      }),
    );
    expect(ordered(call.options)).toBe(
      ordered({ upsert: true, returnDocument: 'after' }),
    );
  });

  it('reads the member chat again on its key, hydrated', async () => {
    await adapter.findMemberThread(MEMBER);

    const call = onlyCall();
    expect(call).toMatchObject({
      model: 'threads',
      op: 'findOne',
      lean: false,
    });
    expect(ordered(call.filter)).toBe(
      ordered({ channel: 'in_app', channel_user_id: MEMBER }),
    );
  });

  it('closes with the chat and the open status in the filter, the retention first and the last message time only when asked', async () => {
    await adapter.closeThread({
      threadId: THREAD,
      actorId: 'made-up-admin',
      now: NOW,
      retainUntil: LATER,
      stampLastMessage: true,
    });
    await adapter.closeThread({
      threadId: THREAD,
      actorId: 'made-up-admin',
      now: NOW,
      retainUntil: LATER,
      stampLastMessage: false,
    });

    const [inApp, line] = store.calls;
    for (const call of [inApp!, line!]) {
      expect(call).toMatchObject({ model: 'threads', op: 'findOneAndUpdate' });
      expect(ordered(call.filter)).toBe(
        ordered({ _id: new Types.ObjectId(THREAD), status: { $ne: 'closed' } }),
      );
      expect(ordered(call.options)).toBe(ordered({ returnDocument: 'after' }));
    }
    const set = {
      status: 'closed',
      closed_at: at(NOW),
      closed_by_admin_id: 'made-up-admin',
      resolved_via: 'staff',
    };
    expect(ordered(inApp!.update)).toBe(
      ordered({
        $set: set,
        $max: { retain_until: at(LATER), last_message_at: at(NOW) },
      }),
    );
    expect(ordered(line!.update)).toBe(
      ordered({ $set: set, $max: { retain_until: at(LATER) } }),
    );
  });

  it('stores the closing line with its chat as an id and the fields in the order the service wrote them', async () => {
    await adapter.insertClosedLine({
      threadId: THREAD,
      providerMessageId: 'sys:closed:made-up:1',
      body: 'made up closing words',
      systemCode: 'closed',
      systemVars: { resolved_via: 'staff' },
    });

    const call = onlyCall();
    expect(call).toMatchObject({ model: 'messages', op: 'create' });
    expect(ordered(call.doc)).toBe(
      ordered({
        thread_id: new Types.ObjectId(THREAD),
        channel: 'in_app',
        provider_message_id: 'sys:closed:made-up:1',
        direction: 'outbound',
        body: 'made up closing words',
        sent_by_admin_id: null,
        kind: 'system',
        system_code: 'closed',
        system_vars: { resolved_via: 'staff' },
        delivery_kind: 'in_app',
      }),
    );
  });

  it('sends each chat-state write with the chat id first and its own guard', async () => {
    const block = {
      reason: 'made up reason',
      at: NOW,
      byAdminId: 'made-up-admin',
      byLabel: 'made-up@example.invalid',
    };
    await adapter.markStaffRead({ threadId: THREAD, at: NOW });
    await adapter.setBlock({ threadId: THREAD, block });
    await adapter.clearBlock(THREAD);
    await adapter.setTeamFlag({
      threadId: THREAD,
      flag: 'staff_following',
      value: true,
    });
    await adapter.setTeamFlag({
      threadId: THREAD,
      flag: 'staff_alerts_muted',
      value: false,
    });
    await adapter.setMuteUntil({ threadId: THREAD, until: LATER });
    await adapter.setMuteUntil({ threadId: THREAD, until: null });
    await adapter.threadExists(THREAD);

    const id = new Types.ObjectId(THREAD);
    expect(
      store.calls.map((call) => [
        call.op,
        ordered(call.filter),
        ordered(call.update ?? null),
        ordered(call.options ?? null),
      ]),
    ).toEqual([
      [
        'updateOne',
        ordered({ _id: id }),
        ordered({
          $max: { staff_last_read_at: at(NOW) },
          $set: { staff_marked_unread: false },
        }),
        'null',
      ],
      [
        'updateOne',
        ordered({ _id: id, channel: 'in_app' }),
        ordered({
          $set: {
            support_block: {
              reason: 'made up reason',
              at: at(NOW),
              by_admin_id: 'made-up-admin',
              by_label: 'made-up@example.invalid',
            },
          },
        }),
        'null',
      ],
      [
        'updateOne',
        ordered({ _id: id, support_block: { $ne: null } }),
        ordered({ $set: { support_block: null } }),
        'null',
      ],
      [
        'updateOne',
        ordered({ _id: id, staff_following: { $ne: true } }),
        ordered({ $set: { staff_following: true } }),
        'null',
      ],
      [
        'updateOne',
        ordered({ _id: id, staff_alerts_muted: true }),
        ordered({ $set: { staff_alerts_muted: false } }),
        'null',
      ],
      [
        'updateOne',
        ordered({ _id: id }),
        ordered({ $set: { support_blocked_until: at(LATER) } }),
        'null',
      ],
      [
        'updateOne',
        ordered({ _id: id }),
        ordered({ $set: { support_blocked_until: null } }),
        'null',
      ],
      ['countDocuments', ordered({ _id: id }), 'null', ordered({ limit: 1 })],
    ]);
  });
});

describe('MongoSupportInboxThreadAdapter: what is a duplicate (#6468 Part 8)', () => {
  const refusal = (code: unknown) =>
    Object.assign(new Error('made-up refusal'), { code });
  const failures: Array<[string, Error]> = [
    ['11001', refusal(11001)],
    ['the text 11000', refusal('11000')],
    ['a failure with no code', new Error('made-up failure')],
  ];

  /** A model whose one method rejects with `error` when its query is awaited. */
  const rejecting = (method: string, error: Error) => ({
    [method]: () => ({
      then: (_resolve: unknown, reject: (reason: unknown) => unknown) =>
        reject(error),
    }),
  });

  it('answers duplicate for an open refused with 11000, and throws every other refusal unchanged', async () => {
    const opened = new MongoSupportInboxThreadAdapter(
      rejecting('findOneAndUpdate', refusal(11000)) as never,
      {} as never,
      {} as never,
    );
    await expect(
      opened.openMemberThread({
        memberId: MEMBER,
        now: NOW,
        retainUntil: LATER,
      }),
    ).resolves.toBe('duplicate');

    for (const [, failure] of failures) {
      const adapter = new MongoSupportInboxThreadAdapter(
        rejecting('findOneAndUpdate', failure) as never,
        {} as never,
        {} as never,
      );
      await expect(
        adapter.openMemberThread({
          memberId: MEMBER,
          now: NOW,
          retainUntil: LATER,
        }),
      ).rejects.toBe(failure);
    }
  });

  it('answers duplicate for a closing line refused with 11000, and throws every other refusal unchanged', async () => {
    const line = {
      threadId: THREAD,
      providerMessageId: 'sys:closed:made-up:1',
      body: 'made up',
      systemCode: 'closed',
      systemVars: {},
    };
    const duplicate = new MongoSupportInboxThreadAdapter(
      {} as never,
      { create: () => Promise.reject(refusal(11000)) } as never,
      {} as never,
    );
    await expect(duplicate.insertClosedLine(line)).resolves.toBe('duplicate');

    for (const [, failure] of failures) {
      const adapter = new MongoSupportInboxThreadAdapter(
        {} as never,
        { create: () => Promise.reject(failure) } as never,
        {} as never,
      );
      await expect(adapter.insertClosedLine(line)).rejects.toBe(failure);
    }
  });

  it('answers null for an open the store answered with no chat', async () => {
    const adapter = new MongoSupportInboxThreadAdapter(
      { findOneAndUpdate: () => Promise.resolve(null) } as never,
      {} as never,
      {} as never,
    );
    await expect(
      adapter.openMemberThread({
        memberId: MEMBER,
        now: NOW,
        retainUntil: LATER,
      }),
    ).resolves.toBeNull();
  });
});
