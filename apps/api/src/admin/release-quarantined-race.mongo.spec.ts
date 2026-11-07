import { randomBytes } from 'node:crypto';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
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
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from './activity/schemas/admin-activity-event.schema';
import { AdminService } from './admin.service';
import { AdminMoneyOperationsService } from './money-operations/admin-money-operations.service';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  AdminMoneyOperationPreviewSchema,
  AdminMoneyOperationSchema,
} from './money-operations/schemas/admin-money-operation.schema';
import { HQ_ACCESS } from './scope/admin-geo-scope';

/**
 * #5185 (#5740 review L4), on a real replica set: two Releases of the same
 * held conversion at once. The conversion table's reviewed Release (`POST
 * /admin/release-quarantined-conversion`) reads the click-proof shop before
 * it writes (#5740), so with a slow read two presses (or two admins) both
 * passed every check on a row that was still held, and both wrote: two
 * `released: true` answers and two `conversion.quarantine_release` audit
 * rows, the second receipt over the first. Now the release's write is
 * conditional on the row still being an open hold, so exactly one releases
 * and audits, and the other answers `already_released` and writes nothing.
 *
 * Each round lines the two calls up at the slow read (or, for the held
 * decide, which does not read the shop again, at the lifecycle write), so
 * both have passed every check before either writes. The money is the same
 * either way: one restored status, the payout as it was.
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/admin/release-quarantined-race.mongo.spec.ts` starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;

const ADMIN_A = { id: 'admin-a', label: 'ops-a@gogocash.co' };
const ADMIN_B = { id: 'admin-b', label: 'ops-b@gogocash.co' };
const NOTE = 'Matched the order in the partner export';
const DAY_MS = 24 * 60 * 60 * 1000;
const ROUNDS = 20;

/** Involve's postback time: local wall clock, no zone. */
function involveStamp(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
  );
}

/**
 * A slow read both calls make: each waits until both are in it (or 2 s
 * pass), then a little longer, so the two leave it together.
 */
function lineUp(parties: number): () => Promise<void> {
  let arrived = 0;
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const fallback = setTimeout(() => open(), 2_000);
  return async () => {
    arrived += 1;
    if (arrived >= parties) {
      clearTimeout(fallback);
      open();
    }
    await opened;
    await new Promise((resolve) => setTimeout(resolve, 15));
  };
}

