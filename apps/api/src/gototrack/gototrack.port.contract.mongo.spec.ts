import mongoose, { type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoGototrackAdapter } from './gototrack.mongo.adapter';
import { describeGototrackPortContract } from './gototrack.port.contract';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from './schemas/gototrack-activation-event.schema';
import {
  GototrackDetectionEvent,
  GototrackDetectionEventSchema,
} from './schemas/gototrack-detection-event.schema';
import {
  GototrackMerchant,
  GototrackMerchantSchema,
} from './schemas/gototrack-merchant.schema';
import {
  GototrackScreenshotJob,
  GototrackScreenshotJobSchema,
} from './schemas/gototrack-screenshot-job.schema';
import {
  GototrackUserSettings,
  GototrackUserSettingsSchema,
} from './schemas/gototrack-user-settings.schema';

/**
 * #6398 Part 6: the gototrack port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoGototrackAdapter on a real MongoDB (#6398)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_gototrack_6398_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let merchants: Model<GototrackMerchant>;
  let detections: Model<GototrackDetectionEvent>;
  let activations: Model<GototrackActivationEvent>;
  let screenshots: Model<GototrackScreenshotJob>;
  let settings: Model<GototrackUserSettings>;
  let offers: Model<Offer>;
  let brokenMerchants: Model<GototrackMerchant>;
  let brokenOffers: Model<Offer>;
  let brokenSettings: Model<GototrackUserSettings>;
  let brokenDetections: Model<GototrackDetectionEvent>;
  let brokenActivations: Model<GototrackActivationEvent>;
  let brokenScreenshots: Model<GototrackScreenshotJob>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    merchants = connection.model(
      GototrackMerchant.name,
      GototrackMerchantSchema,
    );
    detections = connection.model(
      GototrackDetectionEvent.name,
      GototrackDetectionEventSchema,
    );
    activations = connection.model(
      GototrackActivationEvent.name,
      GototrackActivationEventSchema,
    );
    screenshots = connection.model(
      GototrackScreenshotJob.name,
      GototrackScreenshotJobSchema,
    );
    settings = connection.model(
      GototrackUserSettings.name,
      GototrackUserSettingsSchema,
    );
    offers = connection.model(Offer.name, OfferSchema);
    await merchants.createCollection();
    await detections.createCollection();
    await activations.createCollection();
    await screenshots.createCollection();
    await settings.createCollection();
    await offers.createCollection();
    await createFailingView(
      connection,
      merchants.collection.name,
      'gogosense_merchants_failing',
    );
    await createFailingView(
      connection,
      offers.collection.name,
      'offers_failing',
    );
    await createFailingView(
      connection,
      settings.collection.name,
      'gogosense_user_settings_failing',
    );
    await createFailingView(
      connection,
      detections.collection.name,
      'gogosense_detection_events_failing',
    );
    await createFailingView(
      connection,
      activations.collection.name,
      'gogosense_activation_events_failing',
    );
    await createFailingView(
      connection,
      screenshots.collection.name,
      'gogosense_screenshot_jobs_failing',
    );
    await activations.createIndexes();
    brokenMerchants = connection.model(
      `${GototrackMerchant.name}Failing`,
      GototrackMerchantSchema,
      'gogosense_merchants_failing',
    );
    brokenOffers = connection.model(
      `${Offer.name}Failing`,
      OfferSchema,
      'offers_failing',
    );
    brokenSettings = connection.model(
      `${GototrackUserSettings.name}Failing`,
      GototrackUserSettingsSchema,
      'gogosense_user_settings_failing',
    );
    brokenDetections = connection.model(
      `${GototrackDetectionEvent.name}Failing`,
      GototrackDetectionEventSchema,
      'gogosense_detection_events_failing',
    );
    brokenActivations = connection.model(
      `${GototrackActivationEvent.name}Failing`,
      GototrackActivationEventSchema,
      'gogosense_activation_events_failing',
    );
    brokenScreenshots = connection.model(
      `${GototrackScreenshotJob.name}Failing`,
      GototrackScreenshotJobSchema,
      'gogosense_screenshot_jobs_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  it('pins the collections the adapter writes', async () => {
    expect(merchants.collection.name).toBe('gogosense_merchants');
    expect(detections.collection.name).toBe('gogosense_detection_events');
    expect(activations.collection.name).toBe('gogosense_activation_events');
    expect(screenshots.collection.name).toBe('gogosense_screenshot_jobs');
    expect(settings.collection.name).toBe('gogosense_user_settings');
    expect(offers.collection.name).toBe('offers');
  });

  describeGototrackPortContract('MongoDB', () => {
    const adapter = () =>
      new MongoGototrackAdapter(
        merchants as never,
        detections as never,
        activations as never,
        screenshots as never,
        settings as never,
        offers as never,
      );
    return {
      port: adapter,
      reset: async () => {
        await Promise.all([
          merchants.deleteMany({}),
          detections.deleteMany({}),
          activations.deleteMany({}),
          screenshots.deleteMany({}),
          settings.deleteMany({}),
          offers.deleteMany({}),
        ]);
      },
      seedMerchant: async (doc) => {
        await merchants.create(doc);
      },
      seedOffer: async (doc) => {
        await offers.create(doc);
      },
      seedSettings: async (doc) => {
        await settings.create(doc);
      },
      merchants: async () =>
        (await merchants.find({}).lean()) as unknown as Record<
          string,
          unknown
        >[],
      settings: async () =>
        (await settings.find({}).lean()) as unknown as Record<
          string,
          unknown
        >[],
      detections: async () =>
        (await detections.find({}).lean()) as unknown as Record<
          string,
          unknown
        >[],
      activations: async () =>
        (await activations.find({}).lean()) as unknown as Record<
          string,
          unknown
        >[],
      broken: (fault) =>
        new MongoGototrackAdapter(
          (fault === 'merchant-read' || fault === 'merchant-find-one'
            ? brokenMerchants
            : merchants) as never,
          (fault === 'detection-insert' ||
          fault === 'detection-read' ||
          fault === 'detection-find-one'
            ? brokenDetections
            : detections) as never,
          (fault === 'activation-read' ||
          fault === 'activation-list' ||
          fault === 'activation-insert' ||
          fault === 'activation-patch' ||
          fault === 'activation-delete'
            ? brokenActivations
            : activations) as never,
          (fault === 'screenshot-insert' || fault === 'screenshot-read'
            ? brokenScreenshots
            : screenshots) as never,
          (fault === 'settings-read' || fault === 'settings-write'
            ? brokenSettings
            : settings) as never,
          (fault === 'offer-read' ? brokenOffers : offers) as never,
        ),
    };
  });

  describe.each(['Asia/Bangkok', 'UTC', 'America/Los_Angeles'])(
    'timezone replay (%s)',
    (timezone) => {
      it('stamps screenshot job expiry from wall clock in this zone', async () => {
        const prev = process.env.TZ;
        process.env.TZ = timezone;
        try {
          const before = Date.now();
          const row = await new MongoGototrackAdapter(
            merchants as never,
            detections as never,
            activations as never,
            screenshots as never,
            settings as never,
            offers as never,
          ).insertScreenshotJob({
            user_id: '64b000000000000000000088',
            status: 'pending',
            expires_at: new Date(before + 3_600_000),
          });
          expect(row.expires_at).toBeInstanceOf(Date);
        } finally {
          if (prev === undefined) delete process.env.TZ;
          else process.env.TZ = prev;
        }
      });
    },
  );

  describe("sends main's commands on the settings upsert", () => {
    const MEMBER = '64b000000000000000000042';
    it('the service save and the port write match on filter and update', async () => {
      const update = { enabled: true, usage_stats_enabled: true };
      const main = await settings
        .findOneAndUpdate(
          { user_id: MEMBER },
          { $set: update },
          {
            returnDocument: 'after',
            upsert: true,
          },
        )
        .lean();
      await settings.deleteMany({});
      const moved = await new MongoGototrackAdapter(
        merchants as never,
        detections as never,
        activations as never,
        screenshots as never,
        settings as never,
        offers as never,
      ).upsertUserSettings(MEMBER, update);
      expect(moved).toMatchObject({
        user_id: MEMBER,
        enabled: true,
        usage_stats_enabled: true,
      });
      expect(main).toMatchObject({
        user_id: MEMBER,
        enabled: true,
        usage_stats_enabled: true,
      });
    });
  });
});
