import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { MongoConversionIngestAdapter } from 'src/involve/conversion-ingest.mongo.adapter';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { isHoldStillUnderReview } from 'src/withdraw/member-held-status';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoAdminActivityAdapter } from './activity/admin-activity.mongo.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from './activity/schemas/admin-activity-event.schema';
import { AdminService } from './admin.service';
import { AdminMoneyOperationsService } from './money-operations/admin-money-operations.service';
import { MongoAdminMoneyOperationsAdapter } from './money-operations/admin-money-operations.mongo.adapter';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  AdminMoneyOperationPreviewSchema,
  AdminMoneyOperationSchema,
} from './money-operations/schemas/admin-money-operation.schema';
import { HQ_ACCESS } from './scope/admin-geo-scope';

/**
 * #6358 Part 2 (A1b), on a real replica set: the reviewed release of a held
 * conversion with the update guard on (`CONVERSION_UPDATE_GUARD_ENABLED=1`).
 *
 * The release writes through the legacy lifecycle. With the guard on, a
 * write that finds the row moved since its read runs again, and after three
 * misses the lifecycle answers `stale`. A1 (#6494) saved that answer on the
 * row as a permanent refusal (`raw.release_refused_reason` =
 * `lifecycle_rejected`), so three ordinary writes landing during one press
 * left the order on hold for good: Held conversions answered
 * `refused_earlier` and the member's held status stopped reading it as under
 * review. A guard `stale` is a lost race, not the lifecycle's verdict on the
 * row. It now answers as the release's other lost race does
 * (`releaseLostRaceAnswer`), records nothing, and the next press releases.
 *
 * The lifecycle gets its own model handle on the same `conversions`
 * collection, so a test can stop its read of the row (and only that read)
 * and let another write land before the lifecycle writes.
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/admin/release-quarantined-guard-stale.mongo.spec.ts` starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;

const SWITCH = 'CONVERSION_UPDATE_GUARD_ENABLED';
const ADMIN = { id: 'admin-a', label: 'ops-a@gogocash.co' };
const NOTE = 'Matched the order in the partner export';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Involve's postback time: local wall clock, no zone. */
function involveStamp(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
  );
}

/**
 * The legacy lifecycle's own read of the row: `findOne(filter)` with the
 * guard off, `findOne(filter, null, { lean: true })` with it on (A1b reads
 * the stored types). Other reads pass a projection or a session.
 */
function isLegacyRowRead(args: unknown[]): boolean {
  return (
    args.length === 1 ||
    (args.length === 3 &&
      args[1] === null &&
      (args[2] as { lean?: unknown } | undefined)?.lean === true)
  );
}

