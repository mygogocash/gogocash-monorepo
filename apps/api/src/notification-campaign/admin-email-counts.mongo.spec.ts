import { ServiceUnavailableException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
import {
  migrateEmailCountIndexes,
  type EmailCountIndexDatabase,
} from 'src/notification/email-count-index.migration';
import {
  migrateNotificationSkipCountIndex,
  type NotificationSkipCountIndexDatabase,
} from 'src/notification/notification-skip-count-index.migration';
import {
  NotificationSkipCount,
  NotificationSkipCountSchema,
} from 'src/notification/schemas/notification-skip-count.schema';
import { emailCountsPipeline } from 'src/notification/email-count.pipeline';
import { MongoNotificationDeliveryAdapter } from 'src/notification/notification-delivery.mongo.adapter';
import {
  MongoNotificationSkipCountAdapter,
  skipCountsPipeline,
} from 'src/notification/notification-skip-count.mongo.adapter';
import { MongoOpsAlertDeliveryAdapter } from 'src/ops-alert/ops-alert-delivery.mongo.adapter';
import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from 'src/ops-alert/schemas/ops-alert-delivery.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { memberCountPlan } from './admin-email-counts';
import { AdminEmailCountsService } from './admin-email-counts.service';

/**
 * #5723 (email slice 2.3) on a REAL MongoDB: the aggregate over both delivery
 * ledgers matches a hand count of a fixture (the Bangkok window's first
 * instant counts, the instant before it does not, nor a row from after the
 * read), returns no member id, address or provider id, refuses before the
 * count index exists, and reads the index the migration builds (`explain`).
 *
 * #5813: and the skip counter. The route answers as before while the counter's
 * unique key is missing (a collection that does not exist yet reads as "not set
 * up"), then, once the migration has built it, counts the window's Bangkok days
 * by hand, leaves out the day before and the day after, shows no message,
 * channel or reason the closed lists do not name, and reads on that key
 * (`explain`) rather than scanning.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

// 7 Nov 2026, 09:30 in Bangkok.
const NOW = new Date('2026-11-07T02:30:00.000Z');
// Bangkok 00:00 on 9 Oct 2026, the first of the 30 days.
const FROM = new Date('2026-10-08T17:00:00.000Z');
const BEFORE = new Date(FROM.getTime() - 1);
const AFTER_READ = new Date(NOW.getTime() + 60_000);
const OPS_KEY = OPS_ALERT_EVENT_KEYS[0];

type Row = Record<string, unknown>;

/** Every value under `key` anywhere in an explain document. */
function valuesOf(
  node: unknown,
  key: string,
  found: unknown[] = [],
): unknown[] {
  if (Array.isArray(node)) {
    for (const item of node) valuesOf(item, key, found);
  } else if (node && typeof node === 'object') {
    for (const [name, value] of Object.entries(node as Row)) {
      if (name === key) found.push(value);
      valuesOf(value, key, found);
    }
  }
  return found;
}

describeLocalMongo(
  'AdminEmailCountsService on a real MongoDB (#5723 slice 2.3)',
  () => {
    jest.setTimeout(60_000);
    const database = `email_counts_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let notifications: Model<NotificationDelivery>;
    let opsAlerts: Model<OpsAlertDelivery>;
    let skipCounts: Model<NotificationSkipCount>;
    let service: AdminEmailCountsService;
    let key = 0;

    /** A member ledger row written raw, so `createdAt` is the fixture's. */
    const member = (
      event_key: string,
      channel: string,
      status: string,
      createdAt: Date,
      extra: Row = {},
    ): Row => ({
      user_id: new Types.ObjectId(),
      event_key,
      channel,
      idempotency_key: `${event_key}:${channel}:fixture-${(key += 1)}`,
      status,
      createdAt,
      updatedAt: createdAt,
      ...(status === 'sent'
        ? {
            sent_at: new Date(createdAt.getTime() + 3_000),
            provider_message_id: `re_${new Types.ObjectId().toHexString()}`,
          }
        : {}),
      ...extra,
    });
    const ops = (
      event_key: string,
      status: string,
      createdAt: Date,
      extra: Row = {},
    ): Row => ({
      event_key,
      recipient: 'ops-mailbox@example.com',
      channel: 'email',
      idempotency_key: `${event_key}:email:fixture-${(key += 1)}`,
      status,
      createdAt,
      updatedAt: createdAt,
      ...(status === 'sent'
        ? { sent_at: new Date(createdAt.getTime() + 3_000) }
        : {}),
      ...extra,
    });

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      notifications = connection.model(
        NotificationDelivery.name,
        NotificationDeliverySchema,
      );
      opsAlerts = connection.model(
        OpsAlertDelivery.name,
        OpsAlertDeliverySchema,
      );
      skipCounts = connection.model(
        NotificationSkipCount.name,
        NotificationSkipCountSchema,
      );
      // The schemas' own indexes, as a deploy builds them; not the count index.
      // The skip counter's schema builds nothing and creates no collection.
      await Promise.all([
        notifications.init(),
        opsAlerts.init(),
        skipCounts.init(),
      ]);
      service = new AdminEmailCountsService(
        new MongoNotificationDeliveryAdapter(notifications),
        new MongoOpsAlertDeliveryAdapter(opsAlerts),
        new MongoNotificationSkipCountAdapter(skipCounts),
      );

      await notifications.collection.insertMany([
        // withdrawal.paid by email: 3 sent in the window, 4 failed, 1 claimed.
        member('withdrawal.paid', 'email', 'sent', FROM),
        member('withdrawal.paid', 'email', 'sent', BEFORE),
        member(
          'withdrawal.paid',
          'email',
          'sent',
          new Date('2026-11-06T10:00:00.000Z'),
        ),
        member(
          'withdrawal.paid',
          'email',
          'sent',
          new Date('2026-11-07T02:00:00.000Z'),
        ),
        member('withdrawal.paid', 'email', 'sent', AFTER_READ),
        member(
          'withdrawal.paid',
          'email',
          'failed',
          new Date('2026-10-15T05:00:00.000Z'),
          { provider_error_kind: 'rate_limited' },
        ),
        member(
          'withdrawal.paid',
          'email',
          'failed',
          new Date('2026-10-16T05:00:00.000Z'),
          { provider_error_kind: 'rate_limited' },
        ),
        member(
          'withdrawal.paid',
          'email',
          'failed',
          new Date('2026-10-17T05:00:00.000Z'),
          { provider_error_kind: 'network' },
        ),
        member(
          'withdrawal.paid',
          'email',
          'failed',
          new Date('2026-10-18T05:00:00.000Z'),
        ),
        member('withdrawal.paid', 'email', 'failed', BEFORE, {
          provider_error_kind: 'rejected',
        }),
        member(
          'withdrawal.paid',
          'email',
          'claimed',
          new Date('2026-11-01T05:00:00.000Z'),
        ),
        // withdrawal.paid by push: 2 sent, 1 failed with no kind.
        member(
          'withdrawal.paid',
          'push',
          'sent',
          new Date('2026-10-20T05:00:00.000Z'),
        ),
        member(
          'withdrawal.paid',
          'push',
          'sent',
          new Date('2026-10-21T05:00:00.000Z'),
        ),
        member(
          'withdrawal.paid',
          'push',
          'failed',
          new Date('2026-10-22T05:00:00.000Z'),
        ),
        // The Activity rows: 3 occurrences.
        ...[1, 2, 3].map((day) =>
          member(
            'withdrawal.paid',
            'in_app',
            'sent',
            new Date(`2026-10-2${day}T06:00:00.000Z`),
            { vars: { amount: '120.00', currency: 'THB' } },
          ),
        ),
        // security.new_sign_in: one in the window, one a day before it.
        member(
          'security.new_sign_in',
          'email',
          'sent',
          new Date('2026-10-20T08:00:00.000Z'),
        ),
        member(
          'security.new_sign_in',
          'email',
          'sent',
          new Date(FROM.getTime() - 86_400_000),
        ),
        // Not a catalog message, or not a ledger channel: never counted.
        member(
          'campaign.promotional_push',
          'promo_push_cap',
          'sent',
          new Date('2026-11-02T05:00:00.000Z'),
        ),
        member(
          'unknown.event',
          'email',
          'sent',
          new Date('2026-11-02T05:00:00.000Z'),
        ),
        member(
          'withdrawal.paid',
          'fax',
          'sent',
          new Date('2026-11-02T05:00:00.000Z'),
        ),
      ]);
      await opsAlerts.collection.insertMany([
        ops(OPS_KEY, 'sent', new Date(FROM.getTime() + 3_600_000)),
        ops(OPS_KEY, 'sent', new Date('2026-11-05T01:00:00.000Z')),
        ops(OPS_KEY, 'sent', BEFORE),
        ops(OPS_KEY, 'failed', new Date('2026-11-05T02:00:00.000Z'), {
          provider_error_kind: 'rejected',
        }),
        ops(OPS_KEY, 'claimed', new Date('2026-11-05T03:00:00.000Z')),
        ops('not.a.key', 'sent', new Date('2026-11-05T01:00:00.000Z')),
      ]);
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    it('refuses with 503 EMAIL_COUNTS_INDEX_NOT_READY before the migration runs, and a dry run builds nothing', async () => {
      const error = await service
        .counts(HQ_ACCESS, NOW)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(
        (error as ServiceUnavailableException).getResponse(),
      ).toMatchObject({ code: 'EMAIL_COUNTS_INDEX_NOT_READY' });

      const dry = await migrateEmailCountIndexes(
        connection.db as unknown as EmailCountIndexDatabase,
        { apply: false },
      );
      expect(dry.indexes.map((row) => [row.collection, row.action])).toEqual([
        ['notificationdeliveries', 'missing'],
        // The ops schema declares this one, so init built it.
        ['opsalertdeliveries', 'ready'],
      ]);
      const names = (await notifications.collection.indexes()).map(
        (index) => index.name,
      );
      expect(names).not.toContain('event_key_1_channel_1_createdAt_-1');
    });

    it('builds the count index on apply, and a second run finds it ready', async () => {
      const applied = await migrateEmailCountIndexes(
        connection.db as unknown as EmailCountIndexDatabase,
        { apply: true },
      );
      expect(applied.ready).toBe(true);
      expect(applied.indexes.map((row) => row.action)).toEqual([
        'created',
        'ready',
      ]);
      const again = await migrateEmailCountIndexes(
        connection.db as unknown as EmailCountIndexDatabase,
        { apply: true },
      );
      expect(again.indexes.map((row) => row.action)).toEqual([
        'ready',
        'ready',
      ]);
    });

    it('matches a hand count of the fixture on both ledgers', async () => {
      const result = await service.counts(HQ_ACCESS, NOW);

      expect(result.window).toEqual({
        days: 30,
        from: FROM.toISOString(),
        to: NOW.toISOString(),
        time_zone: 'Asia/Bangkok',
      });
      // The skip counter's collection does not exist yet: that is "not set
      // up", not an error, and the answer is what it was before #5813.
      expect(result.skips_recorded).toBe(false);
      expect(Object.keys(result).sort()).toEqual([
        'rows',
        'skips_recorded',
        'window',
      ]);
      for (const entry of result.rows) {
        expect(entry).not.toHaveProperty('skipped_by_reason');
      }
      const row = (ledger: string, event: string, channel: string) =>
        result.rows.find(
          (entry) =>
            entry.ledger === ledger &&
            entry.event_key === event &&
            entry.channel === channel,
        );

      expect(row('member', 'withdrawal.paid', 'email')).toEqual({
        ledger: 'member',
        event_key: 'withdrawal.paid',
        channel: 'email',
        sent: 3,
        failed: 4,
        failed_by_kind: [
          { kind: 'rate_limited', count: 2 },
          { kind: 'network', count: 1 },
          { kind: 'unknown', count: 1 },
        ],
        no_outcome: 1,
        last_sent_at: '2026-11-07T02:00:03.000Z',
      });
      expect(row('member', 'withdrawal.paid', 'push')).toEqual({
        ledger: 'member',
        event_key: 'withdrawal.paid',
        channel: 'push',
        sent: 2,
        failed: 1,
        failed_by_kind: [{ kind: 'unknown', count: 1 }],
        no_outcome: 0,
        last_sent_at: '2026-10-21T05:00:03.000Z',
      });
      expect(row('member', 'withdrawal.paid', 'line')).toMatchObject({
        sent: 0,
        failed: 0,
        no_outcome: 0,
        last_sent_at: null,
      });
      expect(row('member', 'withdrawal.paid', 'in_app')).toMatchObject({
        sent: 3,
        failed: 0,
      });
      expect(row('member', 'security.new_sign_in', 'email')).toMatchObject({
        sent: 1,
        last_sent_at: '2026-10-20T08:00:03.000Z',
      });
      expect(row('ops', OPS_KEY, 'email')).toEqual({
        ledger: 'ops',
        event_key: OPS_KEY,
        channel: 'email',
        sent: 2,
        failed: 1,
        failed_by_kind: [{ kind: 'rejected', count: 1 }],
        no_outcome: 1,
        last_sent_at: '2026-11-05T01:00:03.000Z',
      });

      // Every catalog message and ops kind has its rows, zeros included;
      // nothing outside the catalogs or the ledger channels shows.
      const memberRows = memberCountPlan().reduce(
        (total, entry) => total + entry.channels.length,
        0,
      );
      expect(result.rows).toHaveLength(
        memberRows + OPS_ALERT_EVENT_KEYS.length,
      );
      const keys = new Set(result.rows.map((entry) => entry.event_key));
      expect(keys.has('campaign.promotional_push')).toBe(false);
      expect(keys.has('unknown.event')).toBe(false);
      expect(keys.has('not.a.key')).toBe(false);
      expect(
        result.rows.some(
          (entry) => entry.channel !== 'email' && entry.ledger === 'ops',
        ),
      ).toBe(false);
      expect(
        result.rows.some((entry) => (entry.channel as string) === 'fax'),
      ).toBe(false);

      // Counts only: no member id, address, provider id or stored words.
      const text = JSON.stringify(result);
      expect(text).not.toMatch(/[0-9a-f]{24}/);
      expect(text).not.toContain('@');
      // A provider id is `re_` and 24 hex characters (a key such as
      // `ops.account.erasure_incomplete` holds `re_` too).
      expect(text).not.toMatch(/re_[0-9a-f]{24}/);
      expect(text).not.toContain('120.00');
    });

    it('reads the count index on the member ledger and the event index on the ops ledger, fetching only the window rows', async () => {
      const from = FROM;
      const memberPlan = await notifications
        .aggregate(
          emailCountsPipeline({
            keys: memberCountPlan().map((entry) => entry.event_key),
            channels: ['email', 'push', 'line', 'in_app'],
            from,
            to: NOW,
          }),
        )
        .explain('executionStats');
      expect(valuesOf(memberPlan, 'indexName')).toContain(
        'event_key_1_channel_1_createdAt_-1',
      );
      expect(JSON.stringify(memberPlan)).not.toContain('COLLSCAN');
      // 3 + 4 + 1 email, 3 push, 3 in_app and 1 sign-in: the 15 rows in the
      // window. The rows outside it are never fetched.
      expect(valuesOf(memberPlan, 'totalDocsExamined')[0]).toBe(15);

      const opsPlan = await opsAlerts
        .aggregate(
          emailCountsPipeline({
            keys: [...OPS_ALERT_EVENT_KEYS],
            channels: ['email'],
            from,
            to: NOW,
          }),
        )
        .explain('executionStats');
      expect(valuesOf(opsPlan, 'indexName')).toContain(
        'event_key_1_createdAt_-1',
      );
      expect(JSON.stringify(opsPlan)).not.toContain('COLLSCAN');
      expect(valuesOf(opsPlan, 'totalDocsExamined')[0]).toBe(4);
    });

    describe('with the skip counter set up (#5813)', () => {
      const SKIP = 'notification_skip_count_unique_v1';
      // The Bangkok days of the window at NOW: 9 Oct 2026 to 7 Nov 2026.
      const FROM_DAY = '2026-10-09';
      const TO_DAY = '2026-11-07';

      const counterDoc = (
        day: string,
        event_key: string,
        channel: string,
        reason: string,
        count: number,
      ): Row => ({ day, event_key, channel, reason, count });

      beforeAll(async () => {
        const dry = await migrateNotificationSkipCountIndex(
          connection.db as unknown as NotificationSkipCountIndexDatabase,
          { apply: false },
        );
        expect(dry.indexes[0].action).toBe('missing');
        expect(
          (await connection.db!.listCollections().toArray()).map((c) => c.name),
        ).not.toContain('notification_skip_counts');
        const applied = await migrateNotificationSkipCountIndex(
          connection.db as unknown as NotificationSkipCountIndexDatabase,
          { apply: true },
        );
        expect(applied).toMatchObject({
          ready: true,
          indexes: [{ action: 'created', name: SKIP }],
        });

        await skipCounts.collection.insertMany([
          // The day before the window's first Bangkok day, and the day after
          // the read: neither counts.
          counterDoc(
            '2026-10-08',
            'withdrawal.paid',
            'email',
            'opted_out',
            999,
          ),
          counterDoc(
            '2026-11-08',
            'withdrawal.paid',
            'email',
            'opted_out',
            888,
          ),
          // The window's first and last Bangkok days: both count.
          counterDoc(FROM_DAY, 'withdrawal.paid', 'email', 'opted_out', 10),
          counterDoc(TO_DAY, 'withdrawal.paid', 'email', 'opted_out', 5),
          counterDoc('2026-10-15', 'withdrawal.paid', 'email', 'duplicate', 4),
          counterDoc('2026-10-15', 'withdrawal.paid', 'push', 'channel_off', 6),
          counterDoc('2026-11-01', OPS_KEY, 'email', 'not_configured', 3),
          // Not a message, a skip channel or a reason the lists name: never shown.
          counterDoc('2026-11-01', 'not.a.key', 'email', 'opted_out', 77),
          counterDoc(
            '2026-11-01',
            'withdrawal.paid',
            'in_app',
            'opted_out',
            55,
          ),
          counterDoc(
            '2026-11-01',
            'withdrawal.paid',
            'email',
            'member_was_rude',
            66,
          ),
        ]);
      });

      it("answers skips_recorded true and matches a hand count of the window's Bangkok days, both edges included, the days outside left out", async () => {
        const result = await service.counts(HQ_ACCESS, NOW);
        expect(result.skips_recorded).toBe(true);
        expect(result.skips_since).toBe(FROM_DAY);
        const row = (ledger: string, event: string, channel: string) =>
          result.rows.find(
            (entry) =>
              entry.ledger === ledger &&
              entry.event_key === event &&
              entry.channel === channel,
          );

        expect(
          row('member', 'withdrawal.paid', 'email')?.skipped_by_reason,
        ).toEqual([
          { reason: 'opted_out', count: 15 },
          { reason: 'duplicate', count: 4 },
        ]);
        expect(
          row('member', 'withdrawal.paid', 'push')?.skipped_by_reason,
        ).toEqual([{ reason: 'channel_off', count: 6 }]);
        expect(row('ops', OPS_KEY, 'email')?.skipped_by_reason).toEqual([
          { reason: 'not_configured', count: 3 },
        ]);
        // Every other row has the field, empty; the in_app row is never skipped.
        expect(
          row('member', 'withdrawal.paid', 'in_app')?.skipped_by_reason,
        ).toEqual([]);
        for (const entry of result.rows) {
          expect(Array.isArray(entry.skipped_by_reason)).toBe(true);
        }
        const total = result.rows
          .flatMap((entry) => entry.skipped_by_reason ?? [])
          .reduce((sum, skip) => sum + skip.count, 0);
        // 10 + 5 + 4 + 6 + 3: nothing from outside the window, no unlisted
        // message, channel or reason.
        expect(total).toBe(28);
        // The ledgers' numbers are untouched by the counter.
        expect(row('member', 'withdrawal.paid', 'email')).toMatchObject({
          sent: 3,
          failed: 4,
          no_outcome: 1,
        });
        // Counts only.
        expect(JSON.stringify(result)).not.toMatch(/[0-9a-f]{24}|@/);
      });

      it("reads the counter on its unique key, fetching only the window's documents", async () => {
        const plan = await skipCounts
          .aggregate(skipCountsPipeline({ fromDay: FROM_DAY, toDay: TO_DAY }))
          .explain('executionStats');
        expect(valuesOf(plan, 'indexName')).toContain(SKIP);
        expect(JSON.stringify(plan)).not.toContain('COLLSCAN');
        // 8 documents are in the window; the two outside it are never fetched.
        expect(valuesOf(plan, 'totalDocsExamined')[0]).toBe(8);
      });
    });
  },
);
