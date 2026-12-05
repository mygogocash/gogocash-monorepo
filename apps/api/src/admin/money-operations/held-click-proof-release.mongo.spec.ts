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

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminMoneyOperationsService } from './admin-money-operations.service';
import { MongoAdminMoneyOperationsAdapter } from './admin-money-operations.mongo.adapter';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  AdminMoneyOperationPreviewSchema,
  AdminMoneyOperationSchema,
} from './schemas/admin-money-operation.schema';

/**
 * #5185 (founder decision, 7 Nov 2026), on a real replica set: when the held
 * preview could not read the click proof (the shop read failed), Release
 * stays off until a preview reads it, and the decide refuses a Release on
 * that preview as `click_proof_unread`. Nothing about the conversion moves:
 * no status change, no release receipt, no lifecycle write. Keep stays
 * available on the same preview, and a re-read that works releases once,
 * through the real reviewed release (#1874).
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/admin/money-operations/held-click-proof-release.mongo.spec.ts`
 * starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;

const ADMIN = { id: 'admin-1', label: 'ops@gogocash.co' };
const REASON = 'Matched the order in the partner export';
const KEEP_REASON = 'Waiting for the click proof to be read';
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
  'held conversion Release waits for a click-proof re-read (real Mongo, #5185)',
  () => {
    const database = `held_click_proof_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let ingest: ConversionIngestService;
    let service: AdminMoneyOperationsService;
    let warn: jest.SpyInstance;

    const key = () => randomBytes(18).toString('base64url');
    // A member with no tracking link: a postback for them is held as
    // unmatched_attribution, a hold Release and Keep both take.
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

    const preview = (conversionId: number, includeReview: boolean) =>
      service.previewHeldConversion(String(conversionId), ADMIN, HQ_ACCESS, {
        includeReview,
      });

    const decide = (
      conversionId: number,
      token: string,
      decision: 'release' | 'keep',
    ) =>
      service.decideHeldConversion(
        {
          conversion_id: String(conversionId),
          decision,
          reason: decision === 'release' ? REASON : KEEP_REASON,
          confirm: true,
          preview_token: token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      );

    const audits = (conversionId: number, action: string) =>
      connection
        .collection('admin_activity_events')
        .find(
          { action, entity_id: String(conversionId) },
          { projection: { _id: 0, metadata: 1 } },
        )
        .toArray();

    const runs = () =>
      connection
        .collection('admin_money_operations')
        .find({}, { projection: { _id: 0, operation: 1, status: 1 } })
        .sort({ started_at: 1 })
        .toArray();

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
      const operationModel = connection.model(
        AdminMoneyOperation.name,
        AdminMoneyOperationSchema,
      );
      const previewModel = connection.model(
        AdminMoneyOperationPreview.name,
        AdminMoneyOperationPreviewSchema,
      );
      const offerModel = connection.model(Offer.name, OfferSchema);
      const deeplinkModel = connection.model(Deeplink.name, DeeplinkSchema);
      const userModel = connection.model(User.name, UserSchema);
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
      ]) {
        await connection.createCollection(name);
      }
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
      const unused = {};
      service = new AdminMoneyOperationsService(
        new MongoAdminMoneyOperationsAdapter(
          operationModel as never,
          previewModel as never,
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
        // The real reviewed release (#1874) behind the admin service's call.
        {
          releaseQuarantinedConversion: (
            body: { conversion_id: string },
            actor: { label: string },
          ) =>
            ingest.releaseQuarantinedAttribution(body.conversion_id, {
              reviewedBy: actor.label,
            }),
        } as never,
        ingest,
        unused as never,
        new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
      );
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
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      for (const name of [
        'conversions',
        'admin_activity_events',
        'admin_money_operations',
        'admin_money_operation_previews',
      ]) {
        await connection.collection(name).deleteMany({});
      }
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("page 17's preview could not read the click proof: Release is refused as click_proof_unread and the row does not move; Keep on the same preview goes through", async () => {
      await postback(8101);
      const held = await stored(8101);
      expect(held).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });

      failNextShopRead();
      const unread = await preview(8101, true);
      expect(unread.summary).toMatchObject({
        user_id: member,
        click_proof: null,
        release: {
          possible: false,
          restores_to: null,
          refusal: 'click_proof_unread',
        },
        keep: { possible: true, refusal: null },
      });
      expect(
        warn.mock.calls
          .map(([line]) => String(line))
          .filter((line) => line.startsWith('held_click_proof_read_failed')),
      ).toEqual([
        expect.stringContaining(
          'held_click_proof_read_failed conversion_id=8101 rows=1 error=deeplinks read timed out',
        ),
      ]);

      await expect(
        decide(8101, unread.preview_token, 'release'),
      ).resolves.toMatchObject({
        released: false,
        reason: 'click_proof_unread',
        operation_status: 'refused',
      });
      // Byte for byte: no status change and no release receipt.
      expect(await stored(8101)).toEqual(held);
      expect(
        await audits(8101, 'conversion.quarantine_release_refused'),
      ).toEqual([
        {
          metadata: expect.objectContaining({
            refusal: 'click_proof_unread',
            reason: REASON,
          }),
        },
      ]);

      await expect(
        decide(8101, unread.preview_token, 'keep'),
      ).resolves.toMatchObject({ kept: true, operation_status: 'completed' });
      const kept = await stored(8101);
      expect(kept).toMatchObject({
        conversion_status: 'quarantined',
        hold_keep: { by: ADMIN.label, note: KEEP_REASON },
      });
      expect(kept?.hold_release).toBeUndefined();
      expect(await runs()).toEqual([
        { operation: 'held_conversion.release', status: 'refused' },
        { operation: 'held_conversion.keep', status: 'completed' },
      ]);
    });

    it('a re-read that works offers Release again, and the decide releases once through the reviewed release; the unread preview still refuses', async () => {
      await postback(8102);
      failNextShopRead();
      const unread = await preview(8102, true);
      expect(unread.summary).toMatchObject({
        release: { possible: false, refusal: 'click_proof_unread' },
      });

      const reread = await preview(8102, true);
      expect(reread.summary).toMatchObject({
        click_proof: {
          window_days: 30,
          this_shop_clicks: 0,
          first_link_at: null,
        },
        release: { possible: true, restores_to: 'approved', refusal: null },
      });

      await expect(
        decide(8102, unread.preview_token, 'release'),
      ).resolves.toMatchObject({
        released: false,
        reason: 'click_proof_unread',
      });
      expect((await stored(8102))?.conversion_status).toBe('quarantined');

      await expect(
        decide(8102, reread.preview_token, 'release'),
      ).resolves.toMatchObject({
        released: true,
        operation_status: 'completed',
      });
      const released = await stored(8102);
      expect(released?.conversion_status).toBe('approved');
      expect(released?.hold_release).toMatchObject({ by: ADMIN.label });

      // The unread preview never releases, even after the row moved on.
      await expect(
        decide(8102, unread.preview_token, 'release'),
      ).rejects.toMatchObject({ response: { code: 'PREVIEW_STALE' } });
      expect(await stored(8102)).toEqual(released);
    });

    it("the classic panel's preview (no include_review) reads the shop too: its Release is refused the same way, and it stores no member, name or proof", async () => {
      await postback(8103);
      const held = await stored(8103);
      failNextShopRead();
      const unread = await preview(8103, false);
      for (const field of ['user_id', 'memberName', 'click_proof']) {
        expect(unread.summary).not.toHaveProperty(field);
      }
      expect(unread.summary).toMatchObject({
        release: { possible: false, refusal: 'click_proof_unread' },
        keep: { possible: true },
      });
      const storedPreview = await connection
        .collection('admin_money_operation_previews')
        .findOne({ token: unread.preview_token });
      expect(storedPreview?.summary).not.toHaveProperty('user_id');

      await expect(
        decide(8103, unread.preview_token, 'release'),
      ).resolves.toMatchObject({
        released: false,
        reason: 'click_proof_unread',
        operation_status: 'refused',
      });
      expect(await stored(8103)).toEqual(held);
    });
  },
);
