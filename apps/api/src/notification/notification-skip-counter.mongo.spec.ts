import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  migrateNotificationSkipCountIndex,
  type NotificationSkipCountIndexDatabase,
} from './notification-skip-count-index.migration';
import {
  NotificationSkipCounterService,
  type NotificationSkipInput,
} from './notification-skip-counter.service';
import {
  NOTIFICATION_SKIP_COUNT_COLLECTION,
  NotificationSkipCount,
  NotificationSkipCountSchema,
} from './schemas/notification-skip-count.schema';

/**
 * #5813 on a REAL MongoDB: what no stand-in can prove. The writer creates
 * nothing and counts nothing until the migration has built the unique key; the
 * migration's dry run builds nothing and its apply builds exactly that key; a
 * skip is one `$inc` upsert; forty concurrent first skips of one key are one
 * document counting forty (the unique key and the server's retry of a losing
 * upsert); the document is the four key fields and the count and nothing else;
 * the Bangkok day turns over at 17:00Z; and a key that has gone away stops the
 * writes again.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The TTLs that re-check the key are proven with a fake clock in
 * `notification-skip-counter.service.spec.ts`; here a fresh counter stands for
 * one that has re-checked.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

// 10 Nov 2026, 12:00 in Bangkok.
const NOON = new Date('2026-11-10T05:00:00.000Z');
const INPUT: NotificationSkipInput = {
  event_key: 'withdrawal.paid',
  channel: 'email',
  reason: 'opted_out',
};
const KEY_NAME = 'notification_skip_count_unique_v1';

describeLocalMongo(
  'NotificationSkipCounterService on a real MongoDB (#5813)',
  () => {
    jest.setTimeout(60_000);
    const database = `skip_counter_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let model: Model<NotificationSkipCount>;

    const db = () =>
      connection.db as unknown as NotificationSkipCountIndexDatabase;
    const raw = () =>
      connection.db!.collection(NOTIFICATION_SKIP_COUNT_COLLECTION);
    /** A new counter: it has not looked for the key yet, as after a restart. */
    const counter = () => new NotificationSkipCounterService(model);
    const collections = async () =>
      (await connection.db!.listCollections().toArray()).map((c) => c.name);

    beforeAll(async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      model = connection.model(
        NotificationSkipCount.name,
        NotificationSkipCountSchema,
      );
      await model.init();
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      await connection?.dropDatabase();
      await connection?.close();
    });

    it('builds nothing at start: a deploy leaves the database alone (no collection, no index)', async () => {
      expect(await collections()).not.toContain(
        NOTIFICATION_SKIP_COUNT_COLLECTION,
      );
    });

    it('fails closed before the migration: five skips count nothing and not even create the collection', async () => {
      const c = counter();
      for (let i = 0; i < 5; i += 1) c.record(INPUT, NOON);
      await c.idle();
      expect(await collections()).not.toContain(
        NOTIFICATION_SKIP_COUNT_COLLECTION,
      );
    });

    it("the migration's dry run reports the key missing and builds nothing", async () => {
      const dry = await migrateNotificationSkipCountIndex(db(), {
        apply: false,
      });
      expect(dry).toEqual({
        ready: false,
        indexes: [
          {
            action: 'missing',
            collection: NOTIFICATION_SKIP_COUNT_COLLECTION,
            name: KEY_NAME,
            ready: false,
          },
        ],
      });
      expect(await collections()).not.toContain(
        NOTIFICATION_SKIP_COUNT_COLLECTION,
      );
    });

    it('apply builds the unique key on day, message, channel and reason, and a second run finds it ready', async () => {
      const applied = await migrateNotificationSkipCountIndex(db(), {
        apply: true,
      });
      expect(applied).toMatchObject({
        ready: true,
        indexes: [{ action: 'created', name: KEY_NAME }],
      });
      const key = (await raw().indexes()).find(
        (index) => index.name === KEY_NAME,
      );
      expect(key).toMatchObject({
        key: { day: 1, event_key: 1, channel: 1, reason: 1 },
        unique: true,
      });
      const again = await migrateNotificationSkipCountIndex(db(), {
        apply: true,
      });
      expect(again.indexes[0].action).toBe('ready');
    });

    it('refuses a second document for one key at the database: the unique key', async () => {
      const doc = {
        day: '2026-01-01',
        event_key: 'withdrawal.paid',
        channel: 'email',
        reason: 'opted_out',
        count: 1,
      };
      await raw().insertOne({ ...doc });
      await expect(raw().insertOne({ ...doc })).rejects.toMatchObject({
        code: 11000,
      });
      await raw().deleteMany({ day: '2026-01-01' });
    });

    it('counts a skip as one $inc upsert: the first creates the document at 1, the next raise it', async () => {
      const c = counter();
      c.record({ ...INPUT, reason: 'no_verified_email' }, NOON);
      await c.idle();
      const filter = { day: '2026-11-10', reason: 'no_verified_email' };
      expect(await raw().findOne(filter)).toMatchObject({ count: 1 });
      c.record({ ...INPUT, reason: 'no_verified_email' }, NOON);
      c.record({ ...INPUT, reason: 'no_verified_email' }, NOON);
      await c.idle();
      expect(await raw().findOne(filter)).toMatchObject({ count: 3 });
      expect(await raw().countDocuments(filter)).toBe(1);
    });

    it('turns 40 concurrent first skips of one key into one document counting 40, for five keys', async () => {
      const reasons = [
        'duplicate',
        'unknown_user',
        'undeliverable',
        'not_in_rollout',
        'no_line_account',
      ] as const;
      const c = counter();
      for (const reason of reasons) {
        // All 40 start together on a key that has no document yet.
        for (let i = 0; i < 40; i += 1) c.record({ ...INPUT, reason }, NOON);
        await c.idle();
      }
      for (const reason of reasons) {
        const docs = await raw().find({ day: '2026-11-10', reason }).toArray();
        expect({ reason, documents: docs.length }).toEqual({
          reason,
          documents: 1,
        });
        expect({ reason, count: docs[0].count }).toEqual({ reason, count: 40 });
      }
    });

    it('keeps each day, message, channel and reason apart, and the Bangkok day turns over at 17:00Z', async () => {
      const c = counter();
      c.record(
        { ...INPUT, event_key: 'cashback.tracked' },
        new Date('2026-11-12T16:59:59.999Z'),
      );
      c.record(
        { ...INPUT, event_key: 'cashback.tracked' },
        new Date('2026-11-12T17:00:00.000Z'),
      );
      c.record(
        { ...INPUT, event_key: 'cashback.tracked', channel: 'line' },
        new Date('2026-11-12T17:00:00.000Z'),
      );
      await c.idle();
      const docs = await raw()
        .find({ event_key: 'cashback.tracked' })
        .sort({ day: 1, channel: 1 })
        .toArray();
      expect(docs.map((d) => [d.day, d.channel, d.reason, d.count])).toEqual([
        ['2026-11-12', 'email', 'opted_out', 1],
        ['2026-11-13', 'email', 'opted_out', 1],
        ['2026-11-13', 'line', 'opted_out', 1],
      ]);
    });

    it('writes one small document: the four key fields and the count, nothing else, no member', async () => {
      const docs = await raw().find({}).toArray();
      expect(docs.length).toBeGreaterThan(5);
      for (const doc of docs) {
        expect(Object.keys(doc).sort()).toEqual([
          '_id',
          'channel',
          'count',
          'day',
          'event_key',
          'reason',
        ]);
        expect(Number.isInteger(doc.count)).toBe(true);
        expect(doc.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        // Beyond the database's own `_id`: no member id, address or id of any kind.
        const fields = Object.fromEntries(
          Object.entries(doc).filter(([name]) => name !== '_id'),
        );
        expect(JSON.stringify(fields)).not.toMatch(/user_id|@|[0-9a-f]{24}/);
      }
    });

    it('refuses what is not countable without writing: a member id for a message, an address for a reason', async () => {
      const before = await raw().countDocuments();
      const c = counter();
      c.record({ ...INPUT, event_key: '507f1f77bcf86cd799439011' }, NOON);
      c.record({ ...INPUT, reason: 'member@example.com' } as never, NOON);
      c.record({ ...INPUT, channel: 'in_app' } as never, NOON);
      await c.idle();
      expect(await raw().countDocuments()).toBe(before);
    });

    it('stops counting when the key has gone away (a counter that looks again finds none)', async () => {
      await raw().dropIndex(KEY_NAME);
      const before = await raw().countDocuments();
      const c = counter();
      c.record({ ...INPUT, event_key: 'quest.points_earned' }, NOON);
      await c.idle();
      expect(await raw().countDocuments()).toBe(before);

      // And the migration builds it again: nothing was lost.
      await migrateNotificationSkipCountIndex(db(), { apply: true });
      const after = counter();
      after.record({ ...INPUT, event_key: 'quest.points_earned' }, NOON);
      await after.idle();
      expect(
        await raw().countDocuments({ event_key: 'quest.points_earned' }),
      ).toBe(1);
    });
  },
);