describeLocalMongo(
  'a guard stale on the reviewed release is a lost race, never a permanent refusal (real Mongo, #6358 Part 2 A1b)',
  () => {
    jest.setTimeout(60_000);
    const database = `release_guard_stale_${process.pid}_${Date.now()}`;
    const savedSwitch = process.env[SWITCH];
    let connection: Connection;
    let conversionModel: AnyModel;
    let lifecycleConversionModel: AnyModel;
    let activityModel: AnyModel;
    let offerModel: Model<unknown>;
    let deeplinkModel: Model<unknown>;
    let userModel: Model<unknown>;
    const member = new Types.ObjectId().toHexString();
    const orderedAt = involveStamp(new Date(Date.now() - 2 * DAY_MS));
    let nextId = 9_600;

    const setSwitch = (value: string | undefined) => {
      if (value === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = value;
    };

    /** The ingest as production runs it: the legacy lifecycle writer. */
    const buildIngest = () => {
      const lifecycle = new QuestConversionLifecycleService(
        connection,
        new MongoConversionLifecycleAdapter(
          lifecycleConversionModel as never,
          connection.model(
            QuestConversionTransition.name,
            QuestConversionTransitionSchema,
          ) as never,
          connection.model(
            QuestConversionQuarantine.name,
            QuestConversionQuarantineSchema,
          ) as never,
          connection.model(QuestOutbox.name, QuestOutboxSchema) as never,
          connection,
        ),
        {
          durableJournalRequired: async () => false,
          assertReady: async () => undefined,
        } as never,
        { freezeMatchingInSession: async () => 0 } as never,
      );
      return new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle,
      );
    };

    /** The route's service, with only what the release reads and writes. */
    const buildAdminService = (ingest: ConversionIngestService) => {
      const service = Object.create(AdminService.prototype) as AdminService;
      Object.assign(service as unknown as Record<string, unknown>, {
        conversionModel,
        conversionIngest: ingest,
        adminActivity: new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
        logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn() },
      });
      return service;
    };

    /** Held conversions (page 17), for its preview of the row. */
    const buildMoneyOperations = (
      adminService: AdminService,
      ingest: ConversionIngestService,
    ) => {
      const unused = {};
      return new AdminMoneyOperationsService(
        new MongoAdminMoneyOperationsAdapter(
          connection.model(AdminMoneyOperation.name) as never,
          connection.model(AdminMoneyOperationPreview.name) as never,
          conversionModel as never,
          unused as never,
        ),
        conversionModel as never,
        deeplinkModel as never,
        offerModel as never,
        userModel as never,
        unused as never,
        unused as never,
        connection,
        adminService,
        ingest,
        unused as never,
        new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
      );
    };

    const stored = (conversionId: number) =>
      connection
        .collection('conversions')
        .findOne({ conversion_id: conversionId });

    /** A held order: an approved postback with no click record behind it. */
    const hold = async (ingest: ConversionIngestService) => {
      const conversionId = nextId;
      nextId += 1;
      await ingest.upsertFromPostback({
        conversion_id: String(conversionId),
        offer_id: '10',
        offer_name: 'Shop',
        datetime_conversion: orderedAt,
        payout: '50',
        sale_amount: '1000',
        status: 'approved',
        aff_sub: `user_id:${member}`,
      });
      expect(await stored(conversionId)).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      return conversionId;
    };

    /**
     * Another writer lands right after each of the lifecycle's first `times`
     * reads of the row, and before its write: a bookkeeping write that keeps
     * the hold open, moves `updatedAt` and nothing the release checks.
     */
    const writeAfterEachRead = (conversionId: number, times: number) => {
      const realFindOne = lifecycleConversionModel.findOne.bind(
        lifecycleConversionModel,
      ) as (...args: unknown[]) => PromiseLike<unknown>;
      const held = { reads: 0 };
      const spy = jest
        .spyOn(lifecycleConversionModel, 'findOne')
        .mockImplementation(((...args: unknown[]) => {
          const query = realFindOne(...args);
          if (!isLegacyRowRead(args) || held.reads >= times) return query;
          held.reads += 1;
          const read = held.reads;
          return (async () => {
            const row = await query;
            await conversionModel.updateOne(
              { conversion_id: conversionId },
              { $set: { 'raw.bookkeeping_probe': read } },
            );
            return row;
          })();
        }) as never);
      return { held, restore: () => spy.mockRestore() };
    };

    /** The two places that read a recorded refusal as final. */
    const stillReleasable = async (
      conversionId: number,
      moneyOperations: AdminMoneyOperationsService,
    ) => {
      const row = (await stored(conversionId)) as Record<string, unknown>;
      const raw = (row.raw ?? {}) as Record<string, unknown>;
      const memberSeesUnderReview = isHoldStillUnderReview(
        {
          conversion_status: row.conversion_status,
          original_conversion_status: raw.original_conversion_status,
        },
        {
          flag_reason: row.flag_reason,
          release_refused_reason: raw.release_refused_reason,
          hold_release: row.hold_release,
        },
      );
      const preview = await moneyOperations.previewHeldConversion(
        String(conversionId),
        ADMIN,
        HQ_ACCESS,
        { includeReview: true },
      );
      return { row, raw, memberSeesUnderReview, preview };
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database; run it with npm run test:mongo -w gogocash-api.',
        );
      }
      conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as unknown as AnyModel;
      // The lifecycle's own handle on the same collection (see above).
      lifecycleConversionModel = connection.model(
        'ConversionForLifecycle',
        ConversionSchema,
        'conversions',
      ) as unknown as AnyModel;
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as unknown as AnyModel;
      offerModel = connection.model(Offer.name, OfferSchema) as never;
      deeplinkModel = connection.model(Deeplink.name, DeeplinkSchema) as never;
      userModel = connection.model(User.name, UserSchema) as never;
      connection.model(AdminMoneyOperation.name, AdminMoneyOperationSchema);
      connection.model(
        AdminMoneyOperationPreview.name,
        AdminMoneyOperationPreviewSchema,
      );
      connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      connection.model(
        QuestConversionQuarantine.name,
        QuestConversionQuarantineSchema,
      );
      connection.model(QuestOutbox.name, QuestOutboxSchema);
      // #4805: let every model's init settle, so no index build outlives the
      // database; then make the collections the writers use.
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const name of [
        'conversions',
        'admin_activity_events',
        'admin_money_operations',
        'admin_money_operation_previews',
        'offers',
        'deeplinks',
        'users',
        'quest_conversion_transitions',
        'quest_conversion_quarantine',
        'quest_outbox',
        'conversion_merchant_order_claims',
      ]) {
        await connection.createCollection(name);
      }
      await connection
        .collection('offers')
        .insertOne({ offer_id: 10, source: 'involve', merchant_id: 77 });
    });

    afterAll(async () => {
      setSwitch(savedSwitch);
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        await connection.dropDatabase();
        await connection.close();
      }
    });

    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      setSwitch(savedSwitch);
    });

    const racedLogs = () =>
      warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.startsWith('conversion_update_raced'));

    it('switch on, three writes land during one press: the release answers as a lost race, records no refusal, the order stays releasable, and the next press releases it', async () => {
      setSwitch('1');
      const ingest = buildIngest();
      const adminService = buildAdminService(ingest);
      const moneyOperations = buildMoneyOperations(adminService, ingest);
      const conversionId = await hold(ingest);
      const release = () =>
        adminService.releaseQuarantinedConversion(
          { conversion_id: String(conversionId), note: NOTE },
          ADMIN,
          HQ_ACCESS,
        );

      const racing = writeAfterEachRead(conversionId, 3);
      const first = await release();
      racing.restore();

      // Three tries, each beaten by a write: the lifecycle's guard answered
      // stale, and the release answered from the row as it is now.
      expect(racing.held.reads).toBe(3);
      expect(racedLogs()).toHaveLength(1);
      expect(first).toEqual({ released: false, reason: 'lifecycle_rejected' });
      const after = await stillReleasable(conversionId, moneyOperations);
      expect(after.row).toMatchObject({ conversion_status: 'quarantined' });
      expect(after.row).not.toHaveProperty('hold_release');
      expect(after.raw).not.toHaveProperty('release_refused_reason');
      expect(after.memberSeesUnderReview).toBe(true);
      expect(after.preview.summary).toMatchObject({
        release: { possible: true, refusal: null },
      });

      await expect(release()).resolves.toEqual({
        released: true,
        conversion_id: String(conversionId),
        restored_status: 'approved',
      });
      expect(await stored(conversionId)).toMatchObject({
        conversion_status: 'approved',
        hold_release: { by: ADMIN.label, reason: 'unmatched_attribution' },
      });
    });

    it('switch unset: the same writes during the press do not stop it, as today', async () => {
      setSwitch(undefined);
      const ingest = buildIngest();
      const adminService = buildAdminService(ingest);
      const conversionId = await hold(ingest);

      const racing = writeAfterEachRead(conversionId, 3);
      const first = await adminService.releaseQuarantinedConversion(
        { conversion_id: String(conversionId), note: NOTE },
        ADMIN,
        HQ_ACCESS,
      );
      racing.restore();

      expect(racing.held.reads).toBe(1);
      expect(first).toEqual({
        released: true,
        conversion_id: String(conversionId),
        restored_status: 'approved',
      });
      expect(racedLogs()).toEqual([]);
    });
  },
);
