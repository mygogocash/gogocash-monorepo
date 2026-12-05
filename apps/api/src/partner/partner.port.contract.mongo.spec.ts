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
  PartnerChainClaim,
  PartnerChainClaimSchema,
} from './schemas/partner-chain-claim.schema';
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
    let chainClaims: Model<PartnerChainClaim>;
    let brokenApps: Model<PartnerApp>;
    let brokenCredentials: Model<PartnerCredential>;
    let brokenReceipts: Model<PartnerEventReceipt>;
    let brokenBreaker: Model<PartnerCircuitBreakerEvent>;
    let brokenChainClaims: Model<PartnerChainClaim>;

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
      chainClaims = connection.model(
        PartnerChainClaim.name,
        PartnerChainClaimSchema,
      );
      await Promise.all([
        apps.createCollection(),
        credentials.createCollection(),
        receipts.createCollection(),
        breaker.createCollection(),
        chainClaims.createCollection(),
      ]);
      await Promise.all([
        apps.createIndexes(),
        credentials.createIndexes(),
        receipts.createIndexes(),
        breaker.createIndexes(),
        chainClaims.createIndexes(),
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
      await createFailingView(
        connection,
        chainClaims.collection.name,
        'partner_chain_claims_fail',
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
      brokenChainClaims = connection.model(
        `${PartnerChainClaim.name}Fail`,
        PartnerChainClaimSchema,
        'partner_chain_claims_fail',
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

    it('pins partner_chain_claims and its uniq_partner_chain_claim index', async () => {
      expect(chainClaims.collection.name).toBe('partner_chain_claims');
      const uniq = PARTNER_INDEX_DEFINITIONS.find(
        (row) => row.name === 'uniq_partner_chain_claim',
      );
      expect(uniq).toBeDefined();
      expect(await chainClaims.collection.indexes()).toContainEqual(
        expect.objectContaining({
          name: uniq!.name,
          unique: true,
          key: uniq!.key,
        }),
      );
    });

    describe('claimChainLog on MongoDB only: the schema still runs (#6398 Part 9b)', () => {
      const adapter = () =>
        new MongoPartnerAdapter(
          apps as never,
          credentials as never,
          receipts as never,
          breaker as never,
          chainClaims as never,
        );
      const doc = (overrides: Record<string, unknown> = {}) => ({
        partner_key: 'alpha',
        chain_id: 42_220,
        tx_hash:
          '0x00000000000000000000000000000000000000000000000000000000000c1a10',
        log_index: 0,
        event_id: 'evt-claim-1',
        token_address: '0xceb0000000000000000000000000000000000001',
        recipient: '0xabc0000000000000000000000000000000000042',
        amount_minor: '1000000',
        confirmations: 3,
        ...overrides,
      });

      beforeEach(async () => {
        await chainClaims.deleteMany({});
      });

      it('stores a padded, mixed-case partner_key and tx_hash trimmed and lower-cased, with timestamps', async () => {
        const before = new Date();
        expect(
          await adapter().claimChainLog(
            doc({
              partner_key: '  Alpha  ',
              tx_hash:
                ' 0x00000000000000000000000000000000000000000000000000000000000C1A10 ',
              event_id: '  evt-claim-1  ',
            }),
          ),
        ).toBe('claimed');
        const rows = (await chainClaims.find({}).lean()) as unknown as Array<
          Record<string, unknown> & { createdAt: Date; updatedAt: Date }
        >;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          partner_key: 'alpha',
          tx_hash:
            '0x00000000000000000000000000000000000000000000000000000000000c1a10',
          event_id: 'evt-claim-1',
          __v: 0,
        });
        expect(rows[0].createdAt.getTime()).toBeGreaterThanOrEqual(
          before.getTime(),
        );
        expect(rows[0].updatedAt).toEqual(rows[0].createdAt);
      });

      it('a cased re-submission of a claimed tx_hash is a duplicate, not a second row', async () => {
        expect(await adapter().claimChainLog(doc())).toBe('claimed');
        expect(
          await adapter().claimChainLog(
            doc({
              tx_hash:
                '0x00000000000000000000000000000000000000000000000000000000000C1A10',
              event_id: 'evt-cased',
            }),
          ),
        ).toBe('duplicate');
        expect(await chainClaims.countDocuments({})).toBe(1);
      });

      it('a blank event_id is refused by the schema: it throws and stores nothing', async () => {
        await expect(
          adapter().claimChainLog(doc({ event_id: '   ' })),
        ).rejects.toThrow(/event_id/);
        expect(await chainClaims.countDocuments({})).toBe(0);
      });
    });

    describePartnerPortContract('MongoPartnerAdapter', () => {
      const liveApps = () => apps;
      const liveCredentials = () => credentials;
      const liveReceipts = () => receipts;
      const liveBreaker = () => breaker;
      const liveChainClaims = () => chainClaims;

      return {
        port: () =>
          new MongoPartnerAdapter(
            liveApps() as never,
            liveCredentials() as never,
            liveReceipts() as never,
            liveBreaker() as never,
            liveChainClaims() as never,
          ),
        reset: async () => {
          await Promise.all([
            apps.deleteMany({}),
            credentials.deleteMany({}),
            receipts.deleteMany({}),
            breaker.deleteMany({}),
            chainClaims.deleteMany({}),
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
        chainClaims: async () =>
          (await chainClaims.find({}).lean().exec()) as unknown as Record<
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
            'chain-claim-write': brokenChainClaims,
          }[fault];
          return new MongoPartnerAdapter(
            (fault.startsWith('app') ? pick : apps) as never,
            (fault.startsWith('credential') ? pick : credentials) as never,
            (fault.startsWith('receipt') ? pick : receipts) as never,
            (fault === 'breaker-write' ? pick : breaker) as never,
            (fault === 'chain-claim-write' ? pick : chainClaims) as never,
          );
        },
      };
    });
  },
);
