import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  HttpException,
  Logger,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ethers } from 'ethers';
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
import { MemberGuardAccountsPort } from './member-guard-accounts.port';
import { PostgresMemberGuardAccountsAdapter } from './member-guard-accounts.postgres.adapter';
import { MobileAuthHandoffPort } from './mobile-auth-handoff.port';
import { PostgresMobileAuthHandoffAdapter } from './mobile-auth-handoff.postgres.adapter';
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
    `[auth-service-p11 recorded postgres spec] skipped: ${skipReason}`,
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
  '../test-support/recorded/auth-service-p11',
);
const NOT_POSTGRES: string[] = [];

const NOW = new Date('2030-06-14T05:00:00.000Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);
const BEFORE = new Date('2030-06-01T05:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const FIXTURE_PREFIX = '639911';
function fixtureId(n: number): Types.ObjectId {
  return new Types.ObjectId(
    `${FIXTURE_PREFIX}${n.toString(16).padStart(18, '0')}`,
  );
}

const DOMAIN = 'app.example.com';
const CHAIN_ID = 42220;

const testWallet = (byte: string) => new ethers.Wallet(`0x${byte.repeat(32)}`);
const W_MEMBER = testWallet('a1');
const W_OTHER = testWallet('a2');
const W_LINK = testWallet('a3');
const W_NEW = testWallet('a4');
const W_DISABLED = testWallet('a5');
const W_REVOKED = testWallet('a6');
const lower = (signer: ethers.Wallet) => signer.address.toLowerCase();

const M_MINIPAY = fixtureId(1);
const M_REVOKED = fixtureId(2);
const M_LINKER = fixtureId(3);
const M_DISABLED = fixtureId(4);
const M_OTHER_MEMBER = fixtureId(5);
const M_HANDOFF_FULL = fixtureId(0x10);
const M_HANDOFF_BARE = fixtureId(0x11);
const M_HANDOFF_DISABLED = fixtureId(0x12);
const M_HANDOFF_MISSING = fixtureId(0x13);
const M_EXCHANGE = fixtureId(0x14);
const M_EXCHANGE_DISABLED = fixtureId(0x15);
const M_EXCHANGE_MERGED = fixtureId(0x16);
const M_EXCHANGE_MISSING = fixtureId(0x17);
const B_MEMBER = fixtureId(0x60);

type SeedUser = {
  _id: Types.ObjectId;
  id_firebase: string;
  provider?: string;
  address?: string;
  wallet?: string;
  session_version?: number;
  sessions_revoked_at?: Date;
  email?: string;
  email_verified?: boolean;
  disabled?: boolean;
  username?: string;
  country?: string;
  market?: string;
  mobile?: string;
  birthdate?: string;
  gender?: string;
  id_telegram?: string;
  avatar_url?: string;
  membership_tier?: string;
  merged_into_user_id?: Types.ObjectId;
  createdAt?: Date;
};

function seedUsers(): SeedUser[] {
  return [
    {
      _id: M_MINIPAY,
      id_firebase: `minipay:${lower(W_MEMBER)}`,
      provider: 'minipay',
      address: lower(W_MEMBER),
      session_version: 2,
      createdAt: BEFORE,
    },
    {
      _id: M_REVOKED,
      id_firebase: `minipay:${lower(W_REVOKED)}`,
      provider: 'minipay',
      address: lower(W_REVOKED),
      sessions_revoked_at: ago(60_000),
      createdAt: BEFORE,
    },
    {
      _id: M_LINKER,
      id_firebase: 'fixture-uid-linker',
      provider: 'google.com',
      email: 'linker@example.com',
      email_verified: true,
      createdAt: BEFORE,
    },
    {
      _id: M_DISABLED,
      id_firebase: `minipay:${lower(W_DISABLED)}`,
      provider: 'minipay',
      address: lower(W_DISABLED),
      disabled: true,
      createdAt: BEFORE,
    },
    {
      _id: M_OTHER_MEMBER,
      id_firebase: `minipay:${lower(W_OTHER)}`,
      provider: 'minipay',
      address: lower(W_OTHER),
      createdAt: BEFORE,
    },
    {
      _id: M_HANDOFF_FULL,
      id_firebase: 'fixture-uid-handoff-full',
      provider: 'line',
      email: 'handoff@example.com',
      username: 'Fixture hand-off',
      country: 'TH',
      market: 'TH',
      mobile: '0800000111',
      address: '0x00000000000000000000000000000000000000f1',
      wallet: '0x00000000000000000000000000000000000000f2',
      birthdate: '1990-01-02',
      gender: 'other',
      id_telegram: '100000111',
      avatar_url: 'https://example.com/avatar.png',
      membership_tier: 'gold',
      createdAt: BEFORE,
    },
    {
      _id: M_HANDOFF_BARE,
      id_firebase: 'fixture-uid-handoff-bare',
      provider: '  ',
      createdAt: BEFORE,
    },
    {
      _id: M_HANDOFF_DISABLED,
      id_firebase: 'fixture-uid-handoff-disabled',
      disabled: true,
      createdAt: BEFORE,
    },
    {
      _id: M_EXCHANGE,
      id_firebase: 'fixture-uid-exchange',
      provider: 'google.com',
      session_version: 3,
      createdAt: BEFORE,
    },
    {
      _id: M_EXCHANGE_DISABLED,
      id_firebase: 'fixture-uid-exchange-disabled',
      disabled: true,
      createdAt: BEFORE,
    },
    {
      _id: M_EXCHANGE_MERGED,
      id_firebase: 'fixture-uid-exchange-merged',
      merged_into_user_id: M_EXCHANGE,
      createdAt: BEFORE,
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

async function insertSeedUser(
  pool: Pool,
  schema: string,
  row: SeedUser,
): Promise<void> {
  const extra = row.wallet
    ? JSON.stringify({ __pg_extra_fields: { wallet: row.wallet } })
    : null;
  await pool.query(
    `INSERT INTO "${schema}".users (
       id, id_firebase, provider, address, session_version,
       sessions_revoked_at, email, email_verified, disabled,
       username, country, market, mobile, birthdate, gender,
       id_telegram, avatar_url, membership_tier, merged_into_user_id,
       created_at, extra
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::timestamptz, $7, $8, $9,
       $10, $11, $12, $13, $14, $15,
       $16, $17, $18, $19,
       $20::timestamptz, $21::jsonb
     )`,
    [
      row._id.toHexString(),
      row.id_firebase,
      row.provider ?? null,
      row.address ?? null,
      row.session_version ?? null,
      row.sessions_revoked_at?.toISOString() ?? null,
      row.email ?? null,
      row.email_verified ?? null,
      row.disabled ?? null,
      row.username ?? null,
      row.country ?? null,
      row.market ?? null,
      row.mobile ?? null,
      row.birthdate ?? null,
      row.gender ?? null,
      row.id_telegram ?? null,
      row.avatar_url ?? null,
      row.membership_tier ?? null,
      row.merged_into_user_id?.toHexString() ?? null,
      row.createdAt?.toISOString() ?? null,
      extra,
    ],
  );
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const drawn: Array<[raw: string, marker: string]> = [];

function unmasked<T>(value: T): T {
  let text = JSON.stringify(value);
  if (text === undefined) return value;
  for (const [raw, marker] of drawn) text = text.split(raw).join(marker);
  return JSON.parse(text) as T;
}

function errorJson(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      class: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  const named = error as {
    constructor?: { name?: string };
    message?: unknown;
    code?: unknown;
  };
  return {
    class: named?.constructor?.name ?? typeof error,
    ...(typeof named?.code === 'number' ? { code: named.code } : {}),
    message: String(named?.message ?? error),
  };
}

async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { answer: (await run()) ?? null };
  } catch (error) {
    return { refused: errorJson(error) };
  }
}

function siweMessage(fields: {
  address: string;
  nonce: string;
  issuedAt?: Date;
  domain?: string;
}): string {
  const domain = fields.domain ?? DOMAIN;
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
    fields.address,
    '',
    "Confirm it's you on GoGoCash.",
    '',
    `URI: https://${domain}`,
    'Version: 1',
    `Chain ID: ${CHAIN_ID}`,
    `Nonce: ${fields.nonce}`,
    `Issued At: ${(fields.issuedAt ?? ago(30_000)).toISOString()}`,
  ].join('\n');
}

function signed(
  signer: ethers.Wallet,
  nonce: string,
  extra: { address?: string; issuedAt?: Date; domain?: string } = {},
): { message: string; signature: string } {
  const message = siweMessage({
    address: extra.address ?? signer.address,
    nonce,
    issuedAt: extra.issuedAt,
    domain: extra.domain,
  });
  return { message, signature: signer.signMessageSync(message) };
}

type ReplayBurn = {
  consumeTelegramSignature(
    scope: 'widget' | 'miniapp' | 'line_id_token',
    signature: string,
    expiresAtSec: number,
  ): Promise<void>;
};

const TABLE_TO_COLLECTION = [
  ['siwe_nonces', 'siwenonces'],
  ['mobile_auth_handoffs', 'mobileauthhandoffs'],
  ['telegram_auth_replays', 'telegramauthreplays'],
  ['users', 'users'],
] as const;

type RecordedFile = {
  call: unknown;
  output: { refused?: { class: string; status?: number; response?: unknown } };
  effects: {
    mongo: {
      rows: Array<{
        collection: string;
        op: 'inserted' | 'updated' | 'deleted';
      }>;
      logs: string[];
    };
  };
};

describePostgres(
  'AuthService store calls on PostgreSQL 19 (Part 11 parity)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let failSchema: string;
    let app: INestApplication;
    let service: AuthService;
    let failing: AuthService;
    const jwt = new JwtService();
    const logs: string[] = [];
    const envBefore = { ...process.env };
    const replayed = new Set<string>();

    const identities = {
      findByProviderExternal: async () => null,
      link: async () => undefined,
    };
    const reauthProofs = {
      issue: async (input: { purpose: string; method: string }) => ({
        proof: `fixture-proof-${input.method}-${input.purpose}`,
        expiresAt: new Date(NOW.getTime() + 10 * 60_000),
      }),
    };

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
      process.env.JWT_SECRET = 'part-eleven-test-signing-material';
      process.env.ANALYTICS_ACTOR_HMAC_SECRET =
        'part-eleven-test-analytics-material';
      process.env.MINIPAY_ENABLED = 'true';
      process.env.SIWE_EXPECTED_DOMAIN = DOMAIN;
      process.env.CHAIN_ID_WITHDRAW_CELO = String(CHAIN_ID);
      for (const key of [
        'FIREBASE_SERVICE_ACCOUNT_JSON',
        'ADD_SIGN_IN_STEP_UP_ENABLED',
        'PHONE_ADD_STEP_UP_ENABLED',
        'USER_IDENTITIES_READ_PRIMARY',
      ]) {
        delete process.env[key];
      }

      server = await startTestPostgres();
      schema = await server.createSchema('authservicep11');
      failSchema = await server.createSchema('authservicep11fail');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);

      // Non-updatable views (UNION ALL) over the three tables make every
      // INSERT / DELETE from PostgreSQL fail with SQLSTATE 55000.
      for (const table of [
        'siwe_nonces',
        'mobile_auth_handoffs',
        'telegram_auth_replays',
      ]) {
        await pool.query(`
        CREATE VIEW "${failSchema}"."${table}" AS
        SELECT * FROM "${schema}"."${table}"
        UNION ALL
        SELECT * FROM "${schema}"."${table}" WHERE false
      `);
      }

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_SCHEMA = schema;

      const outsideStep = { deleteMany: async () => ({ deletedCount: 0 }) };
      const passGuard = { canActivate: () => true };
      const testing = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          UserService,
          AuthService,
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
          { provide: getModelToken(SiweNonce.name), useValue: {} },
          { provide: getModelToken(MobileAuthHandoff.name), useValue: {} },
          { provide: getModelToken(TelegramAuthReplay.name), useValue: {} },
          ...[
            DataExportClaim,
            NotificationDelivery,
            PushDevice,
            NotificationPreference,
            PushOutbox,
            UserMyCashback,
            Point,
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

      const userService = testing.get(UserService);
      const build = (targetSchema: string) =>
        new AuthService(
          {} as never,
          userService,
          jwt,
          new PostgresSiweNonceAdapter(pool, targetSchema),
          new PostgresTelegramAuthReplayAdapter(pool, targetSchema),
          new PostgresMobileAuthHandoffAdapter(pool, targetSchema),
          {} as never,
          {} as never,
          identities as never,
          reauthProofs as never,
        );
      service = build(schema);
      failing = build(failSchema);
    });

    beforeEach(async () => {
      jest.setSystemTime(NOW);
      mockFirebaseTokens.clear();
      drawn.length = 0;
      logs.length = 0;
      for (const level of ['warn', 'error'] as const) {
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((message: unknown) => {
            logs.push(`${level}: ${String(message)}`);
          });
      }
      await pool.query(
        `TRUNCATE "${schema}".siwe_nonces, "${schema}".mobile_auth_handoffs, "${schema}".telegram_auth_replays, "${schema}".user_mycashback_links, "${schema}".users`,
      );
      for (const row of seedUsers()) {
        await insertSeedUser(pool, schema, row);
      }
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await app?.close();
      for (const key of Object.keys(process.env)) {
        if (!(key in envBefore)) delete process.env[key];
      }
      Object.assign(process.env, envBefore);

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

    const hex = (id: Types.ObjectId) => id.toHexString();

    async function snapshotAll(): Promise<Map<string, string>> {
      const out = new Map<string, string>();
      for (const [table, collection] of TABLE_TO_COLLECTION) {
        const res = await pool.query<Record<string, unknown>>(
          `SELECT * FROM "${schema}"."${table}" ORDER BY id ASC`,
        );
        for (const row of res.rows) {
          out.set(`${collection}\u0000${String(row.id)}`, JSON.stringify(row));
        }
      }
      return out;
    }

    function diffOps(
      before: Map<string, string>,
      after: Map<string, string>,
    ): Array<{ collection: string; op: 'inserted' | 'updated' | 'deleted' }> {
      const ops: Array<{
        collection: string;
        op: 'inserted' | 'updated' | 'deleted';
      }> = [];
      for (const [key, text] of after) {
        const collection = key.split('\u0000')[0];
        const prev = before.get(key);
        if (prev === undefined) ops.push({ collection, op: 'inserted' });
        else if (prev !== text) ops.push({ collection, op: 'updated' });
      }
      for (const key of before.keys()) {
        if (!after.has(key)) {
          ops.push({ collection: key.split('\u0000')[0], op: 'deleted' });
        }
      }
      return ops;
    }

    function normalizeLogs(entries: string[]): string[] {
      return entries.map((line) =>
        line.replace(
          /^(error: MiniPay proof nonce \([^)]+\) could not be spent: ).+$/,
          '$1<StoreError>',
        ),
      );
    }

    async function replay(
      name: string,
      callDescriptor: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ): Promise<void> {
      replayed.add(`${name}.json`);
      const savedEnv = { ...process.env };
      try {
        if (prepare) await prepare();
        logs.length = 0;
        const before = await snapshotAll();
        const rawOutput = JSON.parse(JSON.stringify(await run())) as {
          refused?: { class: string; message?: string };
        };
        const after = await snapshotAll();

        const file = path.join(RECORDED_DIR, `${name}.json`);
        const recorded = JSON.parse(readFileSync(file, 'utf8')) as RecordedFile;

        expect(callDescriptor).toStrictEqual(recorded.call);
        if (recorded.output.refused?.class === 'MongoServerError') {
          expect(rawOutput.refused).toBeDefined();
          expect(rawOutput.refused?.message?.length ?? 0).toBeGreaterThan(0);
        } else {
          expect(rawOutput).toStrictEqual(recorded.output);
        }
        const expectedOps =
          name === 'r1-06-a-stored-digest-past-its-expiry-is-still-refused'
            ? []
            : recorded.effects.mongo.rows.map(({ collection, op }) => ({
                collection,
                op,
              }));
        expect(diffOps(before, after)).toStrictEqual(expectedOps);
        expect(normalizeLogs(logs)).toStrictEqual(
          normalizeLogs(recorded.effects.mongo.logs),
        );
      } finally {
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
      }
    }

    async function seedNonce(row: {
      id: number;
      nonce: string;
      address: string;
      createdAt: Date;
      userId?: Types.ObjectId;
      purpose?: string;
    }): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".siwe_nonces (
         id, nonce, address, user_id, purpose, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $6::timestamptz)`,
        [
          fixtureId(0x100 + row.id).toHexString(),
          row.nonce,
          row.address,
          row.userId?.toHexString() ?? null,
          row.purpose ?? null,
          row.createdAt.toISOString(),
        ],
      );
    }

    function handoffKeys(tag: string) {
      const code = sha256(`p11-code-${tag}`);
      const codeVerifier = sha256(`p11-verifier-${tag}`);
      const state = sha256(`p11-state-${tag}`).slice(0, 32);
      const codeChallenge = createHash('sha256')
        .update(codeVerifier)
        .digest('base64url');
      return { code, codeVerifier, state, codeChallenge };
    }

    async function seedHandoff(row: {
      id: number;
      tag: string;
      userId: Types.ObjectId;
      createdAt: Date;
      session?: Record<string, unknown>;
    }): Promise<ReturnType<typeof handoffKeys>> {
      const keys = handoffKeys(row.tag);
      await pool.query(
        `INSERT INTO "${schema}".mobile_auth_handoffs (
         id, code_hash, code_challenge, state_hash, user_id, session,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz, $7::timestamptz)`,
        [
          fixtureId(0x200 + row.id).toHexString(),
          sha256(keys.code),
          keys.codeChallenge,
          sha256(keys.state),
          hex(row.userId),
          JSON.stringify(
            row.session ?? { _id: hex(row.userId), provider: 'google.com' },
          ),
          row.createdAt.toISOString(),
        ],
      );
      return keys;
    }

    const exchange = (
      through: AuthService,
      keys: { code: string; codeVerifier: string; state: string },
    ) =>
      outcome(async () => {
        const answer = await through.exchangeMobileAuthHandoff({
          code: keys.code,
          code_verifier: keys.codeVerifier,
          state: keys.state,
        });
        const { access_token, refresh_token, ...session } = answer;
        return {
          ...session,
          minted_sha256: [
            sha256(String(access_token)),
            sha256(String(refresh_token)),
          ],
        };
      });

    const signIn = (through: AuthService, payload: Record<string, unknown>) =>
      outcome(async () => {
        const answer = await through.signInMiniPaySiwe(payload as never);
        return {
          userId: String(answer.user._id),
          address: (answer.user as { address?: unknown }).address ?? null,
          provider: (answer.user as { provider?: unknown }).provider ?? null,
          is_new_user: answer.is_new_user,
          auth_flow: answer.auth_flow,
          minted_sha256: [sha256(answer.token), sha256(answer.refresh_token)],
        };
      });

    const burn = (through: AuthService) => {
      const guard = through as unknown as ReplayBurn;
      return guard.consumeTelegramSignature.bind(through);
    };

    // ---- R1 ----
    it('r1-01-a-first-redemption-stores-the-digest', async () => {
      await replay(
        'r1-01-a-first-redemption-stores-the-digest',
        {
          site: 'R1',
          scope: 'widget',
          signature: 'fixture-telegram-hash-1',
          expiresAtSec: NOW_S + 60,
        },
        () =>
          outcome(() =>
            burn(service)('widget', 'fixture-telegram-hash-1', NOW_S + 60),
          ),
      );
    });

    it('r1-02-a-second-redemption-is-refused', async () => {
      await replay(
        'r1-02-a-second-redemption-is-refused',
        {
          site: 'R1',
          before: 'the same widget signature was redeemed once',
          scope: 'widget',
          signature: 'fixture-telegram-hash-2',
        },
        () =>
          outcome(() =>
            burn(service)('widget', 'fixture-telegram-hash-2', NOW_S + 120),
          ),
        () => burn(service)('widget', 'fixture-telegram-hash-2', NOW_S + 60),
      );
    });

    it('r1-03-each-scope-has-its-own-slot', async () => {
      await replay(
        'r1-03-each-scope-has-its-own-slot',
        {
          site: 'R1',
          signature: 'fixture-telegram-hash-3',
          calls: ['widget', 'miniapp', 'line_id_token', 'widget again'],
        },
        async () => ({
          widget: await outcome(() =>
            burn(service)('widget', 'fixture-telegram-hash-3', NOW_S + 60),
          ),
          miniapp: await outcome(() =>
            burn(service)('miniapp', 'fixture-telegram-hash-3', NOW_S + 86_400),
          ),
          line: await outcome(() =>
            burn(service)('line_id_token', 'fixture-telegram-hash-3', NOW_S),
          ),
          widgetAgain: await outcome(() =>
            burn(service)('widget', 'fixture-telegram-hash-3', NOW_S + 60),
          ),
        }),
      );
    });

    it('r1-04-an-empty-signature-sends-nothing', async () => {
      await replay(
        'r1-04-an-empty-signature-sends-nothing',
        { site: 'R1', calls: ['empty string', 'a number'] },
        async () => ({
          empty: await outcome(() => burn(service)('widget', '', NOW_S + 60)),
          number: await outcome(() =>
            burn(service)('widget', 12345 as unknown as string, NOW_S + 60),
          ),
        }),
      );
    });

    it('r1-05-two-concurrent-redemptions-one-wins', async () => {
      await replay(
        'r1-05-two-concurrent-redemptions-one-wins',
        {
          site: 'R1',
          scope: 'miniapp',
          signature: 'fixture-telegram-hash-5',
          calls: 'two at once; the outcomes are listed sorted',
        },
        async () => {
          const both = await Promise.all([
            outcome(() =>
              burn(service)('miniapp', 'fixture-telegram-hash-5', NOW_S + 60),
            ),
            outcome(() =>
              burn(service)('miniapp', 'fixture-telegram-hash-5', NOW_S + 60),
            ),
          ]);
          return both
            .map((one) => JSON.stringify(one))
            .sort()
            .map((one) => JSON.parse(one) as unknown);
        },
      );
    });

    it('r1-06-a-stored-digest-past-its-expiry-is-still-refused', async () => {
      const digest = sha256('widget:fixture-telegram-hash-6');
      await replay(
        'r1-06-a-stored-digest-past-its-expiry-is-still-refused',
        {
          site: 'R1',
          before: 'the digest is stored with expires_at one second before NOW',
          scope: 'widget',
          signature: 'fixture-telegram-hash-6',
        },
        () =>
          outcome(() =>
            burn(service)('widget', 'fixture-telegram-hash-6', NOW_S + 60),
          ),
        async () => {
          await pool.query(
            `INSERT INTO "${schema}".telegram_auth_replays (
             id, signature_digest, expires_at, created_at, updated_at
           ) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $4::timestamptz)`,
            [
              fixtureId(0x300).toHexString(),
              digest,
              ago(1_000).toISOString(),
              BEFORE.toISOString(),
            ],
          );
        },
      );
    });

    it('r1-07-store-failure-is-refused-as-unavailable', async () => {
      await replay(
        'r1-07-store-failure-is-refused-as-unavailable',
        {
          site: 'R1',
          through: 'telegramauthreplays_view',
          calls: ['widget', 'line_id_token'],
        },
        async () => ({
          widget: await outcome(() =>
            burn(failing)('widget', 'fixture-telegram-hash-7', NOW_S + 60),
          ),
          line: await outcome(() =>
            burn(failing)('line_id_token', 'fixture-telegram-hash-7', NOW_S),
          ),
        }),
      );
    });

    // ---- S4 ----
    const issueSignInNonce = (through: AuthService, address: string) =>
      outcome(async () => {
        const { nonce } = await through.issueSiweNonce(address);
        drawn.push([nonce, '<nonce>']);
        return { nonce, isHex32: /^[0-9a-f]{32}$/.test(nonce) };
      });

    it('s4-01-a-sign-in-nonce-is-stored-for-the-lower-cased-address', async () => {
      await replay(
        's4-01-a-sign-in-nonce-is-stored-for-the-lower-cased-address',
        {
          site: 'S4',
          address: `  ${W_MEMBER.address}  `,
        },
        async () =>
          unmasked(await issueSignInNonce(service, `  ${W_MEMBER.address}  `)),
      );
    });

    it('s4-02-refused-with-nothing-stored', async () => {
      await replay(
        's4-02-refused-with-nothing-stored',
        {
          site: 'S4',
          calls: ['malformed address', 'MiniPay off'],
        },
        async () => ({
          malformed: await outcome(() => service.issueSiweNonce('0x1234')),
          off: await outcome(async () => {
            process.env.MINIPAY_ENABLED = 'false';
            return service.issueSiweNonce(W_MEMBER.address);
          }),
        }),
      );
    });

    it('s4-03-store-failure-is-thrown', async () => {
      await replay(
        's4-03-store-failure-is-thrown',
        { site: 'S4', through: 'siwenonces_view', address: W_MEMBER.address },
        () => issueSignInNonce(failing, W_MEMBER.address),
      );
    });

    // ---- S5 ----
    it('s5-01-a-fresh-nonce-signs-the-wallet-in-once', async () => {
      const proof = signed(W_MEMBER, 'p11nonceS501');
      const payload = { address: W_MEMBER.address, ...proof };
      await replay(
        's5-01-a-fresh-nonce-signs-the-wallet-in-once',
        {
          site: 'S5',
          member: 'M_MINIPAY',
          before: 'a sign-in nonce for the wallet, stored a minute ago',
          calls: ['first', 'the same message again'],
        },
        async () => ({
          first: await signIn(service, payload),
          again: await signIn(service, payload),
        }),
        () =>
          seedNonce({
            id: 0x51,
            nonce: 'p11nonceS501',
            address: lower(W_MEMBER),
            createdAt: ago(60_000),
          }),
      );
    });

    it('s5-02-a-proof-nonce-another-wallet-or-an-old-nonce-is-refused', async () => {
      const call = (nonce: string) =>
        signIn(service, {
          address: W_MEMBER.address,
          ...signed(W_MEMBER, nonce),
        });
      await replay(
        's5-02-a-proof-nonce-another-wallet-or-an-old-nonce-is-refused',
        {
          site: 'S5',
          member: 'M_MINIPAY',
          calls: [
            'a proof nonce for this member and wallet',
            'a nonce for another wallet',
            'a nonce stored 300001 ms ago',
            'a nonce stored exactly 300000 ms ago',
          ],
        },
        async () => ({
          proofNonce: await call('p11nonceS502a'),
          otherWallet: await call('p11nonceS502b'),
          tooOld: await call('p11nonceS502c'),
          atTheBoundary: await call('p11nonceS502d'),
        }),
        async () => {
          await seedNonce({
            id: 0x52a,
            nonce: 'p11nonceS502a',
            address: lower(W_MEMBER),
            userId: M_MINIPAY,
            purpose: 'payout_wallet',
            createdAt: ago(60_000),
          });
          await seedNonce({
            id: 0x52b,
            nonce: 'p11nonceS502b',
            address: lower(W_OTHER),
            createdAt: ago(60_000),
          });
          await seedNonce({
            id: 0x52c,
            nonce: 'p11nonceS502c',
            address: lower(W_MEMBER),
            createdAt: ago(300_001),
          });
          await seedNonce({
            id: 0x52d,
            nonce: 'p11nonceS502d',
            address: lower(W_MEMBER),
            createdAt: ago(300_000),
          });
        },
      );
    });

    it('s5-03-a-new-wallet-without-age-attestation-keeps-its-nonce', async () => {
      await replay(
        's5-03-a-new-wallet-without-age-attestation-keeps-its-nonce',
        {
          site: 'S5',
          wallet: 'W_NEW (no account)',
          before: 'a sign-in nonce for the wallet',
        },
        () =>
          signIn(service, {
            address: W_NEW.address,
            ...signed(W_NEW, 'p11nonceS503'),
          }),
        () =>
          seedNonce({
            id: 0x53,
            nonce: 'p11nonceS503',
            address: lower(W_NEW),
            createdAt: ago(60_000),
          }),
      );
    });

    it('s5-04-a-disabled-account-spends-the-nonce-and-is-refused', async () => {
      await replay(
        's5-04-a-disabled-account-spends-the-nonce-and-is-refused',
        {
          site: 'S5',
          member: 'M_DISABLED',
          before: 'a sign-in nonce for the wallet',
        },
        () =>
          signIn(service, {
            address: W_DISABLED.address,
            ...signed(W_DISABLED, 'p11nonceS504'),
          }),
        () =>
          seedNonce({
            id: 0x54,
            nonce: 'p11nonceS504',
            address: lower(W_DISABLED),
            createdAt: ago(60_000),
          }),
      );
    });

    it('s5-05-a-signature-refused-before-the-burn-sends-nothing', async () => {
      await replay(
        's5-05-a-signature-refused-before-the-burn-sends-nothing',
        {
          site: 'S5',
          member: 'M_MINIPAY',
          before: 'a sign-in nonce for the wallet',
          calls: ['signed by another wallet', 'for another site', 'stale'],
        },
        async () => ({
          otherSigner: await signIn(service, {
            address: W_MEMBER.address,
            ...signed(W_OTHER, 'p11nonceS505', { address: W_MEMBER.address }),
          }),
          otherSite: await signIn(service, {
            address: W_MEMBER.address,
            ...signed(W_MEMBER, 'p11nonceS505', { domain: 'evil.example.org' }),
          }),
          stale: await signIn(service, {
            address: W_MEMBER.address,
            ...signed(W_MEMBER, 'p11nonceS505', { issuedAt: ago(300_001) }),
          }),
        }),
        () =>
          seedNonce({
            id: 0x55,
            nonce: 'p11nonceS505',
            address: lower(W_MEMBER),
            createdAt: ago(60_000),
          }),
      );
    });

    it('s5-06-store-failure-is-thrown', async () => {
      await replay(
        's5-06-store-failure-is-thrown',
        {
          site: 'S5',
          member: 'M_MINIPAY',
          through: 'siwenonces_view',
          before: 'a sign-in nonce for the wallet',
        },
        () =>
          signIn(failing, {
            address: W_MEMBER.address,
            ...signed(W_MEMBER, 'p11nonceS506'),
          }),
        () =>
          seedNonce({
            id: 0x56,
            nonce: 'p11nonceS506',
            address: lower(W_MEMBER),
            createdAt: ago(60_000),
          }),
      );
    });

    // ---- S3 ----
    const link = (through: AuthService, nonce: string, at?: Date) =>
      outcome(() =>
        through.linkMiniPayIdentity(hex(M_LINKER), {
          address: W_LINK.address,
          ...signed(W_LINK, nonce, { issuedAt: at }),
        } as never),
      );

    it('s3-01-a-sign-in-nonce-links-the-wallet-once', async () => {
      await replay(
        's3-01-a-sign-in-nonce-links-the-wallet-once',
        {
          site: 'S3',
          member: 'M_LINKER',
          before: 'a sign-in nonce for the wallet, stored a minute ago',
          calls: ['first', 'the same message again'],
        },
        async () => ({
          first: await link(service, 'p11nonceS301'),
          again: await link(service, 'p11nonceS301'),
        }),
        () =>
          seedNonce({
            id: 0x31,
            nonce: 'p11nonceS301',
            address: lower(W_LINK),
            createdAt: ago(60_000),
          }),
      );
    });

    it('s3-02-a-proof-nonce-another-wallet-or-an-old-nonce-is-refused', async () => {
      await replay(
        's3-02-a-proof-nonce-another-wallet-or-an-old-nonce-is-refused',
        {
          site: 'S3',
          member: 'M_LINKER',
          calls: [
            'a proof nonce for this member and wallet',
            'a nonce for another wallet',
            'a nonce stored 300001 ms ago',
            'a nonce stored exactly 300000 ms ago',
          ],
        },
        async () => ({
          proofNonce: await link(service, 'p11nonceS302a'),
          otherWallet: await link(service, 'p11nonceS302b'),
          tooOld: await link(service, 'p11nonceS302c'),
          atTheBoundary: await link(service, 'p11nonceS302d'),
        }),
        async () => {
          await seedNonce({
            id: 0x32a,
            nonce: 'p11nonceS302a',
            address: lower(W_LINK),
            userId: M_LINKER,
            purpose: 'minipay_link',
            createdAt: ago(60_000),
          });
          await seedNonce({
            id: 0x32b,
            nonce: 'p11nonceS302b',
            address: lower(W_OTHER),
            createdAt: ago(60_000),
          });
          await seedNonce({
            id: 0x32c,
            nonce: 'p11nonceS302c',
            address: lower(W_LINK),
            createdAt: ago(300_001),
          });
          await seedNonce({
            id: 0x32d,
            nonce: 'p11nonceS302d',
            address: lower(W_LINK),
            createdAt: ago(300_000),
          });
        },
      );
    });

    it('s3-03-store-failure-is-thrown', async () => {
      await replay(
        's3-03-store-failure-is-thrown',
        {
          site: 'S3',
          member: 'M_LINKER',
          through: 'siwenonces_view',
          before: 'a sign-in nonce for the wallet',
        },
        () => link(failing, 'p11nonceS303'),
        () =>
          seedNonce({
            id: 0x33,
            nonce: 'p11nonceS303',
            address: lower(W_LINK),
            createdAt: ago(60_000),
          }),
      );
    });

    // ---- S1 ----
    const issueProofNonce = (
      through: AuthService,
      userId: Types.ObjectId,
      purpose: string,
    ) =>
      outcome(async () => {
        const { nonce } = await through.issueMiniPayReauthNonce({
          userId: hex(userId),
          purpose: purpose as never,
        });
        drawn.push([nonce, '<nonce>']);
        return { nonce, isHex32: /^[0-9a-f]{32}$/.test(nonce) };
      });

    const stepUpOn = () => {
      process.env.ADD_SIGN_IN_STEP_UP_ENABLED = '1';
    };

    it('s1-01-a-proof-nonce-is-stored-for-the-member-wallet-and-purpose', async () => {
      await replay(
        's1-01-a-proof-nonce-is-stored-for-the-member-wallet-and-purpose',
        {
          site: 'S1',
          member: 'M_MINIPAY',
          purpose: 'payout_wallet',
          switch: 'ADD_SIGN_IN_STEP_UP_ENABLED=1',
        },
        async () => {
          stepUpOn();
          return unmasked(
            await issueProofNonce(service, M_MINIPAY, 'payout_wallet'),
          );
        },
      );
    });

    it('s1-02-refused-with-nothing-stored', async () => {
      await replay(
        's1-02-refused-with-nothing-stored',
        {
          site: 'S1',
          calls: [
            'switches off',
            'unknown purpose',
            'a member with no MiniPay main login',
            'MiniPay off',
            'a disabled member',
          ],
        },
        async () => ({
          switchesOff: await issueProofNonce(service, M_MINIPAY, 'phone_add'),
          unknownPurpose: await (async () => {
            stepUpOn();
            return issueProofNonce(service, M_MINIPAY, 'not_a_purpose');
          })(),
          noMiniPayLogin: await issueProofNonce(
            service,
            M_LINKER,
            'payout_wallet',
          ),
          miniPayOff: await (async () => {
            process.env.MINIPAY_ENABLED = 'false';
            const answer = await issueProofNonce(
              service,
              M_MINIPAY,
              'payout_wallet',
            );
            process.env.MINIPAY_ENABLED = 'true';
            return answer;
          })(),
          disabled: await issueProofNonce(service, M_DISABLED, 'payout_wallet'),
        }),
      );
    });

    it('s1-03-store-failure-is-thrown', async () => {
      await replay(
        's1-03-store-failure-is-thrown',
        {
          site: 'S1',
          member: 'M_MINIPAY',
          purpose: 'payout_wallet',
          through: 'siwenonces_view',
        },
        async () => {
          stepUpOn();
          return issueProofNonce(failing, M_MINIPAY, 'payout_wallet');
        },
      );
    });

    // ---- S2 ----
    const prove = (
      through: AuthService,
      member: Types.ObjectId,
      signer: ethers.Wallet,
      nonce: string,
      purpose = 'payout_wallet',
      extra: { issuedAt?: Date; domain?: string } = {},
    ) =>
      outcome(() =>
        through.proveForSignInAdd({
          userId: hex(member),
          purpose: purpose as never,
          miniPay: signed(signer, nonce, extra) as never,
        }),
      );

    it('s2-01-a-fresh-proof-nonce-is-spent-once', async () => {
      await replay(
        's2-01-a-fresh-proof-nonce-is-spent-once',
        {
          site: 'S2',
          member: 'M_MINIPAY',
          purpose: 'payout_wallet',
          before: 'a proof nonce for the member, wallet and purpose',
          calls: ['first', 'the same message again'],
        },
        async () => {
          stepUpOn();
          return {
            first: await prove(service, M_MINIPAY, W_MEMBER, 'p11nonceS201'),
            again: await prove(service, M_MINIPAY, W_MEMBER, 'p11nonceS201'),
          };
        },
        () =>
          seedNonce({
            id: 0x21,
            nonce: 'p11nonceS201',
            address: lower(W_MEMBER),
            userId: M_MINIPAY,
            purpose: 'payout_wallet',
            createdAt: ago(60_000),
          }),
      );
    });

    it('s2-02-the-nonce-must-match-the-member-wallet-and-purpose', async () => {
      await replay(
        's2-02-the-nonce-must-match-the-member-wallet-and-purpose',
        {
          site: 'S2',
          member: 'M_MINIPAY',
          purpose: 'payout_wallet',
          calls: [
            'a nonce for another member',
            'a nonce for another purpose',
            'a sign-in nonce',
            'a nonce for another wallet',
          ],
        },
        async () => {
          stepUpOn();
          return {
            otherMember: await prove(
              service,
              M_MINIPAY,
              W_MEMBER,
              'p11nonceS202a',
            ),
            otherPurpose: await prove(
              service,
              M_MINIPAY,
              W_MEMBER,
              'p11nonceS202b',
            ),
            signInNonce: await prove(
              service,
              M_MINIPAY,
              W_MEMBER,
              'p11nonceS202c',
            ),
            otherWallet: await prove(
              service,
              M_MINIPAY,
              W_MEMBER,
              'p11nonceS202d',
            ),
          };
        },
        async () => {
          await seedNonce({
            id: 0x22a,
            nonce: 'p11nonceS202a',
            address: lower(W_MEMBER),
            userId: M_OTHER_MEMBER,
            purpose: 'payout_wallet',
            createdAt: ago(60_000),
          });
          await seedNonce({
            id: 0x22b,
            nonce: 'p11nonceS202b',
            address: lower(W_MEMBER),
            userId: M_MINIPAY,
            purpose: 'phone_add',
            createdAt: ago(60_000),
          });
          await seedNonce({
            id: 0x22c,
            nonce: 'p11nonceS202c',
            address: lower(W_MEMBER),
            createdAt: ago(60_000),
          });
          await seedNonce({
            id: 0x22d,
            nonce: 'p11nonceS202d',
            address: lower(W_OTHER),
            userId: M_MINIPAY,
            purpose: 'payout_wallet',
            createdAt: ago(60_000),
          });
        },
      );
    });

    it('s2-03-the-five-minute-boundary', async () => {
      await replay(
        's2-03-the-five-minute-boundary',
        {
          site: 'S2',
          member: 'M_MINIPAY',
          purpose: 'payout_wallet',
          calls: ['stored 300001 ms ago', 'stored exactly 300000 ms ago'],
        },
        async () => {
          stepUpOn();
          return {
            tooOld: await prove(service, M_MINIPAY, W_MEMBER, 'p11nonceS203a'),
            atTheBoundary: await prove(
              service,
              M_MINIPAY,
              W_MEMBER,
              'p11nonceS203b',
            ),
          };
        },
        async () => {
          await seedNonce({
            id: 0x23a,
            nonce: 'p11nonceS203a',
            address: lower(W_MEMBER),
            userId: M_MINIPAY,
            purpose: 'payout_wallet',
            createdAt: ago(300_001),
          });
          await seedNonce({
            id: 0x23b,
            nonce: 'p11nonceS203b',
            address: lower(W_MEMBER),
            userId: M_MINIPAY,
            purpose: 'payout_wallet',
            createdAt: ago(300_000),
          });
        },
      );
    });

    it('s2-04-a-nonce-before-sign-out-everywhere-is-refused', async () => {
      await replay(
        's2-04-a-nonce-before-sign-out-everywhere-is-refused',
        {
          site: 'S2',
          member: 'M_REVOKED (signed out everywhere 60000 ms ago)',
          purpose: 'payout_wallet',
          calls: ['stored 120000 ms ago', 'stored exactly 60000 ms ago'],
        },
        async () => {
          stepUpOn();
          return {
            beforeSignOut: await prove(
              service,
              M_REVOKED,
              W_REVOKED,
              'p11nonceS204a',
            ),
            atSignOut: await prove(
              service,
              M_REVOKED,
              W_REVOKED,
              'p11nonceS204b',
            ),
          };
        },
        async () => {
          await seedNonce({
            id: 0x24a,
            nonce: 'p11nonceS204a',
            address: lower(W_REVOKED),
            userId: M_REVOKED,
            purpose: 'payout_wallet',
            createdAt: ago(120_000),
          });
          await seedNonce({
            id: 0x24b,
            nonce: 'p11nonceS204b',
            address: lower(W_REVOKED),
            userId: M_REVOKED,
            purpose: 'payout_wallet',
            createdAt: ago(60_000),
          });
        },
      );
    });

    it('s2-05-a-signature-refused-before-the-burn-sends-nothing', async () => {
      await replay(
        's2-05-a-signature-refused-before-the-burn-sends-nothing',
        {
          site: 'S2',
          member: 'M_MINIPAY',
          purpose: 'payout_wallet',
          before: 'a proof nonce for the member, wallet and purpose',
          calls: ['signed by another wallet', 'for another site', 'stale'],
        },
        async () => {
          stepUpOn();
          return {
            otherSigner: await prove(
              service,
              M_MINIPAY,
              W_OTHER,
              'p11nonceS205',
            ),
            otherSite: await prove(
              service,
              M_MINIPAY,
              W_MEMBER,
              'p11nonceS205',
              'payout_wallet',
              { domain: 'evil.example.org' },
            ),
            stale: await prove(
              service,
              M_MINIPAY,
              W_MEMBER,
              'p11nonceS205',
              'payout_wallet',
              { issuedAt: ago(300_001) },
            ),
          };
        },
        () =>
          seedNonce({
            id: 0x25,
            nonce: 'p11nonceS205',
            address: lower(W_MEMBER),
            userId: M_MINIPAY,
            purpose: 'payout_wallet',
            createdAt: ago(60_000),
          }),
      );
    });

    it('s2-06-store-failure-is-refused', async () => {
      await replay(
        's2-06-store-failure-is-refused',
        {
          site: 'S2',
          member: 'M_MINIPAY',
          purpose: 'payout_wallet',
          through: 'siwenonces_view',
          before: 'a proof nonce for the member, wallet and purpose',
        },
        async () => {
          stepUpOn();
          return prove(failing, M_MINIPAY, W_MEMBER, 'p11nonceS206');
        },
        () =>
          seedNonce({
            id: 0x26,
            nonce: 'p11nonceS206',
            address: lower(W_MEMBER),
            userId: M_MINIPAY,
            purpose: 'payout_wallet',
            createdAt: ago(60_000),
          }),
      );
    });

    // ---- H1 ----
    const issueHandoff = (
      through: AuthService,
      userId: string,
      tag: string,
      override: { state?: string; codeChallenge?: string } = {},
    ) => {
      const keys = handoffKeys(tag);
      return outcome(async () => {
        const answer = await through.issueMobileAuthHandoff({
          userId,
          state: override.state ?? keys.state,
          codeChallenge: override.codeChallenge ?? keys.codeChallenge,
        });
        drawn.push([sha256(answer.code), '<code-hash>']);
        drawn.push([answer.code, '<code>']);
        return {
          ...answer,
          codeIsHex64: /^[0-9a-f]{64}$/.test(answer.code),
        };
      });
    };

    it('h1-01-the-code-is-stored-hashed-with-every-session-field', async () => {
      await replay(
        'h1-01-the-code-is-stored-hashed-with-every-session-field',
        { site: 'H1', member: 'M_HANDOFF_FULL', tag: 'h101' },
        async () =>
          unmasked(await issueHandoff(service, hex(M_HANDOFF_FULL), 'h101')),
      );
    });

    it('h1-02-a-bare-account-stores-its-id-and-the-default-provider', async () => {
      await replay(
        'h1-02-a-bare-account-stores-its-id-and-the-default-provider',
        {
          site: 'H1',
          member: 'M_HANDOFF_BARE (a blank provider)',
          tag: 'h102',
          userId: `  ${hex(M_HANDOFF_BARE)}  `,
        },
        async () =>
          unmasked(
            await issueHandoff(service, `  ${hex(M_HANDOFF_BARE)}  `, 'h102'),
          ),
      );
    });

    it('h1-03-refused-with-nothing-stored', async () => {
      await replay(
        'h1-03-refused-with-nothing-stored',
        {
          site: 'H1',
          calls: [
            'a user id that is not an id',
            'a state that is not 32 hex characters',
            'a challenge that is not 43 base64url characters',
            'a disabled member',
            'no member',
          ],
        },
        async () => ({
          badUserId: await issueHandoff(service, 'not-an-id', 'h103'),
          badState: await issueHandoff(service, hex(M_HANDOFF_FULL), 'h103', {
            state: 'zz'.repeat(16),
          }),
          badChallenge: await issueHandoff(
            service,
            hex(M_HANDOFF_FULL),
            'h103',
            {
              codeChallenge: 'short',
            },
          ),
          disabled: await issueHandoff(
            service,
            hex(M_HANDOFF_DISABLED),
            'h103',
          ),
          missing: await issueHandoff(service, hex(M_HANDOFF_MISSING), 'h103'),
        }),
      );
    });

    it('h1-04-store-failure-is-thrown', async () => {
      await replay(
        'h1-04-store-failure-is-thrown',
        {
          site: 'H1',
          member: 'M_HANDOFF_FULL',
          through: 'mobileauthhandoffs_view',
          tag: 'h104',
        },
        () => issueHandoff(failing, hex(M_HANDOFF_FULL), 'h104'),
      );
    });

    // ---- H2 ----
    it('h2-01-a-fresh-code-exchanges-once', async () => {
      let keys = handoffKeys('h201');
      await replay(
        'h2-01-a-fresh-code-exchanges-once',
        {
          site: 'H2',
          member: 'M_EXCHANGE',
          before: 'a hand-off stored a minute ago',
          calls: ['first', 'the same code again'],
        },
        async () => ({
          first: await exchange(service, keys),
          again: await exchange(service, keys),
        }),
        async () => {
          keys = await seedHandoff({
            id: 0x21,
            tag: 'h201',
            userId: M_EXCHANGE,
            createdAt: ago(60_000),
            session: {
              _id: hex(M_EXCHANGE),
              provider: 'google.com',
              email: 'exchange@example.com',
              market: 'TH',
              wallet_linked: true,
              region: null,
            },
          });
        },
      );
    });

    it('h2-02-every-key-must-match', async () => {
      const keys = handoffKeys('h202');
      const other = handoffKeys('h202-other');
      await replay(
        'h2-02-every-key-must-match',
        {
          site: 'H2',
          member: 'M_EXCHANGE',
          before: 'a hand-off stored a minute ago',
          calls: [
            'another code',
            'another verifier',
            'another state',
            'the code upper-cased',
            'all three keys',
          ],
        },
        async () => ({
          otherCode: await exchange(service, { ...keys, code: other.code }),
          otherVerifier: await exchange(service, {
            ...keys,
            codeVerifier: other.codeVerifier,
          }),
          otherState: await exchange(service, { ...keys, state: other.state }),
          upperCode: await exchange(service, {
            ...keys,
            code: keys.code.toUpperCase(),
          }),
          allThree: await exchange(service, keys),
        }),
        async () => {
          await seedHandoff({
            id: 0x22,
            tag: 'h202',
            userId: M_EXCHANGE,
            createdAt: ago(60_000),
          });
        },
      );
    });

    it('h2-03-the-two-minute-boundary', async () => {
      const tooOld = handoffKeys('h203a');
      const atTheBoundary = handoffKeys('h203b');
      await replay(
        'h2-03-the-two-minute-boundary',
        {
          site: 'H2',
          member: 'M_EXCHANGE',
          calls: ['stored 120001 ms ago', 'stored exactly 120000 ms ago'],
        },
        async () => ({
          tooOld: await exchange(service, tooOld),
          atTheBoundary: await exchange(service, atTheBoundary),
        }),
        async () => {
          await seedHandoff({
            id: 0x23a,
            tag: 'h203a',
            userId: M_EXCHANGE,
            createdAt: ago(120_001),
          });
          await seedHandoff({
            id: 0x23b,
            tag: 'h203b',
            userId: M_EXCHANGE,
            createdAt: ago(120_000),
          });
        },
      );
    });

    it('h2-04-a-disabled-merged-or-missing-account-spends-the-code-and-is-refused', async () => {
      const disabled = handoffKeys('h204a');
      const merged = handoffKeys('h204b');
      const missing = handoffKeys('h204c');
      await replay(
        'h2-04-a-disabled-merged-or-missing-account-spends-the-code-and-is-refused',
        {
          site: 'H2',
          calls: ['M_EXCHANGE_DISABLED', 'M_EXCHANGE_MERGED', 'no account'],
        },
        async () => ({
          disabled: await exchange(service, disabled),
          merged: await exchange(service, merged),
          missing: await exchange(service, missing),
        }),
        async () => {
          await seedHandoff({
            id: 0x24a,
            tag: 'h204a',
            userId: M_EXCHANGE_DISABLED,
            createdAt: ago(60_000),
          });
          await seedHandoff({
            id: 0x24b,
            tag: 'h204b',
            userId: M_EXCHANGE_MERGED,
            createdAt: ago(60_000),
          });
          await seedHandoff({
            id: 0x24c,
            tag: 'h204c',
            userId: M_EXCHANGE_MISSING,
            createdAt: ago(60_000),
          });
        },
      );
    });

    it('h2-05-malformed-input-sends-nothing', async () => {
      const keys = handoffKeys('h205');
      await replay(
        'h2-05-malformed-input-sends-nothing',
        {
          site: 'H2',
          calls: [
            'a short code',
            'a verifier that is not hex',
            'a short state',
          ],
        },
        async () => ({
          shortCode: await exchange(service, { ...keys, code: 'abc' }),
          badVerifier: await exchange(service, {
            ...keys,
            codeVerifier: 'zz'.repeat(32),
          }),
          shortState: await exchange(service, { ...keys, state: 'abc' }),
        }),
      );
    });

    it('h2-06-store-failure-is-thrown', async () => {
      const keys = handoffKeys('h206');
      await replay(
        'h2-06-store-failure-is-thrown',
        {
          site: 'H2',
          member: 'M_EXCHANGE',
          through: 'mobileauthhandoffs_view',
          before: 'a hand-off stored a minute ago',
        },
        () => exchange(failing, keys),
        async () => {
          await seedHandoff({
            id: 0x26,
            tag: 'h206',
            userId: M_EXCHANGE,
            createdAt: ago(60_000),
          });
        },
      );
    });

    // ---- B ----
    describe('the sign-in routes on PostgreSQL', () => {
      const firebase = (token: string, decoded: Record<string, unknown>) => {
        mockFirebaseTokens.set(token, { project: 'primary', decoded });
        return token;
      };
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
            firebase('b-01', {
              uid: 'fixture-login',
              auth_time: NOW_S - 60,
              firebase: { sign_in_provider: 'google.com' },
            }),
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
                jwt.verify(parsed.token, { secret: process.env.JWT_SECRET }),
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
              sha256: sha256(response.text),
              byteLength: Buffer.byteLength(response.text),
            };
          });
        });
      }
    });
  },
);
