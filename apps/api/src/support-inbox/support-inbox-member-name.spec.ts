import { Types } from 'mongoose';

import { adminV2MemberName } from '@gogocash/contracts';

import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #3667 (BE-01): each customer-inbox thread carries `memberName` from
 * `adminV2MemberName(user.username)`. Unlinked chats get a null name.
 */

describe('SupportInboxService memberName (#3667 BE-01)', () => {
  it('fills memberName from the linked member username on list and get', async () => {
    const userId = new Types.ObjectId();
    const threadId = new Types.ObjectId();
    const { service } = makeService({
      users: [{ _id: userId, username: '  ploy.s ' }],
      threads: [
        {
          _id: threadId,
          channel: 'line_oa',
          channel_user_id: 'U-linked',
          gogocash_user_id: userId,
          linked_how: 'id_line',
          status: 'open',
          last_inbound_at: new Date('2026-10-01T00:00:00.000Z'),
        },
      ],
    });

    const [listed] = await service.listThreads();
    expect(listed.memberName).toEqual(adminV2MemberName('ploy.s'));

    const view = await service.getThread(String(threadId));
    expect(view.thread.memberName).toEqual(adminV2MemberName('ploy.s'));
  });

  it('returns a null memberName for an unlinked chat', async () => {
    const threadId = new Types.ObjectId();
    const { service } = makeService({
      threads: [
        {
          _id: threadId,
          channel: 'messenger',
          channel_user_id: 'PSID-1',
          gogocash_user_id: null,
          status: 'open',
          last_inbound_at: new Date('2026-10-01T00:00:00.000Z'),
        },
      ],
    });

    const [listed] = await service.listThreads();
    expect(listed.memberName).toEqual(adminV2MemberName(undefined));

    const view = await service.getThread(String(threadId));
    expect(view.thread.memberName).toEqual(adminV2MemberName(undefined));
  });

  it('returns a null memberName when the linked account has a blank username', async () => {
    const userId = new Types.ObjectId();
    const threadId = new Types.ObjectId();
    const { service } = makeService({
      users: [{ _id: userId, username: '   ' }],
      threads: [
        {
          _id: threadId,
          channel: 'in_app',
          channel_user_id: String(userId),
          gogocash_user_id: userId,
          linked_how: 'session',
          status: 'open',
          last_inbound_at: new Date('2026-10-01T00:00:00.000Z'),
        },
      ],
    });

    const [listed] = await service.listThreads();
    expect(listed.memberName).toEqual(adminV2MemberName(''));
  });
});

function makeService(seed?: {
  users?: Array<Record<string, unknown>>;
  threads?: Array<Record<string, unknown>>;
  messages?: Array<Record<string, unknown>>;
}) {
  const threads = [...(seed?.threads ?? [])];
  const messages = [...(seed?.messages ?? [])];
  const users = [...(seed?.users ?? [])];

  const threadModel = {
    find: () => ({
      sort: () => ({
        limit: () => ({
          lean: async () => threads,
        }),
      }),
    }),
    findById: async (id: string) =>
      threads.find((row) => String(row._id) === String(id)) ?? null,
    aggregate: async () => threads,
  };

  const messageModel = {
    find: () => ({
      sort: () => ({
        lean: async () => messages,
        limit: () => ({
          lean: async () => messages,
        }),
      }),
    }),
  };

  const userModel = {
    findById: (id: string) => ({
      select: () => ({
        lean: async () =>
          users.find((row) => String(row._id) === String(id)) ?? null,
      }),
    }),
    find: (filter: { _id?: { $in?: unknown[] } }) => ({
      select: () => ({
        lean: async () => {
          const ids = new Set((filter._id?.$in ?? []).map((id) => String(id)));
          return users.filter((row) => ids.has(String(row._id)));
        },
      }),
    }),
    findOne: () => ({
      select: () => ({
        lean: async () => null,
      }),
    }),
  };

  const conversionModel = {
    findOne: () => ({
      sort: () => ({
        select: () => ({
          lean: async () => null,
        }),
      }),
    }),
  };
  const missingOrderModel = {
    countDocuments: async () => 0,
  };

  const service = new SupportInboxService(
    new MongoSupportInboxMemberAdapter(userModel as never),
    new MongoSupportInboxMemberRecordsAdapter(
      missingOrderModel as never,
      undefined as never,
      conversionModel as never,
    ),
    new MongoSupportLineAutoAckAdapter(
      threadModel as never,
      messageModel as never,
      userModel as never,
    ),
    new MongoSupportInboxListAdapter(threadModel as never, userModel as never),
    new MongoSupportInboxThreadAdapter(
      threadModel as never,
      messageModel as never,
      userModel as never,
    ),
    new MongoSupportInboxSendAdapter(
      threadModel as never,
      messageModel as never,
    ),
    new MongoSupportInboxStoreAdapter(
      threadModel as never,
      messageModel as never,
    ),
  );
  return { service };
}
