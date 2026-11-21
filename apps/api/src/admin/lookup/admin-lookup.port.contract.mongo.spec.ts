import mongoose, { type Connection, type Model } from 'mongoose';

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
  CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoAdminLookupAdapter } from './admin-lookup.mongo.adapter';
import {
  describeAdminLookupPortContract,
  type AdminLookupStoreKind,
} from './admin-lookup.port.contract';

/**
 * #6402 Part 6: the palette lookup port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed obeys
 * the unique ones and the hinted read finds the index it names. The broken
 * port runs on a second database in which every collection the adapter
 * reaches is a view under its real name that fails every read. What only
 * MongoDB has is pinned here too: the collection names, and that the hinted
 * read fails, never scans, when its index is missing.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = Record<AdminLookupStoreKind, Model<unknown>>;

function modelsOn(connection: Connection): Models {
  return {
    conversions: connection.model(Conversion.name, ConversionSchema),
    payouts: connection.model(Withdraw.name, WithdrawSchema),
    claims: connection.model(MissionOrder.name, MissionOrderSchema),
  } as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoAdminLookupAdapter(
    models.conversions as never,
    models.payouts as never,
    models.claims as never,
  );

const KINDS: AdminLookupStoreKind[] = ['conversions', 'payouts', 'claims'];

describeLocalMongo(
  'MongoAdminLookupAdapter on a real MongoDB (#6402 Part 6)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_lookup_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: AdminLookupStoreKind): string =>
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

    describeAdminLookupPortContract('MongoDB', () => ({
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

    it('reads the collections the lookup always read', () => {
      expect(KINDS.map(collectionOf)).toEqual([
        'conversions',
        'withdraws',
        'missionorders',
      ]);
    });

    it('fails the order-key read, never scans, when its index is missing', async () => {
      const port = adapterOn(models);
      const collection = connection.collection(collectionOf('conversions'));
      const saved = (await collection.indexes()).find(
        (each) => each.name === CONVERSION_ORDER_NUMBER_KEYS_INDEX,
      );
      expect(saved).toBeDefined();
      await collection.dropIndex(CONVERSION_ORDER_NUMBER_KEYS_INDEX);
      try {
        await expect(
          port.findConversionsByOrderKey('ORD-1', 'all', 11),
        ).rejects.toMatchObject({ name: 'MongoServerError' });
      } finally {
        await collection.createIndex(saved!.key, {
          name: CONVERSION_ORDER_NUMBER_KEYS_INDEX,
        });
      }
      await expect(
        port.findConversionsByOrderKey('ORD-1', 'all', 11),
      ).resolves.toStrictEqual([]);
    });
  },
);
