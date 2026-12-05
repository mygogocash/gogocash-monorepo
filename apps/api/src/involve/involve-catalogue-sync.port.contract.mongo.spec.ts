import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  isMongoDuplicateKey,
  MongoTransactionAdapter,
} from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import {
  describeInvolveCatalogueSyncPortContract,
  idOf,
  type InvolveCatalogueSyncContractHarness,
  type SeedRow,
  type StoredRow,
} from './involve-catalogue-sync.port.contract';
import { describeInvolveCatalogueSwitch } from './testing/involve-catalogue-switch.scenarios';

/**
 * #6465 Part 9: the catalogue-sync port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The programmes carry their real indexes, built from the schema, so the
 * unique `{ source, offer_id }` and `{ source, provider_external_id }` fences
 * are the server's own, and two imports sent at once race on the server.
 * Runs go through the real `MongoTransactionAdapter`.
 *
 * The broken port runs on a second database whose two collections are views
 * that fail when read and take no write, so the adapter meets a real store
 * refusal and not a stub.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const OFFERS = 'offers';
const FEE_RATES = 'feerates';
const COLLECTIONS = [OFFERS, FEE_RATES] as const;
/** The schema's timestamps and version key: Mongoose writes them, not the adapter. */
const MONGOOSE_FIELDS = new Set(['createdAt', 'updatedAt', '__v']);

