import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Module,
  ValidationPipe,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { raw } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import envConfig from 'src/config/env.config';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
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

import { EmailModule } from '../email.module';
import { ResendWebhookController } from './resend-webhook.controller';
import { ResendWebhookPort } from './resend-webhook.port';
import { PostgresResendWebhookAdapter } from './resend-webhook.postgres.adapter';
import { ResendWebhookService } from './resend-webhook.service';
import {
  FIXTURE_ADDRESS,
  resendEmailEventBody,
  signResendWebhook,
} from './resend-webhook.test-support';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    EmailModule,
  ],
  controllers: [ResendWebhookController],
  providers: [
    ResendWebhookService,
    { provide: ResendWebhookPort, useValue: {} },
  ],
})
class ResendWebhookPgModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(
        raw({
          type: () => true,
          limit: 65_536,
          inflate: false,
          verify: (req, _res, buffer) => {
            (req as { rawBody?: Buffer }).rawBody = buffer;
          },
        }),
      )
      .forRoutes('webhooks/resend');
  }
}

const SECRET = `whsec_${Buffer.from('recorded resend webhook secret, not real').toString('base64')}`;
const OTHER_SECRET = `whsec_${Buffer.from('some other secret, not real').toString('base64')}`;

const NOW_SECONDS = Date.UTC(2026, 10, 15, 5, 0, 0) / 1000;
const RECORDED_NOW = new Date(NOW_SECONDS * 1000);
const RECORDING_DIR = path.join(
  __dirname,
  '../../test-support/recorded/resend-webhook',
);
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const MEMBER = '6a0000000000000000000001';
const NOTE = '6a0000000000000000000002';
const STAMP = new Date('2026-11-07T01:00:00.000Z');
const SENT = new Date('2026-11-07T01:01:30.000Z');
const NOTE_MESSAGE = 'em-note-1';
const OPS_MESSAGE = 'em-ops-1';

const OCTET = { 'content-type': 'application/octet-stream' };

function post(
  body: string | undefined,
  headers: Record<string, string> = {},
): RecordedRequest {
  return {
    method: 'POST',
    path: '/webhooks/resend',
    headers: { ...OCTET, ...headers },
    ...(body === undefined ? {} : { body }),
  };
}

function signed(
  type: string,
  id: string,
  options: Parameters<typeof resendEmailEventBody>[1] & {
    ageSeconds?: number;
    secret?: string;
  } = {},
): RecordedRequest {
  const { ageSeconds = 0, secret = SECRET, ...bodyOptions } = options;
  const out = signResendWebhook(resendEmailEventBody(type, bodyOptions), {
    id,
    timestampSeconds: NOW_SECONDS - ageSeconds,
    secret,
  });
  return post(out.body, out.headers);
}

const minutesAgo = (n: number) =>
  new Date((NOW_SECONDS - n * 60) * 1000).toISOString();
const permanent = {
  data: { bounce: { type: 'Permanent', subType: 'General' } },
};

type Step = [
  name: string,
  request: RecordedRequest,
  env?: Record<string, string | undefined>,
];

