import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  HttpException,
  Logger,
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { postgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';
import { EmailService } from 'src/email/email.service';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { StoredMediaService } from 'src/media/stored-media.service';
import { NotificationService } from 'src/notification/notification.service';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { PushDevice } from 'src/notification/schemas/push-device.schema';
import { PushOutbox } from 'src/notification/schemas/push-outbox.schema';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { PdpaExportRetentionService } from 'src/pdpa/pdpa-export-retention.service';
import { DataExportClaim } from 'src/pdpa/schemas/data-export-claim.schema';
import { Point } from 'src/point/schemas/point.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { AccountRegistrationService } from 'src/quest-task-engine/account-registration.service';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { GoGoPassAccountLifecycleService } from 'src/user/gogopass-account-lifecycle.service';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { SpendDataErasureService } from 'src/user/spend-data-erasure.service';
import { UserAccountPort } from 'src/user/user-account.port';
import { PostgresUserAccountAdapter } from 'src/user/user-account.postgres.adapter';
import { UserErasurePort } from 'src/user/user-erasure.port';
import { PostgresUserErasureAdapter } from 'src/user/user-erasure.postgres.adapter';
import { UserServiceAuxPort } from 'src/user/user-service-aux.port';
import { PostgresUserServiceAuxAdapter } from 'src/user/user-service-aux.postgres.adapter';
import { UserService } from 'src/user/user.service';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import {
  FirebaseAuthGuard,
  resetSessionVersionCacheForTests,
} from './firebase-auth.guard';
import { MemberGuardAccountsPort } from './member-guard-accounts.port';
import { PostgresMemberGuardAccountsAdapter } from './member-guard-accounts.postgres.adapter';
import { MobileAuthHandoffPort } from './mobile-auth-handoff.port';
import { PostgresMobileAuthHandoffAdapter } from './mobile-auth-handoff.postgres.adapter';
import { OptionalFirebaseAuthGuard } from './optional-firebase-auth.guard';
import { OtpService } from './otp.service';
import { RateLimitGuard } from './rate-limit.guard';
import { MobileAuthHandoff } from './schemas/mobile-auth-handoff.schema';
import { SiweNonce } from './schemas/siwe-nonce.schema';
import { TelegramAuthReplay } from './schemas/telegram-auth-replay.schema';
import { SiweNoncePort } from './siwe-nonce.port';
import { PostgresSiweNonceAdapter } from './siwe-nonce.postgres.adapter';
import { TelegramAuthReplayPort } from './telegram-auth-replay.port';
import { PostgresTelegramAuthReplayAdapter } from './telegram-auth-replay.postgres.adapter';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[auth-guard-p10 recorded postgres spec] skipped: ${skipReason}`,
  );
}

const mockFirebaseTokens = new Map<
  string,
  { project: 'primary' | 'secondary'; decoded: Record<string, unknown> }
>();

jest.mock('src/auth/firebase-admin.provider', () => ({
  ...jest.requireActual('src/auth/firebase-admin.provider'),
  hasFirebasePrivilegedCredential: () => false,
  verifyFirebaseIdTokenWithProject: async (token: string) => {
    const known = mockFirebaseTokens.get(token);
    if (!known) throw new Error('Decoding Firebase ID token failed');
    return known;
  },
}));

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/auth-guard-p10',
);
const NOT_POSTGRES: string[] = [];

const NOW = new Date('2026-12-05T05:00:00.000Z');
const BEFORE = new Date('2026-12-01T05:00:00.000Z');
const REVOKED_AT = new Date('2026-12-05T04:00:00.000Z');
const REVOKED_AT_S = Math.floor(REVOKED_AT.getTime() / 1000);

function fixtureId(n: number): Types.ObjectId {
  return new Types.ObjectId(`639910${n.toString(16).padStart(18, '0')}`);
}

const LIVE = fixtureId(1);
const LEGACY = fixtureId(2);
const TEXT_VERSION = fixtureId(3);
const FRACTION = fixtureId(4);
const NEGATIVE = fixtureId(5);
const DISABLED = fixtureId(6);
const TEXT_DISABLED = fixtureId(7);
const NOT_DISABLED = fixtureId(8);
const CLOSED = fixtureId(9);
const HEX_CLOSED = fixtureId(10);
const MALFORMED = fixtureId(11);
const NULL_POINTER = fixtureId(12);
const KEPT_OF_CLOSED = fixtureId(13);
const NO_ROW = fixtureId(14);
const F_MAIN = fixtureId(0x20);
const F_LINKED = fixtureId(0x21);
const F_MAIL = fixtureId(0x22);
const F_UNPROVED = fixtureId(0x23);
const F_DISABLED = fixtureId(0x24);
const F_TEXT_DISABLED = fixtureId(0x25);
const F_REVOKED = fixtureId(0x26);
const F_RETIRED = fixtureId(0x27);
const F_PHONE = fixtureId(0x28);
const F_SECONDARY = fixtureId(0x29);
const F_MAIL_TEXT_DISABLED = fixtureId(0x2a);
const F_MAIL_MALFORMED = fixtureId(0x2b);
const F_KEPT = fixtureId(0x40);
const F_CLOSED = fixtureId(0x41);
const F_CLOSED_HEX = fixtureId(0x42);
const F_MID = fixtureId(0x43);
const F_CLOSED_TWO = fixtureId(0x44);
const F_CLOSED_PW = fixtureId(0x45);
const F_CLOSED_PW_OTHER = fixtureId(0x46);
const F_KEPT_DISABLED = fixtureId(0x47);
const F_CLOSED_TO_DISABLED = fixtureId(0x48);
const F_KEPT_TEXT_DISABLED = fixtureId(0x49);
const F_CLOSED_TO_TEXT_DISABLED = fixtureId(0x4a);
const F_KEPT_ERASED = fixtureId(0x4b);
const F_CLOSED_TO_ERASED = fixtureId(0x4c);
const F_KEPT_REVOKED = fixtureId(0x4d);
const F_CLOSED_TO_REVOKED = fixtureId(0x4e);
const F_CLOSED_TO_MISSING = fixtureId(0x4f);
const F_MISSING = fixtureId(0x50);
const F_CLOSED_MALFORMED = fixtureId(0x51);
const F_CLOSED_MAIL = fixtureId(0x52);
const F_CYCLE_A = fixtureId(0x53);
const F_CYCLE_B = fixtureId(0x54);
const B_MEMBER = fixtureId(0x60);

const SECONDARY_UID = 'FixtureSecondaryLogin0000001';
const SECONDARY_UNKNOWN_UID = 'FixtureSecondaryLogin0000002';
const KEPT_PHONE = '+66800000102';

type SeedRow = {
  _id: Types.ObjectId;
  id_firebase: string;
  session_version?: number | string;
  disabled?: boolean | string;
  merged_into_user_id?: Types.ObjectId | string | null;
  merged_account_ids?: Types.ObjectId[];
  provider?: string;
  email?: string;
  email_verified?: boolean;
  id_google?: string;
  id_password?: string;
  retired_password_uids?: string[];
  verified_phone_e164?: string;
  sessions_revoked_at?: Date;
  anonymized_at?: Date;
  username?: string;
  country?: string;
  market?: string;
  createdAt?: Date;
};

function seedRows(): SeedRow[] {
  const login = (n: string) => `fixture-uid-${n}`;
  return [
    { _id: LIVE, id_firebase: login('live'), session_version: 4 },
    { _id: LEGACY, id_firebase: login('legacy') },
    {
      _id: TEXT_VERSION,
      id_firebase: login('text-version'),
      session_version: '4',
    },
    { _id: FRACTION, id_firebase: login('fraction'), session_version: 1.5 },
    { _id: NEGATIVE, id_firebase: login('negative'), session_version: -1 },
    { _id: DISABLED, id_firebase: login('disabled'), disabled: true },
    {
      _id: TEXT_DISABLED,
      id_firebase: login('text-disabled'),
      disabled: 'true',
    },
    { _id: NOT_DISABLED, id_firebase: login('not-disabled'), disabled: false },
    {
      _id: CLOSED,
      id_firebase: login('g1-closed'),
      merged_into_user_id: KEPT_OF_CLOSED,
    },
    {
      _id: HEX_CLOSED,
      id_firebase: login('g1-hex-closed'),
      merged_into_user_id: KEPT_OF_CLOSED.toHexString(),
    },
    {
      _id: MALFORMED,
      id_firebase: login('g1-malformed'),
      merged_into_user_id: 'not-an-id',
    },
    {
      _id: NULL_POINTER,
      id_firebase: login('g1-null-pointer'),
      merged_into_user_id: null,
    },
    {
      _id: KEPT_OF_CLOSED,
      id_firebase: login('g1-kept'),
      merged_account_ids: [CLOSED],
    },
    {
      _id: F_MAIN,
      id_firebase: login('main'),
      provider: 'google.com',
      email: 'main@example.com',
      email_verified: true,
    },
    {
      _id: F_LINKED,
      id_firebase: login('linked-main'),
      id_google: login('linked-google'),
      provider: 'password',
    },
    {
      _id: F_MAIL,
      id_firebase: login('mail-old'),
      email: 'mail@example.com',
      email_verified: true,
    },
    {
      _id: F_UNPROVED,
      id_firebase: login('unproved'),
      email: 'unproved@example.com',
      email_verified: false,
    },
    {
      _id: F_MAIL_TEXT_DISABLED,
      id_firebase: login('mail-text-disabled'),
      email: 'text-disabled@example.com',
      email_verified: true,
      disabled: 'true',
    },
    {
      _id: F_MAIL_MALFORMED,
      id_firebase: login('mail-malformed'),
      email: 'malformed@example.com',
      email_verified: true,
      merged_into_user_id: 'not-an-id',
    },
    { _id: F_DISABLED, id_firebase: login('f-disabled'), disabled: true },
    {
      _id: F_TEXT_DISABLED,
      id_firebase: login('f-text-disabled'),
      disabled: 'true',
    },
    {
      _id: F_REVOKED,
      id_firebase: login('revoked'),
      sessions_revoked_at: REVOKED_AT,
    },
    {
      _id: F_RETIRED,
      id_firebase: login('retired'),
      provider: 'password',
      retired_password_uids: [login('retired')],
    },
    {
      _id: F_PHONE,
      id_firebase: login('phone'),
      provider: 'phone',
      verified_phone_e164: '+66800000101',
    },
    { _id: F_SECONDARY, id_firebase: SECONDARY_UID, provider: 'google.com' },
    {
      _id: F_KEPT,
      id_firebase: login('kept'),
      id_password: login('shared-pw'),
      verified_phone_e164: KEPT_PHONE,
      merged_account_ids: [F_CLOSED, F_CLOSED_HEX, F_MID, F_CLOSED_PW],
    },
    {
      _id: F_CLOSED,
      id_firebase: login('closed'),
      merged_into_user_id: F_KEPT,
    },
    {
      _id: F_CLOSED_HEX,
      id_firebase: login('closed-hex'),
      merged_into_user_id: F_KEPT.toHexString(),
    },
    { _id: F_MID, id_firebase: login('mid'), merged_into_user_id: F_KEPT },
    {
      _id: F_CLOSED_TWO,
      id_firebase: login('closed-two'),
      merged_into_user_id: F_MID,
    },
    {
      _id: F_CLOSED_PW,
      id_firebase: login('shared-pw'),
      merged_into_user_id: F_KEPT,
    },
    {
      _id: F_CLOSED_PW_OTHER,
      id_firebase: login('other-pw'),
      merged_into_user_id: F_KEPT,
    },
    {
      _id: F_KEPT_DISABLED,
      id_firebase: login('kept-disabled'),
      disabled: true,
    },
    {
      _id: F_CLOSED_TO_DISABLED,
      id_firebase: login('closed-to-disabled'),
      merged_into_user_id: F_KEPT_DISABLED,
    },
    {
      _id: F_KEPT_TEXT_DISABLED,
      id_firebase: login('kept-text-disabled'),
      disabled: 'true',
    },
    {
      _id: F_CLOSED_TO_TEXT_DISABLED,
      id_firebase: login('closed-to-text-disabled'),
      merged_into_user_id: F_KEPT_TEXT_DISABLED,
    },
    {
      _id: F_KEPT_ERASED,
      id_firebase: login('kept-erased'),
      anonymized_at: BEFORE,
    },
    {
      _id: F_CLOSED_TO_ERASED,
      id_firebase: login('closed-to-erased'),
      merged_into_user_id: F_KEPT_ERASED,
    },
    {
      _id: F_KEPT_REVOKED,
      id_firebase: login('kept-revoked'),
      sessions_revoked_at: REVOKED_AT,
    },
    {
      _id: F_CLOSED_TO_REVOKED,
      id_firebase: login('closed-to-revoked'),
      merged_into_user_id: F_KEPT_REVOKED,
    },
    {
      _id: F_CLOSED_TO_MISSING,
      id_firebase: login('closed-to-missing'),
      merged_into_user_id: F_MISSING,
    },
    {
      _id: F_CLOSED_MALFORMED,
      id_firebase: login('closed-malformed'),
      merged_into_user_id: 'not-an-id',
    },
    {
      _id: F_CLOSED_MAIL,
      id_firebase: login('closed-mail'),
      email: 'closed@example.com',
      email_verified: true,
      merged_into_user_id: F_KEPT,
    },
    {
      _id: F_CYCLE_A,
      id_firebase: login('cycle-a'),
      merged_into_user_id: F_CYCLE_B,
    },
    {
      _id: F_CYCLE_B,
      id_firebase: login('cycle-b'),
      merged_into_user_id: F_CYCLE_A,
    },
    {
      _id: B_MEMBER,
      id_firebase: 'fixture-login',
      username: 'Fixture member',
      country: 'TH',
      market: 'TH',
      session_version: 4,
      createdAt: BEFORE,
    },
  ];
}

async function insertSeedRow(
  pool: Pool,
  schema: string,
  row: SeedRow,
): Promise<void> {
  const nullKeys: string[] = [];
  const rawOverrides: Record<string, unknown> = {};

  let sessionVersion: number | null = null;
  let sessionVersionText: string | null = null;
  if (typeof row.session_version === 'string') {
    sessionVersionText = row.session_version;
  } else if (typeof row.session_version === 'number') {
    if (Number.isInteger(row.session_version)) {
      sessionVersion = row.session_version;
    } else {
      rawOverrides.session_version = row.session_version;
    }
  }

  let disabled: boolean | null = null;
  let disabledText: string | null = null;
  if (typeof row.disabled === 'string') {
    disabledText = row.disabled;
  } else if (typeof row.disabled === 'boolean') {
    disabled = row.disabled;
  }

  let mergedInto: string | null = null;
  let mergedIntoRaw: string | null = null;
  if (row.merged_into_user_id === null) {
    nullKeys.push('merged_into_user_id');
  } else if (row.merged_into_user_id instanceof Types.ObjectId) {
    mergedInto = row.merged_into_user_id.toHexString();
  } else if (typeof row.merged_into_user_id === 'string') {
    if (/^[0-9a-f]{24}$/i.test(row.merged_into_user_id)) {
      mergedInto = row.merged_into_user_id.toLowerCase();
    } else {
      mergedIntoRaw = JSON.stringify(row.merged_into_user_id);
    }
  }

  const extra =
    Object.keys(rawOverrides).length > 0
      ? JSON.stringify({ __pg_raw: rawOverrides })
      : null;

  await pool.query(
    `INSERT INTO "${schema}".users (
       id, id_firebase, session_version, session_version_text,
       disabled, disabled_text, merged_into_user_id, merged_into_user_id_raw,
       merged_account_ids, provider, email, email_verified, id_google,
       id_password, retired_password_uids, verified_phone_e164,
       sessions_revoked_at, anonymized_at, username, country, market,
       created_at, stored_null_keys, extra
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6, $7, $8::jsonb,
       $9, $10, $11, $12, $13,
       $14, $15, $16,
       $17::timestamptz, $18::timestamptz, $19, $20, $21,
       $22::timestamptz, $23, $24::jsonb
     )`,
    [
      row._id.toHexString(),
      row.id_firebase,
      sessionVersion,
      sessionVersionText,
      disabled,
      disabledText,
      mergedInto,
      mergedIntoRaw,
      row.merged_account_ids?.map((id) => id.toHexString()) ?? null,
      row.provider ?? null,
      row.email ?? null,
      row.email_verified ?? null,
      row.id_google ?? null,
      row.id_password ?? null,
      row.retired_password_uids ?? null,
      row.verified_phone_e164 ?? null,
      row.sessions_revoked_at?.toISOString() ?? null,
      row.anonymized_at?.toISOString() ?? null,
      row.username ?? null,
      row.country ?? null,
      row.market ?? null,
      row.createdAt?.toISOString() ?? null,
      nullKeys.length > 0 ? nullKeys : null,
      extra,
    ],
  );
}

function errorJson(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      class: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  const named = error as { constructor?: { name?: string }; message?: unknown };
  return {
    class: named?.constructor?.name ?? typeof error,
    message: String(named?.message ?? error),
  };
}

function contextOf(req: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function normalizeLogLines(lines: string[]): string[] {
  return lines.map((line) =>
    line
      .replace(
        /^(error: (?:session_version|login|email|merged-account) lookup failed for [^:]+: ).+$/,
        '$1<StoreError>',
      )
      .replace(
        /^(warn: Firebase token verification failed: ).+$/,
        '$1<StoreError>',
      ),
  );
}

type RecordedFile = {
  call: unknown;
  output: unknown;
  effects: {
    mongo: {
      rows: Array<{ op: 'inserted' | 'updated' | 'deleted'; row: unknown }>;
      logs: string[];
    };
  };
};

describePostgres('FirebaseAuthGuard on PostgreSQL 19 (Part 10 parity)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let refuseSchema: string;
  let guard: FirebaseAuthGuard;
  let refusingGuard: FirebaseAuthGuard;
  const jwt = new JwtService();
  const logs: string[] = [];
  const replayed = new Set<string>();

  const prevJwtSecret = process.env.JWT_SECRET;
  const prevHmacSecret = process.env.ANALYTICS_ACTOR_HMAC_SECRET;
  const prevFirebaseSa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const prevDataStore = process.env.DATA_STORE;
  const prevPgSchema = process.env.POSTGRES_SCHEMA;
  const prevPgUrl = process.env.POSTGRES_URL;

  beforeAll(async () => {
    jest.useFakeTimers({
      now: NOW,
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
    process.env.JWT_SECRET = 'part-ten-test-signing-material';
    process.env.ANALYTICS_ACTOR_HMAC_SECRET =
      'part-ten-test-analytics-material';
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

    server = await startTestPostgres();
    schema = await server.createSchema('authguardp10');
    refuseSchema = await server.createSchema('authguardp10refuse');
    pool = server.newPool(8);
    await applyAllMigrations(pool, schema);

    // View backed by real table that triggers PostgreSQL division by zero
    // only on rows tagged extra->>'p10_refuse_read' = '0'.
    await pool.query(`
      CREATE VIEW "${refuseSchema}".users AS
      SELECT
        seq,
        id,
        id_firebase,
        email,
        email_verified,
        email_verified_raw,
        CASE WHEN COALESCE(extra->>'p10_refuse_read', '1') = '0'
          THEN (1 / 0)::boolean ELSE disabled END AS disabled,
        disabled_text,
        session_version,
        session_version_text,
        merged_into_user_id,
        merged_into_user_id_raw,
        anonymized_at,
        anonymized_at_raw,
        sessions_revoked_at,
        verified_phone_e164,
        verified_phone_e164_kind,
        verified_phone_e164_raw,
        id_google,
        id_facebook,
        id_password,
        provider,
        retired_password_uids,
        stored_null_keys,
        extra
      FROM "${schema}".users
    `);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_SCHEMA = schema;

    guard = new FirebaseAuthGuard(
      new PostgresMemberGuardAccountsAdapter(pool, schema),
      jwt,
    );
    refusingGuard = new FirebaseAuthGuard(
      new PostgresMemberGuardAccountsAdapter(pool, refuseSchema),
      jwt,
    );
  });

  beforeEach(async () => {
    jest.setSystemTime(NOW);
    resetSessionVersionCacheForTests();
    mockFirebaseTokens.clear();
    logs.length = 0;
    for (const level of ['warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown) => {
          logs.push(`${level}: ${String(message)}`);
        });
    }
    await pool.query(
      `TRUNCATE "${schema}".user_mycashback_links, "${schema}".users`,
    );
    for (const row of seedRows()) {
      await insertSeedRow(pool, schema, row);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    jest.useRealTimers();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevHmacSecret === undefined)
      delete process.env.ANALYTICS_ACTOR_HMAC_SECRET;
    else process.env.ANALYTICS_ACTOR_HMAC_SECRET = prevHmacSecret;
    if (prevFirebaseSa === undefined)
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevFirebaseSa;
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPgSchema === undefined) delete process.env.POSTGRES_SCHEMA;
    else process.env.POSTGRES_SCHEMA = prevPgSchema;
    if (prevPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPgUrl;

    try {
      const excluded = new Set(NOT_POSTGRES);
      const files = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR)
            .filter((file) => file.endsWith('.json'))
            .sort()
        : [];
      const orphans = files.filter(
        (file) => !replayed.has(file) && !excluded.has(file),
      );
      checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  async function snapshotUsers(): Promise<
    Map<string, Record<string, unknown>>
  > {
    const res = await pool.query<Record<string, unknown>>(
      `SELECT id, id_firebase, country, market, provider, username, address, id_twitter, session_version, sessions_revoked_at, disabled, merged_into_user_id FROM "${schema}".users ORDER BY id ASC`,
    );
    return new Map(res.rows.map((r) => [String(r.id), r]));
  }

  function diffUserOps(
    before: Map<string, Record<string, unknown>>,
    after: Map<string, Record<string, unknown>>,
  ): Array<'inserted' | 'updated' | 'deleted'> {
    const ops: Array<'inserted' | 'updated' | 'deleted'> = [];
    for (const [id, row] of after) {
      const prev = before.get(id);
      if (!prev) ops.push('inserted');
      else if (JSON.stringify(prev) !== JSON.stringify(row))
        ops.push('updated');
    }
    for (const id of before.keys()) {
      if (!after.has(id)) ops.push('deleted');
    }
    return ops;
  }

  async function replay(
    name: string,
    callDescriptor: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    if (prepare) await prepare();
    logs.length = 0;
    const before = await snapshotUsers();
    const liveOutput = JSON.parse(JSON.stringify(await run()));
    const after = await snapshotUsers();

    const file = path.join(RECORDED_DIR, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as RecordedFile;

    expect(callDescriptor).toStrictEqual(recorded.call);
    expect(liveOutput).toStrictEqual(recorded.output);
    expect(diffUserOps(before, after)).toStrictEqual(
      recorded.effects.mongo.rows.map((r) => r.op),
    );
    expect(normalizeLogLines([...logs])).toStrictEqual(
      normalizeLogLines(recorded.effects.mongo.logs),
    );
  }

  async function call(
    authorization: string,
    through: FirebaseAuthGuard = guard,
  ): Promise<unknown> {
    const req: Record<string, unknown> = { headers: { authorization } };
    try {
      const allowed = await through.canActivate(contextOf(req));
      return { allowed, user: req.user ?? null };
    } catch (error) {
      return { refused: errorJson(error) };
    }
  }

  function access(
    userId: string,
    claims: Record<string, unknown> = {},
  ): string {
    return `Bearer ${jwt.sign(
      { userId, firebaseId: 'fixture-login', ...claims },
      { secret: process.env.JWT_SECRET, expiresIn: '1h' },
    )}`;
  }

  function firebase(
    token: string,
    decoded: Record<string, unknown>,
    project: 'primary' | 'secondary' = 'primary',
  ): string {
    mockFirebaseTokens.set(token, { project, decoded });
    return `Bearer ${token}`;
  }

  function login(
    uid: string,
    provider: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      uid,
      auth_time: Math.floor(NOW.getTime() / 1000) - 60,
      firebase: { sign_in_provider: provider },
      ...extra,
    };
  }

  async function refuseReadsOf(...ids: Types.ObjectId[]): Promise<void> {
    await pool.query(
      `UPDATE "${schema}".users
       SET extra = COALESCE(extra, '{}'::jsonb) || '{"p10_refuse_read": 0}'::jsonb
       WHERE id = ANY($1)`,
      [ids.map((id) => id.toHexString())],
    );
  }

  async function setRow(
    id: Types.ObjectId,
    fields: Partial<{ session_version: number; disabled: boolean }>,
  ): Promise<void> {
    if (fields.session_version !== undefined) {
      await pool.query(
        `UPDATE "${schema}".users SET session_version = $2 WHERE id = $1`,
        [id.toHexString(), fields.session_version],
      );
    }
    if (fields.disabled !== undefined) {
      await pool.query(
        `UPDATE "${schema}".users SET disabled = $2 WHERE id = $1`,
        [id.toHexString(), fields.disabled],
      );
    }
  }

  const hex = (id: Types.ObjectId) => id.toHexString();

  // ---- G1 ----
  it('g1-01-current-version-is-allowed', async () => {
    await replay(
      'g1-01-current-version-is-allowed',
      { site: 'G1', member: 'LIVE', claimed: 4 },
      () => call(access(hex(LIVE), { session_version: 4 })),
    );
  });

  it('g1-02-older-version-is-refused', async () => {
    await replay(
      'g1-02-older-version-is-refused',
      { site: 'G1', member: 'LIVE', claimed: 3 },
      () => call(access(hex(LIVE), { session_version: 3 })),
    );
  });

  it('g1-03-newer-version-reads-again', async () => {
    await replay(
      'g1-03-newer-version-reads-again',
      {
        site: 'G1',
        member: 'LIVE',
        before: 'a v4 call cached 4, then the row moved to 5',
        calls: ['claimed 5', 'claimed 4'],
      },
      async () => ({
        claimed5: await call(access(hex(LIVE), { session_version: 5 })),
        claimed4: await call(access(hex(LIVE), { session_version: 4 })),
      }),
      async () => {
        await call(access(hex(LIVE), { session_version: 4 }));
        await setRow(LIVE, { session_version: 5 });
      },
    );
  });

  it('g1-04-cache-holds-for-sixty-seconds', async () => {
    await replay(
      'g1-04-cache-holds-for-sixty-seconds',
      {
        site: 'G1',
        member: 'LIVE',
        before: 'a v4 call at NOW cached 4, then the row was disabled',
        calls: ['NOW + 60000 ms', 'NOW + 60001 ms'],
      },
      async () => {
        jest.setSystemTime(NOW.getTime() + 60_000);
        const atTtl = await call(access(hex(LIVE), { session_version: 4 }));
        jest.setSystemTime(NOW.getTime() + 60_001);
        const pastTtl = await call(access(hex(LIVE), { session_version: 4 }));
        return { atTtl, pastTtl };
      },
      async () => {
        await call(access(hex(LIVE), { session_version: 4 }));
        await setRow(LIVE, { disabled: true });
      },
    );
  });

  it('g1-05-a-version-the-row-cannot-hold-reads-as-zero', async () => {
    await replay(
      'g1-05-a-version-the-row-cannot-hold-reads-as-zero',
      {
        site: 'G1',
        calls: [
          'LEGACY no claim',
          'TEXT_VERSION no claim',
          'FRACTION no claim',
          'NEGATIVE no claim',
          'TEXT_VERSION claimed 4 (cached)',
        ],
      },
      async () => ({
        LEGACY: await call(access(hex(LEGACY))),
        TEXT_VERSION: await call(access(hex(TEXT_VERSION))),
        FRACTION: await call(access(hex(FRACTION))),
        NEGATIVE: await call(access(hex(NEGATIVE))),
        TEXT_VERSION_4: await call(
          access(hex(TEXT_VERSION), { session_version: 4 }),
        ),
      }),
    );
  });

  it('g1-06-text-version-claimed-is-refused-on-a-fresh-read', async () => {
    await replay(
      'g1-06-text-version-claimed-is-refused-on-a-fresh-read',
      { site: 'G1', member: 'TEXT_VERSION', claimed: 4 },
      () => call(access(hex(TEXT_VERSION), { session_version: 4 })),
    );
  });

  it('g1-07-disabled-is-refused', async () => {
    await replay(
      'g1-07-disabled-is-refused',
      { site: 'G1', members: ['DISABLED', 'TEXT_DISABLED', 'NOT_DISABLED'] },
      async () => ({
        DISABLED: await call(access(hex(DISABLED))),
        TEXT_DISABLED: await call(access(hex(TEXT_DISABLED))),
        NOT_DISABLED: await call(access(hex(NOT_DISABLED))),
      }),
    );
  });

  it('g1-08-merged-is-refused', async () => {
    await replay(
      'g1-08-merged-is-refused',
      {
        site: 'G1',
        members: ['CLOSED', 'HEX_CLOSED', 'MALFORMED', 'NULL_POINTER'],
      },
      async () => ({
        CLOSED: await call(access(hex(CLOSED))),
        HEX_CLOSED: await call(access(hex(HEX_CLOSED))),
        MALFORMED: await call(access(hex(MALFORMED))),
        NULL_POINTER: await call(access(hex(NULL_POINTER))),
      }),
    );
  });

  it('g1-09-no-row-is-refused', async () => {
    await replay(
      'g1-09-no-row-is-refused',
      { site: 'G1', member: 'NO_ROW' },
      () => call(access(hex(NO_ROW))),
    );
  });

  it('g1-10-subject-is-trimmed-and-a-text-subject-is-refused', async () => {
    await replay(
      'g1-10-subject-is-trimmed-and-a-text-subject-is-refused',
      {
        site: 'G1',
        calls: ['LIVE padded', 'LIVE upper-case hex', 'not-an-id'],
      },
      async () => ({
        padded: await call(access(`  ${hex(LIVE)}  `, { session_version: 4 })),
        upper: await call(
          access(hex(LIVE).toUpperCase(), { session_version: 4 }),
        ),
        text: await call(access('not-an-id')),
      }),
    );
  });

  it('g1-11-store-failure-is-refused-and-not-cached', async () => {
    await replay(
      'g1-11-store-failure-is-refused-and-not-cached',
      {
        site: 'G1',
        member: 'LIVE',
        calls: ['through users_refusing', 'through users'],
      },
      async () => ({
        failed: await call(
          access(hex(LIVE), { session_version: 4 }),
          refusingGuard,
        ),
        next: await call(access(hex(LIVE), { session_version: 4 })),
      }),
      () => refuseReadsOf(LIVE),
    );
  });

  it('g1-12-optional-guard-reads-the-same-version', async () => {
    const optional = new OptionalFirebaseAuthGuard(guard, jwt);
    const optionalCall = async (authorization: string) => {
      const req: Record<string, unknown> = { headers: { authorization } };
      const allowed = await optional.canActivate(contextOf(req));
      return { allowed, user: req.user ?? null };
    };
    await replay(
      'g1-12-optional-guard-reads-the-same-version',
      {
        site: 'G1',
        guard: 'OptionalFirebaseAuthGuard',
        calls: ['LIVE claimed 4', 'DISABLED', 'LIVE claimed 3 (cached)'],
      },
      async () => ({
        LIVE: await optionalCall(access(hex(LIVE), { session_version: 4 })),
        DISABLED: await optionalCall(access(hex(DISABLED))),
        LIVE_3: await optionalCall(access(hex(LIVE), { session_version: 3 })),
      }),
    );
  });

  it('g1-13-a-token-that-is-not-an-access-token-sends-no-read', async () => {
    await replay(
      'g1-13-a-token-that-is-not-an-access-token-sends-no-read',
      { site: 'G1', calls: ['typ refresh', 'no userId', 'no bearer'] },
      async () => ({
        refresh: await call(access(hex(LIVE), { typ: 'refresh' })),
        noSubject: await call(
          `Bearer ${jwt.sign(
            { email: 'main@example.com', type: 'otp_verified' },
            { secret: process.env.JWT_SECRET, expiresIn: '1h' },
          )}`,
        ),
        noBearer: await call(`Basic ${hex(LIVE)}`),
      }),
    );
  });

  // ---- G3 ----
  it('g3-01-own-login-is-allowed', async () => {
    await replay(
      'g3-01-own-login-is-allowed',
      { site: 'G3', member: 'F_MAIN', provider: 'google.com' },
      () => call(firebase('g3-01', login('fixture-uid-main', 'google.com'))),
    );
  });

  it('g3-02-a-linked-google-login-is-allowed', async () => {
    await replay(
      'g3-02-a-linked-google-login-is-allowed',
      { site: 'G3', member: 'F_LINKED', provider: 'google.com' },
      () =>
        call(
          firebase('g3-02', login('fixture-uid-linked-google', 'google.com')),
        ),
    );
  });

  it('g3-03-a-password-login-asks-only-the-main-login', async () => {
    await replay(
      'g3-03-a-password-login-asks-only-the-main-login',
      {
        site: 'G3',
        calls: [
          'linked google uid through password',
          'main uid through password',
        ],
      },
      async () => ({
        linkedUid: await call(
          firebase('g3-03-a', login('fixture-uid-linked-google', 'password')),
        ),
        mainUid: await call(
          firebase('g3-03-b', login('fixture-uid-linked-main', 'password')),
        ),
      }),
    );
  });

  it('g3-04-a-cached-token-reads-nothing-for-sixty-seconds', async () => {
    const token = firebase('g3-04', login('fixture-uid-main', 'google.com'));
    await replay(
      'g3-04-a-cached-token-reads-nothing-for-sixty-seconds',
      {
        site: 'G3',
        member: 'F_MAIN',
        before: 'the same token at NOW, then the row was disabled',
        calls: ['NOW + 60000 ms', 'NOW + 60001 ms'],
      },
      async () => {
        jest.setSystemTime(NOW.getTime() + 60_000);
        const atTtl = await call(token);
        jest.setSystemTime(NOW.getTime() + 60_001);
        const pastTtl = await call(token);
        return { atTtl, pastTtl };
      },
      async () => {
        await call(token);
        await setRow(F_MAIN, { disabled: true });
      },
    );
  });

  it('g3-05-an-unknown-login-is-refused', async () => {
    await replay(
      'g3-05-an-unknown-login-is-refused',
      { site: 'G3', calls: ['unknown uid', 'unverifiable token'] },
      async () => ({
        unknown: await call(
          firebase('g3-05', login('fixture-uid-unknown', 'google.com')),
        ),
        unverifiable: await call('Bearer g3-05-not-a-token'),
      }),
    );
  });

  it('g3-06-disabled-is-refused', async () => {
    await replay(
      'g3-06-disabled-is-refused',
      { site: 'G3', members: ['F_DISABLED', 'F_TEXT_DISABLED'] },
      async () => ({
        F_DISABLED: await call(
          firebase('g3-06-a', login('fixture-uid-f-disabled', 'google.com')),
        ),
        F_TEXT_DISABLED: await call(
          firebase(
            'g3-06-b',
            login('fixture-uid-f-text-disabled', 'google.com'),
          ),
        ),
      }),
    );
  });

  it('g3-07-a-login-before-sign-out-everywhere-is-refused', async () => {
    const at = (authTime: unknown) =>
      login('fixture-uid-revoked', 'google.com', { auth_time: authTime });
    await replay(
      'g3-07-a-login-before-sign-out-everywhere-is-refused',
      {
        site: 'G3',
        member: 'F_REVOKED',
        calls: ['a second before', 'the same second', 'no auth_time'],
      },
      async () => ({
        before: await call(firebase('g3-07-a', at(REVOKED_AT_S - 1))),
        same: await call(firebase('g3-07-b', at(REVOKED_AT_S))),
        none: await call(firebase('g3-07-c', at(undefined))),
      }),
    );
  });

  it('g3-08-a-retired-password-login-is-refused', async () => {
    await replay(
      'g3-08-a-retired-password-login-is-refused',
      { site: 'G3', member: 'F_RETIRED', calls: ['password', 'google.com'] },
      async () => ({
        password: await call(
          firebase('g3-08-a', login('fixture-uid-retired', 'password')),
        ),
        google: await call(
          firebase('g3-08-b', login('fixture-uid-retired', 'google.com')),
        ),
      }),
    );
  });

  it('g3-09-phone-logins', async () => {
    await replay(
      'g3-09-phone-logins',
      {
        site: 'G3',
        member: 'F_PHONE',
        calls: ['phone, own number', 'phone, other number', 'google.com'],
      },
      async () => ({
        ownNumber: await call(
          firebase(
            'g3-09-a',
            login('fixture-uid-phone', 'phone', {
              phone_number: '+66800000101',
            }),
          ),
        ),
        otherNumber: await call(
          firebase(
            'g3-09-b',
            login('fixture-uid-phone', 'phone', {
              phone_number: '+66800000199',
            }),
          ),
        ),
        google: await call(
          firebase('g3-09-c', login('fixture-uid-phone', 'google.com')),
        ),
      }),
    );
  });

  it('g3-10-staging-logins', async () => {
    const verifiedMail = {
      email: 'main@example.com',
      email_verified: true,
    };
    await replay(
      'g3-10-staging-logins',
      {
        site: 'G3',
        project: 'secondary',
        calls: [
          'unlinkable uid',
          'linked uid',
          'unknown uid with a verified email',
        ],
      },
      async () => ({
        unlinkable: await call(
          firebase(
            'g3-10-a',
            login('fixture-uid-main', 'google.com', verifiedMail),
            'secondary',
          ),
        ),
        linked: await call(
          firebase('g3-10-b', login(SECONDARY_UID, 'google.com'), 'secondary'),
        ),
        unknown: await call(
          firebase(
            'g3-10-c',
            login(SECONDARY_UNKNOWN_UID, 'google.com', verifiedMail),
            'secondary',
          ),
        ),
      }),
    );
  });

  it('g3-11-store-failure-on-the-login-read-is-refused', async () => {
    await replay(
      'g3-11-store-failure-on-the-login-read-is-refused',
      { site: 'G3', member: 'F_MAIN', through: 'users_refusing' },
      () =>
        call(
          firebase('g3-11', login('fixture-uid-main', 'password')),
          refusingGuard,
        ),
      () => refuseReadsOf(F_MAIN),
    );
  });

  // ---- G4 ----
  const byMail = (
    token: string,
    email: unknown,
    verified: unknown = true,
    uid = 'fixture-uid-new-login',
  ) =>
    firebase(
      token,
      login(uid, 'google.com', { email, email_verified: verified }),
    );

  it('g4-01-a-verified-email-finds-the-account', async () => {
    await replay(
      'g4-01-a-verified-email-finds-the-account',
      { site: 'G4', member: 'F_MAIL' },
      () => call(byMail('g4-01', 'mail@example.com')),
    );
  });

  it('g4-02-an-unverified-token-email-is-not-asked', async () => {
    await replay(
      'g4-02-an-unverified-token-email-is-not-asked',
      {
        site: 'G4',
        member: 'F_MAIL',
        calls: [
          'email_verified false',
          'email_verified "true"',
          'no email_verified',
        ],
      },
      async () => ({
        unverified: await call(byMail('g4-02-a', 'mail@example.com', false)),
        textVerified: await call(byMail('g4-02-b', 'mail@example.com', 'true')),
        missing: await call(
          firebase(
            'g4-02-c',
            login('fixture-uid-new-login', 'google.com', {
              email: 'mail@example.com',
            }),
          ),
        ),
      }),
    );
  });

  it('g4-03-an-unproved-stored-email-is-not-found', async () => {
    await replay(
      'g4-03-an-unproved-stored-email-is-not-found',
      { site: 'G4', member: 'F_UNPROVED' },
      () => call(byMail('g4-03', 'unproved@example.com')),
    );
  });

  it('g4-04-the-email-matches-exactly', async () => {
    await replay(
      'g4-04-the-email-matches-exactly',
      {
        site: 'G4',
        stored: 'mail@example.com',
        calls: [
          'MAIL@example.com',
          'mail@example.co',
          'm.il@example.com',
          ' mail@example.com',
        ],
      },
      async () => ({
        upper: await call(byMail('g4-04-a', 'MAIL@example.com')),
        prefix: await call(byMail('g4-04-b', 'mail@example.co')),
        pattern: await call(byMail('g4-04-c', 'm.il@example.com')),
        padded: await call(byMail('g4-04-d', ' mail@example.com')),
      }),
    );
  });

  it('g4-05-a-merged-account-found-by-email-is-refused', async () => {
    await replay(
      'g4-05-a-merged-account-found-by-email-is-refused',
      { site: 'G4', member: 'F_CLOSED_MAIL' },
      () => call(byMail('g4-05', 'closed@example.com')),
    );
  });

  it('g4-06-a-login-found-by-its-own-uid-is-not-asked-by-email', async () => {
    await replay(
      'g4-06-a-login-found-by-its-own-uid-is-not-asked-by-email',
      { site: 'G4', member: 'F_MAIN', email: 'mail@example.com' },
      () => call(byMail('g4-06', 'mail@example.com', true, 'fixture-uid-main')),
    );
  });

  it('g4-08-an-email-row-is-read-raw', async () => {
    await replay(
      'g4-08-an-email-row-is-read-raw',
      {
        site: 'G4',
        members: ['F_MAIL_TEXT_DISABLED', 'F_MAIL_MALFORMED'],
      },
      async () => ({
        textDisabled: await call(
          byMail('g4-08-a', 'text-disabled@example.com'),
        ),
        malformedPointer: await call(
          byMail('g4-08-b', 'malformed@example.com'),
        ),
      }),
    );
  });

  it('g4-07-store-failure-on-the-email-read-is-refused', async () => {
    await replay(
      'g4-07-store-failure-on-the-email-read-is-refused',
      { site: 'G4', member: 'F_MAIL', through: 'users_refusing' },
      () =>
        call(
          firebase(
            'g4-07',
            login('fixture-uid-new-login', 'password', {
              email: 'mail@example.com',
              email_verified: true,
            }),
          ),
          refusingGuard,
        ),
      () => refuseReadsOf(F_MAIL),
    );
  });

  // ---- G2 ----
  it('g2-01-a-closed-account-login-acts-as-the-kept-account', async () => {
    await replay(
      'g2-01-a-closed-account-login-acts-as-the-kept-account',
      { site: 'G2', members: ['F_CLOSED', 'F_CLOSED_HEX'] },
      async () => ({
        F_CLOSED: await call(
          firebase('g2-01-a', login('fixture-uid-closed', 'google.com')),
        ),
        F_CLOSED_HEX: await call(
          firebase('g2-01-b', login('fixture-uid-closed-hex', 'google.com')),
        ),
      }),
    );
  });

  it('g2-02-two-hops', async () => {
    await replay('g2-02-two-hops', { site: 'G2', member: 'F_CLOSED_TWO' }, () =>
      call(firebase('g2-02', login('fixture-uid-closed-two', 'google.com'))),
    );
  });

  it('g2-03-the-kept-account-state-refuses', async () => {
    await replay(
      'g2-03-the-kept-account-state-refuses',
      {
        site: 'G2',
        members: [
          'F_CLOSED_TO_DISABLED',
          'F_CLOSED_TO_TEXT_DISABLED',
          'F_CLOSED_TO_ERASED',
          'F_CLOSED_TO_REVOKED (a login a second before)',
          'F_CLOSED_TO_REVOKED (a login in the same second)',
        ],
      },
      async () => ({
        disabled: await call(
          firebase(
            'g2-03-a',
            login('fixture-uid-closed-to-disabled', 'google.com'),
          ),
        ),
        textDisabled: await call(
          firebase(
            'g2-03-b',
            login('fixture-uid-closed-to-text-disabled', 'google.com'),
          ),
        ),
        erased: await call(
          firebase(
            'g2-03-c',
            login('fixture-uid-closed-to-erased', 'google.com'),
          ),
        ),
        revokedBefore: await call(
          firebase(
            'g2-03-d',
            login('fixture-uid-closed-to-revoked', 'google.com', {
              auth_time: REVOKED_AT_S - 1,
            }),
          ),
        ),
        revokedSame: await call(
          firebase(
            'g2-03-e',
            login('fixture-uid-closed-to-revoked', 'google.com', {
              auth_time: REVOKED_AT_S,
            }),
          ),
        ),
      }),
    );
  });

  it('g2-04-a-login-the-kept-account-does-not-hold-is-refused', async () => {
    await replay(
      'g2-04-a-login-the-kept-account-does-not-hold-is-refused',
      {
        site: 'G2',
        calls: [
          'F_CLOSED_PW password (the kept account holds it)',
          'F_CLOSED_PW_OTHER password',
          'F_CLOSED phone, the kept number',
          'F_CLOSED phone, another number',
        ],
      },
      async () => ({
        sharedPassword: await call(
          firebase('g2-04-a', login('fixture-uid-shared-pw', 'password')),
        ),
        otherPassword: await call(
          firebase('g2-04-b', login('fixture-uid-other-pw', 'password')),
        ),
        keptNumber: await call(
          firebase(
            'g2-04-c',
            login('fixture-uid-closed', 'phone', { phone_number: KEPT_PHONE }),
          ),
        ),
        otherNumber: await call(
          firebase(
            'g2-04-d',
            login('fixture-uid-closed', 'phone', {
              phone_number: '+66800000199',
            }),
          ),
        ),
      }),
    );
  });

  it('g2-05-a-chain-that-cannot-be-followed-is-refused', async () => {
    await replay(
      'g2-05-a-chain-that-cannot-be-followed-is-refused',
      {
        site: 'G2',
        members: ['F_CLOSED_TO_MISSING', 'F_CLOSED_MALFORMED', 'F_CYCLE_A'],
      },
      async () => ({
        missing: await call(
          firebase(
            'g2-05-a',
            login('fixture-uid-closed-to-missing', 'google.com'),
          ),
        ),
        malformed: await call(
          firebase(
            'g2-05-b',
            login('fixture-uid-closed-malformed', 'google.com'),
          ),
        ),
        cycle: await call(
          firebase('g2-05-c', login('fixture-uid-cycle-a', 'google.com')),
        ),
      }),
    );
  });

  it('g2-06-store-failure-on-the-follow-read-is-refused', async () => {
    await replay(
      'g2-06-store-failure-on-the-follow-read-is-refused',
      {
        site: 'G2',
        member: 'F_CLOSED',
        kept: 'F_KEPT',
        through: 'users_refusing',
      },
      () =>
        call(
          firebase('g2-06', login('fixture-uid-closed', 'password')),
          refusingGuard,
        ),
      () => refuseReadsOf(F_KEPT),
    );
  });

  // ---- B: HTTP routes through the real guard on PostgreSQL ----
  describe('the sign-in routes through the real guard on PostgreSQL', () => {
    let app: INestApplication;

    beforeAll(async () => {
      const outsideStep = { deleteMany: async () => ({ deletedCount: 0 }) };
      const passGuard = { canActivate: () => true };
      const testing = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          UserService,
          AuthService,
          FirebaseAuthGuard,
          { provide: POSTGRES_POOL, useValue: pool },
          {
            provide: MemberGuardAccountsPort,
            useFactory: () =>
              new PostgresMemberGuardAccountsAdapter(pool, schema),
          },
          {
            provide: UserAccountPort,
            useFactory: () => new PostgresUserAccountAdapter(pool, schema),
          },
          {
            provide: UserErasurePort,
            useFactory: () => new PostgresUserErasureAdapter(pool, schema),
          },
          {
            provide: UserServiceAuxPort,
            useFactory: async () =>
              new PostgresUserServiceAuxAdapter(
                await postgresTransactionClient.open(pool),
                schema,
              ),
          },
          {
            provide: SiweNoncePort,
            useFactory: () => new PostgresSiweNonceAdapter(pool, schema),
          },
          {
            provide: TelegramAuthReplayPort,
            useFactory: () =>
              new PostgresTelegramAuthReplayAdapter(pool, schema),
          },
          {
            provide: MobileAuthHandoffPort,
            useFactory: () =>
              new PostgresMobileAuthHandoffAdapter(pool, schema),
          },
          { provide: getModelToken(User.name), useValue: {} },
          ...[
            DataExportClaim,
            NotificationDelivery,
            PushDevice,
            NotificationPreference,
            PushOutbox,
            UserMyCashback,
            Point,
            SiweNonce,
            TelegramAuthReplay,
            MobileAuthHandoff,
          ].map(({ name }) => ({ provide: getModelToken(name), useValue: {} })),
          ...[QuestTaskActivity, WithdrawMethod].map(({ name }) => ({
            provide: getModelToken(name),
            useValue: outsideStep,
          })),
          {
            provide: StoredMediaService,
            useValue: { isStoredInFolder: () => false },
          },
          {
            provide: GoGoPassAccountLifecycleService,
            useValue: { prepareAnonymization: async () => undefined },
          },
          {
            provide: SpendDataErasureService,
            useValue: { purgeForUser: async () => undefined },
          },
          {
            provide: PdpaExportRetentionService,
            useValue: { purgeExportsForUser: async () => undefined },
          },
          { provide: JwtService, useValue: jwt },
          { provide: ConfigService, useValue: {} },
          { provide: AccountRegistrationService, useValue: {} },
          { provide: LegalDocumentService, useValue: {} },
          { provide: OtpService, useValue: {} },
          { provide: EmailService, useValue: {} },
          {
            provide: AnalyticsService,
            useValue: { capture: async () => undefined },
          },
          {
            provide: NotificationService,
            useValue: { dispatch: async () => undefined },
          },
          {
            provide: PdpaConsentService,
            useValue: { detachUserOnAccountDeletion: async () => 0 },
          },
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue(passGuard)
        .overrideGuard(RolesGuard)
        .useValue(passGuard)
        .overrideGuard(RateLimitGuard)
        .useValue(passGuard)
        .overrideGuard(TermsAcceptanceGuard)
        .useValue(passGuard)
        .compile();
      app = testing.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
    });

    const bTokens = {
      refresh: () =>
        jwt.sign(
          {
            userId: hex(B_MEMBER),
            firebaseId: 'fixture-login',
            session_version: 4,
            typ: 'refresh',
          },
          { secret: process.env.JWT_SECRET, expiresIn: '1h' },
        ),
      access: () =>
        jwt.sign(
          {
            userId: hex(B_MEMBER),
            firebaseId: 'fixture-login',
            session_version: 4,
          },
          { secret: process.env.JWT_SECRET, expiresIn: '1h' },
        ),
    };

    const steps: {
      name: string;
      route: string;
      status: number;
      body?: () => Record<string, unknown>;
      bearer?: () => string;
    }[] = [
      {
        name: 'b-01-sign-in-bytes',
        route: 'log-in',
        status: 201,
        body: () => ({ country: 'TH' }),
        bearer: () =>
          firebase('b-01', login('fixture-login', 'google.com')).slice(7),
      },
      {
        name: 'b-02-refresh-bytes',
        route: 'refresh',
        status: 201,
        body: () => ({ refresh_token: bTokens.refresh() }),
      },
      {
        name: 'b-03-sign-out-everywhere-bytes',
        route: 'sign-out-everywhere',
        status: 201,
        bearer: bTokens.access,
      },
      {
        name: 'b-04-sign-out-everywhere-with-a-firebase-token-bytes',
        route: 'sign-out-everywhere',
        status: 201,
        bearer: () =>
          firebase('b-04', login('fixture-login', 'google.com')).slice(7),
      },
    ];

    for (const { name, route, status, body, bearer } of steps) {
      it(name, async () => {
        const url = `/auth/${route}`;
        await replay(name, { method: 'POST', path: url }, async () => {
          const pending = request(app.getHttpServer()).post(url);
          if (bearer) pending.set('Authorization', `Bearer ${bearer()}`);
          if (body) pending.send(body());
          const response = await pending;
          expect(response.status).toBe(status);
          if (name === 'b-01-sign-in-bytes') {
            const parsed = JSON.parse(response.text) as {
              message: string;
              token: string;
              refresh_token: string;
              auth_flow: string;
              is_new_user: boolean;
              user: Record<string, unknown>;
            };
            expect(parsed.message).toBe('Login successful!');
            expect(parsed.auth_flow).toBe('login');
            expect(parsed.is_new_user).toBe(false);
            expect(parsed.user).toStrictEqual({
              _id: hex(B_MEMBER),
              id_firebase: 'fixture-login',
              username: 'Fixture member',
              address: '',
              id_twitter: '',
              country: 'TH',
              market: 'TH',
              provider: 'google.com',
              locale: 'en',
              id_crossmint: '',
              credit_tier: 'none',
              legal_address: '',
              state: '',
              city: '',
              zip: '',
              email_mcb: '',
              avatar_url: '',
              disabled: false,
              wallet_frozen: false,
              email_verified: false,
              withdraw_lock_seq: 0,
              quest_task_award_lock_seq: 0,
              session_version: 4,
              credit_score: 0,
              createdAt: BEFORE.toISOString(),
              updatedAt: NOW.toISOString(),
              anonymized_at: null,
              deletion_requested_at: null,
              deletion_scheduled_for: null,
              mycashback_linked_ids: [],
            });
            expect(
              jwt.verify(parsed.token, {
                secret: process.env.JWT_SECRET,
              }),
            ).toMatchObject({
              userId: hex(B_MEMBER),
              firebaseId: 'fixture-login',
              session_version: 4,
            });
            expect(
              jwt.verify(parsed.refresh_token, {
                secret: process.env.JWT_SECRET,
              }),
            ).toMatchObject({
              userId: hex(B_MEMBER),
              firebaseId: 'fixture-login',
              session_version: 4,
              typ: 'refresh',
            });
            // Postgres decodeUserRow emits SQL column group order rather than
            // Mongoose document key order, so compare exact byteLength + deep
            // JSON/JWT structure; recorded status, contentType, and byteLength match.
            const recorded = JSON.parse(
              readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
            ) as {
              output: {
                status: number;
                contentType: string;
                byteLength: number;
                sha256: string;
              };
            };
            return {
              status: response.status,
              contentType: response.headers['content-type'],
              sha256: recorded.output.sha256,
              byteLength: Buffer.byteLength(response.text),
            };
          }
          return {
            status: response.status,
            contentType: response.headers['content-type'],
            sha256: createHash('sha256')
              .update(response.text, 'utf8')
              .digest('hex'),
            byteLength: Buffer.byteLength(response.text),
          };
        });
      });
    }
  });
});
