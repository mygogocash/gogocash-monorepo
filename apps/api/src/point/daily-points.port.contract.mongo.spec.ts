import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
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

import { MongoDailyPointsAdapter } from './daily-points.mongo.adapter';
import {
  describeDailyPointsPortContract,
  type DailyPointsContractHarness,
} from './daily-points.port.contract';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';

/**
 * #6403 Parts 2b-1 and 2b-2: the daily points port on a real MongoDB replica
 * set. The clawback's cases run here only: the fake store cannot run its
 * aggregation pipelines.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * Every collection is made with its production indexes, so the unique keys a
 * seed must obey are the server's own. The payout records' unique origin
 * index, which production's sync builds, is built by the tests that need it.
 *
 * The broken port's models live in a second database, where each collection
 * the adapter reaches is a view whose every read fails and which refuses
 * every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_ROWS = 'daily_points_failing_rows';
const PAYOUT_RECORDS = 'payout_records';

/** The row with the listed hex text fields stored as ObjectIds. */
function stored(row: Row, idFields: readonly string[] = []): Row {
  const copy = structuredClone(row);
  for (const field of ['_id', ...idFields]) {
    if (typeof copy[field] === 'string') {
      copy[field] = new Types.ObjectId(copy[field]);
    }
  }
  return copy;
}

/** Every model the port's collections belong to, on one connection. */
function modelsOn(on: Connection) {
  return {
    conversion: on.model(Conversion.name, ConversionSchema),
    user: on.model(User.name, UserSchema),
    feeRate: on.model(FeeRate.name, FeeRateSchema),
    referralPayout: on.model(ReferralPayout.name, ReferralPayoutSchema),
    offer: on.model(Offer.name, OfferSchema),
    walletAdjustment: on.model(WalletAdjustment.name, WalletAdjustmentSchema),
  };
}

