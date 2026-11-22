import path from 'node:path';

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
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  changedRowsIn,
  type RecordedRowChange,
} from 'src/test-support/recorded-rows';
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

const RECORDINGS = path.join(__dirname, '../test-support/recorded/partner');

const COLL = {
  apps: 'partner_apps',
  creds: 'partner_credentials',
  receipts: 'partner_event_receipts',
  breaker: 'partner_circuit_breaker_events',
  outbox: 'quest_outbox',
} as const;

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

function minipayLiveDoc(over: Record<string, unknown> = {}) {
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
    ...over,
  };
}

describeLocalMongo(
  'partner services, recorded before the port (#6398 Part 7)',
  () => {
    jest.setTimeout(180_000);

    let connection: Connection;
    let side: Connection;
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

    const OLD_ENV = { ...process.env };

    const replayRaw = recordedServiceCalls(RECORDINGS, {
      effects: {
        flushAsync: flushAsyncWrites(),
        logs: loggerLines(),
        commands: commandLog(() => connection, WATCHED, redactPartnerCommands),
        partnerApps: changedRowsIn(() => side, COLL.apps),
        partnerCredentials: redactedCredentialChanges(() => side, COLL.creds),
        partnerReceipts: changedRowsIn(() => side, COLL.receipts),
        breakerEvents: changedRowsIn(() => side, COLL.breaker),
      },
    });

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
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      side = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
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

    afterAll(async () => {
      await moduleRef?.close();
      await side?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      process.env = { ...OLD_ENV };
      checkEveryStepReplayed(
        replayRaw.unreplayed(),
        RECORDINGS,
        jestRunFilter(),
      );
    });

    function pinObjectIds(minute: number): void {
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([9, 8, 7, 6, 5]);
      objectId.index = minute * 100;
    }

    function stepClock(minute: number): void {
      jest.setSystemTime(new Date(RECORDED_NOW.getTime() + minute * 60_000));
    }

    async function clearPartnerCollections() {
      await side.collection(COLL.apps).deleteMany({});
      await side.collection(COLL.creds).deleteMany({});
      await side.collection(COLL.breaker).deleteMany({});
      await side.collection(COLL.receipts).deleteMany({});
      await side.collection(COLL.outbox).deleteMany({});
    }

    async function insertRegistrySortDecoys() {
      await side.collection(COLL.apps).insertMany([
        {
          partner_key: 'aaa_decoy',
          display_name: 'AAA',
          status: 'live',
          identity: { primary: 'wallet_address' },
          auth_mode: 'hmac',
          deeplink_key: 'aaa_decoy',
          config_revision: 1,
          actions: [],
        },
        {
          partner_key: 'zzz_decoy',
          display_name: 'ZZZ',
          status: 'live',
          identity: { primary: 'wallet_address' },
          auth_mode: 'hmac',
          deeplink_key: 'zzz_decoy',
          config_revision: 1,
          actions: [],
        },
      ]);
    }

    async function insertCredentialListDecoys(partnerKey = 'minipay') {
      await side.collection(COLL.creds).insertMany([
        {
          partner_key: partnerKey,
          credential_id: 'pk_fake_decoy_sandbox',
          env: 'sandbox',
          secret_hash: 'hash',
          secret_salt: 'salt',
          status: 'active',
        },
        {
          partner_key: 'other_partner',
          credential_id: 'pk_fake_decoy_live',
          env: 'live',
          secret_hash: 'hash',
          secret_salt: 'salt',
          status: 'active',
        },
      ]);
    }

    async function insertDailyCapDecoys(now: Date) {
      const yesterday = new Date(now.getTime() - 86_400_000);
      await side.collection(COLL.receipts).insertMany([
        {
          partner_key: 'other_partner',
          credential_env: 'live',
          outcome: 'accepted',
          event_id: 'decoy-wrong-partner',
          action_key: 'signup',
          occurred_at: now,
          createdAt: now,
        },
        {
          partner_key: 'minipay',
          credential_env: 'sandbox',
          outcome: 'accepted',
          event_id: 'decoy-wrong-env',
          action_key: 'signup',
          occurred_at: now,
          createdAt: now,
        },
        {
          partner_key: 'minipay',
          credential_env: 'live',
          outcome: 'quarantined',
          event_id: 'decoy-wrong-outcome',
          action_key: 'signup',
          occurred_at: now,
          createdAt: now,
        },
        {
          partner_key: 'minipay',
          credential_env: 'live',
          outcome: 'accepted',
          event_id: 'decoy-old-day',
          action_key: 'signup',
          occurred_at: yesterday,
          createdAt: yesterday,
        },
      ]);
    }

    async function insertReattributeDecoys(now: Date) {
      await side.collection(COLL.receipts).insertMany([
        {
          partner_key: 'minipay',
          credential_env: 'live',
          event_id: 'decoy-wrong-provider',
          action_key: 'signup',
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          identity_provider: 'not_minipay',
          external_user_id: WALLET_GHOST,
          user_id: null,
          occurred_at: now,
          config_revision: 3,
        },
        {
          partner_key: 'minipay',
          credential_env: 'live',
          event_id: 'decoy-wrong-outcome',
          action_key: 'signup',
          outcome: 'accepted',
          quarantine_reason: null,
          identity_provider: 'minipay',
          external_user_id: WALLET_GHOST,
          user_id: null,
          occurred_at: now,
          config_revision: 3,
        },
        {
          partner_key: 'minipay',
          credential_env: 'live',
          event_id: 'decoy-wrong-reason',
          action_key: 'signup',
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_KILL_SWITCH_TRIPPED',
          identity_provider: 'minipay',
          external_user_id: WALLET_GHOST,
          user_id: USER,
          occurred_at: now,
          config_revision: 3,
        },
        {
          partner_key: 'minipay',
          credential_env: 'live',
          event_id: 'decoy-user-set',
          action_key: 'signup',
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          identity_provider: 'minipay',
          external_user_id: WALLET_GHOST,
          user_id: USER,
          occurred_at: now,
          config_revision: 3,
        },
      ]);
    }

    async function seedMinipayLive(over: Record<string, unknown> = {}) {
      await side.collection(COLL.apps).insertOne(minipayLiveDoc(over) as never);
    }

    async function seedDemoApp(
      over: Record<string, unknown> = {},
    ): Promise<void> {
      await side.collection(COLL.apps).insertOne({
        partner_key: 'demoapp',
        display_name: 'Demo App',
        status: 'live',
        identity: { primary: 'wallet_address' },
        auth_mode: 'hmac',
        deeplink_key: 'demoapp',
        config_revision: 1,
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
        ...over,
      });
    }

    type PrepareOpts = { registryDecoys?: boolean };

    async function prepareStep(
      minute: number,
      extra?: () => Promise<void>,
      opts?: PrepareOpts,
    ): Promise<void> {
      stepClock(minute);
      pinObjectIds(minute);
      credentialSeq = 0;
      saltSeq = 0;
      await clearPartnerCollections();
      if (opts?.registryDecoys !== false) await insertRegistrySortDecoys();
      if (extra) await extra();
    }

    async function seedMinipayDraftViaRegistry(): Promise<void> {
      await registry.seedMiniPayDraft();
    }

    async function issueMinipaySandbox(): Promise<void> {
      await seedMinipayLive();
      const issued = await credentials.issue('minipay', 'sandbox');
      issuedPlaintext = issued.plaintext_secret;
      issuedCredentialId = issued.credential_id;
    }

    async function issueNMinipaySandbox(n: number): Promise<void> {
      await seedMinipayLive();
      for (let i = 0; i < n; i += 1) {
        const issued = await credentials.issue('minipay', 'sandbox');
        if (i === n - 1) {
          issuedPlaintext = issued.plaintext_secret;
          issuedCredentialId = issued.credential_id;
        }
      }
    }

    async function seedIngestBase(): Promise<void> {
      await seedMinipayLive();
      const sandbox = await credentials.issue('minipay', 'sandbox');
      const live = await credentials.issue('minipay', 'live');
      issuedCredentialId = sandbox.credential_id;
      issuedPlaintext = sandbox.plaintext_secret;
      SANDBOX_PARTNER.credential_id = sandbox.credential_id;
      LIVE_PARTNER.credential_id = live.credential_id;
    }

    async function runRecordedStep(name: string): Promise<void> {
      const minute = parseInt(name, 10);
      switch (name) {
        case '01-registry-list-empty':
          await replayRaw(
            '01-registry-list-empty',
            { method: 'list' },
            () => caught(() => registry.list()),
            async () =>
              prepareStep(minute, undefined, { registryDecoys: false }),
          );
          break;
        case '02-registry-get-missing':
          await replayRaw(
            '02-registry-get-missing',
            { method: 'getByKey', partnerKey: 'ghost' },
            () => caught(() => registry.getByKey('ghost')),
            async () => prepareStep(minute),
          );
          break;
        case '03-registry-create-demoapp':
          await replayRaw(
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
            async () => prepareStep(minute),
          );
          break;
        case '04-registry-get-found':
          await replayRaw(
            '04-registry-get-found',
            { method: 'getByKey', partnerKey: 'demoapp' },
            () => caught(() => registry.getByKey('demoapp')),
            async () => prepareStep(minute, async () => seedDemoApp()),
          );
          break;
        case '05-registry-create-duplicate':
          await replayRaw(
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
            async () => prepareStep(minute, async () => seedDemoApp()),
          );
          break;
        case '06-registry-create-invalid':
          await replayRaw(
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
          break;
        case '07-registry-update-found':
          await replayRaw(
            '07-registry-update-found',
            { method: 'update', partnerKey: 'demoapp', daily_point_cap: 50 },
            () =>
              caught(() =>
                registry.update('demoapp', {
                  daily_point_cap: 50,
                  display_name: 'Demo Updated',
                } as never),
              ),
            async () => prepareStep(minute, async () => seedDemoApp()),
          );
          break;
        case '08-registry-update-missing':
          await replayRaw(
            '08-registry-update-missing',
            { method: 'update', partnerKey: 'missing' },
            () =>
              caught(() =>
                registry.update('missing', { display_name: 'Nope' } as never),
              ),
          );
          break;
        case '09-registry-seed-minipay-create':
          await replayRaw(
            '09-registry-seed-minipay-create',
            { method: 'seedMiniPayDraft' },
            () => caught(() => registry.seedMiniPayDraft()),
            async () => prepareStep(minute),
          );
          break;
        case '10-registry-seed-minipay-idempotent':
          await replayRaw(
            '10-registry-seed-minipay-idempotent',
            { method: 'seedMiniPayDraft' },
            () => caught(() => registry.seedMiniPayDraft()),
            async () =>
              prepareStep(minute, async () => seedMinipayDraftViaRegistry()),
          );
          break;
        case '11-credential-list-empty':
          await replayRaw(
            '11-credential-list-empty',
            { method: 'listForPartner', partnerKey: 'minipay' },
            () => caught(() => credentials.listForPartner('minipay')),
            async () =>
              prepareStep(
                minute,
                async () => {
                  await seedMinipayLive();
                },
                { registryDecoys: false },
              ),
          );
          break;
        case '12-credential-issue-sandbox':
          await replayRaw(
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
            async () => prepareStep(minute, async () => seedMinipayLive()),
          );
          break;
        case '13-credential-issue-second':
          await replayRaw(
            '13-credential-issue-second',
            { method: 'issue', partnerKey: 'minipay', env: 'sandbox' },
            () => caught(() => credentials.issue('minipay', 'sandbox')),
            async () =>
              prepareStep(minute, async () => issueNMinipaySandbox(1)),
          );
          break;
        case '14-credential-issue-cap':
          await replayRaw(
            '14-credential-issue-cap',
            { method: 'issue', partnerKey: 'minipay', env: 'sandbox' },
            () => caught(() => credentials.issue('minipay', 'sandbox')),
            async () =>
              prepareStep(minute, async () => issueNMinipaySandbox(2)),
          );
          break;
        case '15-credential-verify-success':
          await replayRaw(
            '15-credential-verify-success',
            {
              method: 'verify',
              credentialId: issuedCredentialId,
            },
            () =>
              caught(() =>
                credentials.verify(issuedCredentialId, issuedPlaintext),
              ),
            async () => prepareStep(minute, async () => issueMinipaySandbox()),
          );
          break;
        case '16-credential-verify-wrong-secret':
          await replayRaw(
            '16-credential-verify-wrong-secret',
            { method: 'verify', credentialId: issuedCredentialId },
            () =>
              caught(() =>
                credentials.verify(issuedCredentialId, 'sk_fake_wrong_secret'),
              ),
            async () => prepareStep(minute, async () => issueMinipaySandbox()),
          );
          break;
        case '17-credential-verify-missing':
          await replayRaw(
            '17-credential-verify-missing',
            { method: 'verify', credentialId: 'pk_fake_missing' },
            () =>
              caught(() =>
                credentials.verify('pk_fake_missing', 'sk_fake_secret_0001'),
              ),
            async () => prepareStep(minute, async () => seedMinipayLive()),
          );
          break;
        case '18-credential-revoke':
          await replayRaw(
            '18-credential-revoke',
            {
              method: 'revoke',
              partnerKey: 'minipay',
              credentialId: issuedCredentialId,
            },
            () =>
              caught(() => credentials.revoke('minipay', issuedCredentialId)),
            async () => prepareStep(minute, async () => issueMinipaySandbox()),
          );
          break;
        case '19-credential-revoke-idempotent':
          await replayRaw(
            '19-credential-revoke-idempotent',
            {
              method: 'revoke',
              partnerKey: 'minipay',
              credentialId: issuedCredentialId,
            },
            () =>
              caught(() => credentials.revoke('minipay', issuedCredentialId)),
            async () =>
              prepareStep(minute, async () => {
                await issueMinipaySandbox();
                await credentials.revoke('minipay', issuedCredentialId);
              }),
          );
          break;
        case '20-credential-revoke-missing':
          await replayRaw(
            '20-credential-revoke-missing',
            {
              method: 'revoke',
              partnerKey: 'minipay',
              credentialId: 'pk_fake_nope',
            },
            () => caught(() => credentials.revoke('minipay', 'pk_fake_nope')),
            async () => prepareStep(minute, async () => seedMinipayLive()),
          );
          break;
        case '21-breaker-accept':
          await replayRaw(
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
                    now: new Date(RECORDED_NOW.getTime() + minute * 60_000),
                  },
                ),
              ),
            async () => prepareStep(minute),
          );
          break;
        case '22-breaker-kill-switch':
          await replayRaw(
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
                    now: new Date(RECORDED_NOW.getTime() + minute * 60_000),
                  },
                ),
              ),
            async () => prepareStep(minute),
          );
          break;
        case '23-breaker-daily-cap':
          await replayRaw(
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
                    now: new Date(RECORDED_NOW.getTime() + minute * 60_000),
                  },
                ),
              ),
            async () => prepareStep(minute),
          );
          break;
        case '24-breaker-store-failure':
          await replayRaw(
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
                    now: new Date(RECORDED_NOW.getTime() + minute * 60_000),
                  },
                ),
              ),
            async () =>
              prepareStep(minute, async () => {
                jest
                  .spyOn(breakerEvents, 'create')
                  .mockRejectedValueOnce(new Error('mongo down'));
              }),
          );
          break;
        case '25-ingest-reject-missing-event-id':
          await replayRaw(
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
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '26-ingest-reject-unknown-action':
          await replayRaw(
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
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '27-ingest-quarantine-unlinked':
          await replayRaw(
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
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '28-ingest-sandbox-accept':
          await replayRaw(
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
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '29-ingest-live-accept':
          await replayRaw(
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
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '30-ingest-duplicate-fast-path':
          await replayRaw(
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
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-live-accept',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                });
              }),
          );
          break;
        case '31-ingest-kill-switch-quarantine':
          await replayRaw(
            '31-ingest-kill-switch-quarantine',
            {
              method: 'ingestBatch',
              quarantine: 'PARTNER_KILL_SWITCH_TRIPPED',
            },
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
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '32-ingest-legacy-outbox-skip-emit':
          await replayRaw(
            '32-ingest-legacy-outbox-skip-emit',
            { method: 'ingestBatch', legacyOutbox: true },
            async () =>
              caught(async () => {
                await withEnv({ PARTNER_MINIPAY_ENABLED: 'true' }, async () => {
                  await outbox.create({
                    _id: LEGACY_OUTBOX,
                    source_type: 'partner_action',
                    source_event_id: 'partner:minipay:evt-legacy:v2',
                    aggregate_id: USER.toHexString(),
                    event_type: 'partner_action_recorded',
                    transition_version: 1,
                    occurred_at: RECORDED_NOW,
                    payload: {
                      user_id: USER.toHexString(),
                      partner_key: 'minipay',
                    },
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
                });
              }),
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await side.collection(COLL.receipts).deleteMany({
                  event_id: 'evt-legacy',
                });
              }),
          );
          break;
        case '33-ingest-promote-on-retry':
          await replayRaw(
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
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await side.collection(COLL.receipts).insertOne({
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
              }),
          );
          break;
        case '34-ingest-receipt-store-failure':
          await replayRaw(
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
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                jest
                  .spyOn(receipts, 'create')
                  .mockRejectedValueOnce(new Error('mongo down'));
              }),
          );
          break;
        case '35-reattribute-promote-live':
          await replayRaw(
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
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive();
                await insertReattributeDecoys(RECORDED_NOW);
                await side.collection(COLL.receipts).insertOne({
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
              }),
          );
          break;
        case '36-reattribute-stamp-when-suspended':
          await replayRaw(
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
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive({ status: 'suspended' });
                await insertReattributeDecoys(RECORDED_NOW);
                await side.collection(COLL.receipts).insertOne({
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
              }),
          );
          break;
        case '37-reattribute-sandbox-accept':
          await replayRaw(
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
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive();
                await insertReattributeDecoys(RECORDED_NOW);
                await side.collection(COLL.receipts).insertOne({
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
              }),
          );
          break;
        case '38-ingest-action-disabled':
          await replayRaw(
            '38-ingest-action-disabled',
            { method: 'ingestBatch', rejection_code: 'ACTION_DISABLED' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-disabled',
                      action_key: 'disabled_ping',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '39-ingest-partner-status-draft':
          await replayRaw(
            '39-ingest-partner-status-draft',
            { method: 'ingestBatch', rejection_code: 'PARTNER_STATUS_BLOCKED' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-draft-blocked',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await side
                  .collection(COLL.apps)
                  .updateOne(
                    { partner_key: 'minipay' },
                    { $set: { status: 'draft' } },
                  );
              }),
          );
          break;
        case '40-ingest-partner-status-suspended':
          await replayRaw(
            '40-ingest-partner-status-suspended',
            { method: 'ingestBatch', rejection_code: 'PARTNER_STATUS_BLOCKED' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-suspended-blocked',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await side
                  .collection(COLL.apps)
                  .updateOne(
                    { partner_key: 'minipay' },
                    { $set: { status: 'suspended' } },
                  );
              }),
          );
          break;
        case '41-ingest-sandbox-status-live-credential':
          await replayRaw(
            '41-ingest-sandbox-status-live-credential',
            { method: 'ingestBatch', rejection_code: 'PARTNER_STATUS_BLOCKED' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-sandbox-live-cred',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive({ status: 'sandbox' });
                const live = await credentials.issue('minipay', 'live');
                LIVE_PARTNER.credential_id = live.credential_id;
              }),
          );
          break;
        case '42-ingest-identity-missing':
          await replayRaw(
            '42-ingest-identity-missing',
            { method: 'ingestBatch', rejection_code: 'IDENTITY_MISSING' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-no-id',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                    },
                  ],
                }),
              ),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '43-ingest-replay-window-exceeded':
          await replayRaw(
            '43-ingest-replay-window-exceeded',
            {
              method: 'ingestBatch',
              rejection_code: 'REPLAY_WINDOW_EXCEEDED',
            },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-stale',
                      action_key: 'signup',
                      occurred_at: new Date(
                        RECORDED_NOW.getTime() - 48 * 3_600_000,
                      ).toISOString(),
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '44-ingest-invalid-occurred-at':
          await replayRaw(
            '44-ingest-invalid-occurred-at',
            { method: 'ingestBatch', rejection_code: 'INVALID_PAYLOAD' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-bad-time',
                      action_key: 'signup',
                      occurred_at: 'not-a-timestamp',
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '45-ingest-amount-required':
          await replayRaw(
            '45-ingest-amount-required',
            { method: 'ingestBatch', rejection_code: 'AMOUNT_REQUIRED' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-missing-amount',
                      action_key: 'ecosystem_interaction',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () =>
              prepareStep(minute, async () => {
                const doc = minipayLiveDoc({
                  actions: minipayLiveDoc().actions.map((action) =>
                    action.action_key === 'ecosystem_interaction'
                      ? { ...action, value_kind: 'amount_minor' }
                      : action,
                  ),
                });
                await side.collection(COLL.apps).insertOne(doc as never);
                const live = await credentials.issue('minipay', 'live');
                LIVE_PARTNER.credential_id = live.credential_id;
              }),
          );
          break;
        case '46-ingest-daily-cap-exhausted':
          await replayRaw(
            '46-ingest-daily-cap-exhausted',
            {
              method: 'ingestBatch',
              quarantine_reason: 'PARTNER_DAILY_CAP_EXHAUSTED',
            },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-cap-trip',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                const now = new Date(RECORDED_NOW.getTime() + minute * 60_000);
                await insertDailyCapDecoys(now);
                const startOfDay = new Date(
                  Date.UTC(
                    now.getUTCFullYear(),
                    now.getUTCMonth(),
                    now.getUTCDate(),
                  ),
                );
                await side.collection(COLL.receipts).insertMany([
                  {
                    partner_key: 'minipay',
                    credential_env: 'live',
                    outcome: 'accepted',
                    event_id: 'cap-seed-1',
                    action_key: 'signup',
                    occurred_at: now,
                    createdAt: startOfDay,
                    user_id: USER,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_LINKED,
                    config_revision: 3,
                  },
                  {
                    partner_key: 'minipay',
                    credential_env: 'live',
                    outcome: 'accepted',
                    event_id: 'cap-seed-2',
                    action_key: 'signup',
                    occurred_at: now,
                    createdAt: startOfDay,
                    user_id: USER,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_LINKED,
                    config_revision: 3,
                  },
                ]);
              }),
          );
          break;
        case '47-ingest-duplicate-e11000-on-create':
          await replayRaw(
            '47-ingest-duplicate-e11000-on-create',
            { method: 'ingestBatch', outcome: 'duplicate', via: 'E11000' },
            () => {
              const spy = jest.spyOn(receipts, 'findOne').mockImplementation(
                () =>
                  ({
                    lean: () => ({
                      exec: async () => null,
                    }),
                  }) as never,
              );
              return caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-e11000-race',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ).finally(() => spy.mockRestore());
            },
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await side.collection(COLL.receipts).insertOne({
                  partner_key: 'minipay',
                  credential_env: 'live',
                  event_id: 'evt-e11000-race',
                  action_key: 'signup',
                  outcome: 'accepted',
                  occurred_at: RECORDED_NOW,
                  user_id: USER,
                  identity_provider: 'minipay',
                  external_user_id: WALLET_LINKED,
                  config_revision: 3,
                });
              }),
          );
          break;
        case '48-credential-verify-revoked':
          await replayRaw(
            '48-credential-verify-revoked',
            { method: 'verify', status: 'revoked' },
            () =>
              caught(() =>
                credentials.verify(issuedCredentialId, issuedPlaintext),
              ),
            async () =>
              prepareStep(minute, async () => {
                await issueMinipaySandbox();
                await credentials.revoke('minipay', issuedCredentialId);
              }),
          );
          break;
        case '49-registry-list-sorted-three':
          await replayRaw(
            '49-registry-list-sorted-three',
            { method: 'list', note: 'aaa + demoapp + zzz decoys' },
            () => caught(() => registry.list()),
            async () => prepareStep(minute, async () => seedDemoApp()),
          );
          break;
        case '50-credential-list-sandbox-env-filter':
          await replayRaw(
            '50-credential-list-sandbox-env-filter',
            { method: 'listForPartner', partnerKey: 'minipay', env: 'sandbox' },
            () =>
              caught(() => credentials.listForPartner('minipay', 'sandbox')),
            async () =>
              prepareStep(
                minute,
                async () => {
                  await seedMinipayLive();
                  await insertCredentialListDecoys();
                  await credentials.issue('minipay', 'sandbox');
                  await credentials.issue('minipay', 'live');
                },
                { registryDecoys: false },
              ),
          );
          break;
        default:
          throw new Error(`Unknown step ${name}`);
      }
    }

    const STEP_NAMES = [
      '01-registry-list-empty',
      '02-registry-get-missing',
      '03-registry-create-demoapp',
      '04-registry-get-found',
      '05-registry-create-duplicate',
      '06-registry-create-invalid',
      '07-registry-update-found',
      '08-registry-update-missing',
      '09-registry-seed-minipay-create',
      '10-registry-seed-minipay-idempotent',
      '11-credential-list-empty',
      '12-credential-issue-sandbox',
      '13-credential-issue-second',
      '14-credential-issue-cap',
      '15-credential-verify-success',
      '16-credential-verify-wrong-secret',
      '17-credential-verify-missing',
      '18-credential-revoke',
      '19-credential-revoke-idempotent',
      '20-credential-revoke-missing',
      '21-breaker-accept',
      '22-breaker-kill-switch',
      '23-breaker-daily-cap',
      '24-breaker-store-failure',
      '25-ingest-reject-missing-event-id',
      '26-ingest-reject-unknown-action',
      '27-ingest-quarantine-unlinked',
      '28-ingest-sandbox-accept',
      '29-ingest-live-accept',
      '30-ingest-duplicate-fast-path',
      '31-ingest-kill-switch-quarantine',
      '32-ingest-legacy-outbox-skip-emit',
      '33-ingest-promote-on-retry',
      '34-ingest-receipt-store-failure',
      '35-reattribute-promote-live',
      '36-reattribute-stamp-when-suspended',
      '37-reattribute-sandbox-accept',
      '38-ingest-action-disabled',
      '39-ingest-partner-status-draft',
      '40-ingest-partner-status-suspended',
      '41-ingest-sandbox-status-live-credential',
      '42-ingest-identity-missing',
      '43-ingest-replay-window-exceeded',
      '44-ingest-invalid-occurred-at',
      '45-ingest-amount-required',
      '46-ingest-daily-cap-exhausted',
      '47-ingest-duplicate-e11000-on-create',
      '48-credential-verify-revoked',
      '49-registry-list-sorted-three',
      '50-credential-list-sandbox-env-filter',
    ] as const;

    it.each(STEP_NAMES)('%s', async (name) => {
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
      try {
        await runRecordedStep(name);
      } finally {
        jest.useRealTimers();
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

function redactedCredentialChanges(
  connection: () => Connection,
  collection: string,
): EffectSource {
  const inner = changedRowsIn(connection, collection);
  return {
    begin: () => inner.begin(),
    end: async () => {
      const changes = (await inner.end()) as RecordedRowChange[];
      return changes.map((change) => {
        const row = { ...change.row };
        delete row.secret_hash;
        delete row.secret_salt;
        delete row.hmac_secret_encrypted;
        return { ...change, row };
      });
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
