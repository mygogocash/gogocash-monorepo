import { HttpException, Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoQuestOutboxAdapter } from 'src/quest-task-engine/quest-outbox.mongo.adapter';
import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { UserIdentityService } from 'src/user/user-identity.service';

import { CELO_ACTION_VERIFIER } from './chain/celo-action-verifier';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import { PartnerCredentialService } from './partner-credential.service';
import type { AuthenticatedPartnerRequest } from './partner-credential.guard';
import { PartnerIdentityReattributionService } from './partner-identity-reattribution.service';
import { PartnerIngestService } from './partner-ingest.service';
import { MINIPAY_PARTNER_KEY } from './partner-program.contract';
import { PartnerRegistryService } from './partner-registry.service';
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

let credentialSeq = 0;
let saltSeq = 0;

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (size === 16) {
        saltSeq += 1;
        const buf = Buffer.alloc(16);
        buf.writeUInt32BE(saltSeq, 12);
        return buf;
      }
      return actual.randomBytes(size);
    },
  };
});

jest.mock('./partner-crypto', () => {
  const actual =
    jest.requireActual<typeof import('./partner-crypto')>('./partner-crypto');
  return {
    ...actual,
    generateCredentialIdAndSecret: () => {
      credentialSeq += 1;
      const n = String(credentialSeq).padStart(4, '0');
      return {
        credentialId: `pk_fake_${n}`,
        plaintextSecret: `sk_fake_secret_${n}`,
      };
    },
  };
});

/**
 * #6398 Part 7 PR A. Mongo commands from the five partner services, recorded
 * on today's code before the data-access port move. Each public path that
 * reaches the driver is replayed on a throwaway DB (`npm run test:mongo`;
 * skipped unless `QA_LOCAL_MONGO_URI` is loopback) and compared with JSON
 * under `src/test-support/recorded/partner/`.
 *
 * Fake credential material only (`sk_fake_*`, `pk_fake_*`). Watched
 * collections: `partner_apps`, `partner_credentials`,
 * `partner_event_receipts`, `partner_circuit_breaker_events`.
 */
const RECORDED_NOW = new Date('2026-11-22T05:00:00.000Z');
const OCCURRED_AT = '2026-11-22T05:30:00.000Z';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = [
  'partner_apps',
  'partner_credentials',
  'partner_event_receipts',
  'partner_circuit_breaker_events',
] as const;

const USER = new Types.ObjectId('66f000000000000000000001');
const RECEIPT_Q = new Types.ObjectId('66f100000000000000000101');
const RECEIPT_PROMOTE = new Types.ObjectId('66f100000000000000000102');
const RECEIPT_STAMP = new Types.ObjectId('66f100000000000000000103');
const LEGACY_OUTBOX = new Types.ObjectId('66f200000000000000000201');

const WALLET_LINKED = '0xfake0000000000000000000000000000000001';
const WALLET_GHOST = '0xfake0000000000000000000000000000000099';

const SANDBOX_PARTNER: AuthenticatedPartnerRequest = {
  partner_key: 'minipay',
  credential_id: 'pk_fake_0001',
  env: 'sandbox',
};

const LIVE_PARTNER: AuthenticatedPartnerRequest = {
  partner_key: 'minipay',
  credential_id: 'pk_fake_0001',
  env: 'live',
};

function minipayLiveDoc() {
  return {
    partner_key: MINIPAY_PARTNER_KEY,
    display_name: 'MiniPay',
    status: 'live',
    identity: { primary: 'wallet_address' },
    auth_mode: 'hmac',
    deeplink_key: MINIPAY_PARTNER_KEY,
    daily_point_cap: 2,
    config_revision: 3,
    chain_config: {
      chain_id: 42220,
      confirmations: 1,
      token_allowlist: ['0xceb0000000000000000000000000000000000001'],
    },
    ingest_limits: {
      max_batch: 100,
      max_body_bytes: 262_144,
      replay_window_hours: 24,
    },
    actions: [
      {
        action_key: 'signup',
        verification_mode: 'first_party',
        rank_bearing: false,
        value_kind: 'count',
        settlement_hold_hours: 0,
        per_user_cap: 1,
        enabled: true,
      },
      {
        action_key: 'transfer',
        verification_mode: 'chain_receipt',
        rank_bearing: true,
        value_kind: 'amount_minor',
        settlement_hold_hours: 0,
        per_user_cap: null,
        enabled: true,
      },
      {
        action_key: 'ecosystem_interaction',
        verification_mode: 'partner_attested',
        rank_bearing: false,
        value_kind: 'count',
        settlement_hold_hours: 24,
        per_user_cap: null,
        enabled: true,
      },
      {
        action_key: 'disabled_ping',
        verification_mode: 'first_party',
        rank_bearing: false,
        value_kind: 'count',
        settlement_hold_hours: 0,
        per_user_cap: null,
        enabled: false,
      },
    ],
  };
}

