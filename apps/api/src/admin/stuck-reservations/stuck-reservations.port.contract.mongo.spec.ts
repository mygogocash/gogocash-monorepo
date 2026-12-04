import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoStuckReservationsAdapter } from './stuck-reservations.mongo.adapter';
import { describeStuckReservationsPortContract } from './stuck-reservations.port.contract';

/**
 * #6402 Part 32: the stuck-reservations port's contract on a real replica
 * set (`npm run test:mongo -w gogocash-api`; skipped without one). The
 * Deeplink model is the schema's own, on a connection that neither builds
 * indexes nor creates collections by itself. The reservations have no model:
 * the adapter reaches them as a raw collection of the model's connection, as
 * the service did. The cached links' unique identity index is not built, so
 * a case can store two links under one identity: the read takes at most two
 * so that a missing index fails closed (the recorded step 03 drops it too).
 * Rows go in through the driver, as given.
 *
 * The broken store is a second database on the same client in which both
 * collection names are views that fail every read and refuse every write, in
 * a transaction and outside one; the run's session is the main
 * connection's, as one client's sessions span its databases.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'StuckReservationsPort on a real MongoDB (#6402 Part 32)',
  () => {
    jest.setTimeout(120_000);
    const database = `stuck_res_port_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let broken: Connection;
    let deeplinks: Model<Deeplink>;
    let brokenDeeplinks: Model<Deeplink>;
    const downCodes = new Set<number>();
    const reservations = () =>
      connection.collection(AFFILIATE_MINT_RESERVATION_COLLECTION);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
      await deeplinks.createCollection();
      await connection.createCollection(AFFILIATE_MINT_RESERVATION_COLLECTION);

      broken = connection.useDb(`${database}_x`, { useCache: false });
      await broken.createCollection('source');
      await createFailingView(broken, 'source', deeplinks.collection.name);
      await createFailingView(
        broken,
        'source',
        AFFILIATE_MINT_RESERVATION_COLLECTION,
      );
      brokenDeeplinks = broken.model(Deeplink.name, DeeplinkSchema);

      // The codes the broken store fails with, one sample of each call shape.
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
      const brokenReservations = brokenDeeplinks.db.collection(
        AFFILIATE_MINT_RESERVATION_COLLECTION,
      );
      await sample(() => brokenReservations.find({}).toArray());
      await sample(() => brokenReservations.findOne({ _id: 'x' as never }));
      await sample(() =>
        brokenDeeplinks.collection.find({}).limit(2).toArray(),
      );
      const session = await connection.startSession();
      try {
        await sample(() =>
          session.withTransaction(() =>
            brokenReservations.findOne({ _id: 'x' as never }, { session }),
          ),
        );
        await sample(() =>
          session.withTransaction(() =>
            brokenDeeplinks.collection.find({}, { session }).limit(2).toArray(),
          ),
        );
        await sample(() =>
          session.withTransaction(() =>
            brokenReservations.updateOne(
              { _id: 'x' as never },
              { $set: { status: 'provider_rejected' } },
              { session },
            ),
          ),
        );
      } finally {
        await session.endSession();
      }
    });

    afterAll(async () => {
      await broken?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeStuckReservationsPortContract('MongoDB', () => ({
      port: () => new MongoStuckReservationsAdapter(deeplinks),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        await reservations().deleteMany({});
        await deeplinks.collection.deleteMany({});
      },
      insertReservations: async (rows) => {
        if (rows.length) {
          await reservations().insertMany(
            rows.map((row) => ({ ...row })) as never[],
          );
        }
      },
      insertDeeplinks: async (rows) => {
        if (rows.length) {
          await deeplinks.collection.insertMany(
            rows.map((row) => ({ ...row })) as never[],
          );
        }
      },
      changeReservation: async (id, set, unset = []) => {
        const update: Record<string, unknown> = {};
        if (Object.keys(set).length) update.$set = set;
        if (unset.length) {
          update.$unset = Object.fromEntries(unset.map((key) => [key, '']));
        }
        await reservations().updateOne({ _id: id as never }, update);
      },
      storedReservations: async () =>
        (await reservations().find().toArray()) as unknown as Record<
          string,
          unknown
        >[],
      brokenPort: () => new MongoStuckReservationsAdapter(brokenDeeplinks),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    }));

    describe('on MongoDB only', () => {
      it('reads the cached links from the collection the schema names, and the reservations from their own collection on that connection', () => {
        expect(deeplinks.collection.name).toBe('deeplinks');
        expect(AFFILIATE_MINT_RESERVATION_COLLECTION).toBe(
          'affiliate_mint_reservations',
        );
      });
    });
  },
);
