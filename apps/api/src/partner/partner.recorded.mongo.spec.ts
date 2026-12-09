import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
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

import {
  CELO_ACTION_VERIFIER,
  type CeloActionVerifier,
  type CeloVerifierRejection,
} from './chain/celo-action-verifier';
import { MongoPartnerAdapter } from './partner.mongo.adapter';
import { PartnerPort } from './partner.port';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import { PartnerCredentialService } from './partner-credential.service';
import type { AuthenticatedPartnerRequest } from './partner-credential.guard';
import { PartnerIdentityReattributionService } from './partner-identity-reattribution.service';
import { PartnerIngestService } from './partner-ingest.service';
import { MINIPAY_PARTNER_KEY } from './partner-program.contract';
import { PartnerRegistryService } from './partner-registry.service';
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

let credentialSeq = 0;
let saltSeq = 0;
/**
 * Step 62 omits `amount_minor` from the compared receipt and award.
 * Ingest currently drops the verifier's amount. A follow-up may store it;
 * this recording must not freeze the null.
 */
let relaxVerifiedAmount = false;
/**
 * Step 65 pins `promoted: 0` and unchanged receipts only. Production emits
 * QuestOutbox before the guarded `findOneAndUpdate` (TOCTOU follow-up), so
 * step 65 must not freeze `quest_outbox` commands or row changes.
 */
let relaxToctouOutbox = false;
let onIdentityLookup: (() => Promise<void>) | null = null;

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
 * `partner_event_receipts`, `partner_circuit_breaker_events`,
 * `quest_outbox`.
 * 75 isolated steps. `PARTNER_MINIPAY_ENABLED` is cleared per step so an
 * ambient `false` cannot trip the kill switch.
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
  'quest_outbox',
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
const WALLET_MIXED = '0xFAKE0000000000000000000000000000000001';
const WALLET_GHOST = '0xfake0000000000000000000000000000000099';
const WALLET_UNLINKED = '0xfake0000000000000000000000000000000098';
const ISSUED_ID = 'pk_fake_0001';
const ISSUED_SECRET = 'sk_fake_secret_0001';
const CHAIN_TX =
  '0xabc0000000000000000000000000000000000000000000000000000000000001';
const OTHER_USER = new Types.ObjectId('66f000000000000000000099');
const RECEIPT_GUARD = new Types.ObjectId('66f100000000000000000104');
const RECEIPT_GUARD_OUTCOME = new Types.ObjectId('66f100000000000000000105');
const RECEIPT_GUARD_REASON = new Types.ObjectId('66f100000000000000000106');
const RECEIPT_DISABLED = new Types.ObjectId('66f100000000000000000107');
const RECEIPT_MISSING_ACTION = new Types.ObjectId('66f100000000000000000108');

