import mongoose, { type Connection } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoMintLedgerRetentionAdapter } from './mint-ledger-retention.mongo.adapter';
import { describeMintLedgerRetentionPortContract } from './mint-ledger-retention.port.contract';
import {
  AffiliateMintReservation,
  AffiliateMintReservationSchema,
} from './schemas/affiliate-mint-reservation.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoMintLedgerRetentionAdapter on a real MongoDB (#6398 Part 3)',
  () => {
    jest.setTimeout(120_000);
    const database = `mint_ledger_retention_6398_${process.pid}_${Date.now()}`;
    let connection: Connection;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let reservations: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let conversions: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let users: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let offers: any;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      reservations = connection.model(
        AffiliateMintReservation.name,
        AffiliateMintReservationSchema,
      );
      conversions = connection.model(Conversion.name, ConversionSchema);
      users = connection.model(User.name, UserSchema);
      offers = connection.model(Offer.name, OfferSchema);
      await Promise.all([
        reservations.createCollection(),
        conversions.createCollection(),
        users.createCollection(),
        offers.createCollection(),
      ]);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeMintLedgerRetentionPortContract('MongoDB', () => ({
      port: () =>
        new MongoMintLedgerRetentionAdapter(
          reservations as never,
          conversions as never,
          users as never,
          offers as never,
        ),
      reset: async () => {
        await reservations.deleteMany({});
        await conversions.deleteMany({});
        await users.deleteMany({});
        await offers.deleteMany({});
      },
      seedReservations: async (rows) => {
        if (rows.length > 0) {
          await connection
            .collection(reservations.collection.name)
            .insertMany(rows);
        }
      },
      seedUsers: async (rows) => {
        if (rows.length > 0) {
          await connection.collection(users.collection.name).insertMany(rows);
        }
      },
      reservations: async () =>
        connection.collection(reservations.collection.name).find().toArray(),
    }));
  },
);
