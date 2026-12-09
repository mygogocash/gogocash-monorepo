import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTransactionClient,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import { PartnerCircuitBreakerService } from 'src/partner/partner-circuit-breaker.service';
import { PartnerIdentityReattributionService } from 'src/partner/partner-identity-reattribution.service';
import { PartnerIngestService } from 'src/partner/partner-ingest.service';
import { PartnerRegistryService } from 'src/partner/partner-registry.service';
import { PostgresPartnerAdapter } from 'src/partner/partner.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { UserAccountPort } from 'src/user/user-account.port';
import { PostgresUserAccountAdapter } from 'src/user/user-account.postgres.adapter';
import { UserServiceAuxPort } from 'src/user/user-service-aux.port';
import { PostgresUserServiceAuxAdapter } from 'src/user/user-service-aux.postgres.adapter';
import { UserService } from 'src/user/user.service';

import { QuestOutboxPort } from './quest-outbox.port';
import { PostgresQuestOutboxAdapter } from './quest-outbox.postgres.adapter';
import { PostgresQuestReconciliationAdapter } from './quest-reconciliation.postgres.adapter';
import { QuestReconciliationService } from './quest-reconciliation.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-outbox recorded pg spec] skipped: ${skipReason}`);
}

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-outbox`;
const OCCURRED_AT = new Date('2026-11-15T05:00:00.000Z');
const EARLY = new Date('2026-11-01T00:00:00.000Z');
const LATER = new Date('2026-11-02T00:00:00.000Z');

const PARTNER_USER_ID = new Types.ObjectId('640300000000000000000003');
const MEMBER_ID = new Types.ObjectId('640300000000000000000001');
const REFERRER_ID = new Types.ObjectId('640300000000000000000002');
const RETRY_OLD_ID = new Types.ObjectId('640300000000000000000011');
const RETRY_NEW_ID = new Types.ObjectId('640300000000000000000012');
const PENDING_ID = new Types.ObjectId('640300000000000000000013');
const TRANSITION_MISSING_ID = new Types.ObjectId('640300000000000000000021');
const TRANSITION_PRESENT_ID = new Types.ObjectId('640300000000000000000022');
const LEGACY_OUTBOX_ID = new Types.ObjectId('640300000000000000000031');
const EXACT_OUTBOX_ID = new Types.ObjectId('640300000000000000000032');
const PRESENT_OUTBOX_ID = new Types.ObjectId('640300000000000000000033');
const RECEIPT_NEW_ID = new Types.ObjectId('640300000000000000000041');
const RECEIPT_HELD_ID = new Types.ObjectId('640300000000000000000042');

type PartnerConfig = NonNullable<
  Awaited<ReturnType<PartnerRegistryService['getByKey']>>
>;

const partnerConfig: PartnerConfig = {
  partner_key: 'minipay',
  display_name: 'MiniPay',
  status: 'live',
  identity: { primary: 'partner_user_id' },
  auth_mode: 'hmac',
  deeplink_key: 'minipay',
  daily_point_cap: null,
  config_revision: 3,
  chain_config: {
    chain_id: 42220,
    confirmations: 1,
    token_allowlist: [],
  },
  ingest_limits: {
    max_batch: 100,
    max_body_bytes: 262144,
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
  ],
} as PartnerConfig;

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
): { query: Pool['query'] } & PgConnection {
  const setupSql = `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

interface RecordedOutboxEntry {
  op: 'inserted' | 'updated';
  row: Record<string, unknown>;
}

const replayed = new Set<string>();

function readRecording(name: string): {
  response: { body: Record<string, unknown> };
  effects: { outbox: RecordedOutboxEntry[] };
} {
  replayed.add(`${name}.json`);
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), 'utf8'));
}

function unreplayed(): string[] {
  if (!existsSync(RECORDINGS)) return [];
  return readdirSync(RECORDINGS)
    .filter((file) => file.endsWith('.json') && !replayed.has(file))
    .sort();
}

function signupEvent(eventId: string) {
  return {
    event_id: eventId,
    action_key: 'signup',
    occurred_at: OCCURRED_AT.toISOString(),
    external_user_id: 'known-user',
  };
}

