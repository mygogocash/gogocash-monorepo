import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPartnerAdapter } from './partner.mongo.adapter';
import { describePartnerPortContract } from './partner.port.contract';
import { PARTNER_INDEX_DEFINITIONS } from './partner-index.migration';
import { PartnerApp, PartnerAppSchema } from './schemas/partner-app.schema';
import {
  PartnerCircuitBreakerEvent,
  PartnerCircuitBreakerEventSchema,
} from './schemas/partner-circuit-breaker-event.schema';
import {
  PartnerCredential,
  PartnerCredentialSchema,
} from './schemas/partner-credential.schema';
import {
  PartnerEventReceipt,
  PartnerEventReceiptSchema,
} from './schemas/partner-event-receipt.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoPartnerAdapter on a real MongoDB (#6398 Part 7)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_partner_6398_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let apps: Model<PartnerApp>;
    let credentials: Model<PartnerCredential>;
    let receipts: Model<PartnerEventReceipt>;
    let breaker: Model<PartnerCircuitBreakerEvent>;
    let brokenApps: Model<PartnerApp>;
    let brokenCredentials: Model<PartnerCredential>;
    let brokenReceipts: Model<PartnerEventReceipt>;
    let brokenBreaker: Model<PartnerCircuitBreakerEvent>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      apps = connection.model(PartnerApp.name, PartnerAppSchema);
      credentials = connection.model(
        PartnerCredential.name,
        PartnerCredentialSchema,
      );
      receipts = connection.model(
        PartnerEventReceipt.name,
        PartnerEventReceiptSchema,
      );
      breaker = connection.model(
        PartnerCircuitBreakerEvent.name,
        PartnerCircuitBreakerEventSchema,
      );
      await Promise.all([
        apps.createCollection(),
        credentials.createCollection(),
        receipts.createCollection(),
        breaker.createCollection(),
      ]);
      await Promise.all([
        apps.createIndexes(),
        credentials.createIndexes(),
        receipts.createIndexes(),
        breaker.createIndexes(),
      ]);
      await createFailingView(
        connection,
        apps.collection.name,
        'partner_apps_fail',
      );
      await createFailingView(
        connection,
        credentials.collection.name,
        'partner_credentials_fail',
      );
      await createFailingView(
        connection,
        receipts.collection.name,
        'partner_receipts_fail',
      );
      await createFailingView(
        connection,
        breaker.collection.name,
        'partner_breaker_fail',
      );
      brokenApps = connection.model(
        `${PartnerApp.name}Fail`,
        PartnerAppSchema,
        'partner_apps_fail',
      );
      brokenCredentials = connection.model(
        `${PartnerCredential.name}Fail`,
        PartnerCredentialSchema,
        'partner_credentials_fail',
      );
      brokenReceipts = connection.model(
        `${PartnerEventReceipt.name}Fail`,
        PartnerEventReceiptSchema,
        'partner_receipts_fail',
      );
      brokenBreaker = connection.model(
        `${PartnerCircuitBreakerEvent.name}Fail`,
        PartnerCircuitBreakerEventSchema,
        'partner_breaker_fail',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('pins partner collections and the uniq_partner_event index', async () => {
      expect(apps.collection.name).toBe('partner_apps');
      expect(credentials.collection.name).toBe('partner_credentials');
      expect(receipts.collection.name).toBe('partner_event_receipts');
      expect(breaker.collection.name).toBe('partner_circuit_breaker_events');
      const receiptIndexes = await receipts.collection.indexes();
      const uniq = PARTNER_INDEX_DEFINITIONS.find(
        (row) => row.name === 'uniq_partner_event',
      );
      expect(uniq).toBeDefined();
      expect(receiptIndexes).toContainEqual(
        expect.objectContaining({
          name: uniq!.name,
          unique: true,
          key: uniq!.key,
        }),
      );
    });

    describePartnerPortContract('MongoPartnerAdapter', () => {
      const liveApps = () => apps;
      const liveCredentials = () => credentials;
      const liveReceipts = () => receipts;
      const liveBreaker = () => breaker;

      return {
        port: () =>
          new MongoPartnerAdapter(
            liveApps() as never,
            liveCredentials() as never,
            liveReceipts() as never,
            liveBreaker() as never,
          ),
        reset: async () => {
          await Promise.all([
            apps.deleteMany({}),
            credentials.deleteMany({}),
            receipts.deleteMany({}),
            breaker.deleteMany({}),
          ]);
        },
        seedApp: async (doc) => {
          await apps.create(doc);
        },
        seedCredential: async (doc) => {
          await credentials.create(doc);
        },
        seedReceipt: async (doc) => {
          await receipts.create(doc);
        },
        apps: async () =>
          (await apps.find({}).lean().exec()) as unknown as Record<
            string,
            unknown
          >[],
        credentials: async () =>
          (await credentials.find({}).lean().exec()) as unknown as Record<
            string,
            unknown
          >[],
        receipts: async () =>
          (await receipts.find({}).lean().exec()) as unknown as Record<
            string,
            unknown
          >[],
        breakerEvents: async () =>
          (await breaker.find({}).lean().exec()) as unknown as Record<
            string,
            unknown
          >[],
        broken: (fault) => {
          const pick = {
            'app-read': brokenApps,
            'app-write': brokenApps,
            'credential-read': brokenCredentials,
            'credential-write': brokenCredentials,
            'receipt-read': brokenReceipts,
            'receipt-write': brokenReceipts,
            'breaker-write': brokenBreaker,
          }[fault];
          return new MongoPartnerAdapter(
            (fault.startsWith('app') ? pick : apps) as never,
            (fault.startsWith('credential') ? pick : credentials) as never,
            (fault.startsWith('receipt') ? pick : receipts) as never,
            (fault === 'breaker-write' ? pick : breaker) as never,
          );
        },
      };
    });
  },
);
