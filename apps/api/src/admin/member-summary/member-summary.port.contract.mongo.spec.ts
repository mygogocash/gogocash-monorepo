import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoMemberSummaryAdapter } from './member-summary.mongo.adapter';
import {
  describeMemberSummaryPortContract,
  type MemberSummaryStoreKind,
} from './member-summary.port.contract';

/**
 * #6402 Part 6: the member summary port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed obeys
 * the unique ones. The broken port runs on a second database in which each
 * collection is a view under its real name that fails every read. The
 * collection names are pinned here too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = { conversions: Model<Conversion>; withdraws: Model<Withdraw> };

function modelsOn(connection: Connection): Models {
  return {
    conversions: connection.model(Conversion.name, ConversionSchema),
    withdraws: connection.model(Withdraw.name, WithdrawSchema),
  };
}

const adapterOn = (models: Models) =>
  new MongoMemberSummaryAdapter(models.conversions, models.withdraws);

const KINDS: MemberSummaryStoreKind[] = ['conversions', 'withdraws'];

describeLocalMongo(
  'MongoMemberSummaryAdapter on a real MongoDB (#6402 Part 6)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_member_summary_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: MemberSummaryStoreKind): string =>
      models[kind].collection.collectionName;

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

    describeMemberSummaryPortContract('MongoDB', () => ({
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

    it('reads the collections the summary always read', () => {
      expect(KINDS.map(collectionOf)).toEqual(['conversions', 'withdraws']);
    });
  },
);
