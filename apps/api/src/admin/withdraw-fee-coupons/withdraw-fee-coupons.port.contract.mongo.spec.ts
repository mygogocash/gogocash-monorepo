import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoWithdrawFeeCouponsAdapter } from './withdraw-fee-coupons.mongo.adapter';
import {
  describeWithdrawFeeCouponsPortContract,
  type WithdrawFeeCouponsContractHarness,
} from './withdraw-fee-coupons.port.contract';

/**
 * #6405 Part Q1a, PR B: the withdrawal fee coupon port's contract on a real
 * replica set (`npm run test:mongo -w gogocash-api`; skipped without one).
 * The models are the schemas' own, on a connection that neither builds
 * indexes nor creates collections by itself; the coupons' unique code fence
 * is built from the schema. Rows go in through the driver, as given, and are
 * read back the same way, with their stored types. The broken store is a
 * view over each collection that fails every read and refuses every write;
 * the slow store is a view whose every row costs 2.6 s of server time, so a
 * read of two rows passes the summary's 5 s limit.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const MS_PER_ROW = 2600;

describeLocalMongo(
  'WithdrawFeeCouponsPort on a real MongoDB (#6405 Part Q1a)',
  () => {
    jest.setTimeout(120_000);
    const database = `withdraw_fee_coupons_port_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let coupons: Model<WithdrawFeeCoupon>;
    let uses: Model<WithdrawFeeCouponRedemption>;
    let withdrawals: Model<Withdraw>;
    const broken: Record<string, Model<never>> = {};
    const slow: Record<string, Model<never>> = {};
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      coupons = connection.model(
        WithdrawFeeCoupon.name,
        WithdrawFeeCouponSchema,
      );
      uses = connection.model(
        WithdrawFeeCouponRedemption.name,
        WithdrawFeeCouponRedemptionSchema,
      );
      withdrawals = connection.model(Withdraw.name, WithdrawSchema);
      await coupons.createCollection();
      await coupons.createIndexes();
      await uses.createCollection();
      await withdrawals.createCollection();
      const models: Array<[string, Model<never>, mongoose.Schema]> = [
        [WithdrawFeeCoupon.name, coupons as never, WithdrawFeeCouponSchema],
        [
          WithdrawFeeCouponRedemption.name,
          uses as never,
          WithdrawFeeCouponRedemptionSchema,
        ],
        [Withdraw.name, withdrawals as never, WithdrawSchema],
      ];
      for (const [name, model, schema] of models) {
        const failing = `${model.collection.name}_failing`;
        const slowName = `${model.collection.name}_slow`;
        await createFailingView(connection, model.collection.name, failing);
        await createSlowView(
          connection,
          model.collection.name,
          slowName,
          MS_PER_ROW,
        );
        broken[name] = connection.model(
          `${name}Failing`,
          schema,
          failing,
        ) as unknown as Model<never>;
        slow[name] = connection.model(
          `${name}Slow`,
          schema,
          slowName,
        ) as unknown as Model<never>;
      }
      const sample = async (run: () => PromiseLike<unknown>) => {
        const error = await Promise.resolve(run()).then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      // Writes inside a transaction, on the driver's own session, so the
      // sample does not depend on the adapter under test.
      const inSession = async (
        work: (session: ClientSession) => Promise<unknown>,
      ) => {
        const session = await connection.startSession();
        try {
          await session.withTransaction(() => work(session));
        } finally {
          await session.endSession();
        }
      };
      const brokenCoupons = broken[WithdrawFeeCoupon.name];
      await sample(() => brokenCoupons.find({}).lean().exec());
      await sample(() => brokenCoupons.countDocuments({}).exec());
      await sample(() =>
        broken[WithdrawFeeCouponRedemption.name].find({}).lean().exec(),
      );
      await sample(() => broken[Withdraw.name].find({}).lean().exec());
      await sample(() =>
        inSession((session) =>
          brokenCoupons.create(
            [
              {
                code: 'SAMPLE',
                name: 'Sample',
                discount_mode: 'waive',
                start_at: new Date('2099-11-01T00:00:00.000Z'),
                end_at: new Date('2099-12-01T00:00:00.000Z'),
              },
            ] as never,
            { session },
          ),
        ),
      );
      await sample(() =>
        inSession(async (session) =>
          brokenCoupons.findById(new Types.ObjectId(), null, { session }),
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const withId = <T extends { _id: unknown }>(rows: T[]) =>
      rows.map((row) => ({
        ...row,
        _id: new Types.ObjectId(row._id as string),
      }));
    const insert = async (
      model: Model<never>,
      rows: Array<{ _id: unknown }>,
    ) => {
      if (rows.length === 0) return;
      await model.collection.insertMany(withId(rows) as never[]);
    };

    const harness = (): WithdrawFeeCouponsContractHarness => ({
      port: () =>
        new MongoWithdrawFeeCouponsAdapter(coupons, uses, withdrawals),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        await coupons.collection.deleteMany({});
        await uses.collection.deleteMany({});
        await withdrawals.collection.deleteMany({});
      },
      storeCoupons: (rows) => insert(coupons as never, rows),
      storeUses: (rows) => insert(uses as never, rows),
      storeWithdrawals: (rows) => insert(withdrawals as never, rows),
      storedCoupons: async () =>
        (await coupons.collection.find().toArray()) as Array<
          Record<string, unknown>
        >,
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () =>
        new MongoWithdrawFeeCouponsAdapter(
          broken[WithdrawFeeCoupon.name],
          broken[WithdrawFeeCouponRedemption.name],
          broken[Withdraw.name],
        ),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
      slowPort: async () =>
        new MongoWithdrawFeeCouponsAdapter(
          slow[WithdrawFeeCoupon.name],
          slow[WithdrawFeeCouponRedemption.name],
          slow[Withdraw.name],
        ),
      isTimeLimitError: isMaxTimeMSExpired,
    });

    describeWithdrawFeeCouponsPortContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      it('reads and writes the collection the schema names, the code behind a unique index', async () => {
        expect(coupons.collection.name).toBe('withdraw_fee_coupons');
        const indexes = await coupons.collection.indexes();
        expect(indexes.find((index) => index.key.code === 1)).toMatchObject({
          unique: true,
        });
      });

      it('rejects every summary read, before any read, when the adapter has no uses or withdrawals model', async () => {
        const find = jest.spyOn(coupons, 'find');
        try {
          for (const port of [
            new MongoWithdrawFeeCouponsAdapter(coupons, undefined, withdrawals),
            new MongoWithdrawFeeCouponsAdapter(coupons, uses, undefined),
          ]) {
            await expect(port.findStatusRows(undefined)).rejects.toThrow(
              'The fee coupon uses cannot be read: a model is not injected.',
            );
          }
          expect(find).not.toHaveBeenCalled();
        } finally {
          find.mockRestore();
        }
      });
    });
  },
);
