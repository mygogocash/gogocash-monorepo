import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { ChannelUsageService } from './channel-usage.service';
import {
  ChannelUsageSnapshot,
  ChannelUsageSnapshotSchema,
} from './schemas/channel-usage-snapshot.schema';

/**
 * Opt-in: proves the real aggregation pipelines (Bangkok month bucketing,
 * `$ifNull` defaults for pre-S4 rows, campaign joins) against a loopback
 * Mongo. Skipped unless QA_LOCAL_MONGO_URI / MONGO_URI is a localhost URI.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

suite('ChannelUsageService — real Mongo pipelines', () => {
  jest.setTimeout(30_000);

  const database = `channel_usage_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: Connection;
  let snapshots: Model<ChannelUsageSnapshot>;

  beforeAll(async () => {
    connection = await mongoose.createConnection(mongoUri).asPromise();
    snapshots = connection.model(
      'ChannelUsageSnapshotMongoSpec',
      ChannelUsageSnapshotSchema,
      'channel_usage_snapshots',
    );
    await snapshots.createIndexes();
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  it('buckets by Asia/Bangkok month and applies the pre-S4 defaults', async () => {
    const db = connection.db!;
    const thread = new Types.ObjectId();
    const campaign = new Types.ObjectId();
    const otherCampaign = new Types.ObjectId();

    await db.collection('support_messages').insertMany([
      // 2026-08-31T17:30Z is already September in Bangkok.
      {
        channel: 'line_oa',
        direction: 'outbound',
        thread_id: thread,
        provider_message_id: 'a',
        body: 'x',
        sent_by_admin_id: 'admin',
        createdAt: new Date('2026-08-31T17:30:00Z'),
      },
      // 16:30Z the same UTC day is still August in Bangkok.
      {
        channel: 'line_oa',
        direction: 'outbound',
        thread_id: thread,
        provider_message_id: 'b',
        body: 'x',
        sent_by_admin_id: 'admin',
        createdAt: new Date('2026-08-31T16:30:00Z'),
      },
      {
        channel: 'line_oa',
        direction: 'outbound',
        thread_id: thread,
        provider_message_id: 'c',
        body: 'x',
        delivery_kind: 'line_reply',
        createdAt: new Date('2026-09-02T00:00:00Z'),
      },
      {
        channel: 'line_oa',
        direction: 'outbound',
        thread_id: thread,
        provider_message_id: 'd',
        body: 'x',
        delivery_kind: 'line_push',
        delivery_state: 'failed',
        createdAt: new Date('2026-09-02T00:00:00Z'),
      },
      {
        channel: 'messenger',
        direction: 'outbound',
        thread_id: thread,
        provider_message_id: 'e',
        body: 'x',
        sent_by_admin_id: null,
        createdAt: new Date('2026-09-03T00:00:00Z'),
      },
      {
        channel: 'in_app',
        direction: 'inbound',
        thread_id: thread,
        provider_message_id: 'f',
        body: 'x',
        kind: 'text',
        createdAt: new Date('2026-09-10T03:00:00Z'),
      },
      {
        channel: 'in_app',
        direction: 'outbound',
        thread_id: thread,
        provider_message_id: 'g',
        body: 'x',
        kind: 'auto_reply',
        createdAt: new Date('2026-09-10T03:00:01Z'),
      },
      {
        channel: 'in_app',
        direction: 'outbound',
        thread_id: thread,
        provider_message_id: 'h',
        body: 'x',
        kind: 'text',
        sent_by_admin_id: 'admin',
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        createdAt: new Date('2026-09-10T03:10:00Z'),
      },
    ]);
    await db.collection('support_threads').insertMany([
      {
        channel: 'in_app',
        channel_user_id: 'u1',
        createdAt: new Date('2026-09-10T03:00:00Z'),
      },
      {
        channel: 'line_oa',
        channel_user_id: 'U2',
        createdAt: new Date('2026-09-10T03:00:00Z'),
      },
    ]);
    await db.collection('notification_campaigns').insertMany([
      {
        _id: campaign,
        channels: ['push', 'inbox'],
        status: 'sent',
        send_started_at: new Date('2026-09-05T02:00:00Z'),
      },
      {
        _id: otherCampaign,
        channels: ['push'],
        status: 'sent',
        send_started_at: new Date('2026-09-05T02:00:00Z'),
      },
    ]);
    await db.collection('campaign_inbox_items').insertMany([
      {
        campaign_id: campaign,
        user_id: new Types.ObjectId(),
        created_at: new Date('2026-09-05T02:00:01Z'),
      },
      {
        campaign_id: campaign,
        user_id: new Types.ObjectId(),
        created_at: new Date('2026-09-05T02:00:02Z'),
      },
      {
        campaign_id: otherCampaign,
        user_id: new Types.ObjectId(),
        created_at: new Date('2026-09-05T02:00:02Z'),
      },
    ]);
    await db.collection('campaign_recipients').insertMany([
      {
        campaign_id: campaign,
        user_id: new Types.ObjectId(),
        claimed_at: new Date('2026-09-05T02:00:01Z'),
        dispatch_status: 'sent',
        push_status: 'sent',
      },
      {
        campaign_id: campaign,
        user_id: new Types.ObjectId(),
        claimed_at: new Date('2026-09-05T02:00:01Z'),
        dispatch_status: 'skipped_no_devices',
        push_status: 'skipped_no_devices',
      },
      // Feed-only and email deliveries are not pushes (S2/S3 semantics).
      {
        campaign_id: campaign,
        user_id: new Types.ObjectId(),
        claimed_at: new Date('2026-09-05T02:00:01Z'),
        dispatch_status: 'in_app',
      },
      {
        campaign_id: campaign,
        user_id: new Types.ObjectId(),
        claimed_at: new Date('2026-09-05T02:00:01Z'),
        dispatch_status: 'sent',
      },
    ]);
    await snapshots.create({
      provider: 'line_oa',
      date: '2026-09-27',
      quota_type: 'limited',
      quota_value: 15000,
      total_usage: 777,
      fetched_at: new Date('2026-09-26T19:00:00Z'),
    });

    const service = new ChannelUsageService(connection, snapshots);
    const report = await service.getUsage(2, new Date('2026-09-27T05:00:00Z'));
    const [september, august] = report.months;

    expect(september.month).toBe('2026-09');
    expect(september.line).toMatchObject({
      quota_limit: 15000,
      quota_consumed: 777,
      inbox_push_sent: 1,
      reply_ack_sent: 1,
    });
    expect(august.line.inbox_push_sent).toBe(1);
    expect(september.messenger.sent).toBe(1);
    expect(september.in_app).toMatchObject({
      member_messages: 1,
      staff_replies: 1,
      auto_replies: 1,
      threads_started: 1,
      median_first_response_s: 600,
    });
    expect(september.updates).toEqual({
      campaigns_sent: 1,
      items_delivered: 2,
      push_sent: 1,
    });
  });
});
