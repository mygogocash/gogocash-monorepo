import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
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
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoMemberActivityAdapter } from './member-activity.mongo.adapter';
import {
  describeMemberActivityPortContract,
  type StoreKind,
} from './member-activity.port.contract';
import { MongoMemberMessagesAdapter } from './member-messages.mongo.adapter';

/**
 * #6402 Part 7: the member page ports on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed obeys
 * the unique ones. `offers` has no model here: the timeline only joins it by
 * name. The broken ports run on a second database in which every collection
 * the adapters reach, `offers` included, is a view under its real name that
 * fails every read.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type ModelKind = Exclude<StoreKind, 'offers'>;

const SCHEMAS: Array<[ModelKind, string, Schema]> = [
  ['users', User.name, UserSchema],
  ['myCashback', UserMyCashback.name, UserMyCashbackSchema],
  ['withdraws', Withdraw.name, WithdrawSchema],
  ['conversions', Conversion.name, ConversionSchema],
  ['adjustments', WalletAdjustment.name, WalletAdjustmentSchema],
  ['points', Point.name, PointSchema],
  ['feeRates', FeeRate.name, FeeRateSchema],
  ['deliveries', NotificationDelivery.name, NotificationDeliverySchema],
];

type Models = Record<ModelKind, Model<any>>;

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    SCHEMAS.map(([kind, name, schema]) => [
      kind,
      connection.model(name, schema),
    ]),
  ) as unknown as Models;
}

const activityOn = (models: Models) =>
  new MongoMemberActivityAdapter(
    models.users,
    models.myCashback,
    models.withdraws,
    models.conversions,
    models.adjustments,
    models.points,
    models.feeRates,
  );

const messagesOn = (models: Models) =>
  new MongoMemberMessagesAdapter(models.deliveries);

describeLocalMongo(
  'the member page ports on a real MongoDB (#6402 Part 7)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_member_activity_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: StoreKind): string =>
      kind === 'offers' ? 'offers' : models[kind].collection.collectionName;
    const KINDS: StoreKind[] = [...SCHEMAS.map(([kind]) => kind), 'offers'];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const [kind] of SCHEMAS) {
        await models[kind].createCollection();
        await models[kind].createIndexes();
      }
      await connection.db!.createCollection('offers');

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

    describeMemberActivityPortContract('MongoDB', () => ({
      activity: () => activityOn(models),
      messages: () => messagesOn(models),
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
      brokenActivity: () => activityOn(brokenModels),
      brokenMessages: () => messagesOn(brokenModels),
    }));

    it('reads the collections the services always read, the join included', () => {
      expect(KINDS.map(collectionOf)).toEqual([
        'users',
        'usermycashbacks',
        'withdraws',
        'conversions',
        'walletadjustments',
        'points',
        'feerates',
        'notificationdeliveries',
        'offers',
      ]);
    });
  },
);