const STEPS: Step[] = [
  [
    '01-delivered-member-email',
    signed('email.delivered', 'msg_01', { emailId: NOTE_MESSAGE }),
  ],
  [
    '02-delivered-again-same-event',
    signed('email.delivered', 'msg_01', { emailId: NOTE_MESSAGE }),
  ],
  [
    '03-delivery-delayed',
    signed('email.delivery_delayed', 'msg_03', { emailId: NOTE_MESSAGE }),
  ],
  [
    '04-hard-bounce-marks-address',
    signed('email.bounced', 'msg_04', { emailId: NOTE_MESSAGE, ...permanent }),
  ],
  [
    '05-hard-bounce-already-marked',
    signed('email.bounced', 'msg_05', { emailId: NOTE_MESSAGE, ...permanent }),
  ],
  [
    '06-soft-bounce',
    signed('email.bounced', 'msg_06', {
      emailId: NOTE_MESSAGE,
      data: { bounce: { type: 'Transient', subType: 'MailboxFull' } },
    }),
  ],
  [
    '07-complaint',
    signed('email.complained', 'msg_07', { emailId: NOTE_MESSAGE }),
  ],
  [
    '08-failed',
    signed('email.failed', 'msg_08', {
      emailId: NOTE_MESSAGE,
      data: { failed: { reason: 'reached_daily_quota' } },
    }),
  ],
  [
    '09-suppressed-ops-alert',
    signed('email.suppressed', 'msg_09', {
      emailId: OPS_MESSAGE,
      data: { suppressed: { type: 'OnAccountSuppressionList' } },
    }),
  ],
  [
    '10-hard-bounce-ops-alert-marks-nobody',
    signed('email.bounced', 'msg_10', { emailId: OPS_MESSAGE, ...permanent }),
  ],
  [
    '11-unknown-message-recorded-unmatched',
    signed('email.delivered', 'msg_11', { emailId: 'em-unknown-1' }),
  ],
  [
    '12-unknown-message-again-same-event',
    signed('email.delivered', 'msg_11', { emailId: 'em-unknown-1' }),
  ],
  [
    '13-old-unknown-bounce-recorded-unmatched',
    signed('email.bounced', 'msg_13', {
      emailId: 'em-unknown-2',
      createdAt: minutesAgo(60),
      ...permanent,
    }),
  ],
  [
    '14-fresh-unknown-bounce-sent-back-for-retry',
    signed('email.bounced', 'msg_14', {
      emailId: 'em-unknown-3',
      createdAt: minutesAgo(1),
      ...permanent,
    }),
  ],
  [
    '15-fresh-unknown-bounce-retried-still-early',
    signed('email.bounced', 'msg_14', {
      emailId: 'em-unknown-3',
      createdAt: minutesAgo(1),
      ...permanent,
    }),
  ],
  [
    '16-event-without-message-id',
    signed('email.delivered', 'msg_16', { emailId: null }),
  ],
  [
    '17-untracked-event-type-ignored',
    signed('email.sent', 'msg_17', { emailId: NOTE_MESSAGE }),
  ],
  [
    '18-signed-json-without-a-type',
    ((): RecordedRequest => {
      const s = signResendWebhook('{"data":{}}', {
        id: 'msg_18',
        timestampSeconds: NOW_SECONDS,
        secret: SECRET,
      });
      return post(s.body, s.headers);
    })(),
  ],
  [
    '19-signed-body-not-json',
    ((): RecordedRequest => {
      const s = signResendWebhook('not json at all', {
        id: 'msg_19',
        timestampSeconds: NOW_SECONDS,
        secret: SECRET,
      });
      return post(s.body, s.headers);
    })(),
  ],
  [
    '20-bad-signature',
    ((): RecordedRequest => {
      const r = signed('email.delivered', 'msg_20', { emailId: NOTE_MESSAGE });
      return {
        ...r,
        headers: {
          ...r.headers,
          'svix-signature': 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        },
      };
    })(),
  ],
  [
    '21-signed-with-another-secret',
    signed('email.delivered', 'msg_21', {
      emailId: NOTE_MESSAGE,
      secret: OTHER_SECRET,
    }),
  ],
  [
    '22-missing-signature-header',
    ((): RecordedRequest => {
      const r = signed('email.delivered', 'msg_22', { emailId: NOTE_MESSAGE });
      const { 'svix-signature': _s, ...rest } = r.headers!;
      return { ...r, headers: rest };
    })(),
  ],
  [
    '23-missing-all-svix-headers',
    post(resendEmailEventBody('email.delivered')),
  ],
  [
    '24-stale-timestamp',
    signed('email.delivered', 'msg_24', {
      emailId: NOTE_MESSAGE,
      ageSeconds: 600,
    }),
  ],
  ['25-no-body', post(undefined)],
  [
    '26-switched-off',
    signed('email.delivered', 'msg_26', { emailId: NOTE_MESSAGE }),
    { RESEND_WEBHOOK_ENABLED: undefined },
  ],
  [
    '27-secret-missing',
    signed('email.delivered', 'msg_27', { emailId: NOTE_MESSAGE }),
    { RESEND_WEBHOOK_SECRET: undefined },
  ],
  [
    '28-secret-not-usable',
    signed('email.delivered', 'msg_28', { emailId: NOTE_MESSAGE }),
    { RESEND_WEBHOOK_SECRET: 'whsec_***' },
  ],
];

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

(skipReason ? describe.skip : describe)(
  'POST /webhooks/resend, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let app: INestApplication;
    const seenFiles = new Set<string>();
    const savedEnv: Record<string, string | undefined> = {};

    beforeAll(async () => {
      const envOverrides: Record<string, string | undefined> = {
        RESEND_WEBHOOK_ENABLED: '1',
        RESEND_WEBHOOK_SECRET: SECRET,
        RESEND_API_KEY: 're_recorded_not_a_key',
        EMAIL_LOGO_URL: 'https://media.gogocash.test/email/logo.png',
      };
      for (const [k, v] of Object.entries(envOverrides)) {
        savedEnv[k] = process.env[k];
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }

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

      pg = await startTestPostgres();
      schema = await pg.createSchema('resendwebhook');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);

      await pool.query(
        `INSERT INTO "${schema}"."users" (id, id_firebase, email, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [MEMBER, `fb-${MEMBER}`, FIXTURE_ADDRESS, STAMP, STAMP],
      );
      await pool.query(
        `INSERT INTO "${schema}"."notification_deliveries"
         (id, user_id, event_key, channel, idempotency_key, status, provider_message_id, sent_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          NOTE,
          MEMBER,
          'withdrawal.paid',
          'email',
          'withdrawal.paid:email:w1',
          'sent',
          NOTE_MESSAGE,
          SENT,
          STAMP,
          STAMP,
        ],
      );
      await pool.query(
        `INSERT INTO "${schema}"."ops_alert_deliveries"
         (event_key, recipient, channel, idempotency_key, status, provider_message_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          'ops.withdrawal.requested',
          'ops@gogocash.test',
          'email',
          'ops.withdrawal.requested:email:w1',
          'sent',
          OPS_MESSAGE,
          STAMP,
          STAMP,
        ],
      );

      const modRef = await Test.createTestingModule({
        imports: [ResendWebhookPgModule],
      })
        .overrideProvider(ResendWebhookPort)
        .useValue(new PostgresResendWebhookAdapter(pool, schema))
        .overrideGuard(RateLimitGuard)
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
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      const missing = existsSync(RECORDING_DIR)
        ? readdirSync(RECORDING_DIR)
            .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
            .sort()
        : [];
      checkEveryStepReplayed(missing, RECORDING_DIR, jestRunFilter());
    });

    it.each(STEPS)('%s', async (...[name, req, env]) => {
      seenFiles.add(`${name}.json`);
      const saved = Object.fromEntries(
        Object.keys(env ?? {}).map((key) => [key, process.env[key]]),
      );
      try {
        for (const [key, value] of Object.entries(env ?? {})) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        const postReq = request(app.getHttpServer()).post(req.path);
        for (const [k, v] of Object.entries(req.headers ?? {})) {
          postReq.set(k, v);
        }
        const res =
          req.body !== undefined
            ? await postReq.send(req.body as string)
            : await postReq.send();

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
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });
  },
);
