import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from 'src/offer/schemas/favorite-offer.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoDashboardEngagementAdapter } from './dashboard-engagement.mongo.adapter';
import {
  describeDashboardEngagementPortContract,
  type DashboardEngagementStoreKind,
} from './dashboard-engagement.port.contract';

/**
 * #6402 Part 11b: the dashboard engagement port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed obeys
 * the unique ones (an offer is unique per source and offer id). The broken
 * port runs on a second database in which every collection the adapter reads
 * is a view under its real name that fails every read.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SCHEMAS: Array<[DashboardEngagementStoreKind, string, Schema]> = [
  ['quests', Quest.name, QuestSchema],
  ['deeplinks', Deeplink.name, DeeplinkSchema],
  ['offers', Offer.name, OfferSchema],
  ['favoriteOffers', FavoriteOffer.name, FavoriteOfferSchema],
  ['points', Point.name, PointSchema],
];

type Models = Record<DashboardEngagementStoreKind, Model<any>>;

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    SCHEMAS.map(([kind, name, schema]) => [
      kind,
      connection.model(name, schema),
    ]),
  ) as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoDashboardEngagementAdapter(
    models.quests,
    models.deeplinks,
    models.offers,
    models.favoriteOffers,
    models.points,
  );

describeLocalMongo(
  'the dashboard engagement port on a real MongoDB (#6402 Part 11b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_dashboard_engagement_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: DashboardEngagementStoreKind): string =>
      models[kind].collection.collectionName;
    const KINDS = SCHEMAS.map(([kind]) => kind);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const kind of KINDS) {
        await models[kind].createCollection();
        await models[kind].createIndexes();
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const kind of KINDS) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          collectionOf(kind),
        );
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeDashboardEngagementPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        for (const kind of KINDS) {
          await connection.collection(collectionOf(kind)).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(collectionOf(kind))
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('reads the collections the dashboard always read', () => {
      expect(KINDS.map(collectionOf)).toEqual([
        'quests',
        'deeplinks',
        'offers',
        'favoriteoffers',
        'points',
      ]);
    });
  },
);