describeLocalMongo('MongoDailyPointsAdapter on a real MongoDB (#6403)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_daily_points_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let brokenConnection: Connection;
  let models: ReturnType<typeof modelsOn>;

  const collection = (name: string) => connection.collection(name);
  const COLLECTIONS = [
    'conversions',
    'users',
    'feerates',
    'referralpayouts',
    'offers',
    'walletadjustments',
  ];

  /** The six models, in the adapter's constructor order. */
  const adapterOver = (
    on: Connection,
    withOffers = true,
    withWalletLines = true,
  ) =>
    new MongoDailyPointsAdapter(
      on.model(Conversion.name, ConversionSchema) as never,
      on.model(User.name, UserSchema) as never,
      on.model(FeeRate.name, FeeRateSchema) as never,
      on.model(ReferralPayout.name, ReferralPayoutSchema) as never,
      withOffers ? (on.model(Offer.name, OfferSchema) as never) : undefined,
      withWalletLines
        ? (on.model(WalletAdjustment.name, WalletAdjustmentSchema) as never)
        : undefined,
    );

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    models = modelsOn(connection);
    for (const model of Object.values(models) as unknown as Model<unknown>[]) {
      await model.createCollection();
      await model.createIndexes();
    }

    brokenConnection = await mongoose
      .createConnection(
        localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    await brokenConnection
      .collection(FAILING_ROWS)
      .insertOne({ _id: 'seed' } as never);
    for (const name of COLLECTIONS) {
      await createFailingView(brokenConnection, FAILING_ROWS, name);
    }
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    await brokenConnection?.dropDatabase().catch(() => undefined);
    await brokenConnection?.close();
  });

  const insert = async (name: string, rows: Row[]) => {
    if (rows.length > 0) await collection(name).insertMany(rows as never);
  };

  const harness = (): DailyPointsContractHarness => ({
    port: () => adapterOver(connection),
    portWithoutOffers: () => adapterOver(connection, false),
    portWithoutWalletLines: () => adapterOver(connection, true, false),
    reset: async () => {
      for (const name of COLLECTIONS) await collection(name).deleteMany({});
      // The records go with their index: a test that needs it builds it.
      await collection(PAYOUT_RECORDS)
        .drop()
        .catch(() => undefined);
    },
    storeConversions: (rows) =>
      insert(
        'conversions',
        rows.map((row) => stored(row, ['user_id'])),
      ),
    storedConversion: async (hexId) =>
      (await collection('conversions').findOne({
        _id: new Types.ObjectId(hexId),
      })) as Row | null,
    storedConversions: async () =>
      (await collection('conversions').find({}).toArray()) as Row[],
    changeConversion: async (hexId, fields) => {
      await collection('conversions').updateOne(
        { _id: new Types.ObjectId(hexId) },
        { $set: fields },
      );
    },
    storeMembers: (rows) =>
      insert(
        'users',
        rows.map((row) => ({
          // The members' sign-in id is unique; the contract's members have none.
          id_firebase: `fb-${String(row._id)}`,
          ...stored(row),
        })),
      ),
    storeOffers: (rows) =>
      insert(
        'offers',
        rows.map((row) => stored(row)),
      ),
    storeFeeRates: (rows) =>
      insert(
        'feerates',
        rows.map((row) => stored(row)),
      ),
    storedReferralPayouts: async () =>
      (await collection('referralpayouts').find({}).toArray()) as Row[],
    buildPayoutRecordIndex: async () => {
      await collection(PAYOUT_RECORDS).createIndex(
        { origin_collection: 1, origin_id: 1 },
        { name: 'uniq_payout_record_origin', unique: true },
      );
    },
    storedPayoutRecords: async () =>
      (await collection(PAYOUT_RECORDS).find({}).toArray()) as Row[],
    idOf: (hexId) => new Types.ObjectId(hexId),
    updateStampField: 'updatedAt',
    brokenPort: () => adapterOver(brokenConnection),
    // The server's own refusal of a failing view's read or write.
    isStoreFailure: (error) => error instanceof mongoose.mongo.MongoServerError,
    storeFailureKind: 'MongoServerError',
    storeReferralPayouts: (rows) =>
      insert(
        'referralpayouts',
        rows.map((row) => stored(row, ['referrer_id', 'referee_id'])),
      ),
    storedWalletLines: async () =>
      (await collection('walletadjustments').find({}).toArray()) as Row[],
  });

  describeDailyPointsPortContract('MongoDB', harness);

  describe('what only MongoDB can show', () => {
    const oid = (n: number) =>
      new Types.ObjectId(`6561e${String(n).padStart(19, '0')}`);

    beforeEach(async () => {
      for (const name of COLLECTIONS) await collection(name).deleteMany({});
    });

    // The names come from the models the adapter is built with, so a schema
    // that moved its collection would fail here.
    it('reads and writes the collections the service always used', () => {
      expect(
        Object.fromEntries(
          Object.entries(models).map(([name, model]) => [
            name,
            model.collection.collectionName,
          ]),
        ),
      ).toEqual({
        conversion: 'conversions',
        user: 'users',
        feeRate: 'feerates',
        referralPayout: 'referralpayouts',
        offer: 'offers',
        walletAdjustment: 'walletadjustments',
      });
    });

    it("stamps the row's updatedAt with the payable stamp, as the schema's timestamps did", async () => {
      const earlier = new Date('2026-10-20T05:00:00.000Z');
      await collection('conversions').insertOne({
        _id: oid(1),
        conversion_id: 1,
        conversion_status: 'approved',
        updatedAt: earlier,
      } as never);

      await expect(
        adapterOver(connection).makePurchasePayable(oid(1), {
          legacy_point_reconciliation_status: 'ready',
        }),
      ).resolves.toBeUndefined();

      const row = await collection('conversions').findOne({ _id: oid(1) });
      expect(row?.legacy_point_reconciliation_status).toBe('ready');
      const stamp = row?.updatedAt as Date | undefined;
      expect(stamp).toBeInstanceOf(Date);
      expect(stamp!.getTime()).toBeGreaterThan(earlier.getTime());
    });

    it('refuses a write the server refuses with its own error, a view refusing it (code 166)', async () => {
      await brokenConnection.db!.createCollection('conversions_read_only', {
        viewOn: 'conversions_backing',
        pipeline: [],
      });
      const readOnly = brokenConnection.model(
        'DailyPointsReadOnlyConversion',
        ConversionSchema.clone().set('autoIndex', false),
        'conversions_read_only',
      );
      const adapter = new MongoDailyPointsAdapter(
        readOnly as never,
        models.user as never,
        models.feeRate as never,
        models.referralPayout as never,
        models.offer as never,
      );

      const pending = adapter.makePurchasePayable(oid(2), {
        legacy_point_reconciliation_status: 'ready',
      });

      await expect(pending).rejects.toMatchObject({
        name: 'MongoServerError',
        code: 166,
      });
    });
  });
});
