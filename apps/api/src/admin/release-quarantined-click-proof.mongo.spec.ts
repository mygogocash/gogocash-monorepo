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
import { HQ_ACCESS } from './scope/admin-geo-scope';

/**
 * #5185 (founder decision, 7 Nov 2026), on a real replica set: the
 * conversion table's reviewed Release (`POST
 * /admin/release-quarantined-conversion`, `AdminService
 * .releaseQuarantinedConversion`) reads the row's click-proof shop before it
 * releases, as the held preview does (#5733). When that read fails, it
 * refuses as `click_proof_unread`, writes the refusal to Platform activity,
 * and nothing about the conversion moves: no status change, no release
 * receipt, no lifecycle write. A try again that reads the proof releases
 * once, through the real reviewed release (#1874).
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/admin/release-quarantined-click-proof.mongo.spec.ts` starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;

const ADMIN = { id: 'admin-1', label: 'ops@gogocash.co' };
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

describeLocalMongo(
  'the conversion table Release waits for a readable click proof (real Mongo, #5185)',
  () => {
    const database = `release_click_proof_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let ingest: ConversionIngestService;
    let service: AdminService;
    const logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };

    // A member with no tracking link: a postback for them is held as
    // unmatched_attribution, a hold the reviewed release takes.
    const member = new Types.ObjectId().toHexString();
    const orderedAt = involveStamp(new Date(Date.now() - 2 * DAY_MS));

    const stored = (conversionId: number) =>
      connection
        .collection('conversions')
        .findOne({ conversion_id: conversionId });

    const postback = (conversionId: number) =>
      ingest.upsertFromPostback({
        conversion_id: String(conversionId),
        offer_id: '10',
        offer_name: 'Shop',
        datetime_conversion: orderedAt,
        payout: '50',
        sale_amount: '1000',
        status: 'approved',
        aff_sub: `user_id:${member}`,
      });

    /** The next shop read fails, as a timed-out deeplinks read would. */
    const failNextShopRead = () =>
      jest
        .spyOn(ingest, 'issuedMintIds')
        .mockRejectedValueOnce(new Error('deeplinks read timed out'));

    const release = (conversionId: number) =>
      service.releaseQuarantinedConversion(
        { conversion_id: String(conversionId), note: NOTE },
        ADMIN,
        HQ_ACCESS,
      );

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
      const conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as unknown as AnyModel;
      const activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as unknown as AnyModel;
      const offerModel = connection.model(Offer.name, OfferSchema);
      const deeplinkModel = connection.model(Deeplink.name, DeeplinkSchema);
      const userModel = connection.model(User.name, UserSchema);
      const transitionModel = connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      // #4805: let every model's init settle, so no index build outlives the
      // database; then make the collections the transactions write to.
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const name of [
        'conversions',
        'admin_activity_events',
        'offers',
        'deeplinks',
        'users',
        'quest_conversion_transitions',
      ]) {
        await connection.createCollection(name);
      }
      const lifecycle = new QuestConversionLifecycleService(
        connection,
        new MongoConversionLifecycleAdapter(
          conversionModel as never,
          transitionModel as never,
          connection.model(
            QuestConversionQuarantine.name,
            QuestConversionQuarantineSchema,
          ) as never,
          connection.model(QuestOutbox.name, QuestOutboxSchema) as never,
          connection,
        ),
        // Production today: no task-v2 fence, so the legacy writer runs.
        { durableJournalRequired: async () => false } as never,
        {} as never,
      );
      ingest = new ConversionIngestService(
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
      await connection
        .collection('offers')
        .insertOne({ offer_id: 10, source: 'involve', merchant_id: 77 });
      // The route's service, with only what the release reads and writes:
      // the conversions, the reviewed release and Platform activity.
      service = Object.create(AdminService.prototype) as AdminService;
      Object.assign(service as unknown as Record<string, unknown>, {
        conversionModel,
        conversionIngest: ingest,
        adminActivity: new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
        logger,
      });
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

    beforeEach(async () => {
      logger.warn.mockReset();
      for (const name of ['conversions', 'admin_activity_events']) {
        await connection.collection(name).deleteMany({});
      }
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('a failed shop read refuses as click_proof_unread: the row does not move, and the refusal is in Platform activity', async () => {
      await postback(9101);
      const held = await stored(9101);
      expect(held).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      const transitionsBefore = await transitions();

      failNextShopRead();
      await expect(release(9101)).resolves.toEqual({
        released: false,
        reason: 'click_proof_unread',
      });

      // Byte for byte: no status change, no release receipt, no lifecycle
      // write.
      expect(await stored(9101)).toEqual(held);
      expect(await transitions()).toBe(transitionsBefore);
      expect(
        await audits(9101, 'conversion.quarantine_release_refused'),
      ).toEqual([
        {
          actor_id: ADMIN.id,
          metadata: {
            conversion_id: '9101',
            flag_reason: 'unmatched_attribution',
            refusal: 'click_proof_unread',
            note: NOTE,
          },
        },
      ]);
      expect(await audits(9101, 'conversion.quarantine_release')).toEqual([]);
      expect(logger.warn.mock.calls.map(([line]) => String(line))).toEqual([
        'held_click_proof_read_failed conversion_id=9101 rows=1 error=deeplinks read timed out',
      ]);
    });

    it('a try again that reads the proof releases once through the reviewed release; a later Release says already released and reads nothing', async () => {
      await postback(9102);
      failNextShopRead();
      await expect(release(9102)).resolves.toMatchObject({
        reason: 'click_proof_unread',
      });
      expect((await stored(9102))?.conversion_status).toBe('quarantined');

      await expect(release(9102)).resolves.toEqual({
        released: true,
        conversion_id: '9102',
        restored_status: 'approved',
      });
      const released = await stored(9102);
      expect(released?.conversion_status).toBe('approved');
      expect(released?.hold_release).toMatchObject({ by: ADMIN.label });
      expect(await audits(9102, 'conversion.quarantine_release')).toEqual([
        {
          actor_id: ADMIN.id,
          metadata: expect.objectContaining({
            conversion_id: '9102',
            flag_reason: 'unmatched_attribution',
            note: NOTE,
          }),
        },
      ]);

      // The row's own refusal answers first: no shop read, no refusal entry.
      const read = jest
        .spyOn(ingest, 'issuedMintIds')
        .mockRejectedValue(new Error('deeplinks read timed out'));
      // The spy above is the one this test made already: forget its two
      // earlier reads (the failed one and the try again).
      expect(read).toHaveBeenCalledTimes(2);
      read.mockClear();
      await expect(release(9102)).resolves.toMatchObject({
        released: false,
        reason: 'already_released',
      });
      expect(read).not.toHaveBeenCalled();
      expect(await stored(9102)).toEqual(released);
      expect(
        await audits(9102, 'conversion.quarantine_release_refused'),
      ).toHaveLength(1);
    });
  },
);
