import {
  SUPPORT_CHANNELS,
  SUPPORT_DELIVERY_KINDS,
  SUPPORT_DELIVERY_STATES,
  SUPPORT_MESSAGE_KINDS,
  SUPPORT_THREAD_STATUSES,
} from '@gogocash/contracts';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import mongoose from 'mongoose';

import { GetSupportThreadQueryDto } from './dto/get-support-thread-query.dto';
import { ListSupportThreadsQueryDto } from './dto/list-support-threads-query.dto';
import { SendSupportReplyDto } from './dto/send-support-reply.dto';
import { SupportMessageSchema } from './schemas/support-message.schema';
import { SupportThreadSchema } from './schemas/support-thread.schema';
import {
  SUPPORT_MESSAGE_INDEXES,
  SUPPORT_THREAD_INDEXES,
} from './support-inbox-indexes';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';

/**
 * S4 §5.8 — expand-only schema: contract enums are the single source, legacy
 * rows stay valid, and the index bootstrap list matches what the schema
 * declares.
 */

const enumValues = (schema: mongoose.Schema, path: string): string[] =>
  ((schema.path(path) as unknown as { enumValues?: string[] }).enumValues ??
    []) as string[];

describe('support inbox schema (S4, expand-only)', () => {
  it('imports channel/status/kind enums from @gogocash/contracts', () => {
    expect(enumValues(SupportThreadSchema, 'channel')).toEqual([
      ...SUPPORT_CHANNELS,
    ]);
    expect(enumValues(SupportMessageSchema, 'channel')).toEqual([
      ...SUPPORT_CHANNELS,
    ]);
    expect(enumValues(SupportThreadSchema, 'status')).toEqual([
      ...SUPPORT_THREAD_STATUSES,
    ]);
    expect(enumValues(SupportMessageSchema, 'kind')).toEqual([
      ...SUPPORT_MESSAGE_KINDS,
    ]);
    expect(enumValues(SupportMessageSchema, 'delivery_kind')).toEqual([
      ...SUPPORT_DELIVERY_KINDS,
    ]);
    expect(enumValues(SupportMessageSchema, 'delivery_state')).toEqual([
      ...SUPPORT_DELIVERY_STATES,
    ]);
  });

  it('only adds enum values (every legacy value is still accepted)', () => {
    for (const legacy of ['line_oa', 'messenger']) {
      expect(SUPPORT_CHANNELS).toContain(legacy);
    }
    for (const legacy of [
      'open',
      'awaiting_draft',
      'draft_ready',
      'waiting_customer',
      'closed',
    ]) {
      expect(SUPPORT_THREAD_STATUSES).toContain(legacy);
    }
  });

  it('keeps a legacy thread and message valid with every new field absent', async () => {
    const Thread = mongoose.model(
      `S4LegacyThread${Date.now()}`,
      SupportThreadSchema,
    );
    const Message = mongoose.model(
      `S4LegacyMessage${Date.now()}`,
      SupportMessageSchema,
    );
    const thread = new Thread({
      channel: 'line_oa',
      channel_user_id: 'U1',
      last_inbound_at: new Date(),
    });
    const message = new Message({
      thread_id: new mongoose.Types.ObjectId(),
      channel: 'line_oa',
      provider_message_id: 'm1',
      direction: 'inbound',
      body: 'hi',
    });
    await expect(thread.validate()).resolves.toBeUndefined();
    await expect(message.validate()).resolves.toBeUndefined();
    expect(thread.status).toBe('open');
    expect(thread.last_message_at).toBeNull();
    expect(message.kind).toBe('text');
    // Absent means "sent": the schema must not stamp a default.
    expect(message.delivery_state).toBeUndefined();
    expect(message.attachment_ids).toBeUndefined();
  });

  it('accepts the new in_app / self_serve values and rejects unknown ones', async () => {
    const Thread = mongoose.model(
      `S4NewThread${Date.now()}`,
      SupportThreadSchema,
    );
    const ok = new Thread({
      channel: 'in_app',
      channel_user_id: '65f0000000000000000000aa',
      status: 'self_serve',
      last_inbound_at: new Date(),
      linked_how: 'app_session',
    });
    await expect(ok.validate()).resolves.toBeUndefined();
    const bad = new Thread({
      channel: 'sms',
      channel_user_id: 'x',
      last_inbound_at: new Date(),
    });
    await expect(bad.validate()).rejects.toThrow();
  });

  it('declares every bootstrap index on the schema', () => {
    const declared = (schema: mongoose.Schema) =>
      schema.indexes().map(([keys, options]) => ({
        keys,
        unique: Boolean((options as { unique?: boolean }).unique),
      }));
    for (const spec of SUPPORT_THREAD_INDEXES) {
      expect(declared(SupportThreadSchema)).toContainEqual({
        keys: spec.keys,
        unique: Boolean(spec.options?.unique),
      });
    }
    for (const spec of SUPPORT_MESSAGE_INDEXES) {
      expect(declared(SupportMessageSchema)).toContainEqual({
        keys: spec.keys,
        unique: Boolean(spec.options?.unique),
      });
    }
  });
});