describeLocalMongo(
  'MongoInvolveCatalogueSyncAdapter on a real MongoDB (#6465 Part 9)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `involve_catsync_6465_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let offers: Model<Offer>;
    let adapter: MongoInvolveCatalogueSyncAdapter;
    let brokenAdapter: MongoInvolveCatalogueSyncAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const failingDb = connection.useDb(`${database}_failing`, {
        useCache: true,
      });
      for (const name of COLLECTIONS) {
        await createFailingView(failingDb, `${name}_base`, name);
      }
      offers = connection.model(Offer.name, OfferSchema);
      const feeRates = connection.model(FeeRate.name, FeeRateSchema);
      expect(offers.collection.name).toBe(OFFERS);
      expect(feeRates.collection.name).toBe(FEE_RATES);
      for (const name of COLLECTIONS) {
        await connection.db!.createCollection(name);
      }
      // The unique fences of the programmes are the server's own.
      await offers.createIndexes();
      adapter = new MongoInvolveCatalogueSyncAdapter(offers, feeRates);
      brokenAdapter = new MongoInvolveCatalogueSyncAdapter(
        failingDb.model(Offer.name, OfferSchema),
        failingDb.model(FeeRate.name, FeeRateSchema),
      );
    });

    afterAll(async () => {
      await connection
        ?.useDb(`${database}_failing`, { useCache: true })
        .dropDatabase()
        .catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (collection: string, rows: readonly SeedRow[]) => {
      if (rows.length === 0) return;
      await connection.db!.collection(collection).insertMany(
        rows.map(({ id, ...fields }) => ({
          _id: new Types.ObjectId(id),
          ...fields,
        })),
      );
    };

    /** Every row as stored, in `_id` order: each ObjectId as hex, no Mongoose fields. */
    const read = async (collection: string): Promise<StoredRow[]> => {
      const rows = await connection
        .db!.collection(collection)
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return rows.map(
        (found) =>
          Object.fromEntries(
            Object.entries(found)
              .filter(([key]) => !MONGOOSE_FIELDS.has(key))
              .map(([key, value]) => [
                key,
                value instanceof Types.ObjectId ? value.toHexString() : value,
              ]),
          ) as StoredRow,
      );
    };

    function harness(): InvolveCatalogueSyncContractHarness {
      return {
        port: () => adapter,
        brokenPort: () => brokenAdapter,
        reset: async () => {
          for (const name of COLLECTIONS) {
            await connection.db!.collection(name).deleteMany({});
          }
        },
        seedOffers: (rows) => insert(OFFERS, rows),
        seedFeeRates: (rows) => insert(FEE_RATES, rows),
        storedOffers: () => read(OFFERS),
        offerId: (id) => new Types.ObjectId(id),
        isStoreDuplicate: isMongoDuplicateKey,
        run: (fn) => new MongoTransactionAdapter(connection).run(fn),
      };
    }

    describeInvolveCatalogueSyncPortContract('MongoDB', harness);

    // #6465 Part 10: the service on the port, on the same replica set.
    describeInvolveCatalogueSwitch('MongoDB', harness);

    describe('what only a real store shows', () => {
      beforeEach(async () => {
        await harness().reset();
      });

      it('holds the programmes under the two unique indexes the duplicate answers rest on', async () => {
        const indexes = await connection.db!.collection(OFFERS).indexes();
        expect(
          indexes.find((index) => index.name === 'source_1_offer_id_1'),
        ).toMatchObject({ key: { source: 1, offer_id: 1 }, unique: true });
        expect(
          indexes.find(
            (index) =>
              index.name === 'offer_source_provider_external_identity_unique',
          ),
        ).toMatchObject({
          key: { source: 1, provider_external_id: 1 },
          unique: true,
          partialFilterExpression: {
            provider_external_id: { $type: 'string' },
          },
        });
      });

      it('answers ids as the stored ObjectIds, and an inserted id as its text', async () => {
        await insert(OFFERS, [
          {
            id: idOf(1),
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'One',
          },
        ]);
        const row = await adapter.findImportedOffer(1);
        expect(row?._id).toBeInstanceOf(Types.ObjectId);
        const { insertedId } = await adapter.refreshProgramme(
          2,
          { $set: { offer_name: 'Two', merchant_id: 2 } },
          true,
          null,
        );
        const [, stored] = await connection
          .db!.collection(OFFERS)
          .find({}, { sort: { _id: 1 } })
          .toArray();
        expect(insertedId).toBe((stored._id as Types.ObjectId).toHexString());
      });

      it('stamps updatedAt on an import that finds the programme, and changes no import field', async () => {
        const stamped = new Date('2020-01-01T00:00:00.000Z');
        await insert(OFFERS, [
          {
            id: idOf(1),
            source: 'involve',
            offer_id: 5116,
            merchant_id: 1,
            offer_name: 'Kept',
            updatedAt: stamped,
          },
        ]);
        await expect(
          adapter.insertImportedOffer(
            5116,
            { source: 'involve', merchant_id: 2, offer_name: 'Imported' },
            null,
          ),
        ).resolves.toBe('exists');
        const [row] = await connection
          .db!.collection(OFFERS)
          .find({})
          .toArray();
        expect(row).toMatchObject({
          source: 'involve',
          offer_id: 5116,
          merchant_id: 1,
          offer_name: 'Kept',
        });
        expect((row.updatedAt as Date).getTime()).toBeGreaterThan(
          stamped.getTime(),
        );
      });

      it.each([
        [
          'relinkTrackingIdentity',
          (a: MongoInvolveCatalogueSyncAdapter) =>
            a.relinkTrackingIdentity(
              new Types.ObjectId(idOf(2)),
              { provider_external_id: 'ext-1' },
              null,
            ),
        ],
        [
          'writeClaimedProgramme',
          (a: MongoInvolveCatalogueSyncAdapter) =>
            a.writeClaimedProgramme(
              5,
              null,
              { provider_external_id: 'ext-1' },
              null,
            ),
        ],
        [
          'refreshProgramme',
          (a: MongoInvolveCatalogueSyncAdapter) =>
            a.refreshProgramme(
              901,
              {
                $set: {
                  source: 'involve',
                  offer_name: 'New',
                  provider_external_id: 'ext-1',
                },
              },
              true,
              null,
            ),
        ],
      ])(
        '%s outside a run rejects with the server duplicate error: code 11000 and the unique index',
        async (_method, write) => {
          await insert(OFFERS, [
            {
              id: idOf(1),
              source: 'involve',
              offer_id: 900,
              merchant_id: 1,
              offer_name: 'Holder',
              provider_external_id: 'ext-1',
            },
            {
              id: idOf(2),
              source: 'involve',
              offer_id: 5,
              merchant_id: 2,
              offer_name: 'B',
            },
          ]);
          const refused = await write(adapter).then(
            () => 'no refusal',
            (error: unknown) => error,
          );
          expect(refused).toMatchObject({
            code: 11000,
            keyPattern: { source: 1, provider_external_id: 1 },
          });
          expect(String((refused as Error).message)).toContain(
            'offer_source_provider_external_identity_unique',
          );
        },
      );

      it.each(['readClaimedProgramme', 'readRefreshProgramme'] as const)(
        '%s answers a row with no _id when its select excludes it',
        async (method) => {
          await insert(OFFERS, [
            {
              id: idOf(1),
              source: 'involve',
              offer_id: 1,
              merchant_id: 1,
              offer_name: 'One',
            },
          ]);
          const row = await adapter[method](1, 'offer_name -_id');
          expect(row).toStrictEqual({ offer_name: 'One' });
        },
      );

      it('meets staggered rival imports: one insert, one programme, every round', async () => {
        const fields = {
          source: 'involve',
          merchant_id: 3,
          offer_name: 'Race',
        };
        for (const delay of [0, 0, 1, 2, 5]) {
          await harness().reset();
          const answers = await Promise.all([
            adapter.insertImportedOffer(7, fields, null),
            new Promise((resolve) => setTimeout(resolve, delay)).then(() =>
              adapter.insertImportedOffer(7, fields, null),
            ),
          ]);
          expect(answers.filter((a) => a === 'inserted')).toHaveLength(1);
          expect(await connection.db!.collection(OFFERS).countDocuments()).toBe(
            1,
          );
        }
      });
    });
  },
);
