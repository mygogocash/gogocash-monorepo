import { ConflictException } from '@nestjs/common';
import mongoose, { type Connection, type Model } from 'mongoose';

import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoPartnerListsAdapter } from './partner-lists.mongo.adapter';
import { PartnerListsService } from './partner-lists.service';

/**
 * #6402 Part 31: the partner list accept's one transaction site
 * (`PartnerListsService.accept`, on `TransactionPort.run`) on a real replica
 * set (`npm run test:mongo -w gogocash-api`; skipped without one). The
 * baseline's guarded write and the accept's activity row commit together or
 * not at all: when the activity row is refused after the write landed in the
 * run, the partner's row is exactly as before (no `accepted_*` field, the
 * last good list untouched) and no activity row exists. A `collMod` validator
 * refuses the row, because the test replica set takes no fail points. Each
 * test fences the baseline write: a third send throws, so a run that loops
 * after a swallowed failure fails in seconds, and the test asserts how many
 * sends there were.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = {
  id: 'synthetic-admin-tx',
  label: 'synthetic-tx@example.invalid',
  role: 'superadmin',
};
const ACTION = 'catalogue.partner_list_accepted';
const STAMP = new Date('2026-11-01T00:00:00.000Z');
const GOOD_AT = new Date('2026-11-10T00:00:00.000Z');
const REFUSED_AT = new Date('2026-11-12T00:00:00.000Z');

/** A partner whose short list of 300 (of a good 500) waits to be accepted. */
const pendingRow = (id: string) => ({
  _id: id,
  last_good_count: 500,
  last_good_at: GOOD_AT,
  last_refused_count: 300,
  last_refused_at: REFUSED_AT,
  last_refused_why: 'short_list',
  createdAt: STAMP,
  updatedAt: STAMP,
});

const CONFIRM = {
  reason: 'Checked with the partner: the smaller list is real',
  confirm: true as const,
  refused_at: REFUSED_AT.toISOString(),
  refused_count: 300,
};

describeLocalMongo(
  'PartnerListsService.accept in one transaction on a real MongoDB (#6402 Part 31)',
  () => {
    jest.setTimeout(120_000);
    const database = `partner_lists_tx_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let baselines: Model<PartnerFeedBaseline>;
    let activity: Model<AdminActivityEvent>;

    const serviceOn = () =>
      new PartnerListsService(
        new MongoPartnerListsAdapter(baselines),
        new AdminActivityService(new MongoAdminActivityAdapter(activity)),
        new MongoTransactionAdapter(connection),
      );
    const storedBaselines = () => baselines.collection.find().toArray();
    const storedActivity = () => activity.collection.find().toArray();

    /** Fences the baseline write: counts its sends, and throws on the third. */
    const fenceWrites = (): { sends: () => number; restore: () => void } => {
      let sends = 0;
      const original = baselines.updateOne.bind(baselines);
      const spy = jest.spyOn(baselines, 'updateOne').mockImplementation(((
        ...args: unknown[]
      ) => {
        sends += 1;
        if (sends >= 3) {
          throw new Error('the accept sent its write a third time');
        }
        return (original as (...a: unknown[]) => unknown)(...args);
      }) as never);
      return { sends: () => sends, restore: () => spy.mockRestore() };
    };

    /** Runs `run` while the activity collection refuses the accept's row. */
    const activityRefused = async (run: () => Promise<void>) => {
      await connection.db!.command({
        collMod: activity.collection.name,
        validator: { action: { $ne: ACTION } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await run();
      } finally {
        await connection.db!.command({
          collMod: activity.collection.name,
          validator: {},
          validationLevel: 'off',
        });
      }
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      baselines = connection.model(
        PartnerFeedBaseline.name,
        PartnerFeedBaselineSchema,
      );
      activity = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      for (const model of [baselines, activity] as Model<unknown>[]) {
        await model.createCollection();
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      await baselines.collection.deleteMany({});
      await activity.collection.deleteMany({});
      // Another partner with the very same refusal, stored first: it must
      // never move.
      await baselines.collection.insertMany([
        pendingRow('involve'),
        pendingRow('optimise'),
      ] as never[]);
    });

    it('commits the accept and its activity row together, in one send of the write', async () => {
      const fence = fenceWrites();
      try {
        await expect(
          serviceOn().accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
        ).resolves.toMatchObject({
          status: 'accepted',
          source: 'optimise',
          last_good_count: 300,
          previous_last_good_count: 500,
        });
      } finally {
        fence.restore();
      }
      expect(fence.sends()).toBe(1);
      const [involve, optimise] = await storedBaselines();
      expect(involve).toEqual(pendingRow('involve'));
      expect(optimise).toMatchObject({
        last_good_count: 300,
        last_good_at: REFUSED_AT,
        accepted_count: 300,
        accepted_previous_count: 500,
        accepted_refused_at: REFUSED_AT,
        accepted_by_id: ACTOR.id,
        accepted_by_label: ACTOR.label,
        accepted_reason: CONFIRM.reason,
      });
      const events = await storedActivity();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        action: ACTION,
        entity_type: 'partner_feed_baseline',
        entity_id: 'optimise',
        actor_id: ACTOR.id,
      });
    });

    it('leaves the baseline exactly as before and writes no activity row when the activity row is refused after the write', async () => {
      const before = await storedBaselines();
      const fence = fenceWrites();
      try {
        await activityRefused(async () => {
          const error = await serviceOn()
            .accept('optimise', CONFIRM, HQ_ACCESS, ACTOR)
            .then(
              () => undefined,
              (thrown: unknown) => thrown,
            );
          // The server refused the row (121, document failed validation).
          expect((error as { code?: unknown } | undefined)?.code).toBe(121);
        });
      } finally {
        fence.restore();
      }
      // The write was sent once: the refusal ended the run, with no re-run.
      expect(fence.sends()).toBe(1);
      expect(await storedBaselines()).toEqual(before);
      const [, optimise] = await storedBaselines();
      for (const key of Object.keys(optimise)) {
        expect(key.startsWith('accepted_')).toBe(false);
      }
      expect(optimise.last_good_count).toBe(500);
      expect(optimise.last_good_at).toEqual(GOOD_AT);
      expect(await storedActivity()).toEqual([]);
    });

    it('answers 409 for the same accept once it committed, and writes no second row', async () => {
      const service = serviceOn();
      await service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR);
      const fence = fenceWrites();
      try {
        // The second accept finds the list already accepted: no write.
        await expect(
          service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
        ).resolves.toMatchObject({ status: 'already_accepted' });
        // A newer preview of another count is stale: no write either.
        await expect(
          service.accept(
            'optimise',
            { ...CONFIRM, refused_count: 299 },
            HQ_ACCESS,
            ACTOR,
          ),
        ).rejects.toBeInstanceOf(ConflictException);
      } finally {
        fence.restore();
      }
      expect(fence.sends()).toBe(0);
      expect(await storedActivity()).toHaveLength(1);
    });
  },
);
