import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import type {
  InvolveMintReservationContractHarness,
  ReservationSeedRow,
} from './involve-mint-reservation.port.contract';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import {
  reservationSeedRow,
  storedReservation,
} from './testing/fake-mint-reservation-collection';
import { describeInvolveMintSwitch } from './testing/involve-mint-switch.scenarios';

/**
 * #6465 Part 8: `InvolveService`'s lock methods on the MongoDB adapter, on a
 * real replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`); `involve-mint-switch.service.spec.ts` runs the same
 * scenarios in CI.
 *
 * The collection holds only the server's own `_id` index, as in the port's
 * contract spec (#6465 Part 7b): the retention TTL is the storage-index
 * port's. The broken port runs on a second database whose reservations
 * collection is a view that fails when read and takes no write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RESERVATIONS = AFFILIATE_MINT_RESERVATION_COLLECTION;

describeLocalMongo(
  'InvolveService mint lock on a real MongoDB (#6465 Part 8)',
  () => {
    jest.setTimeout(60_000);
    const database = `involve_mint_p8_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let adapter: MongoInvolveMintReservationAdapter;
    let brokenAdapter: MongoInvolveMintReservationAdapter;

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
      await createFailingView(failingDb, `${RESERVATIONS}_base`, RESERVATIONS);
      await connection.db!.createCollection(RESERVATIONS);
      adapter = new MongoInvolveMintReservationAdapter(
        connection.model(Deeplink.name, DeeplinkSchema),
      );
      brokenAdapter = new MongoInvolveMintReservationAdapter(
        failingDb.model(Deeplink.name, DeeplinkSchema),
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

    const reservations = () => connection.db!.collection(RESERVATIONS);

    function harness(): InvolveMintReservationContractHarness {
      return {
        port: () => adapter,
        brokenPort: () => brokenAdapter,
        reset: async () => {
          await reservations().deleteMany({});
        },
        seed: async (rows) => {
          if (rows.length === 0) return;
          await reservations().insertMany(
            rows.map((row) => storedReservation(row) as never),
            { ordered: true },
          );
        },
        stored: async () => {
          const rows = await reservations()
            .find({}, { sort: { _id: 1 } })
            .toArray();
          return rows.map(
            (row) => reservationSeedRow(row) as ReservationSeedRow,
          );
        },
      };
    }

    describeInvolveMintSwitch('MongoDB', harness);
  },
);
