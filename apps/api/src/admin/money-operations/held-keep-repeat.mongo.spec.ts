import { randomBytes } from 'node:crypto';

import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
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
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminMoneyOperationsService } from './admin-money-operations.service';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  AdminMoneyOperationPreviewSchema,
  AdminMoneyOperationSchema,
} from './schemas/admin-money-operation.schema';

/**
 * #5218: a second Keep on a held conversion that is already kept, on a real
 * replica set. Keep moves no money, but a repeat used to overwrite who kept
 * it and why, and write a second `conversion.quarantine_keep` audit row. Now
 * the decide refuses it as `already_kept` and the Keep's own conditional
 * write matches nothing on a kept row, so the first Keep stands, one audit
 * row is written, and the conversion's status and money never change.
 *
 * #5218 round 2 (L4): the Keep record lives in its own top-level field
 * (`hold_keep`), which ingest strips from every partner payload, so a
 * postback replay, which replaces `raw`, keeps it; and a postback query that
 * names the old stamp's keys cannot turn Keep off. The ingest here runs the
 * writer production runs today: the lifecycle's legacy path.
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/admin/money-operations/held-keep-repeat.mongo.spec.ts` starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;

const FIRST = { id: 'admin-1', label: 'ops@gogocash.co' };
const SECOND = { id: 'admin-2', label: 'other@gogocash.co' };
const REASON = 'Asked the partner for the order export';
const OTHER_REASON = 'Still waiting for the partner to confirm';
const CONVERSION_ID = 7001;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Involve's postback time: local wall clock, no zone. */
function involveStamp(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
  );
}

