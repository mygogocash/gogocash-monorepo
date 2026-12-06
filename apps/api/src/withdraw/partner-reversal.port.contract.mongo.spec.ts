import mongoose, { type Connection, type Model } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoPartnerReversalAdapter } from './partner-reversal.mongo.adapter';
import {
  describePartnerReversalPortContract,
  type PartnerReversalOptionalStore,
  type PartnerReversalStoreKind,
} from './partner-reversal.port.contract';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';

/**
 * #6405 Part 34b, PR B: the partner reversal port on a REAL MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does. The collections are created here, and the line store gets its
 * schema's indexes, so the unique key on `user_id` and `idempotency_key` the
 * write-once relies on is the server's own. Runs are the real
 * `MongoTransactionAdapter`'s.
 *
 * The broken port runs on a second database of the same client, in which
 * each collection is a view under its real name that fails every read and
 * refuses every write. The raced port's line store stores a rival with the
 * call's own options just before its `create`, so the create meets the
 * server's own duplicate key (in the same run when the call has a token).
 *
 * After the contract, what only a real store shows: the collection names
 * and the line store's unique key, and two runs that write the same line or
 * open the same marker at once (the driver re-runs the run that meets the
 * other's write; nothing is lost or doubled).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  conversions: Model<Conversion>;
  offers: Model<Offer>;
  walletAdjustments: Model<WalletAdjustment>;
  feeRates: Model<FeeRate>;
  users: Model<User>;
};

function modelsOn(connection: Connection): Models {
  return {
    conversions: connection.model<Conversion>(
      Conversion.name,
      ConversionSchema,
    ),
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    walletAdjustments: connection.model<WalletAdjustment>(
      WalletAdjustment.name,
      WalletAdjustmentSchema,
    ),
    feeRates: connection.model<FeeRate>(FeeRate.name, FeeRateSchema),
    users: connection.model<User>(User.name, UserSchema),
  };
}

const adapterOver = (
  models: Models,
  missing?: PartnerReversalOptionalStore,
  lineModel: Model<WalletAdjustment> = models.walletAdjustments,
) =>
  new MongoPartnerReversalAdapter(
    models.conversions,
    models.offers,
    missing === 'walletAdjustments' ? undefined : lineModel,
    missing === 'feeRates' ? undefined : models.feeRates,
    missing === 'users' ? undefined : models.users,
  );

describeLocalMongo(
  'MongoPartnerReversalAdapter on a real MongoDB (#6405 Part 34b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_partner_reversal_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let models: Models;
    let brokenModels: Models;

    const raw = (kind: PartnerReversalStoreKind) =>
      connection.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const model of Object.values(models)) {
        await model.createCollection();
      }
      await models.walletAdjustments.createIndexes();

      // The broken database shares the client, so a run token of the working
      // connection is usable on it.
      const brokenConnection = connection.useDb(`${database}_broken`, {
        useCache: false,
      });
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of Object.values(brokenModels)) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      await connection
        ?.useDb(`${database}_broken`, { useCache: false })
        .dropDatabase()
        .catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** The line model whose next `create` meets `rival` first. */
    function racedLineModel(
      rival: Record<string, unknown>,
    ): Model<WalletAdjustment> {
      let raced = false;
      const target = models.walletAdjustments;
      return new Proxy(target, {
        get(on, property) {
          if (property === 'create') {
            return async (...args: unknown[]) => {
              if (!raced) {
                raced = true;
                const options = args[1] as
                  { session?: mongoose.ClientSession } | undefined;
                await raw('walletAdjustments').insertOne(
                  { ...rival },
                  options?.session ? { session: options.session } : {},
                );
              }
              return (on.create as (...a: unknown[]) => unknown)(...args);
            };
          }
          const value = Reflect.get(on, property, on) as unknown;
          return typeof value === 'function' ? value.bind(on) : value;
        },
      });
    }

    describePartnerReversalPortContract('MongoDB', () => ({
      port: () => adapterOver(models),
      portWithout: (missing) => adapterOver(models, missing),
      brokenPort: (missing) => adapterOver(brokenModels, missing),
      racedPort: (rival) =>
        adapterOver(models, undefined, racedLineModel(rival)),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const kind of Object.keys(models) as PartnerReversalStoreKind[]) {
          await raw(kind).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        await raw(kind).insertMany(rows.map((row) => ({ ...row })));
      },
      storeInRun: async (tx, kind, ...rows) => {
        await raw(kind).insertMany(
          rows.map((row) => ({ ...row })),
          { session: mongoSessionOf(tx) },
        );
      },
      stored: async (kind) => raw(kind).find({}).toArray(),
    }));

    describe('what only a real store shows', () => {
      const MEMBER = new mongoose.Types.ObjectId('6405b3400000000000000a01');
      const ORDER = new mongoose.Types.ObjectId('6405b3400000000000000c01');
      const KEY = `partner-reversal:${ORDER.toHexString()}:1:take_back`;
      const line = {
        user_id: MEMBER,
        type: 'debit',
        amount: 12.34,
        currency: 'THB',
        reason: 'Brand notice: Repeat order',
        admin_id: 'system:partner-reversal',
        admin_name: 'Partner notice (automatic)',
        idempotency_key: KEY,
        idempotency_effect_hash: 'c'.repeat(64),
      };

      beforeEach(async () => {
        for (const kind of Object.keys(models) as PartnerReversalStoreKind[]) {
          await raw(kind).deleteMany({});
        }
      });

      it('keeps the five collection names and the line store unique key on user_id and idempotency_key', async () => {
        expect(
          Object.fromEntries(
            Object.entries(models).map(([kind, model]) => [
              kind,
              model.collection.collectionName,
            ]),
          ),
        ).toEqual({
          conversions: 'conversions',
          offers: 'offers',
          walletAdjustments: 'walletadjustments',
          feeRates: 'feerates',
          users: 'users',
        });
        await expect(
          models.walletAdjustments.collection.indexes(),
        ).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'uniq_wallet_adjustment_user_command',
              key: { user_id: 1, idempotency_key: 1 },
              unique: true,
            }),
          ]),
        );
      });

      it('stores one line when two runs write the same key at once: one created, the other existed or ended by the duplicate', async () => {
        const port = adapterOver(models);
        const transactions = new MongoTransactionAdapter(connection);
        const outcomes = await Promise.allSettled([
          transactions.run((tx) => port.createLineOnce(tx, MEMBER, KEY, line)),
          transactions.run((tx) => port.createLineOnce(tx, MEMBER, KEY, line)),
        ]);
        const answers = outcomes.map((outcome) =>
          outcome.status === 'fulfilled'
            ? outcome.value
            : outcome.reason instanceof DuplicateKeyError
              ? 'duplicate'
              : outcome.reason,
        );
        expect(answers.filter((answer) => answer === 'created')).toHaveLength(
          1,
        );
        expect(
          answers.every((answer) =>
            ['created', 'existed', 'duplicate'].includes(answer as string),
          ),
        ).toBe(true);
        await expect(
          raw('walletAdjustments').countDocuments({ idempotency_key: KEY }),
        ).resolves.toBe(1);
      });

      it('changes the order once when two runs open the same episode at once', async () => {
        await raw('conversions').insertOne({ _id: ORDER, conversion_id: 9001 });
        const port = adapterOver(models);
        const transactions = new MongoTransactionAdapter(connection);
        const first = new Date('2026-12-06T03:04:05.000Z');
        const second = new Date('2026-12-06T03:04:06.000Z');
        const outcomes = await Promise.all([
          transactions.run((tx) => port.openMarker(tx, ORDER, 1, first)),
          transactions.run((tx) => port.openMarker(tx, ORDER, 1, second)),
        ]);
        expect([...outcomes].sort()).toEqual(['changed', 'unchanged']);
        const stored = await raw('conversions').findOne({ _id: ORDER });
        expect(stored?.partner_reversal_count).toBe(1);
        expect(stored?.partner_reversal_open_at).toEqual(
          outcomes[0] === 'changed' ? first : second,
        );
      });
    });
  },
);
