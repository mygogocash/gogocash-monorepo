import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';

import { MongoAdminGoGoPassAdapter } from './admin-gogopass.mongo.adapter';
import {
  describeAdminGoGoPassPortContract,
  type StoreKind,
} from './admin-gogopass.port.contract';

/**
 * #6402 Part 9b: the GoGoPass port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed obeys
 * the unique ones (one membership per member, one waiver per slot and month).
 * The broken port runs on a second database in which every collection the
 * adapter reaches, `users` for the join included, is a view under its real
 * name that fails every read.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  membership: Model<Membership>;
  user: Model<User>;
  redemption: Model<GoGoPassBenefitRedemption>;
  point: Model<Point>;
};

const SCHEMAS: Array<[keyof Models, string, Schema]> = [
  ['membership', Membership.name, MembershipSchema],
  ['user', User.name, UserSchema],
  [
    'redemption',
    GoGoPassBenefitRedemption.name,
    GoGoPassBenefitRedemptionSchema,
  ],
  ['point', Point.name, PointSchema],
];

const MODEL_OF: Record<StoreKind, keyof Models> = {
  memberships: 'membership',
  accounts: 'user',
  waivers: 'redemption',
  points: 'point',
};
const KINDS = Object.keys(MODEL_OF) as StoreKind[];

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    SCHEMAS.map(([field, name, schema]) => [
      field,
      connection.model(name, schema),
    ]),
  ) as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoAdminGoGoPassAdapter(
    models.membership,
    models.redemption,
    models.point,
  );

describeLocalMongo(
  'MongoAdminGoGoPassAdapter on a real MongoDB (#6402 Part 9b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_gogopass_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: StoreKind): string =>
      models[MODEL_OF[kind]].collection.collectionName;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const [field] of SCHEMAS) {
        await models[field].createCollection();
        await models[field].createIndexes();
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

    describeAdminGoGoPassPortContract('MongoDB', () => ({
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

    it('reads the collections the service always read, the join included', () => {
      expect(KINDS.map(collectionOf)).toEqual([
        'memberships',
        'users',
        'gogopass_benefit_redemptions',
        'points',
      ]);
    });
  },
);
