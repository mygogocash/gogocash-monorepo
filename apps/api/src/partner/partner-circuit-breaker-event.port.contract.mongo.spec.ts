import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { MongoPartnerCircuitBreakerEventAdapter } from './partner-circuit-breaker-event.mongo.adapter';
import { describePartnerCircuitBreakerEventPortContract } from './partner-circuit-breaker-event.port.contract';
import {
  PartnerCircuitBreakerEvent,
  PartnerCircuitBreakerEventSchema,
  type PartnerCircuitBreakerEventDocument,
} from './schemas/partner-circuit-breaker-event.schema';

/**
 * The circuit breaker's port on a REAL MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoPartnerCircuitBreakerEventAdapter on a real MongoDB',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_partner_breaker_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let events: Model<PartnerCircuitBreakerEventDocument>;
    let broken: Model<PartnerCircuitBreakerEventDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      events = connection.model(
        PartnerCircuitBreakerEvent.name,
        PartnerCircuitBreakerEventSchema,
      ) as never;
      await events.createCollection();
      await events.createIndexes();
      await createFailingView(
        connection,
        events.collection.name,
        'breaker_failing',
      );
      broken = connection.model(
        `${PartnerCircuitBreakerEvent.name}Failing`,
        PartnerCircuitBreakerEventSchema,
        'breaker_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePartnerCircuitBreakerEventPortContract('MongoDB', () => ({
      port: () => new MongoPartnerCircuitBreakerEventAdapter(events),
      reset: async () => {
        await events.deleteMany({});
      },
      stored: () =>
        connection
          .collection(events.collection.name)
          .find({}, { projection: { __v: 0 } })
          .sort({ _id: 1 })
          .toArray(),
      brokenPort: () => new MongoPartnerCircuitBreakerEventAdapter(broken),
    }));

    it('keeps the trip collection name', () => {
      expect(events.collection.name).toBe('partner_circuit_breaker_events');
    });
  },
);
