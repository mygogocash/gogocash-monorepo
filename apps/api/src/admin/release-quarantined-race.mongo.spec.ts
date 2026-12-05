import { randomBytes } from 'node:crypto';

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
 * Review round 1 (M1): the release and the claim attach write a copy of the
 * row they read, so a partner write that lands in between (a network
 * rejection, an amount change) was overwritten and the order paid. Their
 * writes now also need the original status they restore and the money they
 * copy back, so those rounds write nothing and answer from the row as it is.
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
        new MongoConversionLifecycleAdapter(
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
          connection,
        ),
        {
          durableJournalRequired: async () => durableJournal,
          assertReady: async () => undefined,
        } as never,
        { freezeMatchingInSession: async () => 0 } as never,
      );
      const ingest = new ConversionIngestService(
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
      return { lifecycle, ingest };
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
        // The real route service: the held decide releases through it.
        adminService,
        ingest,
        unused as never,
        new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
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

    /*
     * #5185 review round 1, M1: the release copies back the row it read
     * before the click-proof read. A partner write that lands during that
     * read (a rejection, an amount change) must not be overwritten by the
     * stale copy: the release's write matches nothing, writes nothing, and
     * answers from the row as it is now.
     */
    describe('a partner write that lands during the click-proof read (#5185 round 1, M1)', () => {
      /** The row a refused release leaves: still held, nothing of its own. */
      const expectNothingWritten = async (conversionId: number) => {
        const row = await stored(conversionId);
        expect(row).toMatchObject({
          conversion_status: 'quarantined',
          flag_reason: 'unmatched_attribution',
        });
        expect(row).not.toHaveProperty('hold_release');
        expect(row?.raw).not.toHaveProperty('released_by');
        expect(row?.raw).not.toHaveProperty('release_refused_reason');
        expect(
          await audits(conversionId, 'conversion.quarantine_release'),
        ).toEqual([]);
        return row!;
      };

      it('legacy writer (production today): a network rejection postback is not overwritten, so the order is not paid', async () => {
        const { ingest } = buildIngest(false);
        const service = buildAdminService(ingest);
        const { conversionId } = await hold(ingest);
        const realRead = ingest.issuedMintIds.bind(ingest);
        let mid: Record<string, unknown> | null = null;
        let fired = false;
        jest
          .spyOn(ingest, 'issuedMintIds')
          .mockImplementation(async (...args) => {
            if (!fired) {
              fired = true;
              await ingest.upsertFromPostback({
                conversion_id: String(conversionId),
                offer_id: '10',
                offer_name: 'Shop',
                datetime_conversion: orderedAt,
                payout: '50',
                sale_amount: '1000',
                status: 'rejected',
                aff_sub: `user_id:${member}`,
              });
              mid = await stored(conversionId);
            }
            return realRead(...args);
          });

        const answer = await service.releaseQuarantinedConversion(
          { conversion_id: String(conversionId), note: NOTE },
          ADMIN_A,
          HQ_ACCESS,
        );

        // The rejection kept the row held and recorded `rejected` as the
        // original: the state the stale copy used to overwrite.
        expect(mid).toMatchObject({
          conversion_status: 'quarantined',
          flag_reason: 'unmatched_attribution',
          raw: { original_conversion_status: 'rejected' },
        });
        expect(answer).toEqual({
          released: false,
          reason: 'original_status_not_releasable',
          original_status: 'rejected',
        });
        const row = await expectNothingWritten(conversionId);
        expect(row.raw).toMatchObject({
          original_conversion_status: 'rejected',
        });
      }, 30_000);

      describe.each([
        ['the legacy writer (production today)', false],
        ['the task-v2 transactional writer', true],
      ])('%s', (_label, durable) => {
        it('the original status turns rejected during the read: refused as original_status_not_releasable, nothing written', async () => {
          const { ingest } = buildIngest(durable);
          const service = buildAdminService(ingest);
          const { conversionId } = await hold(ingest);
          const realRead = ingest.issuedMintIds.bind(ingest);
          jest
            .spyOn(ingest, 'issuedMintIds')
            .mockImplementationOnce(async (...args) => {
              await connection
                .collection('conversions')
                .updateOne(
                  { conversion_id: conversionId },
                  { $set: { 'raw.original_conversion_status': 'rejected' } },
                );
              return realRead(...args);
            });

          await expect(
            service.releaseQuarantinedConversion(
              { conversion_id: String(conversionId), note: NOTE },
              ADMIN_A,
              HQ_ACCESS,
            ),
          ).resolves.toEqual({
            released: false,
            reason: 'original_status_not_releasable',
            original_status: 'rejected',
          });
          const row = await expectNothingWritten(conversionId);
          expect(row.raw).toMatchObject({
            original_conversion_status: 'rejected',
          });
        }, 30_000);

        it('the partner amount changes during the read: the new amount stays, the answer is lifecycle_rejected with no stamp, and a second press releases the new amount', async () => {
          const { ingest } = buildIngest(durable);
          const service = buildAdminService(ingest);
          const { conversionId, held } = await hold(ingest);
          const realRead = ingest.issuedMintIds.bind(ingest);
          jest
            .spyOn(ingest, 'issuedMintIds')
            .mockImplementationOnce(async (...args) => {
              await connection
                .collection('conversions')
                .updateOne(
                  { conversion_id: conversionId },
                  { $set: { payout: 35 } },
                );
              return realRead(...args);
            });
          expect(held.payout).not.toBe(35);

          await expect(
            service.releaseQuarantinedConversion(
              { conversion_id: String(conversionId), note: NOTE },
              ADMIN_A,
              HQ_ACCESS,
            ),
          ).resolves.toEqual({ released: false, reason: 'lifecycle_rejected' });
          const row = await expectNothingWritten(conversionId);
          expect(row.payout).toBe(35);

          await expect(
            service.releaseQuarantinedConversion(
              { conversion_id: String(conversionId), note: NOTE },
              ADMIN_A,
              HQ_ACCESS,
            ),
          ).resolves.toEqual({
            released: true,
            conversion_id: String(conversionId),
            restored_status: 'approved',
          });
          expect(await stored(conversionId)).toMatchObject({
            conversion_status: 'approved',
            payout: 35,
            hold_release: { by: ADMIN_A.label },
          });
        }, 30_000);

        it('claim attach: the original status turns rejected between its checks and its write: refused as original_status_not_releasable, no member written, no audit', async () => {
          const { lifecycle, ingest } = buildIngest(durable);
          const claimant = new Types.ObjectId();
          await connection
            .collection('users')
            .insertOne({ _id: claimant, market: 'TH' });
          const conversionId = nextId;
          nextId += 1;
          await connection.collection('conversions').insertOne({
            conversion_id: conversionId,
            source: 'involve',
            offer_id: 10,
            merchant_id: 77,
            offer_name: 'Shop',
            conversion_status: 'quarantined',
            flag_reason: 'unattributed_manual_link',
            flagged: true,
            aff_sub1: '',
            currency: 'THB',
            sale_amount: 1000,
            payout: 50,
            datetime_conversion: new Date(Date.now() - 2 * DAY_MS),
            raw: { original_conversion_status: 'approved' },
            createdAt: new Date(Date.now() - 2 * DAY_MS),
          });
          const realIngest = lifecycle.ingest.bind(lifecycle);
          jest
            .spyOn(lifecycle, 'ingest')
            .mockImplementationOnce(async (...args) => {
              await connection
                .collection('conversions')
                .updateOne(
                  { conversion_id: conversionId },
                  { $set: { 'raw.original_conversion_status': 'rejected' } },
                );
              return realIngest(...args);
            });
          const audit = jest.fn(async () => undefined);

          await expect(
            ingest.attachClaimMemberToUnattributedConversion(
              String(conversionId),
              {
                userId: claimant.toHexString(),
                reviewedBy: 'ops@gogocash.co',
                reason: 'Member missing-order claim for this order',
                idempotencyKey: randomBytes(18).toString('base64url'),
                verifyStateHash: () => true,
                audit,
              },
            ),
          ).resolves.toEqual({
            attached: false,
            reason: 'original_status_not_releasable',
            restored_status: 'rejected',
          });
          expect(audit).not.toHaveBeenCalled();
          const row = await stored(conversionId);
          expect(row).toMatchObject({
            conversion_status: 'quarantined',
            flag_reason: 'unattributed_manual_link',
            raw: { original_conversion_status: 'rejected' },
          });
          expect(row).not.toHaveProperty('user_id');
          expect(row).not.toHaveProperty('attribution_source');
        }, 30_000);
      });
    });
  },
);
