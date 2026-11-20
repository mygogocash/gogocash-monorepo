import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoDashboardMembersAdapter } from './dashboard-members.mongo.adapter';
import {
  describeDashboardMembersPortContract,
  type DashboardMembersStoreKind,
} from './dashboard-members.port.contract';

/**
 * #6402 Part 10: the dashboard member port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed obeys
 * the unique ones. The broken port runs on a second database in which every
 * collection the adapter reads is a view under its real name that fails
 * every read.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SCHEMAS: Array<[DashboardMembersStoreKind, string, Schema]> = [
  ['users', User.name, UserSchema],
  ['myCashback', UserMyCashback.name, UserMyCashbackSchema],
  ['deeplinks', Deeplink.name, DeeplinkSchema],
  ['conversions', Conversion.name, ConversionSchema],
  ['points', Point.name, PointSchema],
  ['withdraws', Withdraw.name, WithdrawSchema],
];

type Models = Record<DashboardMembersStoreKind, Model<any>>;

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    SCHEMAS.map(([kind, name, schema]) => [
      kind,
      connection.model(name, schema),
    ]),
  ) as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoDashboardMembersAdapter(
    models.users,
    models.myCashback,
    models.deeplinks,
    models.conversions,
    models.points,
    models.withdraws,
  );

describeLocalMongo(
  'the dashboard member port on a real MongoDB (#6402 Part 10)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_dashboard_members_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: DashboardMembersStoreKind): string =>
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

    describeDashboardMembersPortContract('MongoDB', () => ({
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
        'users',
        'usermycashbacks',
        'deeplinks',
        'conversions',
        'points',
        'withdraws',
      ]);
    });
  },
);
