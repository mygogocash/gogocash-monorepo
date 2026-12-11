import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  mongoSessionOf,
  MongoTransactionAdapter,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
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
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoCompensationOrderAdapter } from './compensation-order.mongo.adapter';
import {
  describeCompensationOrderPortContract,
  type CompensationOrderStore,
} from './compensation-order.port.contract';

/**
 * #6405 Part 17c: the compensation order port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The four collections are made with their schemas' own indexes, and the
 * runs are the real `MongoTransactionAdapter`'s. The broken port runs on a
 * second database of the same client, in which each collection is a view
 * that fails every read.
 *
 * After the contract, the cases only a real store shows: the collection
 * names; a read with the token sees the run's own uncommitted writes and a
 * read with null in the same run does not (the helper's `.session(null)`);
 * a run that writes a compensation line, reads the three refusals through
 * the port and then throws leaves no line; two runs at once each read only
 * their own uncommitted line; and reading twice writes nothing.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  offers: Model<Offer>;
  walletAdjustments: Model<WalletAdjustment>;
  conversions: Model<Conversion>;
  missionOrders: Model<MissionOrder>;
};

function modelsOn(connection: Connection): Models {
  return {
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    walletAdjustments: connection.model<WalletAdjustment>(
      WalletAdjustment.name,
      WalletAdjustmentSchema,
    ),
    conversions: connection.model<Conversion>(
      Conversion.name,
      ConversionSchema,
    ),
    missionOrders: connection.model<MissionOrder>(
      MissionOrder.name,
      MissionOrderSchema,
    ),
  };
}

const adapterOn = (models: Models) =>
  new MongoCompensationOrderAdapter(
    models.offers,
    models.walletAdjustments,
    models.conversions,
    models.missionOrders,
  );

/** What the server answers a read of a failing view (its `$divide` by zero). */
const FAILING_VIEW_ERROR = { code: 2, codeName: 'BadValue' };

const KINDS: readonly CompensationOrderStore[] = [
  'offers',
  'walletAdjustments',
  'conversions',
  'missionOrders',
];