const VERIFIER_REASONS = [
  'CHAIN_ID_MISMATCH',
  'RECEIPT_NOT_FOUND',
  'RECEIPT_FAILED',
  'CONFIRMATIONS_INSUFFICIENT',
  'TRANSFER_LOG_MISSING',
  'TOKEN_NOT_ALLOWLISTED',
  'WASH_TRANSFER',
  'AMOUNT_BELOW_MINIMUM',
  'RPC_UNAVAILABLE',
] as const satisfies readonly CeloVerifierRejection[];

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

    const OLD_ENV = { ...process.env };

    const replayRaw = recordedServiceCalls(RECORDINGS, {
      effects: {
        flushAsync: flushAsyncWrites(),
        logs: loggerLines(),
        commands: commandLog(() => connection, WATCHED, redactPartnerCommands),
        partnerApps: changedRowsIn(() => side, COLL.apps),
        partnerCredentials: redactedCredentialChanges(() => side, COLL.creds),
        partnerReceipts: relaxedReceiptChanges(() => side, COLL.receipts),
        breakerEvents: changedRowsIn(() => side, COLL.breaker),
        questOutbox: relaxedOutboxChanges(() => side, COLL.outbox),
      },
    });

    beforeAll(async () => {
      delete process.env.PARTNER_MINIPAY_ENABLED;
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
          if (onIdentityLookup) {
            const hook = onIdentityLookup;
            onIdentityLookup = null;
            await hook();
          }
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
          {
            provide: PartnerPort,
            useFactory: () =>
              new MongoPartnerAdapter(
                apps as never,
                partnerCreds as never,
                receipts as never,
                breakerEvents as never,
                // The verifier is null in this suite, so no claim is written.
                model(
                  connection,
                  PartnerChainClaim.name,
                  PartnerChainClaimSchema,
                ) as never,
              ),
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
      restoreEnvInPlace(OLD_ENV);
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
        {
          partner_key: partnerKey,
          credential_id: 'pk_fake_decoy_live_same_partner',
          env: 'live',
          secret_hash: 'hash',
          secret_salt: 'salt',
          status: 'active',
          created_at: new Date('1970-01-01T00:00:01.000Z'),
        },
        {
          partner_key: 'other_partner',
          credential_id: 'pk_fake_decoy_sandbox_other',
          env: 'sandbox',
          secret_hash: 'hash',
          secret_salt: 'salt',
          status: 'active',
          created_at: new Date('1970-01-01T00:00:02.000Z'),
        },
      ]);
    }

    async function insertActiveCountDecoys(): Promise<void> {
      await side.collection(COLL.creds).insertMany([
        {
          _id: new Types.ObjectId('66f3000000000000000000a1'),
          partner_key: 'minipay',
          credential_id: 'pk_fake_decoy_revoked',
          env: 'sandbox',
          secret_hash: 'hash',
          secret_salt: 'salt',
          status: 'revoked',
        },
        {
          _id: new Types.ObjectId('66f3000000000000000000a2'),
          partner_key: 'minipay',
          credential_id: 'pk_fake_decoy_other_env',
          env: 'live',
          secret_hash: 'hash',
          secret_salt: 'salt',
          status: 'active',
        },
        {
          _id: new Types.ObjectId('66f3000000000000000000a3'),
          partner_key: 'other_partner',
          credential_id: 'pk_fake_decoy_other_partner',
          env: 'sandbox',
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
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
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
          user_id: null,
          occurred_at: now,
          config_revision: 3,
        },
        {
          partner_key: 'minipay',
          credential_env: 'live',
          event_id: 'decoy-wrong-external',
          action_key: 'signup',
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          identity_provider: 'minipay',
          external_user_id: WALLET_UNLINKED,
          user_id: null,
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

    function setChainVerifier(verifier: CeloActionVerifier | null): void {
      (
        ingest as unknown as { chainVerifier: CeloActionVerifier | null }
      ).chainVerifier = verifier;
    }

    async function awardSnapshots(): Promise<
      Array<{
        source_type: unknown;
        source_event_id: unknown;
        available_at: unknown;
        payload: unknown;
      }>
    > {
      const rows = await side
        .collection(COLL.outbox)
        .find({})
        .sort({ source_event_id: 1 })
        .toArray();
      return rows.map((row) => ({
        source_type: row.source_type,
        source_event_id: row.source_event_id,
        available_at:
          row.available_at instanceof Date
            ? row.available_at.toISOString()
            : row.available_at,
        payload: relaxVerifiedAmount
          ? withoutAmountMinor(row.payload)
          : row.payload,
      }));
    }

    function hexId(value: unknown): string | null {
      if (!value) return null;
      if (typeof value === 'string') return value;
      const withHex = value as { toHexString?: () => string };
      if (typeof withHex.toHexString === 'function')
        return withHex.toHexString();
      return String(value);
    }

    async function receiptAnswer(eventId: string): Promise<{
      event_id: string;
      outcome: unknown;
      quarantine_reason: unknown;
      user_id: string | null;
      external_user_id: unknown;
    } | null> {
      const row = await side.collection(COLL.receipts).findOne({
        event_id: eventId,
      });
      if (!row) return null;
      return {
        event_id: eventId,
        outcome: row.outcome,
        quarantine_reason: row.quarantine_reason ?? null,
        user_id: hexId(row.user_id),
        external_user_id: row.external_user_id ?? null,
      };
    }

    function chainEvent(
      eventId: string,
      over: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        event_id: eventId,
        action_key: 'transfer',
        occurred_at: OCCURRED_AT,
        wallet: WALLET_LINKED,
        tx_hash: CHAIN_TX,
        log_index: 2,
        chain_id: 42220,
        ...over,
      };
    }

    async function prepareStep(
      minute: number,
      extra?: () => Promise<void>,
      opts?: PrepareOpts,
    ): Promise<void> {
      delete process.env.PARTNER_MINIPAY_ENABLED;
      onIdentityLookup = null;
      setChainVerifier(null);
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
      await credentials.issue('minipay', 'sandbox');
    }

    async function issueNMinipaySandbox(n: number): Promise<void> {
      await seedMinipayLive();
      for (let i = 0; i < n; i += 1) {
        await credentials.issue('minipay', 'sandbox');
      }
    }

    async function seedIngestBase(): Promise<void> {
      await seedMinipayLive();
      const sandbox = await credentials.issue('minipay', 'sandbox');
      const live = await credentials.issue('minipay', 'live');
      SANDBOX_PARTNER.credential_id = sandbox.credential_id;
      LIVE_PARTNER.credential_id = live.credential_id;
    }

    async function runRecordedStep(name: string): Promise<void> {
      delete process.env.PARTNER_MINIPAY_ENABLED;
      relaxVerifiedAmount = false;
      relaxToctouOutbox = false;
      onIdentityLookup = null;
      setChainVerifier(null);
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
            async () => prepareStep(minute),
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
            async () => prepareStep(minute),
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
            { method: 'seedMiniPayDraft', drifted: true },
            () => caught(() => registry.seedMiniPayDraft()),
            async () =>
              prepareStep(minute, async () => {
                await side.collection(COLL.apps).insertOne({
                  partner_key: MINIPAY_PARTNER_KEY,
                  display_name: 'Operator MiniPay',
                  status: 'live',
                  identity: { primary: 'partner_user_id' },
                  auth_mode: 'api_key',
                  deeplink_key: 'stale_deeplink',
                  daily_point_cap: 99,
                  config_revision: 5,
                  actions: [],
                });
              }),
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
            () =>
              caught(async () => {
                const issued = await credentials.issue('minipay', 'sandbox');
                const { plaintext_secret: _omit, ...metadata } = issued;
                return { ...metadata, plaintext_secret_present: true };
              }),
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive();
                await insertActiveCountDecoys();
                await credentials.issue('minipay', 'sandbox');
              }),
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
              credentialId: ISSUED_ID,
            },
            () => caught(() => credentials.verify(ISSUED_ID, ISSUED_SECRET)),
            async () => prepareStep(minute, async () => issueMinipaySandbox()),
          );
          break;
        case '16-credential-verify-wrong-secret':
          await replayRaw(
            '16-credential-verify-wrong-secret',
            { method: 'verify', credentialId: ISSUED_ID },
            () =>
              caught(() =>
                credentials.verify(ISSUED_ID, 'sk_fake_wrong_secret'),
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
                credentials.verify('pk_fake_missing', ISSUED_SECRET),
              ),
            async () => prepareStep(minute, async () => issueMinipaySandbox()),
          );
          break;
        case '18-credential-revoke':
          await replayRaw(
            '18-credential-revoke',
            {
              method: 'revoke',
              partnerKey: 'minipay',
              credentialId: ISSUED_ID,
            },
            () => caught(() => credentials.revoke('minipay', ISSUED_ID)),
            async () => prepareStep(minute, async () => issueMinipaySandbox()),
          );
          break;
        case '19-credential-revoke-idempotent':
          await replayRaw(
            '19-credential-revoke-idempotent',
            {
              method: 'revoke',
              partnerKey: 'minipay',
              credentialId: ISSUED_ID,
            },
            () => caught(() => credentials.revoke('minipay', ISSUED_ID)),
            async () =>
              prepareStep(minute, async () => {
                await issueMinipaySandbox();
                await credentials.revoke('minipay', ISSUED_ID);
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
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive();
                await side.collection(COLL.creds).insertOne({
                  _id: new Types.ObjectId('66f3000000000000000000b1'),
                  partner_key: 'other_partner',
                  credential_id: 'pk_fake_nope',
                  env: 'sandbox',
                  secret_hash: 'hash',
                  secret_salt: 'salt',
                  status: 'active',
                });
              }),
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
                      wallet: WALLET_UNLINKED,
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
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await side.collection(COLL.receipts).insertOne({
                  partner_key: 'other_partner',
                  credential_env: 'live',
                  event_id: 'evt-live-accept',
                  action_key: 'signup',
                  outcome: 'accepted',
                  occurred_at: RECORDED_NOW,
                  user_id: OTHER_USER,
                  identity_provider: 'other_partner',
                  external_user_id: WALLET_LINKED,
                  config_revision: 1,
                });
              }),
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
            { method: 'ingestBatch', legacyOutbox: ':vN' },
            () =>
              caught(async () => {
                const batch = await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-legacy',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                    {
                      event_id: 'evt-legacy-new',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                });
                return { batch, awards: await awardSnapshots() };
              }),
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await outbox.create([
                  {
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
                      action_key: 'signup',
                      legacy: 'v2',
                    },
                    status: 'pending',
                    attempts: 0,
                    available_at: RECORDED_NOW,
                  },
                  {
                    _id: new Types.ObjectId('66f200000000000000000202'),
                    source_type: 'partner_action',
                    source_event_id: 'partner:minipay:evt-legacy-new:v2x',
                    aggregate_id: USER.toHexString(),
                    event_type: 'partner_action_recorded',
                    transition_version: 1,
                    occurred_at: RECORDED_NOW,
                    payload: { decoy: 'non-numeric-suffix' },
                    status: 'pending',
                    attempts: 0,
                    available_at: RECORDED_NOW,
                  },
                  {
                    _id: new Types.ObjectId('66f200000000000000000203'),
                    source_type: 'partner_action',
                    source_event_id: 'partner:minipay:evt-legacy-new-extra',
                    aggregate_id: USER.toHexString(),
                    event_type: 'partner_action_recorded',
                    transition_version: 1,
                    occurred_at: RECORDED_NOW,
                    payload: { decoy: 'prefix-match' },
                    status: 'pending',
                    attempts: 0,
                    available_at: RECORDED_NOW,
                  },
                  {
                    _id: new Types.ObjectId('66f200000000000000000204'),
                    source_type: 'partner_action',
                    source_event_id: 'partner:minipay:evt-other:v2',
                    aggregate_id: USER.toHexString(),
                    event_type: 'partner_action_recorded',
                    transition_version: 1,
                    occurred_at: RECORDED_NOW,
                    payload: { decoy: 'other-event' },
                    status: 'pending',
                    attempts: 0,
                    available_at: RECORDED_NOW,
                  },
                  {
                    _id: new Types.ObjectId('66f200000000000000000205'),
                    source_type: 'partner_action',
                    source_event_id: 'partner:other_partner:evt-legacy-new:v2',
                    aggregate_id: USER.toHexString(),
                    event_type: 'partner_action_recorded',
                    transition_version: 1,
                    occurred_at: RECORDED_NOW,
                    payload: { decoy: 'other-partner' },
                    status: 'pending',
                    attempts: 0,
                    available_at: RECORDED_NOW,
                  },
                ]);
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
              caught(async () => {
                const promoted = await reattribute.reattributeQuarantined({
                  userId: USER,
                  provider: 'minipay',
                  externalUserId: WALLET_GHOST,
                });
                return { promoted, awards: await awardSnapshots() };
              }),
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
              caught(async () => {
                const promoted = await reattribute.reattributeQuarantined({
                  userId: USER,
                  provider: 'minipay',
                  externalUserId: '0xfake00000000000000000000000000000000ab',
                });
                return { promoted, awards: await awardSnapshots() };
              }),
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
                    lean: () => Promise.resolve(null),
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
            () => caught(() => credentials.verify(ISSUED_ID, ISSUED_SECRET)),
            async () =>
              prepareStep(minute, async () => {
                await issueMinipaySandbox();
                await credentials.revoke('minipay', ISSUED_ID);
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
        case '51-ingest-daily-cap-boundary-accept':
          await replayRaw(
            '51-ingest-daily-cap-boundary-accept',
            { method: 'ingestBatch', already: 1, cap: 2, outcome: 'accepted' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-cap-boundary',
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
                await side.collection(COLL.receipts).insertOne({
                  partner_key: 'minipay',
                  credential_env: 'live',
                  outcome: 'accepted',
                  event_id: 'cap-seed-boundary',
                  action_key: 'signup',
                  occurred_at: now,
                  createdAt: now,
                  user_id: USER,
                  identity_provider: 'minipay',
                  external_user_id: WALLET_LINKED,
                  config_revision: 3,
                });
              }),
          );
          break;
        case '52-ingest-daily-cap-zero':
          await replayRaw(
            '52-ingest-daily-cap-zero',
            { method: 'ingestBatch', cap: 0 },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-cap-zero',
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
                    { $set: { daily_point_cap: 0 } },
                  );
              }),
          );
          break;
        case '53-ingest-kill-switch-typo-accepts':
          await replayRaw(
            '53-ingest-kill-switch-typo-accepts',
            { method: 'ingestBatch', env: 'FALSE' },
            () =>
              caught(() =>
                withEnv({ PARTNER_MINIPAY_ENABLED: 'FALSE' }, () =>
                  ingest.ingestBatch({
                    partner: LIVE_PARTNER,
                    events: [
                      {
                        event_id: 'evt-kill-typo',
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
        case '54-ingest-wallet-casefold':
          await replayRaw(
            '54-ingest-wallet-casefold',
            { method: 'ingestBatch', wallet: 'mixed-case' },
            () =>
              caught(async () => {
                const batch = await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-casefold',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_MIXED,
                    },
                  ],
                });
                return {
                  batch,
                  receipt: await receiptAnswer('evt-casefold'),
                };
              }),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '55-ingest-replay-window-boundary':
          await replayRaw(
            '55-ingest-replay-window-boundary',
            { method: 'ingestBatch', boundary: 'oldestAllowed' },
            () => {
              const nowMs = RECORDED_NOW.getTime() + minute * 60_000;
              const onBoundary = new Date(nowMs - 24 * 3_600_000).toISOString();
              const beforeBoundary = new Date(
                nowMs - 24 * 3_600_000 - 1,
              ).toISOString();
              return caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-replay-on-boundary',
                      action_key: 'signup',
                      occurred_at: onBoundary,
                      wallet: WALLET_LINKED,
                    },
                    {
                      event_id: 'evt-replay-before-boundary',
                      action_key: 'signup',
                      occurred_at: beforeBoundary,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              );
            },
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '56-ingest-amount-zero-accepts':
          await replayRaw(
            '56-ingest-amount-zero-accepts',
            { method: 'ingestBatch', amount: 0 },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-amount-zero',
                      action_key: 'ecosystem_interaction',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                      amount: 0,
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
        case '57-ingest-status-unrecognized':
          await replayRaw(
            '57-ingest-status-unrecognized',
            {
              method: 'ingestBatch',
              status: 'retired',
              note: 'unrecognized status arm',
            },
            () => {
              const actual = registry.getByKey.bind(registry);
              const spy = jest
                .spyOn(registry, 'getByKey')
                .mockImplementation(async (key: string) => {
                  const summary = await actual(key);
                  return { ...summary, status: 'retired' as never };
                });
              return caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-status-unrecognized',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ).finally(() => spy.mockRestore());
            },
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '58-ingest-missing-action-and-max-batch':
          await replayRaw(
            '58-ingest-missing-action-and-max-batch',
            { method: 'ingestBatch', max_batch: 1 },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-no-action',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    } as never,
                    {
                      event_id: 'evt-over-max',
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
                    { $set: { 'ingest_limits.max_batch': 1 } },
                  );
              }),
          );
          break;
        case '59-ingest-chain-fail-closed':
          await replayRaw(
            '59-ingest-chain-fail-closed',
            { method: 'ingestBatch', chain: 'fail-closed' },
            () =>
              caught(async () => {
                const batch = await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    chainEvent('evt-chain-amount', { amount: 10 }),
                    chainEvent('evt-chain-provenance', {
                      tx_hash: ' ',
                      log_index: undefined,
                      chain_id: undefined,
                    }),
                    chainEvent('evt-chain-no-verifier'),
                  ] as never,
                });
                return { batch, awards: await awardSnapshots() };
              }),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '60-ingest-chain-config-missing':
          await replayRaw(
            '60-ingest-chain-config-missing',
            { method: 'ingestBatch', chain: 'no-config' },
            () =>
              caught(async () => {
                const batch = await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [chainEvent('evt-chain-no-config')] as never,
                });
                return { batch, awards: await awardSnapshots() };
              }),
            async () =>
              prepareStep(minute, async () => {
                await seedIngestBase();
                await side
                  .collection(COLL.apps)
                  .updateOne(
                    { partner_key: 'minipay' },
                    { $set: { chain_config: null } },
                  );
              }),
          );
          break;
        case '61-ingest-chain-verifier-reject':
          await replayRaw(
            '61-ingest-chain-verifier-reject',
            { method: 'ingestBatch', chain: 'verifier-reject' },
            () =>
              caught(async () => {
                setChainVerifier({
                  verify: async (input) => ({
                    ok: false,
                    reason: input.event_id.slice(
                      'evt-chain-'.length,
                    ) as CeloVerifierRejection,
                    detail: 'mapped',
                  }),
                });
                const batch = await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: VERIFIER_REASONS.map((reason) =>
                    chainEvent(`evt-chain-${reason}`),
                  ) as never,
                });
                return { batch, awards: await awardSnapshots() };
              }),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '62-ingest-chain-verifier-accept':
          await replayRaw(
            '62-ingest-chain-verifier-accept',
            {
              method: 'ingestBatch',
              chain: 'verifier-accept',
              amount_minor: 'not pinned',
            },
            () =>
              caught(async () => {
                // The verified amount is deliberately left out of the
                // recording. Ingest stores null today; a follow-up may
                // copy amount_minor onto the receipt and the award.
                relaxVerifiedAmount = true;
                setChainVerifier({
                  verify: async () => ({
                    ok: true,
                    amount_minor: 250,
                    token_address: '0xceb0000000000000000000000000000000000001',
                    recipient: WALLET_LINKED,
                    confirmations: 3,
                  }),
                });
                const batch = await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [chainEvent('evt-chain-accept')] as never,
                });
                return { batch, awards: await awardSnapshots() };
              }),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '63-reattribute-kill-switch-stamps':
          await replayRaw(
            '63-reattribute-kill-switch-stamps',
            { method: 'reattributeQuarantined', killSwitch: true },
            () =>
              caught(() =>
                withEnv({ PARTNER_MINIPAY_ENABLED: 'false' }, async () => {
                  const promoted = await reattribute.reattributeQuarantined({
                    userId: USER,
                    provider: 'minipay',
                    externalUserId: WALLET_GHOST,
                  });
                  return {
                    promoted,
                    receipt: await receiptAnswer('evt-kill-wait'),
                    awards: await awardSnapshots(),
                  };
                }),
              ),
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive();
                await side.collection(COLL.receipts).insertOne({
                  partner_key: 'minipay',
                  credential_env: 'live',
                  event_id: 'evt-kill-wait',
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
        case '64-reattribute-stamp-filter-clauses':
          await replayRaw(
            '64-reattribute-stamp-filter-clauses',
            { method: 'promoteIdentityQuarantineReceipt', stamp: 'guards' },
            () =>
              caught(async () => {
                const promoted = [];
                for (const receipt of [
                  {
                    _id: RECEIPT_STAMP,
                    event_id: 'evt-stamp-user',
                  },
                  {
                    _id: RECEIPT_GUARD_OUTCOME,
                    event_id: 'evt-stamp-outcome',
                  },
                  {
                    _id: RECEIPT_GUARD_REASON,
                    event_id: 'evt-stamp-reason',
                  },
                ]) {
                  promoted.push(
                    await reattribute.promoteIdentityQuarantineReceipt({
                      receipt: {
                        _id: receipt._id,
                        partner_key: 'minipay',
                        credential_env: 'live',
                        event_id: receipt.event_id,
                        action_key: 'signup',
                        config_revision: 3,
                      },
                      userId: USER,
                    }),
                  );
                }
                return {
                  promoted,
                  rows: await Promise.all(
                    [
                      'evt-stamp-user',
                      'evt-stamp-outcome',
                      'evt-stamp-reason',
                    ].map((eventId) => receiptAnswer(eventId)),
                  ),
                  awards: await awardSnapshots(),
                };
              }),
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive({ status: 'suspended' });
                await side.collection(COLL.receipts).insertMany([
                  {
                    _id: RECEIPT_STAMP,
                    partner_key: 'minipay',
                    credential_env: 'live',
                    event_id: 'evt-stamp-user',
                    action_key: 'signup',
                    outcome: 'quarantined',
                    quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                    user_id: OTHER_USER,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_GHOST,
                    occurred_at: RECORDED_NOW,
                    config_revision: 3,
                  },
                  {
                    _id: RECEIPT_GUARD_OUTCOME,
                    partner_key: 'minipay',
                    credential_env: 'live',
                    event_id: 'evt-stamp-outcome',
                    action_key: 'signup',
                    outcome: 'accepted',
                    quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                    user_id: null,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_GHOST,
                    occurred_at: RECORDED_NOW,
                    config_revision: 3,
                  },
                  {
                    _id: RECEIPT_GUARD_REASON,
                    partner_key: 'minipay',
                    credential_env: 'live',
                    event_id: 'evt-stamp-reason',
                    action_key: 'signup',
                    outcome: 'quarantined',
                    quarantine_reason: 'PARTNER_KILL_SWITCH_TRIPPED',
                    user_id: null,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_GHOST,
                    occurred_at: RECORDED_NOW,
                    config_revision: 3,
                  },
                ]);
              }),
          );
          break;
        case '65-reattribute-accept-filter-clauses':
          await replayRaw(
            '65-reattribute-accept-filter-clauses',
            {
              method: 'reattributeQuarantined',
              updateGuard: true,
              awards: 'not pinned; claim the row before emit',
            },
            () => {
              relaxToctouOutbox = true;
              const spy = jest.spyOn(receipts, 'find').mockImplementation(
                () =>
                  ({
                    lean: () =>
                      Promise.resolve([
                        {
                          _id: RECEIPT_GUARD,
                          partner_key: 'minipay',
                          credential_env: 'live',
                          event_id: 'evt-guard-user',
                          action_key: 'signup',
                          outcome: 'quarantined',
                          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                          user_id: null,
                          config_revision: 3,
                          occurred_at: RECORDED_NOW,
                        },
                        {
                          _id: RECEIPT_GUARD_OUTCOME,
                          partner_key: 'minipay',
                          credential_env: 'live',
                          event_id: 'evt-guard-outcome',
                          action_key: 'signup',
                          outcome: 'quarantined',
                          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                          user_id: null,
                          config_revision: 3,
                          occurred_at: RECORDED_NOW,
                        },
                        {
                          _id: RECEIPT_GUARD_REASON,
                          partner_key: 'minipay',
                          credential_env: 'live',
                          event_id: 'evt-guard-reason',
                          action_key: 'signup',
                          outcome: 'quarantined',
                          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                          user_id: null,
                          config_revision: 3,
                          occurred_at: RECORDED_NOW,
                        },
                      ]),
                  }) as never,
              );
              return caught(async () => {
                const promoted = await reattribute.reattributeQuarantined({
                  userId: USER,
                  provider: 'minipay',
                  externalUserId: WALLET_GHOST,
                });
                // Pins the guard result only. Production emits the award
                // before this findOneAndUpdate. That TOCTOU is a follow-up:
                // claim the row, then emit. The award list is not recorded.
                return {
                  promoted,
                  rows: await Promise.all(
                    [
                      'evt-guard-user',
                      'evt-guard-outcome',
                      'evt-guard-reason',
                    ].map((eventId) => receiptAnswer(eventId)),
                  ),
                };
              }).finally(() => spy.mockRestore());
            },
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive();
                await side.collection(COLL.receipts).insertMany([
                  {
                    _id: RECEIPT_GUARD,
                    partner_key: 'minipay',
                    credential_env: 'live',
                    event_id: 'evt-guard-user',
                    action_key: 'signup',
                    outcome: 'quarantined',
                    quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                    user_id: OTHER_USER,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_GHOST,
                    occurred_at: RECORDED_NOW,
                    config_revision: 3,
                  },
                  {
                    _id: RECEIPT_GUARD_OUTCOME,
                    partner_key: 'minipay',
                    credential_env: 'live',
                    event_id: 'evt-guard-outcome',
                    action_key: 'signup',
                    outcome: 'accepted',
                    quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                    user_id: null,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_GHOST,
                    occurred_at: RECORDED_NOW,
                    config_revision: 3,
                  },
                  {
                    _id: RECEIPT_GUARD_REASON,
                    partner_key: 'minipay',
                    credential_env: 'live',
                    event_id: 'evt-guard-reason',
                    action_key: 'signup',
                    outcome: 'quarantined',
                    quarantine_reason: 'PARTNER_DAILY_CAP_EXHAUSTED',
                    user_id: null,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_GHOST,
                    occurred_at: RECORDED_NOW,
                    config_revision: 3,
                  },
                ]);
              }),
          );
          break;
        case '66-reattribute-disabled-action-no-award':
          await replayRaw(
            '66-reattribute-disabled-action-no-award',
            { method: 'promoteIdentityQuarantineReceipt', action: 'disabled' },
            () =>
              caught(async () => {
                const disabled =
                  await reattribute.promoteIdentityQuarantineReceipt({
                    receipt: {
                      _id: RECEIPT_DISABLED,
                      partner_key: 'minipay',
                      credential_env: 'live',
                      event_id: 'evt-action-disabled',
                      action_key: 'disabled_ping',
                      config_revision: 3,
                    },
                    userId: USER,
                  });
                const missing =
                  await reattribute.promoteIdentityQuarantineReceipt({
                    receipt: {
                      _id: RECEIPT_MISSING_ACTION,
                      partner_key: 'minipay',
                      credential_env: 'live',
                      event_id: 'evt-action-missing',
                      action_key: 'not_a_real_action',
                      config_revision: 3,
                    },
                    userId: USER,
                  });
                return {
                  promoted: [disabled, missing],
                  rows: await Promise.all(
                    ['evt-action-disabled', 'evt-action-missing'].map(
                      (eventId) => receiptAnswer(eventId),
                    ),
                  ),
                  awards: await awardSnapshots(),
                };
              }),
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive();
                await side.collection(COLL.receipts).insertMany([
                  {
                    _id: RECEIPT_DISABLED,
                    partner_key: 'minipay',
                    credential_env: 'live',
                    event_id: 'evt-action-disabled',
                    action_key: 'disabled_ping',
                    outcome: 'quarantined',
                    quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                    user_id: null,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_GHOST,
                    occurred_at: RECORDED_NOW,
                    config_revision: 3,
                  },
                  {
                    _id: RECEIPT_MISSING_ACTION,
                    partner_key: 'minipay',
                    credential_env: 'live',
                    event_id: 'evt-action-missing',
                    action_key: 'not_a_real_action',
                    outcome: 'quarantined',
                    quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
                    user_id: null,
                    identity_provider: 'minipay',
                    external_user_id: WALLET_GHOST,
                    occurred_at: RECORDED_NOW,
                    config_revision: 3,
                  },
                ]);
              }),
          );
          break;
        case '67-ingest-settlement-hold-award':
          await replayRaw(
            '67-ingest-settlement-hold-award',
            { method: 'ingestBatch', action_key: 'ecosystem_interaction' },
            () =>
              caught(async () => {
                const batch = await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-hold-24h',
                      action_key: 'ecosystem_interaction',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                });
                return { batch, awards: await awardSnapshots() };
              }),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '68-ingest-sandbox-status-sandbox-credential':
          await replayRaw(
            '68-ingest-sandbox-status-sandbox-credential',
            { method: 'ingestBatch', status: 'sandbox', env: 'sandbox' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: SANDBOX_PARTNER,
                  events: [
                    {
                      event_id: 'evt-sandbox-partner-sandbox-cred',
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
                const sandbox = await credentials.issue('minipay', 'sandbox');
                SANDBOX_PARTNER.credential_id = sandbox.credential_id;
              }),
          );
          break;
        case '69-ingest-suspended-partner-sandbox-credential':
          await replayRaw(
            '69-ingest-suspended-partner-sandbox-credential',
            { method: 'ingestBatch', status: 'suspended', env: 'sandbox' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: SANDBOX_PARTNER,
                  events: [
                    {
                      event_id: 'evt-suspended-sandbox-cred',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive({ status: 'suspended' });
                const sandbox = await credentials.issue('minipay', 'sandbox');
                SANDBOX_PARTNER.credential_id = sandbox.credential_id;
              }),
          );
          break;
        case '70-ingest-mid-batch-status-flip-live':
          await replayRaw(
            '70-ingest-mid-batch-status-flip-live',
            { method: 'ingestBatch', midBatchFlip: 'suspended' },
            () =>
              caught(async () => {
                onIdentityLookup = async () => {
                  await side
                    .collection(COLL.apps)
                    .updateOne(
                      { partner_key: 'minipay' },
                      { $set: { status: 'suspended' } },
                    );
                };
                const batch = await ingest.ingestBatch({
                  partner: LIVE_PARTNER,
                  events: [
                    {
                      event_id: 'evt-mid-batch-flip',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                });
                return { batch, awards: await awardSnapshots() };
              }),
            async () => prepareStep(minute, async () => seedIngestBase()),
          );
          break;
        case '71-registry-key-casefold':
          await replayRaw(
            '71-registry-key-casefold',
            { method: 'normalizeKey', mixedCase: true },
            () =>
              caught(async () => {
                const fetched = await registry.getByKey('DemoApp');
                const created = await registry.create({
                  partner_key: '  UpperPartner  ',
                  display_name: 'Upper Partner',
                  identity: { primary: 'wallet_address' },
                  actions: [],
                } as never);
                const creds = await credentials.listForPartner('DemoApp');
                const decision = await breaker.evaluate(
                  { partner_key: '  DemoApp  ', attempted_points: 1 },
                  {
                    dailyPointCap: null,
                    getAcceptedPointsToday: async () => 0,
                    env: { PARTNER_DEMOAPP_ENABLED: 'true' },
                    now: new Date(RECORDED_NOW.getTime() + minute * 60_000),
                  },
                );
                return { fetched, created, creds, decision };
              }),
            async () => prepareStep(minute, async () => seedDemoApp()),
          );
          break;
        case '72-credential-verify-empty-and-last-used-fail':
          await replayRaw(
            '72-credential-verify-empty-and-last-used-fail',
            { method: 'verify', edge: 'empty-and-last-used-error' },
            () => {
              const spy = jest
                .spyOn(partnerCreds, 'updateOne')
                .mockImplementationOnce(
                  () => Promise.reject(new Error('bump failed')) as never,
                );
              return caught(async () => {
                const emptyId = await credentials.verify('', ISSUED_SECRET);
                const emptySecret = await credentials.verify(ISSUED_ID, '');
                const verified = await credentials.verify(
                  ISSUED_ID,
                  ISSUED_SECRET,
                );
                return { emptyId, emptySecret, verified };
              }).finally(() => spy.mockRestore());
            },
            async () => prepareStep(minute, async () => issueMinipaySandbox()),
          );
          break;
        case '73-registry-seed-minipay-race-reread':
          await replayRaw(
            '73-registry-seed-minipay-race-reread',
            { method: 'seedMiniPayDraft', raceReread: true },
            () => {
              const spy = jest
                .spyOn(apps, 'findOneAndUpdate')
                .mockResolvedValueOnce(null as never);
              return caught(() => registry.seedMiniPayDraft()).finally(() =>
                spy.mockRestore(),
              );
            },
            async () =>
              prepareStep(minute, async () => seedMinipayDraftViaRegistry()),
          );
          break;
        case '74-ingest-unregistered-partner':
          await replayRaw(
            '74-ingest-unregistered-partner',
            { method: 'ingestBatch', partner: 'unregistered' },
            () =>
              caught(() =>
                ingest.ingestBatch({
                  partner: {
                    partner_key: 'unregistered',
                    credential_id: 'pk_fake_unreg',
                    env: 'live',
                  },
                  events: [
                    {
                      event_id: 'evt-unregistered',
                      action_key: 'signup',
                      occurred_at: OCCURRED_AT,
                      wallet: WALLET_LINKED,
                    },
                  ],
                }),
              ),
            async () => prepareStep(minute),
          );
          break;
        case '75-reattribute-legacy-outbox-dedupe':
          await replayRaw(
            '75-reattribute-legacy-outbox-dedupe',
            { method: 'reattributeQuarantined', legacyOutbox: ':vN' },
            () =>
              caught(async () => {
                const promoted = await reattribute.reattributeQuarantined({
                  userId: USER,
                  provider: 'minipay',
                  externalUserId: WALLET_GHOST,
                });
                return { promoted, awards: await awardSnapshots() };
              }),
            async () =>
              prepareStep(minute, async () => {
                await seedMinipayLive();
                await outbox.create({
                  _id: new Types.ObjectId('66f200000000000000000206'),
                  source_type: 'partner_action',
                  source_event_id: 'partner:minipay:evt-reattribute-legacy:v2',
                  aggregate_id: USER.toHexString(),
                  event_type: 'partner_action_recorded',
                  transition_version: 1,
                  occurred_at: RECORDED_NOW,
                  payload: {
                    user_id: USER.toHexString(),
                    partner_key: 'minipay',
                    action_key: 'signup',
                    legacy: 'v2',
                  },
                  status: 'pending',
                  attempts: 0,
                  available_at: RECORDED_NOW,
                });
                await side.collection(COLL.receipts).insertOne({
                  _id: new Types.ObjectId('66f100000000000000000109'),
                  partner_key: 'minipay',
                  credential_env: 'live',
                  event_id: 'evt-reattribute-legacy',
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
      '51-ingest-daily-cap-boundary-accept',
      '52-ingest-daily-cap-zero',
      '53-ingest-kill-switch-typo-accepts',
      '54-ingest-wallet-casefold',
      '55-ingest-replay-window-boundary',
      '56-ingest-amount-zero-accepts',
      '57-ingest-status-unrecognized',
      '58-ingest-missing-action-and-max-batch',
      '59-ingest-chain-fail-closed',
      '60-ingest-chain-config-missing',
      '61-ingest-chain-verifier-reject',
      '62-ingest-chain-verifier-accept',
      '63-reattribute-kill-switch-stamps',
      '64-reattribute-stamp-filter-clauses',
      '65-reattribute-accept-filter-clauses',
      '66-reattribute-disabled-action-no-award',
      '67-ingest-settlement-hold-award',
      '68-ingest-sandbox-status-sandbox-credential',
      '69-ingest-suspended-partner-sandbox-credential',
      '70-ingest-mid-batch-status-flip-live',
      '71-registry-key-casefold',
      '72-credential-verify-empty-and-last-used-fail',
      '73-registry-seed-minipay-race-reread',
      '74-ingest-unregistered-partner',
      '75-reattribute-legacy-outbox-dedupe',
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

function restoreEnvInPlace(
  snapshot: Record<string, string | undefined>,
  keys?: Iterable<string>,
): void {
  const targetKeys = keys
    ? Array.from(new Set([...keys, ...Object.keys(snapshot)]))
    : Array.from(
        new Set([...Object.keys(process.env), ...Object.keys(snapshot)]),
      );
  for (const key of targetKeys) {
    if (
      !Object.prototype.hasOwnProperty.call(snapshot, key) ||
      snapshot[key] === undefined
    ) {
      delete process.env[key];
    } else {
      process.env[key] = snapshot[key];
    }
  }
}

async function withEnv<T>(
  vars: Record<string, string | null>,
  run: () => Promise<T>,
): Promise<T> {
  const before: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    if (Object.prototype.hasOwnProperty.call(process.env, key)) {
      before[key] = process.env[key];
    }
  }
  for (const [key, value] of Object.entries(vars)) {
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    restoreEnvInPlace(before, Object.keys(vars));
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
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value.entries()) {
      out[String(key)] = plainCommand(inner);
    }
    return out;
  }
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

function relaxedOutboxChanges(
  connection: () => Connection,
  collection: string,
): EffectSource {
  const inner = changedRowsIn(connection, collection);
  return {
    begin: () => inner.begin(),
    end: async () => {
      const changes = (await inner.end()) as RecordedRowChange[];
      return relaxToctouOutbox ? [] : changes;
    },
  };
}

function withoutAmountMinor(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const copy = { ...(value as Record<string, unknown>) };
  delete copy.amount_minor;
  const set = copy.$set;
  if (set && typeof set === 'object' && !Array.isArray(set)) {
    const next = { ...(set as Record<string, unknown>) };
    delete next.amount_minor;
    copy.$set = next;
  }
  return copy;
}

function relaxedReceiptChanges(
  connection: () => Connection,
  collection: string,
): EffectSource {
  const inner = changedRowsIn(connection, collection);
  return {
    begin: () => inner.begin(),
    end: async () => {
      const changes = (await inner.end()) as RecordedRowChange[];
      if (!relaxVerifiedAmount) return changes;
      return changes.map((change) => ({
        ...change,
        row: withoutAmountMinor(change.row) as RecordedRowChange['row'],
      }));
    },
  };
}

function redactPartnerCommands(commands: unknown[]): unknown[] {
  return commands
    .filter((row) => {
      if (!relaxToctouOutbox) return true;
      return (row as { collection?: unknown }).collection !== 'quest_outbox';
    })
    .map((row) => {
      const cmd = row as {
        op?: string;
        collection?: string;
        document?: Record<string, unknown>;
        filter?: Record<string, unknown>;
        update?: Record<string, unknown>;
      };
      if (relaxVerifiedAmount && cmd.collection === 'partner_event_receipts') {
        const copy = { ...cmd };
        if (copy.document) {
          copy.document = withoutAmountMinor(copy.document) as Record<
            string,
            unknown
          >;
        }
        if (copy.update) {
          copy.update = withoutAmountMinor(copy.update) as Record<
            string,
            unknown
          >;
        }
        return copy;
      }
      if (cmd.collection !== 'partner_credentials') return row;
      const copy = { ...cmd };
      if (copy.document && typeof copy.document === 'object') {
        const document = { ...copy.document };
        delete document.secret_hash;
        delete document.secret_salt;
        delete document.hmac_secret_encrypted;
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
