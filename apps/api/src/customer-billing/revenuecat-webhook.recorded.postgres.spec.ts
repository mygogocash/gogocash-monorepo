import { createHmac, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import type { TestPostgres } from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { callLog } from 'src/test-support/recorded-response';

import { CustomerBillingModule } from './customer-billing.module';
import {
  CUSTOMER_BILLING_OPTIONS,
  CUSTOMER_BILLING_PROVIDER,
} from './customer-billing.types';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import { RevenueCatWebhookInboxPort } from './revenuecat-webhook-inbox.port';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from './revenuecat.types';
import {
  bootPgSchema,
  describePgRecorded,
  FakeConnectionModule,
  insertPgInbox,
  insertPgPermit,
  insertPgTier,
  insertPgUser,
  pgRecordedHttp,
  truncateBillingTables,
  withRefusedPgWrites,
  withRenamedPgIndex,
} from './testing/postgres-recording-kit';
import {
  idOf,
  questTransactionsStandIn,
  standInLog,
  type Row,
} from './testing/recording-kit';
import {
  active,
  appId,
  at,
  digest,
  HOUR,
  memberId,
  MINUTE,
  NOW,
  PRODUCT,
  TIER,
} from './testing/revenuecat-recording-kit';

jest.mock('node:crypto', () => ({
  ...jest.requireActual('node:crypto'),
  randomUUID: jest.fn(),
}));

const ROUTE = '/customer-billing/webhooks/revenuecat';
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/revenuecat-webhook',
);
const LEASE = '6404abcd-0000-4000-8000-000000000001';
const OTHER_LEASE = '6404abcd-0000-4000-8000-000000000002';
const AUTH_MODE = 'x-recorded-credentials';
const ENABLE_LEDGER = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };

function event(eventId = 'delivery', n = 1, fields: Row = {}) {
  return {
    api_version: '1.0',
    event: {
      id: eventId,
      type: 'INITIAL_PURCHASE',
      app_user_id: appId(n),
      product_id: PRODUCT,
      environment: 'PRODUCTION',
      store: 'APP_STORE',
      transaction_id: `transaction-${eventId}`,
      event_timestamp_ms: at(-MINUTE).getTime(),
      purchased_at_ms: at(-HOUR).getTime(),
      expiration_at_ms: at(30 * 24 * HOUR).getTime(),
      currency: 'THB',
      price_in_purchased_currency: 49,
      ...fields,
    },
  };
}

type Credentials =
  | 'valid'
  | 'missing-auth'
  | 'wrong-auth'
  | 'missing-signature'
  | 'wrong-body'
  | 'window-edge'
  | 'stale-signature';