describeLocalMongo(
  'MongoCompensationOrderAdapter on a real MongoDB (#6405 Part 17c)',
  () => {
    jest.setTimeout(60_000);
    const database = `cmp_order_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: CompensationOrderStore) =>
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
        await model.createIndexes();
      }

      // The broken database shares the working connection's client, so a run
      // token of the working connection is usable on it: the in-run cases of
      // "a store that is down" then fail on the failing views, not on a
      // session of another client.
      brokenConnection = connection.useDb(`${database}_broken`, {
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
      // One client serves both databases: closing the working connection
      // closes it for the broken one too.
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const reset = async () => {
      for (const kind of KINDS) {
        await collectionOf(kind).deleteMany({});
      }
    };

    describeCompensationOrderPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      transactions: () => new MongoTransactionAdapter(connection),
      reset,
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(
          rows.map((row) => ({ ...row })) as never,
        );
      },
      brokenPort: () => adapterOn(brokenModels),
      expectStoreError: (error) => {
        // The failing view's own server error, as the driver raised it.
        expect(error).toBeInstanceOf(mongoose.mongo.MongoServerError);
        expect(error).toMatchObject(FAILING_VIEW_ERROR);
      },
    }));

    describe('what only a real store shows', () => {
      beforeEach(reset);

      const member = new Types.ObjectId('6417c1000000000000000001');
      const key = 'SYN-17C-0001';
      const ROLLED_BACK = 'synthetic failure after the refusal reads';
      const NOT_OVERLAPPED = 'the other run had not written after 2 s';

      /** A compensation credit for the member and the order, as the wallet writer stores one. */
      const line = (n: number, createdAt: Date) => ({
        _id: new Types.ObjectId(`6417c5${String(n).padStart(18, '0')}`),
        user_id: member,
        type: 'credit',
        reward_kind: 'compensation',
        idempotency_key: `synthetic-17c-run-${n}`,
        compensation_order: {
          partner: 'involve',
          shop_offer_id: 64170,
          order_number: key,
          shop_merchant_id: 7001,
          shop_name: 'Synthetic Shop 1',
          order_number_key: key,
        },
        createdAt,
        updatedAt: createdAt,
      });

      /** Writes a row in the run, outside the port, with the run's session. */
      const writeInRun = async (
        tx: TransactionToken,
        kind: CompensationOrderStore,
        row: Record<string, unknown>,
      ) => {
        await collectionOf(kind).insertOne(row as never, {
          session: mongoSessionOf(tx),
        });
      };

      /** The three refusal reads, with this token or none. */
      const refusalReads = async (tx: TransactionToken | null) => {
        const port = adapterOn(models);
        return {
          earlier: await port.findEarliestOrderCompensation(tx, member, key),
          rows: await port.findTrackedOrderRows(tx, member, key),
          claim: await port.findOpenOrderClaim(tx, member, key),
        };
      };

      it('reads the four collections the compensation helper always read', () => {
        expect(models.offers.collection.collectionName).toBe('offers');
        expect(models.walletAdjustments.collection.collectionName).toBe(
          'walletadjustments',
        );
        expect(models.conversions.collection.collectionName).toBe(
          'conversions',
        );
        expect(models.missionOrders.collection.collectionName).toBe(
          'missionorders',
        );
      });

      it("sees the run's own uncommitted line, partner row and claim with the token, and none of them with null in the same run", async () => {
        const seen = await new MongoTransactionAdapter(connection).run(
          async (tx) => {
            await writeInRun(tx, 'walletAdjustments', line(1, new Date()));
            await writeInRun(tx, 'conversions', {
              user_id: member,
              aff_sub1: `user_id:${member.toHexString()}`,
              conversion_id: 9_175_001,
              adv_sub1: key,
              conversion_status: 'pending',
            });
            await writeInRun(tx, 'missionOrders', {
              user_id: member,
              order_id: key,
              status: 'pending',
            });
            return {
              withToken: await refusalReads(tx),
              withNull: await refusalReads(null),
            };
          },
        );

        expect(seen.withToken.earlier).toMatchObject({
          idempotency_key: 'synthetic-17c-run-1',
        });
        expect(seen.withToken.rows).toHaveLength(1);
        expect(seen.withToken.rows[0]).toMatchObject({ adv_sub1: key });
        expect(seen.withToken.claim).toMatchObject({ order_id: key });
        expect(seen.withNull).toEqual({ earlier: null, rows: [], claim: null });
      });

      it('leaves no line when the run writes one, reads the three refusals through the port and then throws', async () => {
        let readInRun: unknown;
        await expect(
          new MongoTransactionAdapter(connection).run(async (tx) => {
            await writeInRun(tx, 'walletAdjustments', line(1, new Date()));
            readInRun = await refusalReads(tx);
            throw new Error(ROLLED_BACK);
          }),
        ).rejects.toThrow(ROLLED_BACK);

        expect(readInRun).toMatchObject({
          earlier: { idempotency_key: 'synthetic-17c-run-1' },
          rows: [],
          claim: null,
        });
        await expect(
          collectionOf('walletAdjustments').countDocuments({}),
        ).resolves.toBe(0);
        await expect(refusalReads(null)).resolves.toEqual({
          earlier: null,
          rows: [],
          claim: null,
        });
      });

      it('gives each of two runs at once only its own uncommitted line, and the earlier line once both commit', async () => {
        const transactions = new MongoTransactionAdapter(connection);
        let release!: () => void;
        const bothWrote = new Promise<void>((resolve) => {
          release = resolve;
        });
        /**
         * Waits until both runs have written. A run whose partner has not
         * written after 2 s rejects with `NOT_OVERLAPPED`, so two runs that
         * never overlap fail the case; the timer is cleared either way.
         */
        const otherHasWritten = async () => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timedOut = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(NOT_OVERLAPPED)), 2_000);
          });
          try {
            await Promise.race([bothWrote, timedOut]);
          } finally {
            clearTimeout(timer);
          }
        };
        let wrote = 0;
        const worker = (n: number, createdAt: Date) =>
          transactions.run(async (tx) => {
            await writeInRun(tx, 'walletAdjustments', line(n, createdAt));
            wrote += 1;
            if (wrote === 2) release();
            // Each run reads only after the other has written too.
            await otherHasWritten();
            const earlier = await adapterOn(
              models,
            ).findEarliestOrderCompensation(tx, member, key);
            return earlier?.idempotency_key;
          });

        // Both runs settle before the case ends, whichever of them fails.
        const answers = await Promise.allSettled([
          worker(1, new Date('2026-11-20T03:00:00.000Z')),
          worker(2, new Date('2026-11-10T18:00:00.000Z')),
        ]);

        expect(answers).toEqual([
          { status: 'fulfilled', value: 'synthetic-17c-run-1' },
          { status: 'fulfilled', value: 'synthetic-17c-run-2' },
        ]);
        await expect(
          adapterOn(models).findEarliestOrderCompensation(null, member, key),
        ).resolves.toMatchObject({ idempotency_key: 'synthetic-17c-run-2' });
      });

      it('writes nothing and answers the same when the same reads run twice', async () => {
        await collectionOf('walletAdjustments').insertOne(
          line(1, new Date('2026-11-10T18:00:00.000Z')) as never,
        );
        const counts = async () =>
          Promise.all(KINDS.map((kind) => collectionOf(kind).countDocuments()));
        const before = await counts();

        const first = await refusalReads(null);
        const second = await new MongoTransactionAdapter(connection).run((tx) =>
          refusalReads(tx),
        );

        expect(second).toEqual(first);
        await expect(counts()).resolves.toEqual(before);
      });
    });
  },
);
