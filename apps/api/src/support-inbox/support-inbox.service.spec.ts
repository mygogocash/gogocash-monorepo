import { createHmac } from 'node:crypto';
import { Types } from 'mongoose';

import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import {
  FACEBOOK_MESSAGES_URL,
  LINE_PUSH_URL,
} from './support-provider-client';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

describe('SupportInboxService', () => {
  const lineSecret = 'line-secret';
  const fbSecret = 'fb-secret';

  beforeEach(() => {
    process.env.LINE_MESSAGING_CHANNEL_SECRET = lineSecret;
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'line-token';
    process.env.FACEBOOK_MESSENGER_APP_SECRET = fbSecret;
    process.env.FACEBOOK_PAGE_ACCESS_TOKEN = 'page-token';
    process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN = 'verify-me';
  });

  afterEach(() => {
    delete process.env.LINE_MESSAGING_CHANNEL_SECRET;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    delete process.env.FACEBOOK_MESSENGER_APP_SECRET;
    delete process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
    delete process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN;
  });

  it('rejects unsigned LINE payloads', async () => {
    const { service } = makeService();
    const rawBody = Buffer.from('{}');
    await expect(
      service.ingestLineWebhook({
        rawBody,
        signature: 'not-valid',
        payload: {},
      }),
    ).rejects.toThrow('Invalid LINE Messaging signature');
  });

  it('is idempotent on the same LINE message id', async () => {
    const { service } = makeService();
    const payload = {
      events: [
        {
          type: 'message',
          timestamp: 1_700_000_000_000,
          source: { userId: 'U1', type: 'user' },
          message: { id: 'm1', type: 'text', text: 'hello' },
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = createHmac('sha256', lineSecret)
      .update(rawBody)
      .digest('base64');
    await expect(
      service.ingestLineWebhook({ rawBody, signature, payload }),
    ).resolves.toEqual({ accepted: 1 });
    await expect(
      service.ingestLineWebhook({ rawBody, signature, payload }),
    ).resolves.toEqual({ accepted: 0 });
    const listed = await service.listThreads();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.channel).toBe('line_oa');
  });

  it('auto-links a LINE OA sender when User.id_line matches', async () => {
    const userId = new Types.ObjectId();
    const { service } = makeService({
      users: [{ _id: userId, id_line: 'U-linked' }],
    });
    const payload = {
      events: [
        {
          type: 'message',
          timestamp: Date.now(),
          source: { userId: 'U-linked', type: 'user' },
          message: { id: 'm-link', type: 'text', text: 'hi' },
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = createHmac('sha256', lineSecret)
      .update(rawBody)
      .digest('base64');
    await service.ingestLineWebhook({ rawBody, signature, payload });
    const [thread] = await service.listThreads();
    expect(thread.linked).toBe(true);
    expect(thread.gogocashUserId).toBe(String(userId));
    expect(thread.linkedHow).toBe('id_line');
  });

  it('refuses Messenger send after the 24-hour window', async () => {
    const { service } = makeService();
    const payload = {
      entry: [
        {
          messaging: [
            {
              sender: { id: 'PSID1' },
              timestamp: Date.now() - 25 * 60 * 60 * 1000,
              message: { mid: 'mid-1', text: 'hi' },
            },
          ],
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = `sha256=${createHmac('sha256', fbSecret)
      .update(rawBody)
      .digest('hex')}`;
    await service.ingestFacebookWebhook({ rawBody, signature, payload });
    const [thread] = await service.listThreads();
    await expect(
      service.sendReply(thread.id, 'ok', { id: 'admin-1' }),
    ).rejects.toThrow(/24-hour window/);
  });

  it('pushes LINE text after ingest', async () => {
    const { service } = makeService();
    const payload = {
      events: [
        {
          type: 'message',
          timestamp: Date.now(),
          source: { userId: 'U2', type: 'user' },
          message: { id: 'm2', type: 'text', text: 'help' },
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = createHmac('sha256', lineSecret)
      .update(rawBody)
      .digest('base64');
    await service.ingestLineWebhook({ rawBody, signature, payload });
    const [thread] = await service.listThreads();
    const posts: string[] = [];
    await service.sendReply(
      thread.id,
      'สวัสดี',
      { id: 'admin-1' },
      {
        post: async (url) => {
          posts.push(url);
          return { ok: true, status: 200 };
        },
      },
    );
    expect(posts).toEqual([LINE_PUSH_URL]);
    const detail = await service.getThread(thread.id);
    expect(detail.messages.map((row) => row.direction)).toEqual([
      'inbound',
      'outbound',
    ]);
  });

  it('sends Messenger text inside the 24-hour window', async () => {
    const { service } = makeService();
    const payload = {
      entry: [
        {
          messaging: [
            {
              sender: { id: 'PSID2' },
              timestamp: Date.now(),
              message: { mid: 'mid-2', text: 'hi' },
            },
          ],
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = `sha256=${createHmac('sha256', fbSecret)
      .update(rawBody)
      .digest('hex')}`;
    await service.ingestFacebookWebhook({ rawBody, signature, payload });
    const [thread] = await service.listThreads();
    const posts: string[] = [];
    await service.sendReply(
      thread.id,
      'ok',
      { id: 'admin-1' },
      {
        post: async (url) => {
          posts.push(url);
          return { ok: true, status: 200 };
        },
      },
    );
    expect(posts[0]).toContain(FACEBOOK_MESSAGES_URL);
  });

  it('returns the Facebook hub challenge when the verify token matches', () => {
    const { service } = makeService();
    expect(
      service.facebookVerifyChallenge({
        mode: 'subscribe',
        token: 'verify-me',
        challenge: '12345',
      }),
    ).toBe('12345');
  });
});

function makeService(seed?: {
  users?: Array<{ _id: Types.ObjectId; id_line?: string }>;
}): { service: SupportInboxService } {
  const threads: Array<Record<string, unknown>> = [];
  const messages: Array<Record<string, unknown>> = [];

  const threadModel = {
    find: (filter: Record<string, unknown>) => ({
      sort: () => ({
        limit: () => ({
          lean: async () => applyFind(threads, filter),
        }),
      }),
      lean: async () => applyFind(threads, filter),
      select: () => ({
        lean: async () => applyFind(threads, filter),
      }),
    }),
    findById: async (id: string) => {
      const row = threads.find((item) => String(item._id) === String(id));
      if (!row) return null;
      return {
        ...row,
        save: async () => row,
      };
    },
    findOne: async (filter: Record<string, unknown>) =>
      applyFind(threads, filter)[0] ?? null,
    // #4273: the list's newest-message join; these specs read no message
    // previews, so every chat answers with none.
    aggregate: async () => [],
    findOneAndUpdate: async (
      filter: Record<string, unknown>,
      update: {
        $set?: Record<string, unknown>;
        $setOnInsert?: Record<string, unknown>;
      },
      options: { upsert?: boolean; returnDocument?: 'after' | 'before' },
    ) => {
      let row = applyFind(threads, filter)[0];
      if (!row && options.upsert) {
        row = {
          _id: new Types.ObjectId(),
          ...(update.$setOnInsert ?? {}),
          ...(update.$set ?? {}),
        };
        threads.push(row);
      } else if (row && update.$set) {
        Object.assign(row, update.$set);
      }
      const doc: Record<string, unknown> = {
        ...row,
        save: async () => {
          Object.assign(row as Record<string, unknown>, {
            gogocash_user_id: doc.gogocash_user_id,
            linked_how: doc.linked_how,
            status: doc.status,
          });
          return doc;
        },
      };
      return doc;
    },
    deleteMany: async (filter: { _id?: { $in: Types.ObjectId[] } }) => {
      const ids = new Set((filter._id?.$in ?? []).map((id) => String(id)));
      for (let i = threads.length - 1; i >= 0; i -= 1) {
        if (ids.has(String(threads[i]?._id))) threads.splice(i, 1);
      }
    },
    // S14: a staff reply moves `retain_until` on the thread (by id) first.
    updateOne: async (
      filter: { _id?: unknown },
      update: { $max?: Record<string, Date> },
    ) => {
      const row = threads.find(
        (item) => String(item._id) === String(filter._id),
      );
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      for (const [key, value] of Object.entries(update.$max ?? {})) {
        const current = row[key];
        if (!(current instanceof Date) || value > current) row[key] = value;
      }
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };

  const messageModel = {
    find: (filter: Record<string, unknown>) => ({
      sort: () => ({
        lean: async () => applyFind(messages, filter),
      }),
      lean: async () => applyFind(messages, filter),
    }),
    findOne: async (filter: Record<string, unknown>) =>
      applyFind(messages, filter)[0] ?? null,
    create: async (doc: Record<string, unknown>) => {
      const dup = messages.some(
        (row) =>
          row.channel === doc.channel &&
          row.provider_message_id === doc.provider_message_id,
      );
      if (dup) {
        const err = Object.assign(new Error('dup'), { code: 11000 });
        throw err;
      }
      const row = { _id: new Types.ObjectId(), createdAt: new Date(), ...doc };
      messages.push(row);
      return row;
    },
    // S4: claim-first sends mark the claimed row's delivery_state.
    updateOne: async (
      filter: { _id?: unknown },
      update: { $set?: Record<string, unknown> },
    ) => {
      const row = messages.find(
        (item) => String(item._id) === String(filter._id),
      );
      if (row && update.$set) Object.assign(row, update.$set);
      return { matchedCount: row ? 1 : 0, modifiedCount: row ? 1 : 0 };
    },
    deleteMany: async () => {
      messages.length = 0;
    },
  };

  const users = seed?.users ?? [];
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
    findOne: (filter: { id_line?: string }) => ({
      select: () => ({
        lean: async () =>
          users.find((row) => row.id_line === filter.id_line) ?? null,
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

function applyFind(
  rows: Array<Record<string, unknown>>,
  filter: Record<string, unknown>,
): Array<Record<string, unknown>> {
  return rows.filter((row) => {
    if (filter.channel && row.channel !== filter.channel) return false;
    if (
      filter.channel_user_id &&
      row.channel_user_id !== filter.channel_user_id
    ) {
      return false;
    }
    if (
      filter.provider_message_id &&
      row.provider_message_id !== filter.provider_message_id
    ) {
      return false;
    }
    if (
      filter.thread_id &&
      String(row.thread_id) !== String(filter.thread_id)
    ) {
      return false;
    }
    if (
      filter.gogocash_user_id &&
      String(row.gogocash_user_id) !== String(filter.gogocash_user_id)
    ) {
      return false;
    }
    return true;
  });
}
