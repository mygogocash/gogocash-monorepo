import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { NotificationActivityService } from './notification-activity.service';
import { NotificationMemberReadPort } from './notification-member-read.port';
import { PostgresNotificationMemberReadAdapter } from './notification-member-read.postgres.adapter';
import { NotificationPreferenceService } from './notification-preference.service';
import { NotificationController } from './notification.controller';
import { PushDevicePort } from './push-device.port';
import { PostgresPushDeviceAdapter } from './push-device.postgres.adapter';
import { PushDeviceService } from './push-device.service';

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '639900000000000000000001';
const OTHER = '639900000000000000000002';
const NO_LOCALE = '639900000000000000000003';
const MERGED = '639900000000000000000004';
const UNKNOWN = '639900000000000000000005';

const TOKEN_A = 'ExponentPushToken[recorded-device-a]';
const TOKEN_B = 'ExponentPushToken[recorded-device-b]';
const TOKEN_STALE = 'ExponentPushToken[recorded-device-stale]';
const TOKEN_GONE = 'ExponentPushToken[recorded-device-gone]';
const WEB_1 = 'https://fcm.googleapis.com/fcm/send/recorded-web-1';
const WEB_2 = 'https://fcm.googleapis.com/fcm/send/recorded-web-2';

const SUBSCRIPTION = {
  endpoint: WEB_1,
  expirationTime: null,
  keys: { p256dh: 'recorded-p256dh', auth: 'recorded-auth' },
};

const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/push-device',
);
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const caller: Record<string, unknown> = { sub: MEMBER };

type Step = [string, RecordedRequest, string?];

const register = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/notifications/devices',
  body,
});
const expo = (token: unknown, extra: Record<string, unknown> = {}) =>
  register({ transport: 'expo', platform: 'ios', token, ...extra });
const unregister = (
  method: 'DELETE' | 'POST',
  body: unknown,
): RecordedRequest => ({
  method,
  path:
    method === 'DELETE'
      ? '/notifications/devices'
      : '/notifications/devices/unregister',
  body,
});

const STEPS: Step[] = [
  ['01-register-expo-new-token', expo(TOKEN_A, { locale: 'vi-VN' })],
  ['02-register-same-token-same-member', expo(TOKEN_A, { locale: 'th' })],
  [
    '03-register-same-token-other-member',
    expo(TOKEN_A, { platform: 'android' }),
    OTHER,
  ],
  ['04-register-locale-from-member', expo(TOKEN_B)],
  [
    '05-register-locale-default',
    expo('ExponentPushToken[recorded-device-c]'),
    NO_LOCALE,
  ],
  [
    '06-register-expo-clears-stored-subscription',
    expo(TOKEN_STALE, { locale: 'en' }),
  ],
  [
    '07-register-web-new-endpoint',
    register({
      transport: 'web',
      platform: 'web',
      subscription: SUBSCRIPTION,
      locale: 'en',
    }),
  ],
  [
    '08-register-web-same-endpoint-other-member',
    register({
      transport: 'web',
      platform: 'web',
      subscription: { ...SUBSCRIPTION, keys: { p256dh: 'p2', auth: 'a2' } },
    }),
    OTHER,
  ],
  [
    '09-unregister-by-owner',
    unregister('DELETE', { transport: 'expo', token: TOKEN_B }),
  ],
  [
    '10-unregister-again-nothing-left',
    unregister('DELETE', { transport: 'expo', token: TOKEN_B }),
  ],
  [
    '11-unregister-token-of-another-member',
    unregister('DELETE', { transport: 'expo', token: TOKEN_STALE }),
    OTHER,
  ],
  [
    '12-unregister-web-by-post-alias',
    unregister('POST', { transport: 'web', endpoint: WEB_1 }),
    OTHER,
  ],
  [
    '13-unregister-token-never-stored',
    unregister('POST', { transport: 'expo', token: TOKEN_GONE }),
  ],
  [
    '14-register-expo-token-format-refused',
    expo('raw-fcm-token-not-expo-format'),
  ],
  [
    '15-register-web-missing-keys-refused',
    register({
      transport: 'web',
      platform: 'web',
      subscription: { endpoint: WEB_2, keys: { p256dh: 'x' } },
    }),
  ],
  [
    '16-register-web-host-off-list-refused',
    register({
      transport: 'web',
      platform: 'web',
      subscription: {
        endpoint: 'https://push.example.invalid/send/recorded',
        keys: { p256dh: 'x', auth: 'y' },
      },
    }),
  ],
  [
    '17-register-unknown-transport-refused',
    register({ transport: 'sms', platform: 'ios', token: TOKEN_A }),
  ],
  ['18-register-bad-locale-refused', expo(TOKEN_A, { locale: '../vi' })],
  ['19-register-unknown-field-refused', expo(TOKEN_A, { member: 'x' })],
  ['20-register-unknown-member-refused', expo(TOKEN_A), UNKNOWN],
  ['21-register-merged-account-refused', expo(TOKEN_A), MERGED],
  ['22-register-subject-not-an-id-refused', expo(TOKEN_A), 'not-an-object-id'],
  [
    '23-unregister-merged-account-refused',
    unregister('DELETE', { transport: 'expo', token: TOKEN_A }),
    MERGED,
  ],
  [
    '24-unregister-without-token-refused',
    unregister('DELETE', { transport: 'expo' }),
  ],
  [
    '25-unregister-web-without-endpoint-refused',
    unregister('DELETE', { transport: 'web', token: WEB_1 }),
  ],
];

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