/**
 * #4273: the behaviour specs run on in-memory fakes that store any `$set`.
 * Mongoose (strict, the default) silently drops a `$set` path the schema does
 * not declare, so without these pins a block could answer 200 and log its
 * event while nothing is stored and the member can still send. Each write is
 * the real service's own update, cast as Mongoose casts it before MongoDB.
 */
describe('support thread chat state survives the Mongoose cast (#4273)', () => {
  type Update = Record<string, Record<string, unknown> | undefined>;
  type CastableUpdate = {
    getUpdate: () => Update;
    _castUpdate: (update: Update) => Update | undefined;
  };
  const modelName = 'SupportThreadChatStateStrictProbe';
  const Thread =
    mongoose.models[modelName] ??
    mongoose.model(modelName, SupportThreadSchema);
  const AT = new Date('2026-10-30T03:00:00.000Z');
  const ADMIN = { id: 'admin-1', label: 'agent' };

  /** The thread updates `run` sends, and what Mongoose makes of each. */
  async function castWritesOf(
    run: (inbox: SupportInboxService, id: string) => Promise<unknown>,
  ) {
    const id = new mongoose.Types.ObjectId();
    const sent: Update[] = [];
    const threads = {
      findById: async () => ({
        _id: id,
        channel: 'in_app',
        gogocash_user_id: null,
      }),
      updateOne: async (_filter: unknown, update: Update) => {
        sent.push(update);
        return { matchedCount: 1, modifiedCount: 1 };
      },
      countDocuments: async () => 1,
    };
    const inbox = new SupportInboxService(
      {} as never,
      new MongoSupportInboxMemberRecordsAdapter(
        {} as never,
        undefined as never,
        {} as never,
      ),
      {} as never,
      {} as never,
      new MongoSupportInboxThreadAdapter(
        threads as never,
        {} as never,
        {} as never,
      ),
      new MongoSupportInboxSendAdapter(threads as never, {} as never),
      new MongoSupportInboxStoreAdapter(threads as never, {} as never),
    );
    await run(inbox, String(id));
    expect(sent).toHaveLength(1);
    const query = Thread.updateOne(
      { _id: id },
      sent[0],
    ) as unknown as CastableUpdate;
    return { sent: sent[0], cast: query._castUpdate(query.getUpdate()) };
  }

  it('declares the block and the three team flags', () => {
    for (const path of [
      'support_block',
      'support_block.reason',
      'support_block.at',
      'support_block.by_admin_id',
      'support_block.by_label',
      'staff_marked_unread',
      'staff_following',
      'staff_alerts_muted',
    ]) {
      expect([path, SupportThreadSchema.pathType(path)]).toEqual([
        path,
        'real',
      ]);
    }
  });

  it('keeps the whole block of POST block: the reason, when and which admin', async () => {
    const { cast } = await castWritesOf((inbox, id) =>
      inbox.blockThread(id, 'Abusive language', ADMIN, { now: AT }),
    );
    const block = cast?.$set?.support_block as { toObject?: () => unknown };
    expect(
      typeof block?.toObject === 'function' ? block.toObject() : block,
    ).toEqual({
      reason: 'Abusive language',
      at: AT,
      by_admin_id: 'admin-1',
      by_label: 'agent',
    });
  });

  it.each([
    [
      'DELETE block',
      (inbox: SupportInboxService, id: string) => inbox.unblockThread(id),
      { $set: { support_block: null } },
    ],
    [
      'POST unread',
      (inbox: SupportInboxService, id: string) => inbox.markThreadUnread(id),
      { $set: { staff_marked_unread: true } },
    ],
    [
      'POST following',
      (inbox: SupportInboxService, id: string) =>
        inbox.setThreadFollowing(id, true),
      { $set: { staff_following: true } },
    ],
    [
      'POST alerts',
      (inbox: SupportInboxService, id: string) =>
        inbox.setThreadAlertsMuted(id, true),
      { $set: { staff_alerts_muted: true } },
    ],
    [
      'opening the chat',
      (inbox: SupportInboxService, id: string) =>
        inbox.markThreadRead(id, { now: AT }),
      {
        $max: { staff_last_read_at: AT },
        $set: { staff_marked_unread: false },
      },
    ],
  ])('keeps every field %s writes', async (_label, run, expected) => {
    const { sent, cast } = await castWritesOf(run);
    expect(sent).toEqual(expected);
    expect(cast).toEqual(expected);
  });
});

