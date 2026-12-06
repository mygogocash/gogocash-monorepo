import { randomBytes } from 'node:crypto';

import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { MongoConversionIngestAdapter } from 'src/involve/conversion-ingest.mongo.adapter';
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
const NOTE_ONE = 'Partner confirmed the order, export still pending';
const NOTE_TWO = 'Partner sent the export, checking it against the click';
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
  let lifecycle: QuestConversionLifecycleService;
  let release: (conversionId: string, by: string) => Promise<unknown> = () => {
    throw new Error('Release must not run in a Keep test');
  };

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
    lifecycle = new QuestConversionLifecycleService(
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
      // Release runs only where a test sets `release` (the race with a note
      // change); anywhere else a call fails the test.
      {
        releaseQuarantinedConversion: (
          body: { conversion_id: string },
          actor: { label: string },
        ) => release(body.conversion_id, actor.label),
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

  it('a second Keep with the same note, by another admin on a fresh preview, is refused: the first Keep stands, one audit row, and nothing about the money changes (founder option B)', async () => {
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

    // The fresh preview offers Keep only as a note change, with the note.
    const preview = await service.previewHeldConversion(
      String(CONVERSION_ID),
      SECOND,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      open_hold: true,
      release: { possible: true },
      keep: { possible: true, note_only: true, current_note: REASON },
    });

    await expect(
      keep(SECOND, `  ${REASON} `, { token: preview.preview_token }),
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

  it('a note change on a preview taken before the first Keep, still unexpired, is refused as kept_since_preview: that preview never showed the row kept', async () => {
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
      reason: 'kept_since_preview',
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
  it('a postback replay after a Keep replaces raw but keeps the Keep record: the list still names who kept it, and a second Keep with the same note is refused (#5218 r2, L4)', async () => {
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
    await expect(keepOn(7101, SECOND, REASON)).resolves.toMatchObject({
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
  describe('a note change on a kept row (#5218 round 3, founder option B)', () => {
    const keepNoteAudits = (conversionId: number) =>
      connection.collection('admin_activity_events').countDocuments({
        action: 'conversion.quarantine_keep_note',
        entity_id: String(conversionId),
      });
    const decideKeep = async (
      conversionId: number,
      actor: { id: string; label: string },
      reason: string,
      token: string,
    ) =>
      service.decideHeldConversion(
        {
          conversion_id: String(conversionId),
          decision: 'keep',
          reason,
          confirm: true,
          preview_token: token,
          idempotency_key: key(),
        },
        actor,
        HQ_ACCESS,
      );
    const previewAs = async (
      conversionId: number,
      actor: { id: string; label: string },
    ) =>
      (
        await service.previewHeldConversion(
          String(conversionId),
          actor,
          HQ_ACCESS,
        )
      ).preview_token;

    afterEach(() => {
      release = () => {
        throw new Error('Release must not run in a Keep test');
      };
    });

    it('records the new note, who and when, with its own audit entry; the first Keep, the hold, its status and the money stay as they were', async () => {
      await postback(7201);
      await keepOn(7201, FIRST, REASON);
      const kept = await stored(7201);
      await expect(keepOn(7201, SECOND, NOTE_ONE)).resolves.toMatchObject({
        kept: true,
        note_updated: true,
        operation_status: 'completed',
      });
      const changed = await stored(7201);
      expect(changed?.hold_keep).toEqual({
        ...kept?.hold_keep,
        note_change: { note: NOTE_ONE, by: SECOND.label, at: expect.any(Date) },
        version: 1,
      });
      // Nothing else on the row moved: status, reason, payout, raw.
      const rest = (row: Record<string, unknown> | null) =>
        Object.fromEntries(
          Object.entries(row ?? {}).filter(
            ([field]) => field !== 'hold_keep' && field !== 'updatedAt',
          ),
        );
      expect(rest(changed)).toEqual(rest(kept));
      expect(
        await connection.collection('admin_activity_events').countDocuments({
          action: 'conversion.quarantine_keep',
          entity_id: '7201',
        }),
      ).toBe(1);
      expect(await keepNoteAudits(7201)).toBe(1);
      const entry = await connection
        .collection('admin_activity_events')
        .findOne({ action: 'conversion.quarantine_keep_note' });
      expect(entry?.metadata).toMatchObject({
        before_note: REASON,
        after_note: NOTE_ONE,
      });
      expect(await listedKept(7201)).toMatchObject({
        by: FIRST.label,
        note: NOTE_ONE,
        note_updated: { by: SECOND.label },
      });
      // A second change carries on from the first, and the same note again
      // writes nothing.
      await expect(keepOn(7201, FIRST, NOTE_TWO)).resolves.toMatchObject({
        note_updated: true,
      });
      await expect(keepOn(7201, SECOND, NOTE_TWO)).resolves.toMatchObject({
        reason: 'already_kept',
        operation_status: 'refused',
      });
      expect((await stored(7201))?.hold_keep).toMatchObject({
        at: kept?.hold_keep?.at,
        by: FIRST.label,
        note: REASON,
        note_change: { note: NOTE_TWO, by: FIRST.label },
        version: 2,
      });
      expect(await keepNoteAudits(7201)).toBe(2);
    });

    it('two note changes at once: exactly one lands, the other is refused, and no change is lost silently (10 rounds)', async () => {
      for (let round = 0; round < 10; round += 1) {
        const id = 7300 + round;
        await postback(id);
        await keepOn(id, FIRST, REASON);
        const [one, two] = await Promise.all([
          previewAs(id, FIRST),
          previewAs(id, SECOND),
        ]);
        const results = await Promise.allSettled([
          decideKeep(id, FIRST, NOTE_ONE, one),
          decideKeep(id, SECOND, NOTE_TWO, two),
        ]);
        const completed = results.filter(
          (r) =>
            r.status === 'fulfilled' &&
            (r.value as Record<string, unknown>).operation_status ===
              'completed',
        );
        expect(completed).toHaveLength(1);
        const loser = results.find((r) => !completed.includes(r));
        if (loser?.status === 'fulfilled') {
          expect(loser.value).toMatchObject({
            operation_status: 'refused',
            reason: 'note_changed',
          });
        } else {
          expect(loser?.reason).toMatchObject({
            response: { code: 'OPERATION_IN_PROGRESS' },
          });
        }
        const winner =
          results.indexOf(completed[0]) === 0 ? NOTE_ONE : NOTE_TWO;
        const row = await stored(id);
        expect(row?.hold_keep).toMatchObject({
          note: REASON,
          note_change: { note: winner },
          version: 1,
        });
        expect(await keepNoteAudits(id)).toBe(1);
      }
    });

    it("the note change's own compare-and-set: two writes on the same version, at once, and only one matches", async () => {
      await postback(7202);
      await keepOn(7202, FIRST, REASON);
      const change = (by: string, note: string) =>
        ingest.recordQuarantineKeepNote('7202', {
          by,
          note,
          now: new Date(),
          version: 0,
          legacy: null,
        });
      const results = await Promise.all([
        change(FIRST.label, NOTE_ONE),
        change(SECOND.label, NOTE_TWO),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect((await stored(7202))?.hold_keep).toMatchObject({ version: 1 });
    });

    it('a note change racing a Release (10 rounds): the conversion is released at most once, a note change never releases it, and the first Keep stays', async () => {
      release = (conversionId, by) =>
        ingest.releaseQuarantinedAttribution(conversionId, {
          reviewedBy: by,
        });
      for (let round = 0; round < 10; round += 1) {
        const id = 7400 + round;
        await postback(id);
        await keepOn(id, FIRST, REASON);
        const kept = await stored(id);
        const [noteToken, releaseToken] = await Promise.all([
          previewAs(id, FIRST),
          previewAs(id, SECOND),
        ]);
        const releaseCall = () =>
          service.decideHeldConversion(
            {
              conversion_id: String(id),
              decision: 'release',
              reason: 'Matched the order in the partner export',
              confirm: true,
              preview_token: releaseToken,
              idempotency_key: key(),
            },
            SECOND,
            HQ_ACCESS,
          );
        const noteCall = () => decideKeep(id, FIRST, NOTE_ONE, noteToken);
        // Each round starts the other one first.
        const [released, noted] =
          round % 2 === 0
            ? await Promise.allSettled([releaseCall(), noteCall()])
            : await Promise.allSettled([noteCall(), releaseCall()]).then(
                ([note, rel]) => [rel, note] as const,
              );
        const row = await stored(id);
        // The first Keep is untouched whatever won.
        expect(row?.hold_keep).toMatchObject({
          at: kept?.hold_keep?.at,
          by: FIRST.label,
          note: REASON,
        });
        const releaseDone =
          released.status === 'fulfilled' &&
          (released.value as Record<string, unknown>).released === true;
        if (releaseDone) {
          expect(row?.conversion_status).not.toBe('quarantined');
          expect(row?.hold_release).toBeDefined();
        } else {
          // A note change alone never unlocks or pays.
          expect(row?.conversion_status).toBe('quarantined');
          expect(row?.hold_release).toBeUndefined();
        }
        if (
          noted.status === 'fulfilled' &&
          (noted.value as Record<string, unknown>).note_updated === true
        ) {
          expect(row?.hold_keep?.note_change?.note).toBe(NOTE_ONE);
        } else {
          expect(row?.hold_keep?.note_change).toBeUndefined();
        }
        expect(
          await connection.collection('admin_activity_events').countDocuments({
            action: 'conversion.quarantine_keep_note',
            entity_id: String(id),
          }),
        ).toBe(row?.hold_keep?.note_change ? 1 : 0);
      }
    });

    it('a postback replay after a note change keeps the note change, and a Release after it releases once', async () => {
      release = (conversionId, by) =>
        ingest.releaseQuarantinedAttribution(conversionId, {
          reviewedBy: by,
        });
      await postback(7203);
      await keepOn(7203, FIRST, REASON);
      await keepOn(7203, SECOND, NOTE_ONE);
      const changed = await stored(7203);
      await postback(7203);
      const replayed = await stored(7203);
      expect(replayed?.raw?.hold_kept_at).toBeUndefined();
      expect(replayed?.hold_keep).toEqual(changed?.hold_keep);
      expect(await listedKept(7203)).toMatchObject({ note: NOTE_ONE });
      const token = await previewAs(7203, SECOND);
      await expect(
        service.decideHeldConversion(
          {
            conversion_id: '7203',
            decision: 'release',
            reason: 'Matched the order in the partner export',
            confirm: true,
            preview_token: token,
            idempotency_key: key(),
          },
          SECOND,
          HQ_ACCESS,
        ),
      ).resolves.toMatchObject({
        released: true,
        operation_status: 'completed',
      });
      const after = await stored(7203);
      expect(after?.hold_release).toBeDefined();
      expect(after?.hold_keep).toEqual(changed?.hold_keep);
      // The kept, released row takes no further note change.
      await expect(keepOn(7203, FIRST, NOTE_TWO)).resolves.toMatchObject({
        reason: 'not_an_open_hold',
        operation_status: 'refused',
      });
    });

    it('a row kept before #5218 (stamp only) changes its note: the first Keep is copied into the record unchanged', async () => {
      await postback(7204);
      await connection.collection('conversions').updateOne(
        { conversion_id: 7204 },
        {
          $set: {
            'raw.hold_kept_at': '2026-10-01T03:00:00.000Z',
            'raw.hold_kept_by': 'old@gogocash.co',
            'raw.hold_kept_note': REASON,
          },
        },
      );
      await expect(keepOn(7204, SECOND, NOTE_ONE)).resolves.toMatchObject({
        note_updated: true,
      });
      expect((await stored(7204))?.hold_keep).toEqual({
        at: '2026-10-01T03:00:00.000Z',
        by: 'old@gogocash.co',
        note: REASON,
        note_change: { note: NOTE_ONE, by: SECOND.label, at: expect.any(Date) },
        version: 1,
      });
    });

    it('a release from the conversion table, read before a note change and written after it, leaves the note change in place (#5218 round 3 delta, Low 1)', async () => {
      await postback(7501);
      await keepOn(7501, FIRST, REASON);
      // The table's reviewed release (admin.controller.ts, then
      // releaseQuarantinedAttribution) takes no held lock: here it has read
      // the row, and a note change commits before its write.
      const realIngest = lifecycle.ingest.bind(lifecycle);
      const spy = jest
        .spyOn(lifecycle, 'ingest')
        .mockImplementationOnce(async (...args) => {
          await expect(keepOn(7501, SECOND, NOTE_ONE)).resolves.toMatchObject({
            note_updated: true,
          });
          return realIngest(...args);
        });
      try {
        await expect(
          ingest.releaseQuarantinedAttribution('7501', {
            reviewedBy: 'table@gogocash.co',
          }),
        ).resolves.toMatchObject({ released: true });
      } finally {
        spy.mockRestore();
      }
      const row = await stored(7501);
      expect(row?.hold_release).toBeDefined();
      expect(row?.conversion_status).not.toBe('quarantined');
      expect(row?.hold_keep).toMatchObject({
        by: FIRST.label,
        note: REASON,
        note_change: { note: NOTE_ONE, by: SECOND.label },
        version: 1,
      });
      expect(await keepNoteAudits(7501)).toBe(1);
    });

    it('a claim attach, read before a change to the Keep record and written after it, leaves that change in place (#5218 round 3 delta, Low 1)', async () => {
      const member = new Types.ObjectId();
      await connection
        .collection('users')
        .insertOne({ _id: member, market: 'TH' });
      // A claim-attach row is held as an untagged link, a reason Keep does
      // not take, so the record is seeded and the concurrent change is a
      // direct write standing in for a note change.
      await connection.collection('conversions').insertOne({
        conversion_id: 7502,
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
        raw: { original_conversion_status: 'pending' },
        hold_keep: {
          at: new Date('2026-11-05T02:00:00.000Z'),
          by: FIRST.label,
          note: REASON,
        },
        createdAt: new Date(Date.now() - 2 * DAY_MS),
      });
      const realIngest = lifecycle.ingest.bind(lifecycle);
      const spy = jest
        .spyOn(lifecycle, 'ingest')
        .mockImplementationOnce(async (...args) => {
          await connection.collection('conversions').updateOne(
            { conversion_id: 7502 },
            {
              $set: {
                'hold_keep.note_change': {
                  note: NOTE_ONE,
                  by: SECOND.label,
                  at: new Date(),
                },
                'hold_keep.version': 1,
              },
            },
          );
          return realIngest(...args);
        });
      try {
        await expect(
          ingest.attachClaimMemberToUnattributedConversion('7502', {
            userId: member.toHexString(),
            reviewedBy: 'ops@gogocash.co',
            reason: 'Member missing-order claim for this order',
            idempotencyKey: key(),
            verifyStateHash: () => true,
            audit: async () => undefined,
          }),
        ).resolves.toMatchObject({ attached: true });
      } finally {
        spy.mockRestore();
      }
      const row = await stored(7502);
      expect(row?.attribution_source).toBe('member_claim');
      expect(row?.hold_keep).toMatchObject({
        note: REASON,
        note_change: { note: NOTE_ONE, by: SECOND.label },
        version: 1,
      });
    });

    it('a note change whose write misses because the hold was released meanwhile says not_an_open_hold, and writes no audit entry (#5218 round 3 delta, Low 2)', async () => {
      await postback(7503);
      await keepOn(7503, FIRST, REASON);
      const realWrite = ingest.recordQuarantineKeepNote.bind(ingest);
      const spy = jest
        .spyOn(ingest, 'recordQuarantineKeepNote')
        .mockImplementationOnce(async (...args) => {
          await ingest.releaseQuarantinedAttribution('7503', {
            reviewedBy: 'table@gogocash.co',
          });
          return realWrite(...args);
        });
      try {
        await expect(keepOn(7503, SECOND, NOTE_ONE)).resolves.toMatchObject({
          kept: false,
          reason: 'not_an_open_hold',
          operation_status: 'refused',
        });
      } finally {
        spy.mockRestore();
      }
      expect(await keepNoteAudits(7503)).toBe(0);
      expect((await stored(7503))?.hold_keep?.note_change).toBeUndefined();
    });
  });
});
