import { MongoNotificationSkipCountAdapter } from './notification-skip-count.mongo.adapter';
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
  SKIP_COUNTER_MAX_IN_FLIGHT,
  SKIP_COUNTER_MAX_TIME_MS,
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
 * skip is one `$inc` upsert; as many concurrent first skips of one key as the
 * counter lets run at once are one document counting them all (the unique key
 * and the server's retry of a losing upsert); a write that Mongo cannot finish
 * is ended by the time limit, so it cannot hold a pooled connection (#6111
 * review); the document is the four key fields and the count and nothing else;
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

/** The promise's value, or 'hung' when it has not settled by `ms`. The timer never outlives the call. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | 'hung'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<'hung'>((resolve) => {
        timer = setTimeout(() => resolve('hung'), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describeLocalMongo(
  'NotificationSkipCounterService on a real MongoDB (#5813)',
  () => {
    jest.setTimeout(60_000);
    const database = `skip_counter_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let model: Model<NotificationSkipCount>;
    let warn: jest.SpyInstance;

    const db = () =>
      connection.db as unknown as NotificationSkipCountIndexDatabase;
    const raw = () =>
      connection.db!.collection(NOTIFICATION_SKIP_COUNT_COLLECTION);
    /** A new counter: it has not looked for the key yet, as after a restart. */
    const counter = () =>
      new NotificationSkipCounterService(
        new MongoNotificationSkipCountAdapter(model as never),
      );
    const collections = async () =>
      (await connection.db!.listCollections().toArray()).map((c) => c.name);

    beforeAll(async () => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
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

    it('turns a full cap of concurrent first skips of one key into one document counting them all, for ten keys', async () => {
      // As many writers as the counter lets run at once, all racing to create
      // the document of a key that has none yet. More than the cap would be
      // dropped by design (the unit spec proves that), so the race is run on
      // many fresh keys instead.
      const reasons = [
        'duplicate',
        'unknown_user',
        'undeliverable',
        'not_in_rollout',
        'no_line_account',
      ] as const;
      const channels = ['email', 'push'] as const;
      const keys = channels.flatMap((channel) =>
        reasons.map((reason) => ({ ...INPUT, channel, reason })),
      );
      const c = counter();
      for (const key of keys) {
        for (let i = 0; i < SKIP_COUNTER_MAX_IN_FLIGHT; i += 1) {
          c.record(key, NOON);
        }
        await c.idle();
      }
      for (const key of keys) {
        const docs = await raw()
          .find({
            day: '2026-11-10',
            event_key: key.event_key,
            channel: key.channel,
            reason: key.reason,
          })
          .toArray();
        const label = `${key.channel}/${key.reason}`;
        expect({ key: label, documents: docs.length }).toEqual({
          key: label,
          documents: 1,
        });
        expect({ key: label, count: docs[0].count }).toEqual({
          key: label,
          count: SKIP_COUNTER_MAX_IN_FLIGHT,
        });
      }
    });

    it('ends a write that Mongo cannot finish: a transaction holding the document blocks it, and the time limit frees it (#6111 review)', async () => {
      const input: NotificationSkipInput = {
        ...INPUT,
        event_key: 'referral.bonus_credited',
      };
      const filter = {
        day: '2026-11-10',
        event_key: input.event_key,
        channel: input.channel,
        reason: input.reason,
      };
      const seed = counter();
      seed.record(input, NOON);
      await seed.idle();
      expect(await raw().findOne(filter)).toMatchObject({ count: 1 });

      const session = await connection.startSession();
      try {
        session.startTransaction();
        // The transaction holds the counter document. MongoDB makes a write
        // outside a transaction wait until the transaction ends, so the
        // counter's write cannot finish: only its time limit can end it.
        await raw().updateOne(filter, { $inc: { count: 100 } }, { session });

        const stalled = counter();
        const started = Date.now();
        stalled.record(input, NOON);
        const outcome = await within(
          stalled.idle().then(() => 'settled' as const),
          SKIP_COUNTER_MAX_TIME_MS + 4_000,
        );
        const took = Date.now() - started;

        expect(outcome).toBe('settled');
        // It really waited on the transaction, and it ended by the limit.
        expect(took).toBeGreaterThanOrEqual(SKIP_COUNTER_MAX_TIME_MS - 100);
        expect(took).toBeLessThan(SKIP_COUNTER_MAX_TIME_MS + 3_000);
        // And it said so, naming the message, channel, reason and error type.
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(
            'Skip count write failed for referral.bonus_credited (email, opted_out): MongoServerError',
          ),
        );
      } finally {
        await session.abortTransaction().catch(() => undefined);
        await session.endSession();
      }

      // Nothing of the stalled write or the aborted transaction landed...
      expect(await raw().findOne(filter)).toMatchObject({ count: 1 });
      // ...and the counter is not stuck: the next skip counts.
      const after = counter();
      after.record(input, NOON);
      await after.idle();
      expect(await raw().findOne(filter)).toMatchObject({ count: 2 });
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