describeLocalMongo(
  'two Releases of one held conversion at once release it once (real Mongo, #5185)',
  () => {
    const database = `release_race_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let conversionModel: AnyModel;
    let activityModel: AnyModel;
    let offerModel: Model<unknown>;
    let deeplinkModel: Model<unknown>;
    let userModel: Model<unknown>;
    const member = new Types.ObjectId().toHexString();
    const orderedAt = involveStamp(new Date(Date.now() - 2 * DAY_MS));
    let nextId = 9300;

    /** The ingest as production runs it (legacy writer) or on task-v2. */
    const buildIngest = (durableJournal: boolean) => {
      const lifecycle = new QuestConversionLifecycleService(
        connection,
        conversionModel as never,
        connection.model(
          QuestConversionTransition.name,
          QuestConversionTransitionSchema,
        ) as never,
        connection.model(
          QuestConversionQuarantine.name,
          QuestConversionQuarantineSchema,
        ) as never,
        connection.model(QuestOutbox.name, QuestOutboxSchema) as never,
        {
          durableJournalRequired: async () => durableJournal,
          assertReady: async () => undefined,
        } as never,
        { freezeMatchingInSession: async () => 0 } as never,
      );
      const ingest = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        userModel as never,
        lifecycle,
      );
      return { lifecycle, ingest };
    };

    /** The route's service, with only what the release reads and writes. */
    const buildAdminService = (ingest: ConversionIngestService) => {
      const service = Object.create(AdminService.prototype) as AdminService;
      Object.assign(service as unknown as Record<string, unknown>, {
        conversionModel,
        conversionIngest: ingest,
        adminActivity: new AdminActivityService(activityModel as never),
        logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn() },
      });
      return service;
    };

    const stored = (conversionId: number) =>
      connection
        .collection('conversions')
        .findOne({ conversion_id: conversionId });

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
      const held = await stored(conversionId);
      expect(held).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      return { conversionId, held: held! };
    };

    const audits = (conversionId: number, action: string) =>
      connection
        .collection('admin_activity_events')
        .find(
          { action, entity_id: String(conversionId) },
          { projection: { _id: 0, actor_id: 1, metadata: 1 } },
        )
        .toArray();

    const transitions = () =>
      connection.collection('quest_conversion_transitions').countDocuments();

    /** The row a single release leaves, by the admin who won. */
    const expectReleasedOnceBy = async (
      conversionId: number,
      held: Record<string, unknown>,
      winner: { id: string; label: string },
    ) => {
      const released = await stored(conversionId);
      expect(released).toMatchObject({
        conversion_status: 'approved',
        flagged: false,
        hold_release: { by: winner.label, reason: 'unmatched_attribution' },
        raw: { released_by: winner.label },
      });
      // Money semantics unchanged: the same payout, currency and order.
      expect(released?.payout).toEqual(held.payout);
      expect(released?.currency).toEqual(held.currency);
      expect(released?.sale_amount).toEqual(held.sale_amount);
      // The loser wrote nothing: no refusal stamp on the released row.
      expect(released?.raw).not.toHaveProperty('release_refused_reason');
      const releaseAudits = await audits(
        conversionId,
        'conversion.quarantine_release',
      );
      expect(releaseAudits).toHaveLength(1);
      expect(releaseAudits[0]?.actor_id).toBe(winner.id);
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
      // database; then make the collections the transactions write to.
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
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        await connection.dropDatabase();
        await connection.close();
      }
    });

    beforeEach(() => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    describe.each([
      ['the legacy writer (production today)', false],
      ['the task-v2 transactional writer', true],
    ])('the conversion table, two admins at once, %s', (_label, durable) => {
      it(`releases once in each of ${ROUNDS} rounds with a slow shop read: one released:true, one already_released, one release audit row`, async () => {
        const { ingest } = buildIngest(durable);
        const service = buildAdminService(ingest);
        const realRead = ingest.issuedMintIds.bind(ingest);
        for (let round = 0; round < ROUNDS; round += 1) {
          const { conversionId, held } = await hold(ingest);
          const transitionsBefore = await transitions();
          const slow = lineUp(2);
          const read = jest
            .spyOn(ingest, 'issuedMintIds')
            .mockImplementation(async (...args) => {
              await slow();
              return realRead(...args);
            });

          const release = (admin: { id: string; label: string }) =>
            service.releaseQuarantinedConversion(
              { conversion_id: String(conversionId), note: NOTE },
              admin,
              HQ_ACCESS,
            );
          const answers = await Promise.all([
            release(ADMIN_A),
            release(ADMIN_B),
          ]);
          const reads = read.mock.calls.length;
          read.mockRestore();

          // Both read the proof: both passed every check on a held row.
          expect(reads).toBe(2);
          const won = answers.filter((answer) => answer.released === true);
          expect({ round, won: won.length }).toEqual({ round, won: 1 });
          const winner = answers[0]?.released === true ? ADMIN_A : ADMIN_B;
          const loser = answers[0]?.released === true ? answers[1] : answers[0];
          expect(won[0]).toEqual({
            released: true,
            conversion_id: String(conversionId),
            restored_status: 'approved',
          });
          expect(loser).toEqual({
            released: false,
            reason: 'already_released',
            original_status: 'approved',
          });
          await expectReleasedOnceBy(conversionId, held, winner);
          expect(
            await audits(conversionId, 'conversion.quarantine_release_refused'),
          ).toEqual([]);
          // task-v2 journals one transition per applied write: one release.
          if (durable) {
            expect(await transitions()).toBe(transitionsBefore + 1);
          }
        }
      }, 60_000);
    });

    it(`page 17's held decide and the conversion table at once release once in each of ${ROUNDS} rounds; the held decide that lost says already_released`, async () => {
      const { lifecycle, ingest } = buildIngest(false);
      const adminService = buildAdminService(ingest);
      const unused = {};
      const moneyOperations = new AdminMoneyOperationsService(
        connection.model(AdminMoneyOperation.name) as never,
        connection.model(AdminMoneyOperationPreview.name) as never,
        conversionModel as never,
        deeplinkModel as never,
        offerModel as never,
        userModel as never,
        unused as never,
        unused as never,
        connection,
        // The real route service: the held decide releases through it.
        adminService,
        ingest,
        unused as never,
        new AdminActivityService(activityModel as never),
        unused as never,
      );
      const realIngest = lifecycle.ingest.bind(lifecycle);
      for (let round = 0; round < ROUNDS; round += 1) {
        const { conversionId, held } = await hold(ingest);
        const preview = await moneyOperations.previewHeldConversion(
          String(conversionId),
          ADMIN_A,
          HQ_ACCESS,
          { includeReview: true },
        );
        expect(preview.summary).toMatchObject({
          release: { possible: true, refusal: null },
        });
        // The held decide does not read the shop again, so the two line up
        // at the lifecycle write instead: both passed every check.
        const slow = lineUp(2);
        const write = jest
          .spyOn(lifecycle, 'ingest')
          .mockImplementation(async (...args) => {
            await slow();
            return realIngest(...args);
          });

        const answers = await Promise.all([
          moneyOperations.decideHeldConversion(
            {
              conversion_id: String(conversionId),
              decision: 'release',
              reason: NOTE,
              confirm: true,
              preview_token: preview.preview_token,
              idempotency_key: randomBytes(18).toString('base64url'),
            },
            ADMIN_A,
            HQ_ACCESS,
          ),
          adminService.releaseQuarantinedConversion(
            { conversion_id: String(conversionId), note: NOTE },
            ADMIN_B,
            HQ_ACCESS,
          ),
        ]);
        const writes = write.mock.calls.length;
        write.mockRestore();

        expect(writes).toBe(2);
        const [decided, table] = answers as Record<string, unknown>[];
        const won = [decided, table].filter((a) => a?.released === true);
        expect({ round, won: won.length }).toEqual({ round, won: 1 });
        if (decided?.released === true) {
          expect(decided).toMatchObject({ operation_status: 'completed' });
          expect(table).toEqual({
            released: false,
            reason: 'already_released',
            original_status: 'approved',
          });
          await expectReleasedOnceBy(conversionId, held, ADMIN_A);
        } else {
          expect(decided).toMatchObject({
            released: false,
            reason: 'already_released',
            operation_status: 'refused',
          });
          expect(table).toMatchObject({ released: true });
          await expectReleasedOnceBy(conversionId, held, ADMIN_B);
        }
      }
    }, 60_000);
  },
);