describeLocalMongo(
  'partner services, recorded before the port (#6398 Part 7)',
  () => {
    jest.setTimeout(180_000);

    let connection: Connection;
    let moduleRef: TestingModule;
    let registry: PartnerRegistryService;
    let credentials: PartnerCredentialService;
    let breaker: PartnerCircuitBreakerService;
    let ingest: PartnerIngestService;
    let reattribute: PartnerIdentityReattributionService;
    let apps: Model<unknown>;
    let partnerCreds: Model<unknown>;
    let breakerEvents: Model<unknown>;
    let receipts: Model<unknown>;
    let outbox: Model<unknown>;

    let issuedPlaintext = '';
    let issuedCredentialId = '';

    const failures: string[] = [];
    let clockStep = 0;

    const replayRaw = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/partner`,
      {
        effects: {
          flushAsync: flushAsyncWrites(),
          logs: loggerLines(),
          commands: commandLog(
            () => connection,
            WATCHED,
            redactPartnerCommands,
          ),
          partnerApps: collectionRows(() => apps, { partner_key: 1 }, '66a0'),
          partnerCredentials: collectionRows(
            () => partnerCreds,
            { partner_key: 1, credential_id: 1 },
            '66b0',
          ),
          partnerReceipts: collectionRows(
            () => receipts,
            { partner_key: 1, event_id: 1 },
            '66f1',
          ),
          breakerEvents: collectionRows(
            () => breakerEvents,
            { partner_key: 1, reason: 1 },
            '66c0',
          ),
        },
      },
    );

    const replay = async (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) => {
      jest.setSystemTime(
        new Date(RECORDED_NOW.getTime() + parseInt(name, 10) * 60_000),
      );
      try {
        await replayRaw(name, call, run, prepare);
      } catch (error) {
        failures.push(
          `${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });

      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([9, 8, 7, 6, 5]);
      objectId.index = 0;

      const database = `recorded_partner_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();

      apps = model(connection, PartnerApp.name, PartnerAppSchema);
      partnerCreds = model(
        connection,
        PartnerCredential.name,
        PartnerCredentialSchema,
      );
      breakerEvents = model(
        connection,
        PartnerCircuitBreakerEvent.name,
        PartnerCircuitBreakerEventSchema,
      );
      receipts = model(
        connection,
        PartnerEventReceipt.name,
        PartnerEventReceiptSchema,
      );
      outbox = model(connection, QuestOutbox.name, QuestOutboxSchema);

      await Promise.all(
        [apps, partnerCreds, breakerEvents, receipts, outbox].map((m) =>
          m.createCollection(),
        ),
      );
      await Promise.all(
        [apps, partnerCreds, breakerEvents, receipts, outbox].map((m) =>
          m.createIndexes(),
        ),
      );

      const identities = {
        findByProviderExternal: async (provider: string, external: string) => {
          if (provider !== 'minipay') return null;
          if (external === WALLET_LINKED || external === WALLET_GHOST) {
            return { user_id: USER };
          }
          if (external === '0xfake00000000000000000000000000000000ab') {
            return { user_id: USER };
          }
          return null;
        },
      } as unknown as UserIdentityService;

      moduleRef = await Test.createTestingModule({
        providers: [
          PartnerRegistryService,
          PartnerCredentialService,
          PartnerCircuitBreakerService,
          PartnerIngestService,
          PartnerIdentityReattributionService,
          { provide: getModelToken(PartnerApp.name), useValue: apps },
          {
            provide: getModelToken(PartnerCredential.name),
            useValue: partnerCreds,
          },
          {
            provide: getModelToken(PartnerCircuitBreakerEvent.name),
            useValue: breakerEvents,
          },
          {
            provide: getModelToken(PartnerEventReceipt.name),
            useValue: receipts,
          },
          {
            provide: QuestOutboxPort,
            useFactory: () => new MongoQuestOutboxAdapter(outbox as never),
          },
          { provide: UserIdentityService, useValue: identities },
          { provide: CELO_ACTION_VERIFIER, useValue: null },
        ],
      }).compile();

      registry = moduleRef.get(PartnerRegistryService);
      credentials = moduleRef.get(PartnerCredentialService);
      breaker = moduleRef.get(PartnerCircuitBreakerService);
      ingest = moduleRef.get(PartnerIngestService);
      reattribute = moduleRef.get(PartnerIdentityReattributionService);
    });

    beforeEach(() => {
      clockStep += 1;
      credentialSeq = 0;
      saltSeq = 0;
      jest.setSystemTime(new Date(RECORDED_NOW.getTime() + clockStep * 60_000));
      const objectId = Types.ObjectId as unknown as { index: number };
      objectId.index = clockStep * 100;
    });

    afterAll(async () => {
      await moduleRef?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replayRaw.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    async function clearPartnerCollections() {
      await apps.deleteMany({});
      await partnerCreds.deleteMany({});
      await breakerEvents.deleteMany({});
      await receipts.deleteMany({});
      await outbox.deleteMany({});
    }

    async function seedMinipayLive() {
      await apps.create(minipayLiveDoc());
    }

    it('records partner registry, credentials, breaker, ingest, and reattribution', async () => {
      await replay(
        '01-registry-list-empty',
        { method: 'list' },
        () => caught(() => registry.list()),
        clearPartnerCollections,
      );

      await replay(
        '02-registry-get-missing',
        { method: 'getByKey', partnerKey: 'ghost' },
        () => caught(() => registry.getByKey('ghost')),
        clearPartnerCollections,
      );

      await replay(
        '03-registry-create-demoapp',
        { method: 'create', partner_key: 'demoapp' },
        () =>
          caught(() =>
            registry.create({
              partner_key: 'demoapp',
              display_name: 'Demo App',
              identity: { primary: 'wallet_address' },
              auth_mode: 'hmac',
              actions: [
                {
                  action_key: 'ping',
                  verification_mode: 'first_party',
                  rank_bearing: false,
                  value_kind: 'count',
                  settlement_hold_hours: 0,
                  per_user_cap: null,
                  enabled: true,
                },
              ],
            } as never),
          ),
        clearPartnerCollections,
      );

      await replay(
        '04-registry-get-found',
        { method: 'getByKey', partnerKey: 'demoapp' },
        () => caught(() => registry.getByKey('demoapp')),
      );

      await replay(
        '05-registry-create-duplicate',
        { method: 'create', partner_key: 'demoapp' },
        () =>
          caught(() =>
            registry.create({
              partner_key: 'demoapp',
              display_name: 'Dup',
              identity: { primary: 'wallet_address' },
            } as never),
          ),
      );

      await replay(
        '06-registry-create-invalid',
        { method: 'create', partner_key: 'badcontract' },
        () =>
          caught(() =>
            registry.create({
              partner_key: 'badcontract',
              display_name: 'Bad',
              identity: { primary: 'wallet_address' },
              actions: [
                {
                  action_key: 'attested',
                  verification_mode: 'partner_attested',
                  rank_bearing: true,
                  value_kind: 'count',
                  settlement_hold_hours: 0,
                  per_user_cap: null,
                  enabled: true,
                },
              ],
            } as never),
          ),
      );

      await replay(
        '07-registry-update-found',
        { method: 'update', partnerKey: 'demoapp', daily_point_cap: 50 },
        () =>
          caught(() =>
            registry.update('demoapp', {
              daily_point_cap: 50,
              display_name: 'Demo Updated',
            } as never),
          ),
      );

      await replay(
        '08-registry-update-missing',
        { method: 'update', partnerKey: 'missing' },
        () =>
          caught(() =>
            registry.update('missing', { display_name: 'Nope' } as never),
          ),
      );

      await replay(
        '09-registry-seed-minipay-create',
        { method: 'seedMiniPayDraft' },
        () => caught(() => registry.seedMiniPayDraft()),
        async () => {
          await clearPartnerCollections();
        },
      );

      await replay(
        '10-registry-seed-minipay-idempotent',
        { method: 'seedMiniPayDraft' },
        () => caught(() => registry.seedMiniPayDraft()),
      );

      await replay(
        '11-credential-list-empty',
        { method: 'listForPartner', partnerKey: 'minipay' },
        () => caught(() => credentials.listForPartner('minipay')),
        async () => {
          await partnerCreds.deleteMany({});
        },
      );

      await replay(
        '12-credential-issue-sandbox',
        { method: 'issue', partnerKey: 'minipay', env: 'sandbox' },
        async () => {
          const issued = await credentials.issue('minipay', 'sandbox');
          issuedPlaintext = issued.plaintext_secret;
          issuedCredentialId = issued.credential_id;
          const { plaintext_secret: _omit, ...metadata } = issued;
          return {
            ok: true,
            value: { ...metadata, plaintext_secret_present: true },
          };
        },
      );

      await replay(
        '13-credential-issue-second',
        { method: 'issue', partnerKey: 'minipay', env: 'sandbox' },
        () => caught(() => credentials.issue('minipay', 'sandbox')),
      );

      await replay(
        '14-credential-issue-cap',
        { method: 'issue', partnerKey: 'minipay', env: 'sandbox' },
        () => caught(() => credentials.issue('minipay', 'sandbox')),
      );

      await replay(
        '15-credential-verify-success',
        {
          method: 'verify',
          credentialId: issuedCredentialId,
        },
        () =>
          caught(() => credentials.verify(issuedCredentialId, issuedPlaintext)),
      );

      await replay(
        '16-credential-verify-wrong-secret',
        { method: 'verify', credentialId: issuedCredentialId },
        () =>
          caught(() =>
            credentials.verify(issuedCredentialId, 'sk_fake_wrong_secret'),
          ),
      );

      await replay(
        '17-credential-verify-missing',
        { method: 'verify', credentialId: 'pk_fake_missing' },
        () =>
          caught(() =>
            credentials.verify('pk_fake_missing', 'sk_fake_secret_0001'),
          ),
      );

      await replay(
        '18-credential-revoke',
        {
          method: 'revoke',
          partnerKey: 'minipay',
          credentialId: issuedCredentialId,
        },
        () => caught(() => credentials.revoke('minipay', issuedCredentialId)),
      );

      await replay(
        '19-credential-revoke-idempotent',
        {
          method: 'revoke',
          partnerKey: 'minipay',
          credentialId: issuedCredentialId,
        },
        () => caught(() => credentials.revoke('minipay', issuedCredentialId)),
      );

      await replay(
        '20-credential-revoke-missing',
        {
          method: 'revoke',
          partnerKey: 'minipay',
          credentialId: 'pk_fake_nope',
        },
        () => caught(() => credentials.revoke('minipay', 'pk_fake_nope')),
      );

      await replay(
        '21-breaker-accept',
        { method: 'evaluate', partner_key: 'minipay' },
        () =>
          caught(() =>
            breaker.evaluate(
              { partner_key: 'minipay', attempted_points: 1 },
              {
                dailyPointCap: null,
                getAcceptedPointsToday: async () => 0,
                env: { PARTNER_MINIPAY_ENABLED: 'true' },
                now: new Date(RECORDED_NOW.getTime() + 21 * 60_000),
              },
            ),
          ),
        clearPartnerCollections,
      );

      await replay(
        '22-breaker-kill-switch',
        { method: 'evaluate', reason: 'kill_switch' },
        () =>
          caught(() =>
            breaker.evaluate(
              { partner_key: 'minipay', attempted_points: 5 },
              {
                dailyPointCap: 10,
                getAcceptedPointsToday: async () => 0,
                env: { PARTNER_MINIPAY_ENABLED: 'false' },
                now: new Date(RECORDED_NOW.getTime() + 22 * 60_000),
              },
            ),
          ),
      );

      await replay(
        '23-breaker-daily-cap',
        { method: 'evaluate', reason: 'daily_point_cap_exhausted' },
        () =>
          caught(() =>
            breaker.evaluate(
              {
                partner_key: 'minipay',
                action_key: 'signup',
                attempted_points: 1,
              },
              {
                dailyPointCap: 2,
                getAcceptedPointsToday: async () => 2,
                env: { PARTNER_MINIPAY_ENABLED: 'true' },
                now: new Date(RECORDED_NOW.getTime() + 23 * 60_000),
              },
            ),
          ),
      );

      await replay(
        '24-breaker-store-failure',
        { method: 'evaluate', persistFailed: true },
        () =>
          caught(() =>
            breaker.evaluate(
              { partner_key: 'minipay', attempted_points: 1 },
              {
                dailyPointCap: null,
                getAcceptedPointsToday: async () => 0,
                env: { PARTNER_MINIPAY_ENABLED: 'false' },
                now: new Date(RECORDED_NOW.getTime() + 24 * 60_000),
              },
            ),
          ),
        async () => {
          jest
            .spyOn(breakerEvents, 'create')
            .mockRejectedValueOnce(new Error('mongo down'));
        },
      );

      await replay(
        '25-ingest-reject-missing-event-id',
        { method: 'ingestBatch', path: 'shape' },
        () =>
          caught(() =>
            ingest.ingestBatch({
              partner: SANDBOX_PARTNER,
              events: [
                { action_key: 'signup', occurred_at: OCCURRED_AT } as never,
              ],
            }),
          ),
        async () => {
          await clearPartnerCollections();
          await seedMinipayLive();
        },
      );

      await replay(
        '26-ingest-reject-unknown-action',
        { method: 'ingestBatch', rejection: 'UNKNOWN_ACTION' },
        () =>
          caught(() =>
            ingest.ingestBatch({
              partner: SANDBOX_PARTNER,
              events: [
                {
                  event_id: 'evt-unknown-action',
                  action_key: 'not_real',
                  occurred_at: OCCURRED_AT,
                  wallet: WALLET_LINKED,
                },
              ],
            }),
          ),
      );

      await replay(
        '27-ingest-quarantine-unlinked',
        { method: 'ingestBatch', outcome: 'quarantined' },
        () =>
          caught(() =>
            ingest.ingestBatch({
              partner: LIVE_PARTNER,
              events: [
                {
                  event_id: 'evt-unlinked',
                  action_key: 'signup',
                  occurred_at: OCCURRED_AT,
                  wallet: WALLET_GHOST,
                },
              ],
            }),
          ),
      );

      await replay(
        '28-ingest-sandbox-accept',
        { method: 'ingestBatch', env: 'sandbox' },
        () =>
          caught(() =>
            ingest.ingestBatch({
              partner: SANDBOX_PARTNER,
              events: [
                {
                  event_id: 'evt-sandbox-accept',
                  action_key: 'signup',
                  occurred_at: OCCURRED_AT,
                  wallet: WALLET_LINKED,
                },
              ],
            }),
          ),
      );

      await replay(
        '29-ingest-live-accept',
        { method: 'ingestBatch', env: 'live' },
        () =>
          caught(() =>
            ingest.ingestBatch({
              partner: LIVE_PARTNER,
              events: [
                {
                  event_id: 'evt-live-accept',
                  action_key: 'signup',
                  occurred_at: OCCURRED_AT,
                  wallet: WALLET_LINKED,
                },
              ],
            }),
          ),
      );

      await replay(
        '30-ingest-duplicate-fast-path',
        { method: 'ingestBatch', outcome: 'duplicate' },
        () =>
          caught(() =>
            ingest.ingestBatch({
              partner: LIVE_PARTNER,
              events: [
                {
                  event_id: 'evt-live-accept',
                  action_key: 'signup',
                  occurred_at: OCCURRED_AT,
                  wallet: WALLET_LINKED,
                },
              ],
            }),
          ),
      );

      await replay(
        '31-ingest-kill-switch-quarantine',
        { method: 'ingestBatch', quarantine: 'PARTNER_KILL_SWITCH_TRIPPED' },
        () =>
          caught(() =>
            withEnv({ PARTNER_MINIPAY_ENABLED: 'false' }, () =>
              ingest.ingestBatch({
                partner: LIVE_PARTNER,
                events: [
                  {
                    event_id: 'evt-kill-switch',
                    action_key: 'signup',
                    occurred_at: OCCURRED_AT,
                    wallet: WALLET_LINKED,
                  },
                ],
              }),
            ),
          ),
      );

      await replay(
        '32-ingest-legacy-outbox-skip-emit',
        { method: 'ingestBatch', legacyOutbox: true },
        async () =>
          caught(async () => {
            process.env.PARTNER_MINIPAY_ENABLED = 'true';
            await outbox.create({
              _id: LEGACY_OUTBOX,
              source_type: 'partner_action',
              source_event_id: 'partner:minipay:evt-legacy:v2',
              aggregate_id: USER.toHexString(),
              event_type: 'partner_action_recorded',
              transition_version: 1,
              occurred_at: RECORDED_NOW,
              payload: { user_id: USER.toHexString(), partner_key: 'minipay' },
              status: 'pending',
              attempts: 0,
              available_at: RECORDED_NOW,
            });
            return ingest.ingestBatch({
              partner: LIVE_PARTNER,
              events: [
                {
                  event_id: 'evt-legacy',
                  action_key: 'signup',
                  occurred_at: OCCURRED_AT,
                  wallet: WALLET_LINKED,
                },
              ],
            });
          }),
        async () => {
          await receipts.deleteMany({ event_id: 'evt-legacy' });
        },
      );

      await replay(
        '33-ingest-promote-on-retry',
        { method: 'ingestBatch', promoteQuarantine: true },
        () =>
          caught(() =>
            ingest.ingestBatch({
              partner: LIVE_PARTNER,
              events: [
                {
                  event_id: 'evt-pre-link-retry',
                  action_key: 'signup',
                  occurred_at: OCCURRED_AT,
                  wallet: WALLET_LINKED,
                },
              ],
            }),
          ),
        async () => {
          await receipts.create({
            _id: RECEIPT_PROMOTE,
            partner_key: 'minipay',
            credential_env: 'live',
            event_id: 'evt-pre-link-retry',
            action_key: 'signup',
            outcome: 'quarantined',
            quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
            user_id: null,
            identity_provider: 'minipay',
            external_user_id: WALLET_LINKED,
            occurred_at: RECORDED_NOW,
            config_revision: 3,
          });
        },
      );

      await replay(
        '34-ingest-receipt-store-failure',
        { method: 'ingestBatch', storeFailed: true },
        () =>
          caught(() =>
            ingest.ingestBatch({
              partner: LIVE_PARTNER,
              events: [
                {
                  event_id: 'evt-store-down',
                  action_key: 'signup',
                  occurred_at: OCCURRED_AT,
                  wallet: WALLET_LINKED,
                },
              ],
            }),
          ),
        async () => {
          jest
            .spyOn(receipts, 'create')
            .mockRejectedValueOnce(new Error('mongo down'));
        },
      );

      await replay(
        '35-reattribute-promote-live',
        { method: 'reattributeQuarantined' },
        () =>
          caught(() =>
            reattribute.reattributeQuarantined({
              userId: USER,
              provider: 'minipay',
              externalUserId: WALLET_GHOST,
            }),
          ),
        async () => {
          await receipts.create({
            _id: RECEIPT_Q,
            partner_key: 'minipay',
            credential_env: 'live',
            event_id: 'evt-reattribute',
            action_key: 'signup',
            outcome: 'quarantined',
            quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
            user_id: null,
            identity_provider: 'minipay',
            external_user_id: WALLET_GHOST,
            occurred_at: RECORDED_NOW,
            config_revision: 3,
          });
        },
      );

      await replay(
        '36-reattribute-stamp-when-suspended',
        { method: 'promoteIdentityQuarantineReceipt', status: 'suspended' },
        () =>
          caught(() =>
            reattribute.promoteIdentityQuarantineReceipt({
              receipt: {
                _id: RECEIPT_STAMP,
                partner_key: 'minipay',
                credential_env: 'live',
                event_id: 'evt-suspended-wait',
                action_key: 'signup',
                config_revision: 3,
              },
              userId: USER,
            }),
          ),
        async () => {
          await apps.updateOne(
            { partner_key: 'minipay' },
            { $set: { status: 'suspended' } },
          );
          await receipts.create({
            _id: RECEIPT_STAMP,
            partner_key: 'minipay',
            credential_env: 'live',
            event_id: 'evt-suspended-wait',
            action_key: 'signup',
            outcome: 'quarantined',
            quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
            user_id: null,
            identity_provider: 'minipay',
            external_user_id: WALLET_GHOST,
            occurred_at: RECORDED_NOW,
            config_revision: 3,
          });
        },
      );

      await replay(
        '37-reattribute-sandbox-accept',
        { method: 'reattributeQuarantined', credential_env: 'sandbox' },
        () =>
          caught(() =>
            reattribute.reattributeQuarantined({
              userId: USER,
              provider: 'minipay',
              externalUserId: '0xfake00000000000000000000000000000000ab',
            }),
          ),
        async () => {
          await apps.updateOne(
            { partner_key: 'minipay' },
            { $set: { status: 'live' } },
          );
          await receipts.create({
            partner_key: 'minipay',
            credential_env: 'sandbox',
            event_id: 'evt-sandbox-reattribute',
            action_key: 'signup',
            outcome: 'quarantined',
            quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
            user_id: null,
            identity_provider: 'minipay',
            external_user_id: '0xfake00000000000000000000000000000000ab',
            occurred_at: RECORDED_NOW,
            config_revision: 3,
          });
        },
      );

      if (failures.length > 0) {
        throw new Error(`Recorded step failures:\n${failures.join('\n')}`);
      }
    });
  },
);

async function withEnv<T>(
  vars: Record<string, string | null>,
  run: () => Promise<T>,
): Promise<T> {
  const before = { ...process.env };
  for (const [key, value] of Object.entries(vars)) {
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    process.env = before;
  }
}

function collectionRows(
  target: () => Model<unknown>,
  sort: Record<string, 1 | -1>,
  fixedPrefix: string,
): EffectSource {
  return {
    async begin() {
      return undefined;
    },
    async end() {
      return rowsOf(target, sort, fixedPrefix);
    },
  };
}

function model(
  connection: Connection,
  name: string,
  schema: mongoose.Schema,
): Model<unknown> {
  return connection.model(name, schema) as never;
}

async function rowsOf(
  target: () => Model<unknown>,
  sort: Record<string, 1 | -1>,
  fixedPrefix: string,
): Promise<unknown[]> {
  const rows = (await target()
    .find()
    .sort(sort)
    .lean()
    .exec()) as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const copy = { ...row };
    const id = String(row._id);
    if (id.startsWith(fixedPrefix)) copy._id = `fixed:${id}`;
    else delete copy._id;
    return copy;
  });
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message:
        typeof code === 'number'
          ? '(driver message left out)'
          : error instanceof Error
            ? error.message
            : String(error),
      ...(typeof code === 'number' ? { code } : {}),
      ...(error instanceof HttpException
        ? { status: error.getStatus(), response: error.getResponse() }
        : {}),
    };
  }
}

function flushAsyncWrites(): EffectSource {
  return {
    async begin() {
      return undefined;
    },
    async end() {
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      return null;
    },
  };
}

function loggerLines(): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({ level, message: String(message) });
            }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}

function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const owned = value as { toObject?: () => unknown };
    if (typeof owned.toObject === 'function') {
      return plainCommand(owned.toObject());
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = plainCommand(inner);
    }
    return out;
  }
  return value;
}

function redactPartnerCommands(commands: unknown[]): unknown[] {
  return commands.map((row) => {
    const cmd = row as {
      op?: string;
      collection?: string;
      document?: Record<string, unknown>;
      filter?: Record<string, unknown>;
      update?: Record<string, unknown>;
    };
    if (cmd.collection !== 'partner_credentials') return row;
    const copy = { ...cmd };
    if (copy.document && typeof copy.document === 'object') {
      const document = { ...copy.document };
      delete document.secret_hash;
      delete document.secret_salt;
      copy.document = document;
    }
    return copy;
  });
}

function commandLog(
  connection: () => Connection,
  collections: readonly string[],
  sanitize: (commands: unknown[]) => unknown[] = (c) => c,
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        for (const row of summarizeMongoCommand(
          event.commandName,
          plainCommand(event.command) as Record<string, unknown>,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return sanitize(seen.splice(0));
    },
  };
}
