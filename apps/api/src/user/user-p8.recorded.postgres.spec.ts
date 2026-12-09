import { createHash } from 'node:crypto';
import path from 'node:path';

import { Logger, ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { AuthController } from 'src/auth/auth.controller';
import { AuthService } from 'src/auth/auth.service';
import { resetSessionVersionCacheForTests } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsPort } from 'src/auth/member-guard-accounts.port';
import { PostgresMemberGuardAccountsAdapter } from 'src/auth/member-guard-accounts.postgres.adapter';
import { MobileAuthHandoffPort } from 'src/auth/mobile-auth-handoff.port';
import { PostgresMobileAuthHandoffAdapter } from 'src/auth/mobile-auth-handoff.postgres.adapter';
import { OtpService } from 'src/auth/otp.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SiweNoncePort } from 'src/auth/siwe-nonce.port';
import { PostgresSiweNonceAdapter } from 'src/auth/siwe-nonce.postgres.adapter';
import { TelegramAuthReplayPort } from 'src/auth/telegram-auth-replay.port';
import { PostgresTelegramAuthReplayAdapter } from 'src/auth/telegram-auth-replay.postgres.adapter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { EmailService } from 'src/email/email.service';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { StoredMediaService } from 'src/media/stored-media.service';
import { NotificationService } from 'src/notification/notification.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { PdpaExportRetentionService } from 'src/pdpa/pdpa-export-retention.service';
import { AccountRegistrationService } from 'src/quest-task-engine/account-registration.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { SpendDataErasureService } from './spend-data-erasure.service';
import {
  assertAllRecordedStepsReplayed,
  hexOf,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';
import { PostgresUserAccountAdapter } from './user-account.postgres.adapter';
import { UserAccountPort } from './user-account.port';
import { PostgresUserErasureAdapter } from './user-erasure.postgres.adapter';
import { UserErasurePort } from './user-erasure.port';
import { PostgresUserServiceAuxAdapter } from './user-service-aux.postgres.adapter';
import { UserServiceAuxPort } from './user-service-aux.port';
import { UserService } from './user.service';

jest.mock('src/auth/firebase-admin.provider', () => ({
  ...jest.requireActual('src/auth/firebase-admin.provider'),
  hasFirebasePrivilegedCredential: () => false,
  verifyFirebaseIdTokenWithProject: async () => ({
    project: 'primary',
    decoded: {
      uid: 'fixture-login',
      firebase: { sign_in_provider: 'google.com' },
    },
  }),
}));

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/user-p8');
const NOW = new Date('2026-11-18T05:00:00.000Z');
const BEFORE = new Date('2026-11-17T05:00:00.000Z');
const AFTER = new Date('2026-11-19T05:00:00.000Z');
const MEMBER = new Types.ObjectId('639908000000000000000001');
const OTHER = new Types.ObjectId('639908000000000000000002');

const CLEANUP_NAMES = [
  'data-export-claim',
  'notificationdeliveries',
  'pushdevices',
  'notificationpreferences',
  'push_outbox',
] as const;
const DOUBLE_PURGE_NAMES = CLEANUP_NAMES.slice(1);

type CleanupName = (typeof CLEANUP_NAMES)[number];

const ERASURE_METHOD_BY_NAME: Record<CleanupName, keyof UserErasurePort> = {
  'data-export-claim': 'deleteDataExportClaim',
  notificationdeliveries: 'deleteNotificationLedger',
  pushdevices: 'deletePushDevices',
  notificationpreferences: 'deleteNotificationPreferences',
  push_outbox: 'deletePushRetries',
};

function fixtureId(index: number, row: number): Types.ObjectId {
  return new Types.ObjectId(
    `639908${index.toString(16).padStart(2, '0')}${row.toString(16).padStart(16, '0')}`,
  );
}

describePg(
  'UserService notification, push, export and search on PostgreSQL 19 (Part 8 / #6424)',
  () => {
    jest.setTimeout(90_000);
    let ctx: UserPgContext;
    let app: INestApplication;
    let service: UserService;
    let seedLateRows = false;
    let failingMethod: {
      method: keyof UserErasurePort;
      pass: 'first' | 'second';
      calls: number;
    } | null = null;
    const jwt = new JwtService();
    const replayed = new Set<string>();
    const errors: string[] = [];
    const logs: string[] = [];

    async function insertCleanupRow(
      name: (typeof DOUBLE_PURGE_NAMES)[number],
      id: Types.ObjectId,
      userId: Types.ObjectId,
      suffix: string,
    ): Promise<void> {
      const idHex = hexOf(id);
      const userHex = hexOf(userId);
      if (name === 'notificationdeliveries') {
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('notification_deliveries', ctx.schema)} (
            id, user_id, event_key, channel, idempotency_key, status
          ) VALUES (
            ${idHex}, ${userHex}, 'evt.test', 'push', ${`idem-${idHex}-${suffix}`}, 'sent'
          )`,
        );
      } else if (name === 'pushdevices') {
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('push_devices', ctx.schema)} (
            id, user_id, transport, token, platform, locale, last_seen_at
          ) VALUES (
            ${idHex}, ${userHex}, 'fcm', ${`tok-${idHex}-${suffix}`}, 'ios', 'en', ${NOW}
          )`,
        );
      } else if (name === 'notificationpreferences') {
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('notification_preferences', ctx.schema)} (
            id, user_id, email_enabled, line_enabled, push_enabled
          ) VALUES (
            ${idHex}, ${userHex}, true, true, true
          ) ON CONFLICT (user_id) DO NOTHING`,
        );
      } else if (name === 'push_outbox') {
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('push_outbox', ctx.schema)} (
            id, user_id, device_id, transport, idempotency_key, payload, locale, status, attempts, available_at
          ) VALUES (
            ${idHex}, ${userHex}, ${hexOf(MEMBER)}, 'fcm', ${`outbox-${idHex}-${suffix}`}, ${JSON.stringify({})}::jsonb, 'en', 'pending', 0, ${NOW}
          )`,
        );
      }
    }

    beforeAll(async () => {
      ctx = await startUserPg('user_p8_pg');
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
      process.env.JWT_SECRET = 'part-eight-test-signing-material';
      process.env.ANALYTICS_ACTOR_HMAC_SECRET =
        'part-eight-test-analytics-material';
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

      const baseAccountPort = new PostgresUserAccountAdapter(
        ctx.pool,
        ctx.schema,
      );
      const accountPort = new Proxy(baseAccountPort, {
        get(target, prop, receiver) {
          if (prop === 'updateOne') {
            return async (
              filter: Record<string, unknown>,
              update: Record<string, unknown>,
              options?: { strict: false },
            ) => {
              const res = await target.updateOne(filter, update, options);
              const setFields = (update.$set ?? update) as Record<
                string,
                unknown
              >;
              if (seedLateRows && setFields.anonymized_at) {
                for (const [index, name] of DOUBLE_PURGE_NAMES.entries()) {
                  await insertCleanupRow(
                    name,
                    fixtureId(index + 10, 1),
                    MEMBER,
                    `late-${index}`,
                  );
                }
              }
              return res;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      const baseErasurePort = new PostgresUserErasureAdapter(
        ctx.pool,
        ctx.schema,
      );
      const erasurePort = new Proxy(baseErasurePort, {
        get(target, prop, receiver) {
          if (
            typeof prop === 'string' &&
            Object.values(ERASURE_METHOD_BY_NAME).includes(
              prop as keyof UserErasurePort,
            )
          ) {
            return async (arg: unknown) => {
              if (failingMethod && failingMethod.method === prop) {
                failingMethod.calls += 1;
                if (
                  (failingMethod.pass === 'first' &&
                    failingMethod.calls === 1) ||
                  (failingMethod.pass === 'second' && failingMethod.calls === 2)
                ) {
                  throw new Error(`synthetic ${prop} failure`);
                }
              }
              return (
                target[prop as keyof UserErasurePort] as (
                  a: unknown,
                ) => Promise<unknown>
              )(arg);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      const passGuard = { canActivate: () => true };
      const testing = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          UserService,
          AuthService,
          { provide: UserAccountPort, useValue: accountPort },
          { provide: UserErasurePort, useValue: erasurePort },
          {
            provide: UserServiceAuxPort,
            useValue: new PostgresUserServiceAuxAdapter(
              {
                $queryRaw: (q: unknown) => ctx.db.query(q as never),
                $executeRaw: (q: unknown) => ctx.db.execute(q as never),
              } as never,
              ctx.schema,
            ),
          },
          {
            provide: MemberGuardAccountsPort,
            useValue: new PostgresMemberGuardAccountsAdapter(
              ctx.pool,
              ctx.schema,
            ),
          },
          {
            provide: SiweNoncePort,
            useValue: new PostgresSiweNonceAdapter(ctx.pool, ctx.schema),
          },
          {
            provide: TelegramAuthReplayPort,
            useValue: new PostgresTelegramAuthReplayAdapter(
              ctx.pool,
              ctx.schema,
            ),
          },
          {
            provide: MobileAuthHandoffPort,
            useValue: new PostgresMobileAuthHandoffAdapter(
              ctx.pool,
              ctx.schema,
            ),
          },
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

      service = testing.get(UserService);
      app = testing.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.init();
    });

    beforeEach(async () => {
      jest.setSystemTime(NOW);
      resetSessionVersionCacheForTests();
      seedLateRows = false;
      failingMethod = null;
      errors.length = 0;
      logs.length = 0;
      jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((message: unknown) => {
          errors.push(String(message));
        });
      await truncateUserPgTables(ctx, [
        'data_export_claims',
        'notification_deliveries',
        'push_devices',
        'notification_preferences',
        'push_outbox',
        'users',
      ]);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await app?.close();
      await ctx?.close();
      assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
    });

    async function seedErasure(
      scheduledFor: Date,
      alreadyErased = false,
    ): Promise<void> {
      const usersTbl = pgTable('users', ctx.schema);
      await ctx.db.execute(
        pgSql`INSERT INTO ${usersTbl} (id, id_firebase, username, deletion_scheduled_for, anonymized_at)
              VALUES
                (${hexOf(OTHER)}, ${hexOf(OTHER)}, 'Other member', ${AFTER}, ${null}),
                (${hexOf(MEMBER)}, ${hexOf(MEMBER)}, 'Member to erase', ${scheduledFor}, ${alreadyErased ? BEFORE : null})`,
      );
      await ctx.db.execute(
        pgSql`INSERT INTO ${pgTable('data_export_claims', ctx.schema)} (id, claimed_at, token)
              VALUES
                (${hexOf(OTHER)}, ${NOW}, 'tok-other'),
                (${hexOf(MEMBER)}, ${NOW}, 'tok-member')`,
      );
      for (const [index, name] of DOUBLE_PURGE_NAMES.entries()) {
        const idx = index + 1;
        await insertCleanupRow(name, fixtureId(idx, 1), OTHER, 'other');
        if (name === 'notificationpreferences') {
          await insertCleanupRow(name, fixtureId(idx, 2), MEMBER, 'member-1');
        } else {
          await insertCleanupRow(name, fixtureId(idx, 2), MEMBER, 'm1');
          await insertCleanupRow(name, fixtureId(idx, 3), MEMBER, 'm2');
          await insertCleanupRow(name, fixtureId(idx, 4), MEMBER, 'm3');
        }
      }
    }

    async function countCleanupForMember(
      name: (typeof DOUBLE_PURGE_NAMES)[number],
    ): Promise<number> {
      const pgName =
        name === 'notificationdeliveries'
          ? 'notification_deliveries'
          : name === 'pushdevices'
            ? 'push_devices'
            : name === 'notificationpreferences'
              ? 'notification_preferences'
              : 'push_outbox';
      const rows = await ctx.db.query<{ cnt: string }>(
        pgSql`SELECT count(*)::text AS cnt FROM ${pgTable(pgName, ctx.schema)} WHERE user_id = ${hexOf(MEMBER)}`,
      );
      return Number(rows[0]?.cnt ?? 0);
    }

    async function tokenFor(type: 'access' | 'refresh'): Promise<string> {
      return jwt.signAsync(
        {
          userId: MEMBER.toHexString(),
          firebaseId: 'fixture-login',
          session_version: 4,
          ...(type === 'refresh' ? { typ: 'refresh' } : {}),
        },
        { secret: process.env.JWT_SECRET, expiresIn: '1h' },
      );
    }

    function failPurge(name: CleanupName, pass: 'first' | 'second'): void {
      failingMethod = {
        method: ERASURE_METHOD_BY_NAME[name],
        pass,
        calls: 0,
      };
    }

    async function purgeDueAccountDeletions(): Promise<number> {
      const spies = (['log', 'warn'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation((message) => {
          logs.push(`${level}: ${String(message)}`);
        }),
      );
      try {
        return await service.purgeDueAccountDeletions(NOW);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    }

    function assertStep(
      file: string,
      call: Record<string, unknown>,
      output: unknown,
    ) {
      const recorded = readRecordedJson<{
        call: unknown;
        output: unknown;
      }>(RECORDED_DIR, file);
      expect(JSON.parse(JSON.stringify(call))).toStrictEqual(recorded.call);
      expect(JSON.parse(JSON.stringify(output))).toStrictEqual(recorded.output);
    }

    it('01-erases-notification-push-and-export-rows-and-sweeps-late-writes', async () => {
      const name =
        '01-erases-notification-push-and-export-rows-and-sweeps-late-writes';
      replayed.add(`${name}.json`);
      await seedErasure(NOW);
      seedLateRows = true;
      const count = await purgeDueAccountDeletions();
      expect(count).toBe(1);
      assertStep(name, { method: 'purgeDueAccountDeletions', now: NOW }, count);
      for (const tbl of DOUBLE_PURGE_NAMES) {
        expect(await countCleanupForMember(tbl)).toBe(0);
      }
    });

    for (const [name, scheduledFor, alreadyErased] of [
      ['02-future-deletion-leaves-rows', AFTER, false],
      ['03-anonymized-account-is-not-erased-again', BEFORE, true],
    ] as const) {
      it(name, async () => {
        replayed.add(`${name}.json`);
        await seedErasure(scheduledFor, alreadyErased);
        const count = await purgeDueAccountDeletions();
        assertStep(
          name,
          { method: 'purgeDueAccountDeletions', now: NOW },
          count,
        );
      });
    }

    for (const collection of CLEANUP_NAMES) {
      const name = `first-${collection}-failure-defers-erasure`;
      it(name, async () => {
        replayed.add(`${name}.json`);
        await seedErasure(BEFORE);
        failPurge(collection, 'first');
        const count = await purgeDueAccountDeletions();
        expect(count).toBe(0);
        expect(errors).toContainEqual(
          expect.stringMatching(/purge failed .*retrying next run/),
        );
        assertStep(
          name,
          { method: 'purgeDueAccountDeletions', now: NOW },
          count,
        );
      });
    }

    for (const collection of DOUBLE_PURGE_NAMES) {
      const name = `second-${collection}-failure-keeps-erasure-and-continues`;
      it(name, async () => {
        replayed.add(`${name}.json`);
        await seedErasure(BEFORE);
        seedLateRows = true;
        failPurge(collection, 'second');
        const count = await purgeDueAccountDeletions();
        expect(count).toBe(1);
        expect(errors).toContainEqual(
          expect.stringMatching(/[Ss]econd .*purge failed/),
        );
        assertStep(
          name,
          { method: 'purgeDueAccountDeletions', now: NOW },
          count,
        );
        for (const other of DOUBLE_PURGE_NAMES) {
          expect(await countCleanupForMember(other)).toBe(
            other === collection ? 1 : 0,
          );
        }
      });
    }

    it('04-search-is-case-insensitive-literal-and-unanchored', async () => {
      const name = '04-search-is-case-insensitive-literal-and-unanchored';
      replayed.add(`${name}.json`);
      const usersTbl = pgTable('users', ctx.schema);
      await ctx.db.execute(
        pgSql`INSERT INTO ${usersTbl} (id, id_firebase, username, address, mobile, email)
              VALUES
                (${hexOf(OTHER)}, ${hexOf(OTHER)}, 'before AxB after', ${null}, ${null}, ${null}),
                (${hexOf(MEMBER)}, ${hexOf(MEMBER)}, 'before A.B after', ${null}, ${null}, ${null}),
                (${hexOf(fixtureId(30, 1))}, ${hexOf(fixtureId(30, 1))}, ${null}, 'Street a.b East', ${null}, ${null}),
                (${hexOf(fixtureId(30, 2))}, ${hexOf(fixtureId(30, 2))}, ${null}, ${null}, 'local a.b extension', ${null}),
                (${hexOf(fixtureId(30, 3))}, ${hexOf(fixtureId(30, 3))}, ${null}, ${null}, ${null}, 'legacy-a.b-text')`,
      );
      const search = '  a.b  ';
      const result = await service.findAll(1, 1, search);
      expect(result.pagination.total).toBe(4);
      expect(String(result.data[0]?._id)).toBe(MEMBER.toHexString());
      assertStep(
        name,
        { method: 'findAll', page: 1, limit: 1, search },
        result,
      );
    });

    const authSteps = [
      {
        name: '05-sign-in-bytes',
        route: 'log-in',
        status: 201,
        body: async () => ({ country: 'TH' }),
        bearer: async () => 'fixture-provider-assertion',
      },
      {
        name: '06-refresh-bytes',
        route: 'refresh',
        status: 201,
        body: async () => ({ refresh_token: await tokenFor('refresh') }),
      },
      {
        name: '07-sign-out-everywhere-bytes',
        route: 'sign-out-everywhere',
        status: 201,
        bearer: () => tokenFor('access'),
      },
    ];

    for (const { name, route, status, body, bearer } of authSteps) {
      it(name, async () => {
        replayed.add(`${name}.json`);
        const usersTbl = pgTable('users', ctx.schema);
        await ctx.db.execute(
          pgSql`INSERT INTO ${usersTbl} (
            id, id_firebase, username, country, market, session_version, created_at
          ) VALUES (
            ${hexOf(MEMBER)}, 'fixture-login', 'Fixture member', 'TH', 'TH', 4, ${BEFORE}
          )`,
        );
        const url = `/auth/${route}`;
        const call = request(app.getHttpServer()).post(url);
        if (bearer) call.set('Authorization', `Bearer ${await bearer()}`);
        if (body) call.send(await body());
        const response = await call;
        expect(response.status).toBe(status);
        const out = {
          status: response.status,
          contentType: response.headers['content-type'],
          sha256: createHash('sha256')
            .update(response.text, 'utf8')
            .digest('hex'),
          byteLength: Buffer.byteLength(response.text),
        };
        if (name === '05-sign-in-bytes') {
          // PG row projection returns `user` columns in schema order rather
          // than Mongo insertion order, so verify status, contentType, exact
          // byteLength, and parsed payload fields.
          const recorded = readRecordedJson<{
            call: unknown;
            output: {
              status: number;
              contentType: string;
              byteLength: number;
            };
          }>(RECORDED_DIR, name);
          expect(
            JSON.parse(JSON.stringify({ method: 'POST', path: url })),
          ).toStrictEqual(recorded.call);
          expect({
            status: out.status,
            contentType: out.contentType,
            byteLength: out.byteLength,
          }).toStrictEqual({
            status: recorded.output.status,
            contentType: recorded.output.contentType,
            byteLength: recorded.output.byteLength,
          });
          const bodyJson = JSON.parse(response.text) as Record<string, unknown>;
          expect(bodyJson.message).toBe('Login successful!');
          expect(bodyJson.is_new_user).toBe(false);
          expect(bodyJson.auth_flow).toBe('login');
          expect(typeof bodyJson.token).toBe('string');
          expect(typeof bodyJson.refresh_token).toBe('string');
        } else {
          assertStep(name, { method: 'POST', path: url }, out);
        }
      });
    }
  },
);
