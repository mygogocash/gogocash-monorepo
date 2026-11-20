import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import {
  CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoUniversalSearchAdapter } from './universal-search.mongo.adapter';
import {
  describeUniversalSearchPortContract,
  type StoreKind,
} from './universal-search.port.contract';

/**
 * #6402 Part 8: the universal search port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed obeys
 * the unique ones and the two hinted reads find the index they name. The
 * broken port runs on a second database in which every collection the adapter
 * reaches is a view under its real name that fails every read. What only
 * MongoDB has is pinned here too: the collection names, and that a hinted
 * read fails, never scans, when its index is missing.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = Record<StoreKind, Model<unknown>>;

const SCHEMAS: Array<[StoreKind, string, Schema]> = [
  ['conversions', Conversion.name, ConversionSchema],
  ['claims', MissionOrder.name, MissionOrderSchema],
  ['taps', TrackingTap.name, TrackingTapSchema],
  ['payouts', Withdraw.name, WithdrawSchema],
  ['compensations', WalletAdjustment.name, WalletAdjustmentSchema],
];
const KINDS = SCHEMAS.map(([kind]) => kind);

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    SCHEMAS.map(([kind, name, schema]) => [
      kind,
      connection.model(name, schema),
    ]),
  ) as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoUniversalSearchAdapter(
    models.conversions as never,
    models.claims as never,
    models.taps as never,
    models.payouts as never,
    models.compensations as never,
  );

describeLocalMongo(
  'MongoUniversalSearchAdapter on a real MongoDB (#6402 Part 8)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_universal_search_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: StoreKind): string =>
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

    describeUniversalSearchPortContract('MongoDB', () => ({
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

    it('reads the collections the search always read', () => {
      expect(KINDS.map(collectionOf)).toEqual([
        'conversions',
        'missionorders',
        'tracking_taps',
        'withdraws',
        'walletadjustments',
      ]);
    });

    it('fails the order-key read and the member tap read, never scans, when their index is missing', async () => {
      const port = adapterOn(models);
      const member = '640208010000000000000001';
      for (const [kind, index, read] of [
        [
          'conversions',
          CONVERSION_ORDER_NUMBER_KEYS_INDEX,
          () => port.findConversionsByOrderKey('ORD-1', 'all', 20),
        ],
        [
          'taps',
          TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
          () => port.findTapsOfMembers([member], 20),
        ],
      ] as const) {
        const collection = connection.collection(collectionOf(kind));
        const saved = (await collection.indexes()).find(
          (each) => each.name === index,
        );
        expect(saved).toBeDefined();
        await collection.dropIndex(index);
        try {
          await expect(read()).rejects.toMatchObject({
            name: 'MongoServerError',
          });
        } finally {
          const { key, name, partialFilterExpression } = saved!;
          await collection.createIndex(key, {
            name,
            ...(partialFilterExpression ? { partialFilterExpression } : {}),
          });
        }
        await expect(read()).resolves.toStrictEqual([]);
      }
    });
  },
);
