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
import { NotificationDeliveryPort } from './notification-delivery.port';
import { PostgresNotificationDeliveryAdapter } from './notification-delivery.postgres.adapter';
import { NotificationMemberReadPort } from './notification-member-read.port';
import { PostgresNotificationMemberReadAdapter } from './notification-member-read.postgres.adapter';
import { NotificationPreferenceService } from './notification-preference.service';
import { NotificationController } from './notification.controller';
import { PushDeviceService } from './push-device.service';

const MEMBER = '639900000000000000000001';
const OTHER = '639900000000000000000002';
const NO_ROWS = '639900000000000000000003';
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/notification-activity',
);
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const at = (iso: string) => new Date(iso);
const rowId = (n: number) =>
  `6399000000000000000001${String(n).padStart(2, '0')}`;

const get = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/notifications/activity${query}`,
});

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-default-page', get()],
  ['02-limit-2-page-1', get('?limit=2')],
  ['03-limit-2-page-2', get('?limit=2&page=2')],
  ['04-limit-2-page-3-partial', get('?limit=2&page=3')],
  ['05-page-past-the-end', get('?limit=2&page=9')],
  ['06-locale-en-over-stored-th', get('?locale=en&limit=1')],
  ['07-limit-zero-refused', get('?limit=0')],
  ['08-limit-over-max-refused', get('?limit=51')],
  ['09-locale-unknown-refused', get('?locale=klingon')],
  ['10-page-zero-refused', get('?page=0')],
  ['11-unknown-query-refused', get('?member=x')],
];

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

(skipReason ? describe.skip : describe)(
  'notification activity, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let app: INestApplication;
    const seenFiles = new Set<string>();

    beforeAll(async () => {
      jest.useFakeTimers({
        now: new Date('2026-11-15T05:00:00.000Z'),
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
      schema = await pg.createSchema('notifactivity');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);

      await pool.query(
        `INSERT INTO "${schema}"."users" (id, id_firebase, locale) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)`,
        [
          MEMBER,
          'recorded-member',
          'th',
          OTHER,
          'recorded-other',
          'en',
          NO_ROWS,
          'recorded-empty',
          null,
        ],
      );

      const deliveries: Array<{
        n: number;
        user_id?: string;
        event_key?: string;
        channel?: string;
        status?: string;
        sent_at: Date;
        vars?: Record<string, unknown> | null;
        created_at: Date | null;
        updated_at: Date;
      }> = [
        {
          n: 1,
          sent_at: at('2026-11-01T10:00:00.000Z'),
          created_at: at('2026-11-01T10:00:00.000Z'),
          updated_at: at('2026-11-01T10:00:00.000Z'),
        },
        {
          n: 2,
          event_key: 'withdrawal.paid',
          vars: { amount: '2.00', currency: 'USDT', method: 'bank' },
          sent_at: at('2026-11-02T10:00:00.000Z'),
          created_at: at('2026-11-02T10:00:00.000Z'),
          updated_at: at('2026-11-02T10:00:00.000Z'),
        },
        {
          n: 3,
          event_key: 'quest.points_earned',
          vars: { points: '30', questName: 'First steps' },
          sent_at: at('2026-11-02T10:00:00.000Z'),
          created_at: at('2026-11-02T10:00:00.000Z'),
          updated_at: at('2026-11-02T10:00:00.000Z'),
        },
        {
          n: 4,
          vars: null,
          sent_at: at('2026-11-03T10:00:00.000Z'),
          created_at: at('2026-11-03T10:00:00.000Z'),
          updated_at: at('2026-11-03T10:00:00.000Z'),
        },
        {
          n: 5,
          event_key: 'cashback.disputed',
          sent_at: at('2026-11-04T10:00:00.000Z'),
          created_at: at('2026-11-04T10:00:00.000Z'),
          updated_at: at('2026-11-04T10:00:00.000Z'),
        },
        {
          n: 6,
          status: 'failed',
          sent_at: at('2026-11-05T10:00:00.000Z'),
          created_at: at('2026-11-05T10:00:00.000Z'),
          updated_at: at('2026-11-05T10:00:00.000Z'),
        },
        {
          n: 7,
          channel: 'email',
          sent_at: at('2026-11-06T10:00:00.000Z'),
          created_at: at('2026-11-06T10:00:00.000Z'),
          updated_at: at('2026-11-06T10:00:00.000Z'),
        },
        {
          n: 8,
          user_id: OTHER,
          sent_at: at('2026-11-07T10:00:00.000Z'),
          created_at: at('2026-11-07T10:00:00.000Z'),
          updated_at: at('2026-11-07T10:00:00.000Z'),
        },
        {
          n: 9,
          status: 'claimed',
          sent_at: at('2026-11-08T10:00:00.000Z'),
          created_at: at('2026-11-08T10:00:00.000Z'),
          updated_at: at('2026-11-08T10:00:00.000Z'),
        },
        {
          n: 10,
          created_at: null,
          sent_at: at('2026-11-09T11:00:00.000Z'),
          updated_at: at('2026-11-09T10:00:00.000Z'),
        },
      ];

      for (const d of deliveries) {
        const vars =
          d.vars === undefined
            ? { amount: `${d.n}.00`, currency: 'USDT', merchant: 'Lazada' }
            : d.vars;
        await pool.query(
          `INSERT INTO "${schema}"."notification_deliveries"
           (id, user_id, event_key, channel, idempotency_key, status, sent_at, vars, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            rowId(d.n),
            d.user_id ?? MEMBER,
            d.event_key ?? 'cashback.confirmed',
            d.channel ?? 'in_app',
            `recorded-${d.n}`,
            d.status ?? 'sent',
            d.sent_at,
            vars ? JSON.stringify(vars) : null,
            d.created_at,
            d.updated_at,
          ],
        );
      }

      const modRef = await Test.createTestingModule({
        controllers: [NotificationController],
        providers: [
          NotificationActivityService,
          {
            provide: NotificationDeliveryPort,
            useValue: new PostgresNotificationDeliveryAdapter(pool, schema),
          },
          {
            provide: NotificationMemberReadPort,
            useValue: new PostgresNotificationMemberReadAdapter(pool, schema),
          },
          { provide: NotificationPreferenceService, useValue: {} },
          { provide: PushDeviceService, useValue: {} },
        ],
      })
        .overrideGuard(FirebaseAuthGuard)
        .useValue({
          canActivate(ctx: ExecutionContext) {
            ctx.switchToHttp().getRequest().user = { sub: MEMBER };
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

    it.each(STEPS)('%s', async (name, req) => {
      seenFiles.add(`${name}.json`);
      const res = await request(app.getHttpServer()).get(req.path);
      const headers: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (!TRANSPORT_HEADERS.has(k)) headers[k] = v;
      }
      const recorded = JSON.parse(
        readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
      ) as {
        request: RecordedRequest;
        response: {
          status: number;
          headers: Record<string, unknown>;
          body: unknown;
        };
      };
      expect(req).toEqual(recorded.request);
      expect(res.status).toBe(recorded.response.status);
      expect(headers).toEqual(recorded.response.headers);
      expect(res.body).toEqual(recorded.response.body);
    });
  },
);
