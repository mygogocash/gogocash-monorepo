import mongoose, { Connection, Model, Types } from 'mongoose';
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
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { buildApprovedUserConversionsFilter } from 'src/withdraw/conversion-user-id.util';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { ConversionIngestService } from './conversion-ingest.service';
import { FlaggedProgrammeHoldService } from './flagged-programme-hold.service';
import { CAP_CURRENCY_MISMATCH_REASON } from './postback-attribution';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

/*
 * #5438 slice 2 against a REAL Mongo, on the writer production runs today
 * (the lifecycle's legacy path). The unit specs fake the catalogue read and
 * the store, so only this suite shows that the program read finds an Involve
 * row with no source, that a cap Mongoose would keep as text is no cap, that
 * the Conversion schema keeps the hold time it writes, and that a held
 * purchase stays out of the withdrawable balance through a later partner
 * approval. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI; runs in its
 * own database, dropped in afterAll. Run it with `npm run test:mongo -w
 * gogocash-api -- src/involve/conversion-ingest.cap-currency-hold.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SWITCH = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';

describeLocalMongo(
  'cap-currency purchase hold (local Mongo, #5438 slice 2)',
  () => {
    jest.setTimeout(60_000);
    const databaseName = `gogocash_cap_currency_hold_${process.pid}_${Date.now()}`;
    const DAY_MS = 24 * 60 * 60 * 1000;
    const userId = new Types.ObjectId();
    let connection: Connection;
    let conversionModel: Model<Conversion>;
    let ingest: ConversionIngestService;
    let previousSwitch: string | undefined;

    const withdrawable = () =>
      conversionModel.countDocuments(
        buildApprovedUserConversionsFilter(userId),
      );

    const stored = (conversionId: number) =>
      conversionModel
        .findOne({ conversion_id: conversionId })
        .lean<Record<string, unknown>>();

    const pull = (
      conversionId: number,
      offerId: number,
      over: Record<string, unknown> = {},
    ) =>
      ingest.upsertFromAuthoritativePull(
        {
          conversion_id: conversionId,
          offer_id: offerId,
          merchant_id: offerId * 10,
          offer_name: `Shop ${offerId}`,
          conversion_status: 'pending',
          datetime_conversion: new Date(Date.now() - 2 * DAY_MS),
          currency: 'USD',
          sale_amount: 100,
          payout: 3,
          aff_sub1: `user_id:${userId.toHexString()}`,
          ...over,
        },
        'involve',
      );

    beforeAll(async () => {
      previousSwitch = process.env[SWITCH];
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
      conversionModel = connection.model(Conversion.name, ConversionSchema);
      const offerModel = connection.model(Offer.name, OfferSchema);
      const deeplinkModel = connection.model(Deeplink.name, DeeplinkSchema);
      const userModel = connection.model(User.name, UserSchema);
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
        // analytics, notifications, activationEventModel, provisionalScore,
        // sponsorAttribution, trackingTaps, partnerNotices, rejectionReasons,
        // feeRateModel, walletAdjustmentModel, brandTermsVersionModel.
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new FlaggedProgrammeHoldService(offerModel as never),
      );
      await conversionModel.createIndexes();
      // Raw inserts, so a cap Mongoose would cast or drop is stored as given.
      await connection.collection('offers').insertMany([
        // A THB program with a Max cap (500 THB).
        {
          source: 'involve',
          offer_id: 54381,
          merchant_id: 543810,
          currency: 'THB',
          max_cap: 500,
        },
        // A legacy row with no source and an upsize Max cap alone.
        {
          offer_id: 54382,
          merchant_id: 543820,
          currency: 'THB',
          max_cap: 0,
          upsize_max_cap: 300,
        },
        // A cap stored as text is no cap.
        {
          source: 'involve',
          offer_id: 54383,
          merchant_id: 543830,
          currency: 'THB',
          max_cap: '500',
        },
      ]);
      await connection.collection('deeplinks').insertMany(
        [54381, 54382, 54383].map((offerId) => ({
          source: 'involve',
          user_id: userId,
          offer_id: offerId,
          merchant_id: offerId * 10,
          createdAt: new Date(Date.now() - 30 * DAY_MS),
        })),
      );
    });

    afterAll(async () => {
      if (previousSwitch === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = previousSwitch;
      await connection?.dropDatabase();
      await connection?.close();
    });

    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    it('holds a new USD purchase on a capped THB program, keeps the hold time, and keeps it out of the balance through a later approval', async () => {
      await pull(5438001, 54381);

      const held = await stored(5438001);
      expect(held).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: CAP_CURRENCY_MISMATCH_REASON,
        currency: 'USD',
      });
      expect(held?.cap_currency_held_at).toBeInstanceOf(Date);

      await pull(5438001, 54381, { conversion_status: 'approved' });

      const after = await stored(5438001);
      expect(after).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: CAP_CURRENCY_MISMATCH_REASON,
        raw: expect.objectContaining({
          original_conversion_status: 'approved',
        }),
      });
      expect(after?.cap_currency_held_at).toEqual(held?.cap_currency_held_at);
      expect(await withdrawable()).toBe(0);
    });

    it('reads a legacy Involve row with no source, and counts its upsize Max cap alone', async () => {
      await pull(5438002, 54382);

      expect(await stored(5438002)).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: CAP_CURRENCY_MISMATCH_REASON,
      });
    });

    it('stores a THB purchase on the capped THB program, and a USD purchase on a program whose cap is text, as sent', async () => {
      await pull(5438003, 54381, {
        currency: 'THB',
        conversion_status: 'approved',
      });
      await pull(5438004, 54383, { conversion_status: 'approved' });

      for (const id of [5438003, 5438004]) {
        const row = await stored(id);
        expect(row).toMatchObject({ conversion_status: 'approved' });
        expect(row).not.toHaveProperty('cap_currency_held_at');
      }
      expect(await withdrawable()).toBe(2);
    });

    it('with the switch off, stores the same USD purchase as today', async () => {
      delete process.env[SWITCH];

      await pull(5438005, 54381, { conversion_status: 'approved' });

      const row = await stored(5438005);
      expect(row).toMatchObject({ conversion_status: 'approved' });
      expect(row).not.toHaveProperty('cap_currency_held_at');
    });
  },
);