describePgRecorded(
  'RevenueCat webhook PG19 recorded parity (#6404 Part 5)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let server: TestPostgres;
    let pool: Pool;
    let moduleRef: TestingModule;
    let app: INestApplication;
    let inboxPort: RevenueCatWebhookInboxPort;
    let bodyForSigning: unknown;

    const providerCalls = jest.fn(async (id: string) => active(id));
    const providerLog = standInLog();
    const questLog = standInLog();
    const secondDelivery = callLog();
    const options: RevenueCatOptions = {
      acceptedEnvironment: 'production',
      apiBaseUrl: 'https://revenuecat.invalid',
      apiKey: '',
      enabled: true,
      entitlementId: 'gogopass',
      pilotUserIds: [],
      productIds: [PRODUCT],
      purchaseOpensAt: null,
      restoreBehavior: 'keep_original',
      tierId: TIER.toHexString(),
      webhookAuthorization: digest('synthetic recording authorization'),
      webhookHmacSecret: digest('synthetic recording signing material'),
    };

    const replay = pgRecordedHttp(() => app.getHttpServer(), RECORDINGS, {
      pool: () => pool,
      schema,
      effects: {
        revenuecat: providerLog.source,
        quest: questLog.source,
        secondDelivery: secondDelivery.source,
      },
    });

    const prevStore = process.env.DATA_STORE;
    const prevSchema = process.env.POSTGRES_SCHEMA;
    const prevUrl = process.env.POSTGRES_URL;

    function headersFor(
      body: unknown,
      credentials: Credentials,
    ): Record<string, string> {
      const headers: Record<string, string> = {};
      if (credentials !== 'missing-auth') {
        headers.authorization =
          credentials === 'wrong-auth'
            ? digest('synthetic rejected authorization')
            : options.webhookAuthorization;
      }
      if (credentials !== 'missing-signature') {
        const nowSeconds = NOW.getTime() / 1_000;
        const timestamp =
          nowSeconds -
          (credentials === 'stale-signature'
            ? 301
            : credentials === 'window-edge'
              ? 300
              : 0);
        const signature = createHmac('sha256', options.webhookHmacSecret)
          .update(`${timestamp}.`)
          .update(
            JSON.stringify(
              credentials === 'wrong-body' ? event('other-bytes') : body,
            ),
          )
          .digest('hex');
        headers['x-revenuecat-webhook-signature'] =
          `t=${timestamp},v1=${signature}`;
      }
      return headers;
    }

    async function countLedger(eventId: string): Promise<number> {
      const res = await pool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM "${schema}".gogopass_billing_events WHERE event_id = $1`,
        [eventId],
      );
      return Number(res.rows[0].cnt);
    }

    async function countMemberships(
      userId: ReturnType<typeof memberId>,
    ): Promise<number> {
      const res = await pool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM "${schema}".memberships WHERE user_id = $1`,
        [userId.toHexString()],
      );
      return Number(res.rows[0].cnt);
    }

    beforeAll(async () => {
      let postgresUrl: string;
      ({ server, pool, postgresUrl } = await bootPgSchema(schema));
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_SCHEMA = schema;
      process.env.POSTGRES_URL = postgresUrl;

      const builder = Test.createTestingModule({
        imports: [FakeConnectionModule, CustomerBillingModule],
      });
      builder.overrideModule(QuestTaskEngineModule).useModule(
        questTransactionsStandIn(questLog, {
          enabled: false,
          journal: 'not-required',
        }),
      );
      builder.overrideProvider(POSTGRES_POOL).useValue(pool);
      builder.overrideProvider(CUSTOMER_BILLING_OPTIONS).useValue({
        enabled: false,
        stripeSecretKey: '',
        stripeWebhookSecret: '',
        appBaseUrl: 'https://app.invalid',
      });
      builder.overrideProvider(CUSTOMER_BILLING_PROVIDER).useValue({});
      builder.overrideProvider(REVENUECAT_OPTIONS).useValue(options);
      builder.overrideProvider(REVENUECAT_ENTITLEMENT_PROVIDER).useValue({
        getEntitlement: (appUserId: string) => {
          providerLog.record({ appUserId });
          return providerCalls(appUserId);
        },
      });
      builder
        .overrideGuard(FirebaseAuthGuard)
        .useValue({ canActivate: () => true });
      builder
        .overrideGuard(TermsAcceptanceGuard)
        .useValue({ canActivate: () => true });
      builder
        .overrideGuard(RateLimitGuard)
        .useValue({ canActivate: () => true });

      moduleRef = await builder.compile();
      inboxPort = moduleRef.get(RevenueCatWebhookInboxPort);
      app = moduleRef.createNestApplication({ logger: false, rawBody: true });
      app.use(
        (req: IncomingMessage, _res: ServerResponse, next: () => void) => {
          const mode = req.headers[AUTH_MODE] as Credentials | undefined;
          if (mode)
            Object.assign(req.headers, headersFor(bodyForSigning, mode));
          next();
        },
      );
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();
    }, 60_000);

    beforeEach(async () => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: ['nextTick', 'setImmediate'],
      });
      options.enabled = true;
      providerCalls.mockReset();
      providerCalls.mockImplementation(async (id: string) => active(id));
      providerLog.source.begin();
      questLog.source.begin();
      await truncateBillingTables(pool, schema);
      await insertPgTier(pool, schema, {
        _id: TIER,
        code: 'gogopass',
        name: 'GoGoPass',
        is_active: true,
      });
      jest
        .mocked(randomUUID)
        .mockReset()
        .mockReturnValueOnce(LEASE)
        .mockReturnValue(OTHER_LEASE);
      process.env.GOGOPASS_BILLING_LEDGER_ENABLED = '1';
      await withRenamedPgIndex(
        pool,
        schema,
        'uniq_gogopass_billing_event_id',
        () =>
          moduleRef
            .get(GoGoPassBillingLedgerService)
            .recordWebhookEvent(
              event(),
              new Date('2100-01-01T00:00:00Z'),
              ENABLE_LEDGER,
            ),
      );
    });

    afterEach(() => {
      jest.useRealTimers();
      delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      try {
        await app?.close();
        await moduleRef?.close();
        await server?.stop();
        if (prevStore === undefined) delete process.env.DATA_STORE;
        else process.env.DATA_STORE = prevStore;
        if (prevSchema === undefined) delete process.env.POSTGRES_SCHEMA;
        else process.env.POSTGRES_SCHEMA = prevSchema;
        if (prevUrl === undefined) delete process.env.POSTGRES_URL;
        else process.env.POSTGRES_URL = prevUrl;
      } finally {
        checkEveryStepReplayed(
          replay.unreplayed(),
          RECORDINGS,
          jestRunFilter(),
        );
      }
    });

    async function deliver(
      name: string,
      body: unknown = event(),
      credentials: Credentials = 'valid',
    ) {
      bodyForSigning = body;
      await replay(name, {
        method: 'POST',
        path: ROUTE,
        headers: { [AUTH_MODE]: credentials },
        body,
      });
    }

    function post(body: object) {
      return request(app.getHttpServer())
        .post(ROUTE)
        .set(headersFor(body, 'valid'))
        .send(body);
    }

    async function storeInbox(status: string, fields: Row = {}) {
      await insertPgInbox(pool, schema, {
        _id: idOf(19, 1),
        event_id: 'delivery',
        event_type: 'INITIAL_PURCHASE',
        body_sha256: digest(JSON.stringify(event())),
        status,
        ...fields,
      });
    }

    async function eligibleMember() {
      await insertPgUser(pool, schema, {
        _id: memberId(1),
        revenuecat_app_user_id: appId(1),
      });
      await insertPgPermit(pool, schema, {
        _id: idOf(21, 1),
        slot: 1,
        user_id: memberId(1),
        app_user_id: appId(1),
        status: 'purchase_started',
        purchase_started_at: at(-HOUR),
      });
    }

    async function firstDelivery() {
      await eligibleMember();
      const response = await post(event());
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        duplicate: false,
        received: true,
        status: 'processed',
      });
      expect(await countLedger('delivery')).toBe(1);
      expect(await countMemberships(memberId(1))).toBe(1);
    }

    it.each([
      ['w01-missing-authorization', 'missing-auth'],
      ['w02-wrong-authorization', 'wrong-auth'],
      ['w03-missing-signature', 'missing-signature'],
      ['w04-signature-signed-over-other-bytes', 'wrong-body'],
      ['w05-signature-one-second-outside-window', 'stale-signature'],
      ['w06-signature-at-replay-window-boundary', 'window-edge'],
    ] as const)('%s', async (name, credentials) => {
      await deliver(name, event(), credentials);
    });

    it('w07-disabled-webhook', async () => {
      options.enabled = false;
      await deliver('w07-disabled-webhook', event(), 'missing-auth');
    });

    it('w08-invalid-event-after-signature-verification', async () => {
      await deliver('w08-invalid-event-after-signature-verification', {
        event: { id: 'delivery' },
      });
    });

    it('w09-missing-inbox-index', async () => {
      await withRenamedPgIndex(
        pool,
        schema,
        'uniq_revenuecat_webhook_event_id',
        () => deliver('w09-missing-inbox-index'),
      );
    });

    it('w10-new-event-ledger-and-membership-written-once', async () => {
      await eligibleMember();
      await deliver('w10-new-event-ledger-and-membership-written-once');
    });

    it('w11-redelivery-returns-duplicate-with-no-second-effect', async () => {
      await firstDelivery();
      await deliver('w11-redelivery-returns-duplicate-with-no-second-effect');
      expect(await countLedger('delivery')).toBe(1);
      expect(await countMemberships(memberId(1))).toBe(1);
    });

    it('w12-same-id-different-content-conflicts', async () => {
      await firstDelivery();
      await deliver(
        'w12-same-id-different-content-conflicts',
        event('delivery', 2),
      );
    });

    it('w13-unmatched-and-wrong-event-id-decoy', async () => {
      await storeInbox('processed', { event_id: 'different-event' });
      await deliver('w13-unmatched-and-wrong-event-id-decoy');
    });

    it('w14-unmatched-redelivery', async () => {
      await storeInbox('unmatched');
      await deliver('w14-unmatched-redelivery');
    });

    it('w15-in-flight-redelivery-cannot-take-live-lease', async () => {
      await eligibleMember();
      providerCalls.mockImplementationOnce(async (id) => {
        const response = await post(event());
        secondDelivery.record({ status: response.status, body: response.body });
        expect(response.status).toBe(503);
        return active(id);
      });
      await deliver('w15-in-flight-redelivery-cannot-take-live-lease');
      expect(providerCalls).toHaveBeenCalledTimes(1);
      expect(await countLedger('delivery')).toBe(1);
    });

    it.each([
      ['w16-lease-expires-at-now', 0],
      ['w17-lease-expires-one-ms-later', 1],
      ['w18-stale-lease', -1],
    ] as const)('%s', async (name, offset) => {
      await storeInbox('processing', {
        processing_expires_at: at(offset),
        processing_lease_id: OTHER_LEASE,
      });
      await deliver(name);
    });

    it('w36-claim-does-not-take-another-events-received-row', async () => {
      await storeInbox('processing', {
        processing_expires_at: at(1),
        processing_lease_id: OTHER_LEASE,
      });
      await insertPgInbox(pool, schema, {
        _id: idOf(19, 2),
        event_id: 'different-event',
        status: 'received',
        event_type: 'INITIAL_PURCHASE',
        body_sha256: digest('other event'),
      });
      await deliver('w36-claim-does-not-take-another-events-received-row');
    });

    it('w19-claim-loses-to-terminal-writer', async () => {
      await storeInbox('received');
      const origClaim = inboxPort.claim.bind(inboxPort);
      jest.spyOn(inboxPort, 'claim').mockImplementationOnce(async (...args) => {
        await pool.query(
          `UPDATE "${schema}".revenuecat_webhook_inbox SET status = 'processed' WHERE event_id = 'delivery'`,
        );
        return origClaim(...args);
      });
      await deliver('w19-claim-loses-to-terminal-writer');
    });

    it('w20-claim-reread-finds-a-conflicting-body', async () => {
      await storeInbox('received');
      const origClaim = inboxPort.claim.bind(inboxPort);
      jest.spyOn(inboxPort, 'claim').mockImplementationOnce(async (...args) => {
        await pool.query(
          `UPDATE "${schema}".revenuecat_webhook_inbox SET status = 'processed', body_sha256 = $1 WHERE event_id = 'delivery'`,
          [digest('different bytes')],
        );
        return origClaim(...args);
      });
      await deliver('w20-claim-reread-finds-a-conflicting-body');
    });

    it.each([
      ['w21-insert-race-rereads-same-body', false],
      ['w22-insert-race-rereads-conflicting-body', true],
    ] as const)('%s', async (name, differentBody) => {
      const origInsert = inboxPort.insertReceived.bind(inboxPort);
      jest
        .spyOn(inboxPort, 'insertReceived')
        .mockImplementationOnce(async (...args) => {
          await storeInbox(
            'received',
            differentBody ? { body_sha256: digest('different bytes') } : {},
          );
          return origInsert(...args);
        });
      await deliver(name);
    });

    it('w32-inbox-lookup-failure-propagates', async () => {
      jest
        .spyOn(inboxPort, 'findEvent')
        .mockRejectedValueOnce(new Error('mongo down'));
      await deliver('w32-inbox-lookup-failure-propagates');
    });

    it('w33-lost-claim-reread-failure-propagates', async () => {
      await storeInbox('processing', {
        processing_expires_at: at(1),
        processing_lease_id: OTHER_LEASE,
      });
      const origFind = inboxPort.findEvent.bind(inboxPort);
      jest
        .spyOn(inboxPort, 'findEvent')
        .mockImplementationOnce((...args) => origFind(...args))
        .mockRejectedValueOnce(new Error('mongo down'));
      await deliver('w33-lost-claim-reread-failure-propagates');
    });

    it('w34-ledger-write-refusal-projects-entitlement-and-fails-inbox', async () => {
      await eligibleMember();
      await withRefusedPgWrites(
        pool,
        schema,
        'gogopass_billing_events',
        `NEW.event_id = 'delivery'`,
        () =>
          deliver(
            'w34-ledger-write-refusal-projects-entitlement-and-fails-inbox',
          ),
      );
    });

    it('w35-failure-write-refusal-leaves-lease-for-retry', async () => {
      await eligibleMember();
      providerCalls.mockRejectedValueOnce(
        new Error('synthetic provider unavailable'),
      );
      await withRefusedPgWrites(
        pool,
        schema,
        'revenuecat_webhook_inbox',
        `NEW.status = 'failed'`,
        () => deliver('w35-failure-write-refusal-leaves-lease-for-retry'),
      );
    });

    it('w23-failed-insert-propagates', async () => {
      await withRefusedPgWrites(
        pool,
        schema,
        'revenuecat_webhook_inbox',
        `NEW.status = 'received'`,
        () => deliver('w23-failed-insert-propagates'),
      );
    });

    it('w24-failed-claim-propagates', async () => {
      await storeInbox('received');
      await withRefusedPgWrites(
        pool,
        schema,
        'revenuecat_webhook_inbox',
        `NEW.status = 'processing'`,
        () => deliver('w24-failed-claim-propagates'),
      );
    });

    it('w25-provider-failure-marks-inbox-failed', async () => {
      await eligibleMember();
      providerCalls.mockRejectedValueOnce(
        new Error('synthetic provider unavailable'),
      );
      await deliver('w25-provider-failure-marks-inbox-failed');
    });

    it('w26-failed-delivery-retries-with-existing-ledger-write', async () => {
      await eligibleMember();
      providerCalls.mockRejectedValueOnce(
        new Error('synthetic provider unavailable'),
      );
      expect((await post(event())).status).toBe(500);
      expect(await countLedger('delivery')).toBe(1);
      await deliver('w26-failed-delivery-retries-with-existing-ledger-write');
      expect(await countLedger('delivery')).toBe(1);
    });

    it('w27-ledger-not-ready-still-projects-entitlement-and-asks-for-redelivery', async () => {
      await eligibleMember();
      await withRenamedPgIndex(
        pool,
        schema,
        'uniq_gogopass_billing_event_id',
        () =>
          deliver(
            'w27-ledger-not-ready-still-projects-entitlement-and-asks-for-redelivery',
          ),
      );
    });

    it('w28-ledger-disabled-still-processes-entitlement', async () => {
      delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
      await eligibleMember();
      await deliver('w28-ledger-disabled-still-processes-entitlement');
    });

    it('w29-settle-write-refused-then-failure-recorded', async () => {
      await eligibleMember();
      await withRefusedPgWrites(
        pool,
        schema,
        'revenuecat_webhook_inbox',
        `NEW.status = 'processed'`,
        () => deliver('w29-settle-write-refused-then-failure-recorded'),
      );
    });

    it.each([
      ['w30-stale-success-leaves-rival-lease-and-other-event', false],
      ['w30-stale-failure-leaves-rival-lease-and-other-event', true],
    ] as const)('%s', async (name, fails) => {
      await eligibleMember();
      providerCalls.mockImplementationOnce(async (id) => {
        await pool.query(
          `UPDATE "${schema}".revenuecat_webhook_inbox SET processing_lease_id = '6404abcd-0000-4000-8000-000000000003' WHERE event_id = 'delivery'`,
        );
        await insertPgInbox(pool, schema, {
          _id: idOf(19, 2),
          event_id: 'different-event',
          event_type: 'INITIAL_PURCHASE',
          body_sha256: digest('other event'),
          status: 'processing',
          processing_lease_id: LEASE,
        });
        if (fails) throw new Error('synthetic provider unavailable');
        return active(id);
      });
      await deliver(name);
    });

    it.each([
      ['w31-success-does-not-settle-terminal-row', false],
      ['w31-failure-does-not-settle-terminal-row', true],
    ] as const)('%s', async (name, fails) => {
      await eligibleMember();
      providerCalls.mockImplementationOnce(async (id) => {
        await pool.query(
          `UPDATE "${schema}".revenuecat_webhook_inbox SET status = 'unmatched' WHERE event_id = 'delivery'`,
        );
        if (fails) throw new Error('synthetic provider unavailable');
        return active(id);
      });
      await deliver(name);
    });
  },
);