describeLocalMongo('held conversion Keep, repeated (real Mongo, #5218)', () => {
  const database = `held_keep_repeat_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let conversionModel: AnyModel;
  let activityModel: AnyModel;
  let ingest: ConversionIngestService;
  let service: AdminMoneyOperationsService;

  const key = () => randomBytes(18).toString('base64url');
  // A member with no tracking link: a postback for them is held as
  // unmatched_attribution, a hold Keep and Release both take.
  const member = new Types.ObjectId().toHexString();
  const orderedAt = involveStamp(new Date(Date.now() - 2 * DAY_MS));

  const stored = (conversionId = CONVERSION_ID) =>
    connection
      .collection('conversions')
      .findOne({ conversion_id: conversionId });

  /** The same Involve postback each time: a replay of one order. */
  const postback = (conversionId: number, extra: Record<string, string> = {}) =>
    ingest.upsertFromPostback({
      conversion_id: String(conversionId),
      offer_id: '10',
      offer_name: 'Shop',
      datetime_conversion: orderedAt,
      payout: '50',
      sale_amount: '1000',
      status: 'pending',
      aff_sub: `user_id:${member}`,
      ...extra,
    });

  const keepOn = async (
    conversionId: number,
    actor: { id: string; label: string },
    reason: string,
  ) => {
    const preview = await service.previewHeldConversion(
      String(conversionId),
      actor,
      HQ_ACCESS,
    );
    return service.decideHeldConversion(
      {
        conversion_id: String(conversionId),
        decision: 'keep',
        reason,
        confirm: true,
        preview_token: preview.preview_token,
        idempotency_key: key(),
      },
      actor,
      HQ_ACCESS,
    );
  };

  const listedKept = async (conversionId: number) =>
    (await service.listHeldConversions(HQ_ACCESS)).rows.find(
      (row) => row.conversion_id === conversionId,
    )?.kept;

  const keepAudits = () =>
    connection.collection('admin_activity_events').countDocuments({
      action: 'conversion.quarantine_keep',
      entity_id: String(CONVERSION_ID),
    });

  const keep = async (
    actor: { id: string; label: string },
    reason: string,
    options: { token?: string; idempotencyKey?: string } = {},
  ) => {
    const token =
      options.token ??
      (
        await service.previewHeldConversion(
          String(CONVERSION_ID),
          actor,
          HQ_ACCESS,
        )
      ).preview_token;
    return service.decideHeldConversion(
      {
        conversion_id: String(CONVERSION_ID),
        decision: 'keep',
        reason,
        confirm: true,
        preview_token: token,
        idempotency_key: options.idempotencyKey ?? key(),
      },
      actor,
      HQ_ACCESS,
    );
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
    // database; then make the collections the transaction writes to.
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
      // Production today: no task-v2 fence, so the legacy writer runs.
      { durableJournalRequired: async () => false } as never,
      {} as never,
    );
    ingest = new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      deeplinkModel as never,
      userModel as never,
      lifecycle,
    );
    await connection
      .collection('offers')
      .insertOne({ offer_id: 10, source: 'involve', merchant_id: 77 });
    const unused = {};
    service = new AdminMoneyOperationsService(
      operationModel as never,
      previewModel as never,
      conversionModel as never,
      deeplinkModel as never,
      offerModel as never,
      userModel as never,
      unused as never,
      unused as never,
      connection,
      // Release is not under test here: any call to it fails the test.
      {
        releaseQuarantinedConversion: () => {
          throw new Error('Release must not run in a Keep test');
        },
      } as never,
      ingest,
      unused as never,
      new AdminActivityService(activityModel as never),
      unused as never,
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
    for (const name of [
      'conversions',
      'admin_activity_events',
      'admin_money_operations',
      'admin_money_operation_previews',
    ]) {
      await connection.collection(name).deleteMany({});
    }
    await connection.collection('conversions').insertOne({
      conversion_id: CONVERSION_ID,
      source: 'involve',
      offer_id: 10,
      user_id: new Types.ObjectId(),
      payout: 120.5,
      currency: 'THB',
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      raw: { original_conversion_status: 'approved' },
      createdAt: new Date('2026-10-20T03:00:00.000Z'),
      updatedAt: new Date('2026-10-20T03:00:00.000Z'),
    });
  });

  it('a second Keep by another admin, on a fresh preview, is refused: the first Keep stands, one audit row, and nothing about the money changes', async () => {
    await expect(keep(FIRST, REASON)).resolves.toMatchObject({
      kept: true,
      operation_status: 'completed',
    });
    const afterFirst = await stored();
    expect(afterFirst?.raw).toMatchObject({
      hold_kept_by: FIRST.label,
      hold_kept_note: REASON,
    });
    expect(await keepAudits()).toBe(1);

    // The fresh preview already says Keep is off, and why.
    const preview = await service.previewHeldConversion(
      String(CONVERSION_ID),
      SECOND,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      open_hold: true,
      release: { possible: true },
      keep: { possible: false, refusal: 'already_kept' },
    });

    await expect(
      keep(SECOND, OTHER_REASON, { token: preview.preview_token }),
    ).resolves.toMatchObject({
      kept: false,
      reason: 'already_kept',
      operation_status: 'refused',
      replayed: false,
    });
    // The whole row, byte for byte: who kept it, when and why, its status and
    // its payout are the first Keep's.
    expect(await stored()).toEqual(afterFirst);
    expect(await keepAudits()).toBe(1);
    expect(
      await connection
        .collection('admin_activity_events')
        .countDocuments({ entity_id: String(CONVERSION_ID) }),
    ).toBe(1);
    expect(
      await connection
        .collection('admin_money_operations')
        .find({}, { projection: { _id: 0, actor_id: 1, status: 1 } })
        .sort({ actor_id: 1 })
        .toArray(),
    ).toEqual([
      { actor_id: FIRST.id, status: 'completed' },
      { actor_id: SECOND.id, status: 'refused' },
    ]);
  });

  it('a second Keep on a preview taken before the first Keep, still unexpired, is refused too', async () => {
    const early = await service.previewHeldConversion(
      String(CONVERSION_ID),
      FIRST,
      HQ_ACCESS,
    );
    await keep(FIRST, REASON, { token: early.preview_token });
    const afterFirst = await stored();
    // The Keep is not in the preview's state, so the token still passes; the
    // refusal is what stops it.
    await expect(
      keep(FIRST, OTHER_REASON, { token: early.preview_token }),
    ).resolves.toMatchObject({
      kept: false,
      reason: 'already_kept',
      operation_status: 'refused',
    });
    expect(await stored()).toEqual(afterFirst);
    expect(await keepAudits()).toBe(1);
  });

  it("the first Keep's own key replays its answer and writes nothing", async () => {
    const idempotencyKey = key();
    const early = await service.previewHeldConversion(
      String(CONVERSION_ID),
      FIRST,
      HQ_ACCESS,
    );
    await keep(FIRST, REASON, { token: early.preview_token, idempotencyKey });
    const afterFirst = await stored();
    await expect(
      keep(FIRST, REASON, { token: early.preview_token, idempotencyKey }),
    ).resolves.toMatchObject({
      kept: true,
      operation_status: 'completed',
      replayed: true,
    });
    expect(await stored()).toEqual(afterFirst);
    expect(await keepAudits()).toBe(1);
  });

  it("the Keep's write itself matches nothing on a kept row, so a Keep that got past the check still changes nothing", async () => {
    const now = new Date('2026-11-06T03:00:00.000Z');
    await expect(
      ingest.recordQuarantineKeep(String(CONVERSION_ID), {
        keptBy: FIRST.label,
        note: REASON,
        now,
      }),
    ).resolves.toBe(true);
    const afterFirst = await stored();
    await expect(
      ingest.recordQuarantineKeep(String(CONVERSION_ID), {
        keptBy: SECOND.label,
        note: OTHER_REASON,
        now: new Date('2026-11-06T04:00:00.000Z'),
      }),
    ).resolves.toBe(false);
    expect(await stored()).toEqual(afterFirst);
    expect(afterFirst?.raw).toMatchObject({
      hold_kept_at: now.toISOString(),
      hold_kept_by: FIRST.label,
      hold_kept_note: REASON,
    });
  });
  it('a postback replay after a Keep replaces raw but keeps the Keep record: Keep stays off, the list still names who kept it, and a second Keep is refused (#5218 r2, L4)', async () => {
    await postback(7101);
    expect(await stored(7101)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
    await expect(keepOn(7101, FIRST, REASON)).resolves.toMatchObject({
      kept: true,
      operation_status: 'completed',
    });
    const kept = await stored(7101);
    expect(kept?.hold_keep).toMatchObject({
      by: FIRST.label,
      note: REASON,
    });
    expect(kept?.hold_keep?.at).toBeInstanceOf(Date);

    // The partner sends the same order again: the writer replaces raw.
    await postback(7101);
    const replayed = await stored(7101);
    expect(replayed?.raw?.source).toBe('involve_postback');
    expect(replayed?.raw?.hold_kept_at).toBeUndefined();
    expect(replayed?.hold_keep).toEqual(kept?.hold_keep);
    expect(replayed).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
    expect(await listedKept(7101)).toMatchObject({
      by: FIRST.label,
      note: REASON,
    });
    await expect(keepOn(7101, SECOND, OTHER_REASON)).resolves.toMatchObject({
      kept: false,
      reason: 'already_kept',
      operation_status: 'refused',
    });
    // The Keep's own write fence holds after the replay too.
    await expect(
      ingest.recordQuarantineKeep('7101', {
        keptBy: SECOND.label,
        note: OTHER_REASON,
        now: new Date(),
      }),
    ).resolves.toBe(false);
    expect((await stored(7101))?.hold_keep).toEqual(kept?.hold_keep);
    expect(
      await connection.collection('admin_activity_events').countDocuments({
        action: 'conversion.quarantine_keep',
        entity_id: '7101',
      }),
    ).toBe(1);
  });

  it('an authoritative pull of a kept order keeps the Keep record too (#5218 r2, L4)', async () => {
    await postback(7103);
    await keepOn(7103, FIRST, REASON);
    const kept = await stored(7103);
    expect(kept?.hold_keep).toMatchObject({ by: FIRST.label, note: REASON });
    await ingest.upsertFromAuthoritativePull(
      {
        conversion_id: 7103,
        offer_id: 10,
        merchant_id: 77,
        offer_name: 'Shop',
        conversion_status: 'pending',
        datetime_conversion: kept?.datetime_conversion,
        currency: 'THB',
        sale_amount: 1000,
        payout: 50,
        aff_sub1: `user_id:${member}`,
      },
      'involve',
    );
    expect((await stored(7103))?.hold_keep).toEqual(kept?.hold_keep);
  });

  it("a postback that names the old stamp's keys cannot turn Keep off, and a first Keep still goes through (#5218 r2, L4)", async () => {
    await postback(7102, {
      hold_kept_at: '2026-11-01T00:00:00.000Z',
      hold_kept_by: 'partner',
      hold_kept_note: 'kept by the partner',
      hold_keep: 'partner',
    });
    const row = await stored(7102);
    expect(row).toMatchObject({ conversion_status: 'quarantined' });
    expect(row?.raw?.hold_kept_at).toBeUndefined();
    expect(row?.raw?.hold_kept_by).toBeUndefined();
    expect(row?.hold_keep).toBeUndefined();
    expect(await listedKept(7102)).toBeNull();
    const preview = await service.previewHeldConversion(
      '7102',
      FIRST,
      HQ_ACCESS,
    );
    expect(preview.summary.keep).toMatchObject({
      possible: true,
      refusal: null,
    });
    await expect(keepOn(7102, FIRST, REASON)).resolves.toMatchObject({
      kept: true,
      operation_status: 'completed',
    });
  });
});
