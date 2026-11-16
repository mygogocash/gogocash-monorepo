import {
  Module,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { raw } from 'express';
import { Types, type Connection } from 'mongoose';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import envConfig from 'src/config/env.config';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';

import {
  FIXTURE_ADDRESS,
  resendEmailEventBody,
  signResendWebhook,
} from './resend-webhook.test-support';
import { ResendWebhookModule } from './resend-webhook.module';

/**
 * #6400 Part 3: what Resend (and anyone else) sees from `POST
 * /webhooks/resend`, recorded on the code before its inbox moved behind the
 * data-access layer. The real module on a real MongoDB (`npm run test:mongo`;
 * skipped unless QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock, the
 * real Resend SDK check with a made-up signing secret, and every collection the
 * route writes pinned as an effect. The body is kept raw by a test middleware
 * (as the route's own parser does in main.ts), so each request goes out as
 * `application/octet-stream` and no JSON parser reads it first.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    ResendWebhookModule,
  ],
})
class ResendWebhookRecordedModule implements NestModule {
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

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Made up for this spec; built at run time so no secret-shaped literal sits here. */
const SECRET = `whsec_${Buffer.from('recorded resend webhook secret, not real').toString('base64')}`;
const OTHER_SECRET = `whsec_${Buffer.from('some other secret, not real').toString('base64')}`;

/** The frozen clock of the recorded harness (15/11/2026 12:00 in Bangkok). */
const NOW_SECONDS = Date.UTC(2026, 10, 15, 5, 0, 0) / 1000;

const MEMBER = new Types.ObjectId('6a0000000000000000000001');
const NOTE = new Types.ObjectId('6a0000000000000000000002');
const OPS = new Types.ObjectId('6a0000000000000000000003');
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

/** A body signed as Resend signs it, `ageSeconds` before the frozen clock. */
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

describeLocalMongo('POST /webhooks/resend, recorded responses (#6400)', () => {
  const connRef = (): Connection => connection();
  const { replay, connection } = useRecordedApp(
    'resend-webhook',
    baseMongoUri!,
    {
      modules: [ResendWebhookRecordedModule],
      guards: [RateLimitGuard],
      user: { sub: 'unused' },
      env: {
        RESEND_WEBHOOK_ENABLED: '1',
        RESEND_WEBHOOK_SECRET: SECRET,
        RESEND_API_KEY: 're_recorded_not_a_key',
        EMAIL_LOGO_URL: 'https://media.gogocash.test/email/logo.png',
      },
      newRowsIn: ['resend_webhook_events'],
      effects: {
        notificationdeliveries: changedRowsIn(
          connRef,
          'notificationdeliveries',
        ),
        opsalertdeliveries: changedRowsIn(connRef, 'opsalertdeliveries'),
        users: changedRowsIn(connRef, 'users'),
      },
    },
  );

  beforeAll(async () => {
    const db = connRef();
    await db.collection('users').insertOne({
      _id: MEMBER,
      email: FIXTURE_ADDRESS,
      createdAt: STAMP,
      updatedAt: STAMP,
    });
    await db.collection('notificationdeliveries').insertOne({
      _id: NOTE,
      user_id: MEMBER,
      event_key: 'withdrawal.paid',
      channel: 'email',
      idempotency_key: 'withdrawal.paid:email:w1',
      status: 'sent',
      provider_message_id: NOTE_MESSAGE,
      sent_at: SENT,
      createdAt: STAMP,
      updatedAt: STAMP,
    });
    await db.collection('opsalertdeliveries').insertOne({
      _id: OPS,
      event_key: 'ops.withdrawal.requested',
      recipient: 'ops@gogocash.test',
      channel: 'email',
      idempotency_key: 'ops.withdrawal.requested:email:w1',
      status: 'sent',
      provider_message_id: OPS_MESSAGE,
      createdAt: STAMP,
      updatedAt: STAMP,
    });
  });

  it.each(STEPS)('%s', async (...[name, req, env]) => {
    const saved = Object.fromEntries(
      Object.keys(env ?? {}).map((key) => [key, process.env[key]]),
    );
    try {
      for (const [key, value] of Object.entries(env ?? {})) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await replay(name, req);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
