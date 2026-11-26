import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';
import {
  describeMissingOrdersPortContract,
  type MissingOrdersContractHarness,
} from './missing-orders.port.contract';

/**
 * #6402 Part 33: the missing-orders port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The models are
 * the schemas' own, on a connection that neither builds indexes nor creates
 * collections by itself; the claims' unique fences are created from the
 * schema. Rows go in through the driver, as given. The broken store is a view
 * over each collection that fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MissingOrdersPort on a real MongoDB (#6402 Part 33)',
  () => {
    jest.setTimeout(120_000);
    const database = `missing_orders_port_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let claims: Model<MissionOrder>;
    let offers: Model<Offer>;
    let users: Model<User>;
    let conversions: Model<Conversion>;
    let feeRates: Model<FeeRate>;
    let broken: Model<unknown>[];
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      claims = connection.model(MissionOrder.name, MissionOrderSchema);
      offers = connection.model(Offer.name, OfferSchema);
      users = connection.model(User.name, UserSchema);
      conversions = connection.model(Conversion.name, ConversionSchema);
      feeRates = connection.model(FeeRate.name, FeeRateSchema);
      const models = [
        claims,
        offers,
        users,
        conversions,
        feeRates,
      ] as Model<unknown>[];
      for (const model of models) await model.createCollection();
      await claims.createIndexes();
      broken = [];
      for (const model of models) {
        const name = `${model.collection.name}_failing`;
        await createFailingView(connection, model.collection.name, name);
        broken.push(
          connection.model(`${model.modelName}Failing`, model.schema, name),
        );
      }
      const [brokenClaims, , brokenUsers, , brokenFees] = broken;
      const sample = async (run: () => Promise<unknown>) => {
        const error = await run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      await sample(() => brokenClaims.find().lean().exec());
      await sample(() => brokenClaims.countDocuments({}).exec());
      await sample(async () => brokenClaims.aggregate([{ $match: {} }]));
      await sample(() => brokenUsers.findOne().select('_id').lean().exec());
      await sample(() => brokenFees.findOne().lean().exec());
      const session = await connection.startSession();
      try {
        await sample(() =>
          session.withTransaction(() =>
            brokenClaims
              .findOneAndUpdate(
                { status: 'pending' },
                { $set: { status: 'under_review' } },
                { returnDocument: 'after', session },
              )
              .lean()
              .exec(),
          ),
        );
      } finally {
        await session.endSession();
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const harness = (): MissingOrdersContractHarness => ({
      port: () =>
        new MongoMissingOrdersAdapter(
          claims,
          offers,
          users,
          conversions,
          feeRates,
        ),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const model of [
          claims,
          offers,
          users,
          conversions,
          feeRates,
        ] as Model<unknown>[]) {
          await model.collection.deleteMany({});
        }
      },
      insert: async (rows) => {
        const into = async (model: Model<unknown>, list?: object[]) => {
          if (list?.length) {
            await model.collection.insertMany(
              list.map((row) => ({ ...row })) as never[],
            );
          }
        };
        await into(claims as Model<unknown>, rows.claims);
        await into(users as Model<unknown>, rows.members);
        await into(offers as Model<unknown>, rows.offers);
        await into(conversions as Model<unknown>, rows.conversions);
        await into(feeRates as Model<unknown>, rows.feeRates);
      },
      storedClaims: async () =>
        (await claims.collection.find().toArray()) as unknown as Record<
          string,
          unknown
        >[],
      idOf: (hex) => new Types.ObjectId(hex),
      hexOf: (id) => (id as Types.ObjectId).toHexString(),
      brokenPort: () =>
        new MongoMissingOrdersAdapter(
          ...(broken as [never, never, never, never, never]),
        ),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    });

    describeMissingOrdersPortContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      it('reads and writes the collections the schemas name', () => {
        expect(
          [claims, offers, users, conversions, feeRates].map(
            (model) => model.collection.name,
          ),
        ).toEqual([
          'missionorders',
          'offers',
          'users',
          'conversions',
          'feerates',
        ]);
      });
    });
  },
);
