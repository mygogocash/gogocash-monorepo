import { createHmac, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { callLog, recordedResponses } from 'src/test-support/recorded-response';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from './gogopass-billing-ledger.contract';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import {
  beforeCall,
  buildIndexes,
  idOf,
  READY_INDEXES,
  withIndexChanged,
  withRefusedWrites,
  rejectAtExec,
  type Row,
} from './testing/recording-kit';
import {
  active,
  appId,
  at,
  digest,
  HOUR,
  INBOX,
  LEDGER,
  MEMBERSHIPS,
  memberId,
  MINUTE,
  NOW,
  PERMITS,
  PRODUCT,
  revenueCatRecording,
} from './testing/revenuecat-recording-kit';

jest.mock('node:crypto', () => ({
  ...jest.requireActual('node:crypto'),
  randomUUID: jest.fn(),
}));

const baseUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseUri ? describe : describe.skip;
const ROUTE = '/customer-billing/webhooks/revenuecat';
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/revenuecat-webhook',
);
const LEASE = '6404abcd-0000-4000-8000-000000000001';
const OTHER_LEASE = '6404abcd-0000-4000-8000-000000000002';
const AUTH_MODE = 'x-recorded-credentials';
const ENABLE_LEDGER = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };
const ledgerIndexes = GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map(
  ({ collection, key, ...options }) => ({ collection, key, options }),
);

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

/**
 * Part 5 baseline on the real Nest route and MongoDB. Only the outbound
 * provider and the unrelated Quest module are substituted. Captured
 * credentials are labels; the actual controller receives a synthetic
 * Authorization header and HMAC over the bytes Supertest sends.
 */
