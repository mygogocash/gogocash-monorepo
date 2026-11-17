import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { TrackingTap, TrackingTapSchema } from './schemas/tracking-tap.schema';
import { MongoTrackingTapAdapter } from './tracking-tap.mongo.adapter';
import { describeTrackingTapPortContract } from './tracking-tap.port.contract';

/**
 * #6398 Part 1: the tracking-tap port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoTrackingTapAdapter on a real MongoDB (#6398)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_tracking_tap_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let taps: Model<TrackingTap>;
  let broken: Model<TrackingTap>;
  let offers: Model<Offer>;
  let brokenOffers: Model<Offer>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    taps = connection.model(TrackingTap.name, TrackingTapSchema) as never;
    await taps.createCollection();
    await createFailingView(
      connection,
      taps.collection.name,
      'tracking_taps_failing',
    );
    broken = connection.model(
      `${TrackingTap.name}Failing`,
      TrackingTapSchema,
      'tracking_taps_failing',
    ) as never;
    offers = connection.model(Offer.name, OfferSchema) as never;
    await offers.createCollection();
    await createFailingView(
      connection,
      offers.collection.name,
      'offers_failing',
    );
    brokenOffers = connection.model(
      `${Offer.name}Failing`,
      OfferSchema,
      'offers_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeTrackingTapPortContract('MongoDB', () => ({
    port: () => new MongoTrackingTapAdapter(taps, offers),
    reset: async () => {
      await taps.deleteMany({});
      await offers.deleteMany({});
    },
    stored: async () =>
      (await connection
        .collection(taps.collection.name)
        .find()
        .toArray()) as Array<Record<string, unknown>>,
    seed: async (rows) => {
      await connection.collection(taps.collection.name).insertMany(rows);
    },
    seedOffers: async (rows) => {
      await connection.collection(offers.collection.name).insertMany(rows);
    },
    brokenPort: () => new MongoTrackingTapAdapter(broken, brokenOffers),
  }));

  it('keeps the tap collection name', () => {
    expect(taps.collection.name).toBe('tracking_taps');
  });
});