describePostgres(
  'quest outbox, recorded parity on PostgreSQL 19 (#6403 / #6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let prisma: PostgresTransactionClient;
    let outboxAdapter: PostgresQuestOutboxAdapter;
    let partnerAdapter: PostgresPartnerAdapter;
    let ingestService: PartnerIngestService;
    let reattributeService: PartnerIdentityReattributionService;
    let userService: UserService;
    let reconcileAdapter: PostgresQuestReconciliationAdapter;
    let reconcileService: QuestReconciliationService;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('qorec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      prisma = await postgresTransactionClient.open(pool);
      outboxAdapter = new PostgresQuestOutboxAdapter(pool, schema);
      partnerAdapter = new PostgresPartnerAdapter(makeSchemaPool(pool, schema));
      const registry = {
        getByKey: () => Promise.resolve(partnerConfig),
      } as unknown as PartnerRegistryService;
      const identities = {
        findByProviderExternal: (_provider: string, external: string) =>
          Promise.resolve(
            external === 'known-user' ? { user_id: PARTNER_USER_ID } : null,
          ),
      } as never;
      const circuitBreaker = {
        evaluate: () => Promise.resolve({ outcome: 'accept' as const }),
      } as unknown as PartnerCircuitBreakerService;
      reattributeService = new PartnerIdentityReattributionService(
        partnerAdapter,
        registry,
        outboxAdapter,
      );
      ingestService = new PartnerIngestService(
        partnerAdapter,
        registry,
        identities,
        circuitBreaker,
        outboxAdapter,
        null,
        reattributeService,
      );
      const userAccountAdapter = new PostgresUserAccountAdapter(pool, schema);
      const userAuxAdapter = new PostgresUserServiceAuxAdapter(prisma, schema);
      const moduleRef = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: QuestOutboxPort, useValue: outboxAdapter },
          { provide: UserAccountPort, useValue: userAccountAdapter },
          { provide: UserServiceAuxPort, useValue: userAuxAdapter },
        ],
      }).compile();
      userService = moduleRef.get(UserService);
      reconcileAdapter = new PostgresQuestReconciliationAdapter(pool, schema);
      reconcileService = new QuestReconciliationService(
        reconcileAdapter,
        outboxAdapter,
        { ingest: async () => ({ outcome: 'applied' }) } as never,
        { enabled: () => true, assertReady: async () => undefined } as never,
      );
    });

    afterAll(async () => {
      try {
        expect(unreplayed()).toEqual([]);
      } finally {
        await pool?.end().catch(() => undefined);
        await server?.stop().catch(() => undefined);
      }
    });

    beforeEach(async () => {
      jest.useFakeTimers({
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
      jest.setSystemTime(OCCURRED_AT);
      await pool.query(
        `TRUNCATE
           "${schema}".quest_outbox,
           "${schema}".quest_account_transitions,
           "${schema}".partner_event_receipts,
           "${schema}".users
         RESTART IDENTITY CASCADE`,
      );
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function seedOutbox(
      id: Types.ObjectId,
      sourceEventId: string,
      extras: {
        source_type?: string;
        event_type?: string;
        transition_version?: number;
        aggregate_id?: string;
        payload?: Record<string, unknown>;
        status?: string;
        available_at?: Date;
      } = {},
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_outbox (
           id, source_type, source_event_id, aggregate_id, event_type,
           transition_version, occurred_at, payload, status, attempts,
           available_at, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::jsonb, $9, 0, $10::timestamptz, $11::timestamptz, $11::timestamptz)`,
        [
          id.toHexString(),
          extras.source_type ?? 'partner_action',
          sourceEventId,
          extras.aggregate_id ?? 'recorded-aggregate',
          extras.event_type ?? 'partner_action_recorded',
          extras.transition_version ?? 1,
          EARLY.toISOString(),
          JSON.stringify(extras.payload ?? { user_id: 'recorded' }),
          extras.status ?? 'pending',
          (extras.available_at ?? EARLY).toISOString(),
          OCCURRED_AT.toISOString(),
        ],
      );
    }

    async function seedReceipt(
      id: Types.ObjectId,
      eventId: string,
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".partner_event_receipts (
           id, partner_key, credential_env, event_id, action_key,
           outcome, quarantine_reason, user_id, identity_provider,
           external_user_id, occurred_at, config_revision, created_at, updated_at
         ) VALUES ($1, 'minipay', 'live', $2, 'signup', 'quarantined', 'PARTNER_IDENTITY_UNLINKED', NULL, 'minipay', 'known-user', $3::timestamptz, 3, $4::timestamptz, $4::timestamptz)`,
        [
          id.toHexString(),
          eventId,
          EARLY.toISOString(),
          OCCURRED_AT.toISOString(),
        ],
      );
    }

    async function seedUser(
      id: Types.ObjectId,
      fields: {
        id_firebase: string;
        referred_by?: string;
        mobile?: string;
        verified_phone_e164?: string;
      },
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, referred_by, mobile, verified_phone_e164, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $6::timestamptz)`,
        [
          id.toHexString(),
          fields.id_firebase,
          fields.referred_by ?? null,
          fields.mobile ?? null,
          fields.verified_phone_e164 ?? null,
          OCCURRED_AT.toISOString(),
        ],
      );
    }

    async function readOutboxRows(): Promise<
      Array<{
        _id: { $oid: string };
        source_type: string;
        source_event_id: string;
        aggregate_id: string;
        event_type: string;
        transition_version: number;
        occurred_at: { $date: string };
        payload: unknown;
        status: string;
        attempts: number;
        available_at: { $date: string };
        createdAt: { $date: string };
        updatedAt: { $date: string };
      }>
    > {
      const res = await pool.query<{
        id: string;
        source_type: string;
        source_event_id: string;
        aggregate_id: string;
        event_type: string;
        transition_version: number;
        occurred_at: Date;
        payload: unknown;
        status: string;
        attempts: number;
        available_at: Date;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT id, source_type, source_event_id, aggregate_id, event_type,
                transition_version, occurred_at, payload, status, attempts,
                available_at, created_at, updated_at
         FROM "${schema}".quest_outbox
         ORDER BY source_event_id`,
      );
      return res.rows.map((r) => ({
        _id: { $oid: r.id },
        source_type: r.source_type,
        source_event_id: r.source_event_id,
        aggregate_id: r.aggregate_id,
        event_type: r.event_type,
        transition_version: r.transition_version,
        occurred_at: { $date: r.occurred_at.toISOString() },
        payload: r.payload,
        status: r.status,
        attempts: r.attempts,
        available_at: { $date: r.available_at.toISOString() },
        createdAt: { $date: r.created_at.toISOString() },
        updatedAt: { $date: r.updated_at.toISOString() },
      }));
    }

    async function ingest(
      eventIds: string[],
      env: 'live' | 'sandbox' = 'live',
    ) {
      return ingestService.ingestBatch({
        partner: {
          partner_key: 'minipay',
          credential_id: 'pk_recorded',
          env,
        },
        events: eventIds.map(signupEvent) as never,
      });
    }

    it('01..05: partner ingest batch parity matches recordings', async () => {
      const rec01 = readRecording('01-partner-live-accept');
      const res01 = await ingest(['evt-accept']);
      expect(JSON.parse(JSON.stringify(res01))).toEqual(rec01.response.body);
      const rows01 = await readOutboxRows();
      expect(rows01).toHaveLength(1);
      const { _id: _omit01, ...withoutId01 } = rows01[0];
      expect(withoutId01).toEqual(rec01.effects.outbox[0].row);

      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".partner_event_receipts RESTART IDENTITY`,
      );
      const rec02 = readRecording('02-partner-same-batch-duplicate');
      const res02 = await ingest(['evt-dup', 'evt-dup']);
      expect(JSON.parse(JSON.stringify(res02))).toEqual(rec02.response.body);
      const rows02 = await readOutboxRows();
      expect(rows02).toHaveLength(1);
      const { _id: _omit02, ...withoutId02 } = rows02[0];
      expect(withoutId02).toEqual(rec02.effects.outbox[0].row);

      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".partner_event_receipts RESTART IDENTITY`,
      );
      await seedOutbox(EXACT_OUTBOX_ID, 'partner:minipay:evt-exact');
      const rec03 = readRecording('03-partner-exact-outbox-exists');
      const res03 = await ingest(['evt-exact']);
      expect(JSON.parse(JSON.stringify(res03))).toEqual(rec03.response.body);
      expect(await readOutboxRows()).toHaveLength(1);

      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".partner_event_receipts RESTART IDENTITY`,
      );
      await seedOutbox(LEGACY_OUTBOX_ID, 'partner:minipay:evt-legacy:v3');
      const rec04 = readRecording('04-partner-legacy-prefix-exists');
      const res04 = await ingest(['evt-legacy']);
      expect(JSON.parse(JSON.stringify(res04))).toEqual(rec04.response.body);
      expect(await readOutboxRows()).toHaveLength(1);

      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".partner_event_receipts RESTART IDENTITY`,
      );
      const rec05 = readRecording('05-partner-sandbox-no-outbox');
      const res05 = await ingest(['evt-sandbox'], 'sandbox');
      expect(JSON.parse(JSON.stringify(res05))).toEqual(rec05.response.body);
      expect(await readOutboxRows()).toHaveLength(0);
    });

    it('06..07: partner reattribution parity matches recordings', async () => {
      await seedReceipt(RECEIPT_NEW_ID, 'evt-pre-link');
      const rec06 = readRecording('06-reattribute-mints-outbox');
      const promoted06 = await reattributeService.reattributeQuarantined({
        userId: PARTNER_USER_ID,
        provider: 'minipay',
        externalUserId: 'known-user',
      });
      expect({ promoted: promoted06 }).toEqual(rec06.response.body);
      const rows06 = await readOutboxRows();
      expect(rows06).toHaveLength(1);
      const { _id: _omit06, ...withoutId06 } = rows06[0];
      expect(withoutId06).toEqual(rec06.effects.outbox[0].row);

      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".partner_event_receipts RESTART IDENTITY`,
      );
      await seedOutbox(EXACT_OUTBOX_ID, 'partner:minipay:evt-pre-link');
      await seedReceipt(RECEIPT_HELD_ID, 'evt-pre-link');
      const rec07 = readRecording('07-reattribute-outbox-already-there');
      const promoted07 = await reattributeService.reattributeQuarantined({
        userId: PARTNER_USER_ID,
        provider: 'minipay',
        externalUserId: 'known-user',
      });
      expect({ promoted: promoted07 }).toEqual(rec07.response.body);
      expect(await readOutboxRows()).toHaveLength(1);
    });

    it('08..10: phone recovery parity matches recordings', async () => {
      async function claimPhone() {
        const updated = (await userService.claimVerifiedPhone(
          MEMBER_ID.toHexString(),
          '+66812345678',
        )) as {
          _id?: Types.ObjectId | string;
          mobile?: string;
          referred_by?: string;
        } | null;
        if (!updated) return { id: null, mobile: null, referred_by: null };
        return {
          id: updated._id ? String(updated._id) : null,
          mobile: updated.mobile ?? null,
          referred_by: updated.referred_by ?? null,
        };
      }

      await seedUser(MEMBER_ID, {
        id_firebase: 'recorded-member',
        referred_by: REFERRER_ID.toHexString(),
      });
      const rec08 = readRecording('08-phone-recovery-inserts');
      expect(await claimPhone()).toEqual(rec08.response.body);
      const rows08 = await readOutboxRows();
      expect(rows08).toHaveLength(1);
      const { _id: _omit08, ...withoutId08 } = rows08[0];
      expect(withoutId08).toEqual(rec08.effects.outbox[0].row);

      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".users RESTART IDENTITY CASCADE`,
      );
      await seedUser(MEMBER_ID, {
        id_firebase: 'recorded-member',
        referred_by: REFERRER_ID.toHexString(),
        mobile: '+66812345678',
        verified_phone_e164: '+66812345678',
      });
      await seedOutbox(
        PRESENT_OUTBOX_ID,
        `account:${MEMBER_ID.toHexString()}:phone_verified:v1`,
        {
          source_type: 'account_registration',
          aggregate_id: MEMBER_ID.toHexString(),
          event_type: 'phone_verified',
          transition_version: 2,
          payload: {
            user_id: MEMBER_ID.toHexString(),
            referrer_id: REFERRER_ID.toHexString(),
            base_referral_reconciliation_required: true,
          },
        },
      );
      const rec09 = readRecording('09-phone-recovery-second-time');
      expect(await claimPhone()).toEqual(rec09.response.body);
      expect(await readOutboxRows()).toHaveLength(1);

      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".users RESTART IDENTITY CASCADE`,
      );
      await seedUser(MEMBER_ID, { id_firebase: 'recorded-member' });
      const rec10 = readRecording('10-phone-without-referrer');
      expect(await claimPhone()).toEqual(rec10.response.body);
      expect(await readOutboxRows()).toHaveLength(0);
    });

    it('11-reconcile-missing-outbox & 12-reconcile-outbox-present parity', async () => {
      await pool.query(
        `INSERT INTO "${schema}".quest_account_transitions
           (id, transition_id, user_id, version, registration_source, occurred_at, payload_hash)
         VALUES ($1, 'account:recorded-user:created:v1', $2, 1, 'firebase_google', $3::timestamptz, 'recorded-hash')`,
        [
          TRANSITION_MISSING_ID.toHexString(),
          MEMBER_ID.toHexString(),
          EARLY.toISOString(),
        ],
      );
      const repaired11 = await reconcileService.reconcileMissingOutbox(10);
      const rec11 = readRecording('11-reconcile-missing-outbox');
      expect({ repaired: repaired11 }).toEqual(rec11.response.body);
      const rows11 = await readOutboxRows();
      expect(rows11).toHaveLength(1);
      const { _id: _omit11, ...withoutId11 } = rows11[0];
      expect(withoutId11).toEqual(rec11.effects.outbox[0].row);

      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".quest_account_transitions RESTART IDENTITY`,
      );
      await pool.query(
        `INSERT INTO "${schema}".quest_account_transitions
           (id, transition_id, user_id, version, registration_source, occurred_at, payload_hash)
         VALUES ($1, 'account:recorded-present:created:v1', $2, 1, 'line', $3::timestamptz, 'recorded-hash-present')`,
        [
          TRANSITION_PRESENT_ID.toHexString(),
          MEMBER_ID.toHexString(),
          EARLY.toISOString(),
        ],
      );
      await seedOutbox(
        PRESENT_OUTBOX_ID,
        'account:recorded-present:created:v1',
        {
          source_type: 'account_registration',
          aggregate_id: MEMBER_ID.toHexString(),
          event_type: 'account_created',
          payload: { user_id: MEMBER_ID.toHexString() },
        },
      );
      const repaired12 = await reconcileService.reconcileMissingOutbox(10);
      const rec12 = readRecording('12-reconcile-outbox-present');
      expect({ repaired: repaired12 }).toEqual(rec12.response.body);
    });

    it('13-requeue-retryable-only & 14-requeue-limit-one parity', async () => {
      await seedOutbox(RETRY_OLD_ID, 'retry-old', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: EARLY,
      });
      await seedOutbox(PENDING_ID, 'pending-row', {
        source_type: 'account_registration',
        status: 'pending',
        available_at: EARLY,
      });
      const requeued13 = await reconcileService.requeueRetryable(10);
      const rec13 = readRecording('13-requeue-retryable-only');
      expect({ requeued: requeued13 }).toEqual(rec13.response.body);
      const rows13 = await readOutboxRows();
      const updated13 = rows13.find(
        (r) => r._id.$oid === RETRY_OLD_ID.toHexString(),
      );
      expect(updated13).toEqual(rec13.effects.outbox[0].row);

      await pool.query(`TRUNCATE "${schema}".quest_outbox RESTART IDENTITY`);
      await seedOutbox(RETRY_OLD_ID, 'retry-old', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: EARLY,
      });
      await seedOutbox(RETRY_NEW_ID, 'retry-new', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: LATER,
      });
      const requeued14 = await reconcileService.requeueRetryable(1);
      const rec14 = readRecording('14-requeue-limit-one');
      expect({ requeued: requeued14 }).toEqual(rec14.response.body);
      const rows14 = await readOutboxRows();
      const updated14 = rows14.find(
        (r) => r._id.$oid === RETRY_OLD_ID.toHexString(),
      );
      expect(updated14).toEqual(rec14.effects.outbox[0].row);
    });
  },
);