describeLocalMongo('RevenueCat webhook recordings (#6404 Part 5)', () => {
  const fixture = revenueCatRecording('recorded_rc_webhook_6404', false);
  const providerCalls = fixture.fetchEntitlement;
  const secondDelivery = callLog();
  let moduleRef: TestingModule;
  let app: INestApplication;
  let bodyForSigning: unknown;

  const replay = recordedResponses(() => app.getHttpServer(), RECORDINGS, {
    effects: { ...fixture.effects, secondDelivery: secondDelivery.source },
  });

  const inbox = () => fixture.rows().collection(INBOX);
  const ledger = () => fixture.rows().collection(LEDGER);
  const inboxModel = () => fixture.served().models.RevenueCatWebhookInbox;

  function headersFor(
    body: unknown,
    credentials: Credentials,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    if (credentials !== 'missing-auth') {
      headers.authorization =
        credentials === 'wrong-auth'
          ? digest('synthetic rejected authorization')
          : fixture.options.webhookAuthorization;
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
      const signature = createHmac('sha256', fixture.options.webhookHmacSecret)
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

  beforeAll(async () => {
    moduleRef = await fixture.boot(baseUri!);
    await buildIndexes(fixture.rows(), ledgerIndexes);
    await fixture.seedTier();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    app.use((req: IncomingMessage, _res: ServerResponse, next: () => void) => {
      const mode = req.headers[AUTH_MODE] as Credentials | undefined;
      if (mode) Object.assign(req.headers, headersFor(bodyForSigning, mode));
      next();
    });
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  }, 60_000);

  beforeEach(async () => {
    await fixture.reset();
    jest
      .mocked(randomUUID)
      .mockReset()
      .mockReturnValueOnce(LEASE)
      .mockReturnValue(OTHER_LEASE);
    process.env.GOGOPASS_BILLING_LEDGER_ENABLED = '1';
    // A far-future readiness check against a missing index resets a positive
    // cache without a ledger write, even when a prior step warmed it.
    await withIndexChanged(
      fixture.rows(),
      ledgerIndexes,
      'uniq_gogopass_billing_event_id',
      null,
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
    delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      await fixture.close();
      await app?.close();
    } finally {
      checkEveryStepReplayed(replay.unreplayed(), RECORDINGS, jestRunFilter());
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
    await inbox().insertOne({
      _id: idOf(19, 1),
      event_id: 'delivery',
      event_type: 'INITIAL_PURCHASE',
      body_sha256: digest(JSON.stringify(event())),
      status,
      ...fields,
    });
  }

  async function eligibleMember() {
    await fixture.member(1);
    await fixture
      .rows()
      .collection(PERMITS)
      .insertOne({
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
    expect(await ledger().countDocuments({ event_id: 'delivery' })).toBe(1);
    expect(
      await fixture
        .rows()
        .collection(MEMBERSHIPS)
        .countDocuments({ user_id: memberId(1) }),
    ).toBe(1);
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
    fixture.options.enabled = false;
    await deliver('w07-disabled-webhook', event(), 'missing-auth');
  });

  it('w08-invalid-event-after-signature-verification', async () => {
    await deliver('w08-invalid-event-after-signature-verification', {
      event: { id: 'delivery' },
    });
  });

  it('w09-missing-inbox-index', async () => {
    await withIndexChanged(
      fixture.rows(),
      READY_INDEXES,
      'uniq_revenuecat_webhook_event_id',
      null,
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
    expect(await ledger().countDocuments({ event_id: 'delivery' })).toBe(1);
    expect(
      await fixture
        .rows()
        .collection(MEMBERSHIPS)
        .countDocuments({ user_id: memberId(1) }),
    ).toBe(1);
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
    // A nested request happens while the first request holds the lease.
    expect(providerCalls).toHaveBeenCalledTimes(1);
    expect(await ledger().countDocuments({ event_id: 'delivery' })).toBe(1);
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
    await inbox().insertOne({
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
    beforeCall(inboxModel(), 'findOneAndUpdate', 1, async () => {
      await inbox().updateOne(
        { event_id: 'delivery' },
        { $set: { status: 'processed' } },
      );
    });
    await deliver('w19-claim-loses-to-terminal-writer');
  });

  it('w20-claim-reread-finds-a-conflicting-body', async () => {
    await storeInbox('received');
    beforeCall(inboxModel(), 'findOneAndUpdate', 1, async () => {
      await inbox().updateOne(
        { event_id: 'delivery' },
        {
          $set: { status: 'processed', body_sha256: digest('different bytes') },
        },
      );
    });
    await deliver('w20-claim-reread-finds-a-conflicting-body');
  });

  it.each([
    ['w21-insert-race-rereads-same-body', false],
    ['w22-insert-race-rereads-conflicting-body', true],
  ] as const)('%s', async (name, differentBody) => {
    const create = inboxModel().create.bind(inboxModel());
    jest
      .spyOn(inboxModel(), 'create')
      .mockImplementationOnce(async (...args) => {
        await storeInbox(
          'received',
          differentBody ? { body_sha256: digest('different bytes') } : {},
        );
        return create(...args);
      });
    await deliver(name);
  });

  it('w32-inbox-lookup-failure-propagates', async () => {
    rejectAtExec(inboxModel(), 'findOne', [1]);
    await deliver('w32-inbox-lookup-failure-propagates');
  });

  it('w33-lost-claim-reread-failure-propagates', async () => {
    await storeInbox('processing', {
      processing_expires_at: at(1),
      processing_lease_id: OTHER_LEASE,
    });
    rejectAtExec(inboxModel(), 'findOne', [2]);
    await deliver('w33-lost-claim-reread-failure-propagates');
  });

  it('w34-ledger-write-refusal-projects-entitlement-and-fails-inbox', async () => {
    await eligibleMember();
    await withRefusedWrites(
      fixture.rows(),
      LEDGER,
      { event_id: 'delivery' },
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
    await withRefusedWrites(fixture.rows(), INBOX, { status: 'failed' }, () =>
      deliver('w35-failure-write-refusal-leaves-lease-for-retry'),
    );
  });

  it('w23-failed-insert-propagates', async () => {
    await withRefusedWrites(fixture.rows(), INBOX, { status: 'received' }, () =>
      deliver('w23-failed-insert-propagates'),
    );
  });

  it('w24-failed-claim-propagates', async () => {
    await storeInbox('received');
    await withRefusedWrites(
      fixture.rows(),
      INBOX,
      { status: 'processing' },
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
    expect(await ledger().countDocuments({ event_id: 'delivery' })).toBe(1);
    await deliver('w26-failed-delivery-retries-with-existing-ledger-write');
    expect(await ledger().countDocuments({ event_id: 'delivery' })).toBe(1);
  });

  it('w27-ledger-not-ready-still-projects-entitlement-and-asks-for-redelivery', async () => {
    await eligibleMember();
    await withIndexChanged(
      fixture.rows(),
      ledgerIndexes,
      'uniq_gogopass_billing_event_id',
      null,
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
    await withRefusedWrites(
      fixture.rows(),
      INBOX,
      { status: 'processed' },
      () => deliver('w29-settle-write-refused-then-failure-recorded'),
    );
  });

  it.each([
    ['w30-stale-success-leaves-rival-lease-and-other-event', false],
    ['w30-stale-failure-leaves-rival-lease-and-other-event', true],
  ] as const)('%s', async (name, fails) => {
    await eligibleMember();
    providerCalls.mockImplementationOnce(async (id) => {
      // Match only if one clause is dropped: move the target's lease, and
      // put the old lease on another event.
      await inbox().updateOne(
        { event_id: 'delivery' },
        { $set: { processing_lease_id: 'replacement' } },
      );
      await inbox().insertOne({
        _id: idOf(19, 2),
        event_id: 'different-event',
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
      await inbox().updateOne(
        { event_id: 'delivery' },
        { $set: { status: 'unmatched' } },
      );
      if (fails) throw new Error('synthetic provider unavailable');
      return active(id);
    });
    await deliver(name);
  });
});
