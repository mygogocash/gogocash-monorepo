import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import {
  Conversion,
  ConversionSchema,
} from '../withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from '../withdraw/schemas/withdraw.schema';

import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import {
  describeSupportInboxMemberRecordsPortContract,
  type StoredMemberRecordFixture,
} from './support-inbox-member-records.port.contract';
import { storedMemberRecordRow } from './testing/fake-support-inbox-member-records-store';

/**
 * #6468 Part 10b: the support inbox member-records port on a REAL MongoDB
 * replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`). Records are written with the raw driver, so a
 * value of another type is stored as it is, and read through the real
 * schemas, so Mongoose casts the filters as it does in production.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoSupportInboxMemberRecordsAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_inbox_member_records_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let missingOrders: Model<MissionOrder>;
    let withdraws: Model<Withdraw>;
    let conversions: Model<Conversion>;
    let brokenMissingOrders: Model<MissionOrder>;
    let brokenWithdraws: Model<Withdraw>;
    let brokenConversions: Model<Conversion>;

    /** A model of `schema` over a view whose every read fails. */
    async function failingModel<T>(
      name: string,
      schema: mongoose.Schema,
    ): Promise<Model<T>> {
      const source = `${name.toLowerCase()}_failing_source`;
      const view = `${name.toLowerCase()}_failing`;
      await connection.db!.createCollection(source);
      await createFailingView(connection, source, view);
      const failingSchema = schema.clone();
      failingSchema.set('collection', view);
      return connection.model(
        `${name}Failing`,
        failingSchema,
        view,
      ) as unknown as Model<T>;
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      missingOrders = connection.model<MissionOrder>(
        MissionOrder.name,
        MissionOrderSchema,
      );
      withdraws = connection.model<Withdraw>(Withdraw.name, WithdrawSchema);
      conversions = connection.model<Conversion>(
        Conversion.name,
        ConversionSchema,
      );
      for (const model of [missingOrders, withdraws, conversions]) {
        await model.createCollection();
      }
      brokenMissingOrders = await failingModel<MissionOrder>(
        MissionOrder.name,
        MissionOrderSchema,
      );
      brokenWithdraws = await failingModel<Withdraw>(
        Withdraw.name,
        WithdrawSchema,
      );
      brokenConversions = await failingModel<Conversion>(
        Conversion.name,
        ConversionSchema,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (
      model: Model<unknown>,
      row: StoredMemberRecordFixture,
    ) => {
      await connection
        .collection(model.collection.name)
        .insertOne({ ...storedMemberRecordRow(row), __v: 0 });
    };

    describeSupportInboxMemberRecordsPortContract('MongoDB', () => ({
      port: () =>
        new MongoSupportInboxMemberRecordsAdapter(
          missingOrders,
          withdraws,
          conversions,
        ),
      reset: async () => {
        for (const model of [missingOrders, withdraws, conversions]) {
          await connection.collection(model.collection.name).deleteMany({});
        }
      },
      storeClaim: (row) => insert(missingOrders as Model<unknown>, row),
      storeWithdrawal: (row) => insert(withdraws as Model<unknown>, row),
      storeConversion: (row) => insert(conversions as Model<unknown>, row),
      brokenPort: () =>
        new MongoSupportInboxMemberRecordsAdapter(
          brokenMissingOrders,
          brokenWithdraws,
          brokenConversions,
        ),
    }));

    it('reads the collections the services always read', () => {
      expect(missingOrders.collection.name).toBe('missionorders');
      expect(withdraws.collection.name).toBe('withdraws');
      expect(conversions.collection.name).toBe('conversions');
    });
  },
);