type DevicePgRow = {
  id: string;
  user_id: string;
  transport: string;
  token: string;
  subscription: unknown;
  platform: string;
  locale: string;
  last_seen_at: Date;
  created_at: Date;
  updated_at: Date;
};

function stripVersionKey(rows: Array<Record<string, unknown>>) {
  return rows.map((row) => {
    const out = { ...row };
    delete out.__v;
    return out;
  });
}

(skipReason ? describe.skip : describe)(
  'push device routes, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let app: INestApplication;
    const seenFiles = new Set<string>();

    function deterministicIdPool(rawPool: Pool): PgPoolConnection {
      let next = 0;
      const rewrite = (sql: string, params?: unknown[]) => {
        if (
          params &&
          params.length > 0 &&
          /INSERT INTO\s+"[^"]+"\."push_devices"/i.test(sql)
        ) {
          next += 1;
          const patched = [...params];
          patched[0] = `6399000000000000000009${String(next).padStart(2, '0')}`;
          return patched;
        }
        return params;
      };
      return {
        query: (sql: string, params?: unknown[]) =>
          rawPool.query(sql, rewrite(sql, params)),
        connect: async () => {
          const client = await rawPool.connect();
          return new Proxy(client, {
            get(target, prop, receiver) {
              if (prop === 'query') {
                return (sql: string, params?: unknown[]) =>
                  target.query(sql, rewrite(sql, params));
              }
              return Reflect.get(target, prop, receiver);
            },
          });
        },
      } as unknown as PgPoolConnection;
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      pg = await startTestPostgres();
      schema = await pg.createSchema('pushdevice');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);

      await pool.query(
        `INSERT INTO "${schema}"."users" (id, id_firebase, locale, merged_into_user_id)
         VALUES ($1, $2, $3, $4), ($5, $6, $7, $8), ($9, $10, $11, $12), ($13, $14, $15, $16)`,
        [
          MEMBER,
          'recorded-member',
          'th',
          null,
          OTHER,
          'recorded-other',
          'en',
          null,
          NO_LOCALE,
          'recorded-no-locale',
          null,
          null,
          MERGED,
          'recorded-merged',
          null,
          MEMBER,
        ],
      );

      await pool.query(
        `INSERT INTO "${schema}"."push_devices"
         (id, user_id, transport, token, subscription, platform, locale, last_seen_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          '639900000000000000000101',
          MEMBER,
          'expo',
          TOKEN_STALE,
          JSON.stringify(SUBSCRIPTION),
          'ios',
          'th',
          new Date('2026-11-01T00:00:00.000Z'),
          new Date('2026-11-01T00:00:00.000Z'),
          new Date('2026-11-01T00:00:00.000Z'),
        ],
      );

      const modRef = await Test.createTestingModule({
        controllers: [NotificationController],
        providers: [
          PushDeviceService,
          {
            provide: PushDevicePort,
            useValue: new PostgresPushDeviceAdapter(
              deterministicIdPool(pool),
              schema,
            ),
          },
          {
            provide: NotificationMemberReadPort,
            useValue: new PostgresNotificationMemberReadAdapter(pool, schema),
          },
          { provide: NotificationPreferenceService, useValue: {} },
          { provide: NotificationActivityService, useValue: {} },
        ],
      })
        .overrideGuard(FirebaseAuthGuard)
        .useValue({
          canActivate(ctx: ExecutionContext) {
            ctx.switchToHttp().getRequest().user = { ...caller };
            return true;
          },
        })
        .overrideGuard(TermsAcceptanceGuard)
        .useValue({ canActivate: () => true })
        .compile();

      app = modRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
      jest.useRealTimers();
      const missing = existsSync(RECORDING_DIR)
        ? readdirSync(RECORDING_DIR)
            .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
            .sort()
        : [];
      checkEveryStepReplayed(missing, RECORDING_DIR, jestRunFilter());
    });

    it.each(
      STEPS.map(([name, req, sub]) => [name, req, sub ?? MEMBER] as const),
    )('%s', async (name, req, sub) => {
      seenFiles.add(`${name}.json`);
      caller.sub = sub;
      const agent = request(app.getHttpServer());
      const res =
        req.method === 'POST'
          ? await agent.post(req.path).send(req.body as object)
          : await agent.delete(req.path).send(req.body as object);

      const headers: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (!TRANSPORT_HEADERS.has(k)) headers[k] = v;
      }

      const deviceRows = (
        await pool.query<DevicePgRow>(
          `SELECT id, user_id, transport, token, subscription, platform, locale, last_seen_at, created_at, updated_at
             FROM "${schema}"."push_devices" ORDER BY id`,
        )
      ).rows.map((row) => ({
        _id: row.id,
        user_id: row.user_id,
        transport: row.transport,
        token: row.token,
        ...(row.subscription !== null
          ? { subscription: row.subscription }
          : {}),
        platform: row.platform,
        locale: row.locale,
        last_seen_at: row.last_seen_at.toISOString(),
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      }));

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
      ) as {
        request: RecordedRequest;
        response: {
          status: number;
          headers: Record<string, unknown>;
          body: unknown;
        };
        effects: {
          pushdevices: Array<Record<string, unknown>>;
        };
      };

      expect(req).toEqual(recorded.request);
      expect(res.status).toBe(recorded.response.status);
      expect(headers).toEqual(recorded.response.headers);
      expect(res.body).toEqual(recorded.response.body);
      expect(deviceRows).toEqual(stripVersionKey(recorded.effects.pushdevices));
    });
  },
);
