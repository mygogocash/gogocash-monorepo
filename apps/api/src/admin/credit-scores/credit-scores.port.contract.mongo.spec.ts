import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Membership,
  MembershipSchema,
} from '../membership/schemas/membership.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoCreditScoresAdapter } from './credit-scores.mongo.adapter';
import {
  describeCreditScoresPortContract,
  type StoreKind,
} from './credit-scores.port.contract';
import {
  CreditScoreAudit,
  CreditScoreAuditSchema,
} from './schemas/credit-score-audit.schema';
import {
  CreditScoreConfig,
  CreditScoreConfigSchema,
} from './schemas/credit-score-config.schema';

/**
 * #6402 Parts 23a and 23b: the credit-score port on a REAL MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run
 * test:mongo`).
 *
 * The collections are made with the schemas' own indexes (the memberships'
 * one-per-member index included). The broken port runs on a second database
 * in which every collection the adapter reaches is a view under its real
 * name, which fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  user: Model<User>;
  config: Model<CreditScoreConfig>;
  audit: Model<CreditScoreAudit>;
  conversion: Model<Conversion>;
  membership: Model<Membership>;
};

const SCHEMAS: Array<[keyof Models, string, Schema]> = [
  ['user', User.name, UserSchema],
  ['config', CreditScoreConfig.name, CreditScoreConfigSchema],
  ['audit', CreditScoreAudit.name, CreditScoreAuditSchema],
  ['conversion', Conversion.name, ConversionSchema],
  ['membership', Membership.name, MembershipSchema],
];

const MODEL_OF: Record<StoreKind, keyof Models> = {
  members: 'user',
  configs: 'config',
  scoreChanges: 'audit',
  conversions: 'conversion',
  memberships: 'membership',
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
  new MongoCreditScoresAdapter(
    models.user,
    models.config,
    models.audit,
    models.conversion,
    models.membership,
  );

describeLocalMongo(
  'MongoCreditScoresAdapter on a real MongoDB (#6402 Parts 23a and 23b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_credit_scores_${process.pid}_${Date.now()}`;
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
    }, 120_000);

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCreditScoresPortContract('MongoDB', () => ({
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
      rows: (kind) =>
        connection
          .collection(collectionOf(kind))
          .find({}, { sort: { $natural: 1 } })
          .toArray() as never,
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('reads the collections the service always read', () => {
      expect(KINDS.map(collectionOf)).toEqual([
        'users',
        'creditscoreconfigs',
        'creditscoreaudits',
        'conversions',
        'memberships',
      ]);
    });
  },
);
