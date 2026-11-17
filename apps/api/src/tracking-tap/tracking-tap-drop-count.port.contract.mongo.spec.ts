import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { TrackingTap, TrackingTapSchema } from './schemas/tracking-tap.schema';
import { MongoTrackingTapDropCountAdapter } from './tracking-tap-drop-count.mongo.adapter';
import { describeTrackingTapDropCountPortContract } from './tracking-tap-drop-count.port.contract';

/**
 * #6398 Part 1: the dropped-tap count port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The adapter reaches the collection through the tap model's connection, so
 * the failing store is a second database where the collection is a failing
 * view.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoTrackingTapDropCountAdapter on a real MongoDB (#6398)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_tap_drops_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let taps: Model<TrackingTap>;
    let brokenTaps: Model<TrackingTap>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      taps = connection.model(TrackingTap.name, TrackingTapSchema) as never;
      brokenConnection = connection.useDb(`${database}_broken`);
      await brokenConnection.createCollection('tracking_tap_drop_counts_rows');
      await createFailingView(
        brokenConnection,
        'tracking_tap_drop_counts_rows',
        'tracking_tap_drop_counts',
      );
      brokenTaps = brokenConnection.model(
        TrackingTap.name,
        TrackingTapSchema,
      ) as never;
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeTrackingTapDropCountPortContract('MongoDB', () => ({
      port: () => new MongoTrackingTapDropCountAdapter(taps),
      reset: async () => {
        await connection.collection('tracking_tap_drop_counts').deleteMany({});
      },
      stored: async () => {
        const rows = await connection
          .collection('tracking_tap_drop_counts')
          .find()
          .toArray();
        return rows.map((row) => ({
          day: String(row._id),
          count: row.count as number,
          updatedAt: row.updated_at as Date,
        }));
      },
      brokenPort: () => new MongoTrackingTapDropCountAdapter(brokenTaps),
    }));

    it('keeps the drop count collection name, which the daily report reads', async () => {
      await new MongoTrackingTapDropCountAdapter(taps).addToDay(
        '2026-11-15',
        1,
        new Date('2026-11-15T05:00:00.000Z'),
      );
      const names = (await connection.db!.listCollections().toArray()).map(
        (entry) => entry.name,
      );
      expect(names).toContain('tracking_tap_drop_counts');
    });
  },
);