describe('support inbox DTOs (S4)', () => {
  const opts = { whitelist: true, forbidNonWhitelisted: true };
  const check = async <T extends object>(cls: new () => T, plain: object) =>
    validate(plainToInstance(cls, plain) as object, opts);

  it('accepts an optional UUIDv4 client_request_id on send', async () => {
    expect(await check(SendSupportReplyDto, { body: 'hi' })).toHaveLength(0);
    expect(
      await check(SendSupportReplyDto, {
        body: 'hi',
        client_request_id: '0b5c8f3e-9a51-4c1e-8f7a-2d6f3b9c1e4a',
      }),
    ).toHaveLength(0);
    expect(
      await check(SendSupportReplyDto, {
        body: 'hi',
        client_request_id: 'not-a-uuid',
      }),
    ).not.toHaveLength(0);
    // UUIDv1 is refused: only random v4 keys namespace safely.
    expect(
      await check(SendSupportReplyDto, {
        body: 'hi',
        client_request_id: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
      }),
    ).not.toHaveLength(0);
    expect(
      await check(SendSupportReplyDto, { body: 'x'.repeat(5001) }),
    ).not.toHaveLength(0);
    expect(
      await check(SendSupportReplyDto, { body: 'hi', extra: 1 }),
    ).not.toHaveLength(0);
  });

  it('validates the paged list query and keeps the legacy limit lenient', async () => {
    expect(await check(ListSupportThreadsQueryDto, {})).toHaveLength(0);
    expect(
      await check(ListSupportThreadsQueryDto, { limit: 'abc' }),
    ).toHaveLength(0);
    expect(
      await check(ListSupportThreadsQueryDto, {
        paged: '1',
        channel: 'in_app',
        status: 'self_serve',
        unanswered: '1',
        cursor: 'abc_DEF-123',
        limit: '20',
      }),
    ).toHaveLength(0);
    for (const bad of [
      { paged: 'true' },
      { channel: 'sms' },
      { status: 'deleted' },
      { unanswered: 'yes' },
      { cursor: 'a'.repeat(65) },
      { cursor: 'has space' },
      { limit: '1'.repeat(9) },
      { market: 'TH' },
    ]) {
      expect(await check(ListSupportThreadsQueryDto, bad)).not.toHaveLength(0);
    }
  });

  it('validates the paged thread query', async () => {
    expect(
      await check(GetSupportThreadQueryDto, {
        paged: '1',
        before: 'abc',
        limit: '10',
      }),
    ).toHaveLength(0);
    for (const bad of [
      { paged: '0' },
      { before: 'a'.repeat(65) },
      { after: 'abc' },
    ]) {
      expect(await check(GetSupportThreadQueryDto, bad)).not.toHaveLength(0);
    }
  });
});
