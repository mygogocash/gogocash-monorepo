import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Module,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_SCOPE } from 'src/admin/scope/admin-geo-scope';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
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

import { CampaignOutboxConsumerService } from './campaign-outbox-consumer.service';
import { NotificationCampaignModule } from './notification-campaign.module';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[campaign-member-reads recorded postgres spec] skipped: ${skipReason}`,
  );
}

const HTTP_DIR = path.join(
  __dirname,
  '../test-support/recorded/campaign-member-reads',
);
const CALLS_DIR = path.join(HTTP_DIR, 'calls');
const SCHEMA = 'public';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const AVAILABLE_AT = '2026-11-15T04:00:00.000Z';
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const mId = (n: number): string =>
  `64b2010000000000000000${String(n).padStart(2, '0')}`;
const cId = (n: number): string =>
  `64b2020000000000000000${String(n).padStart(2, '0')}`;
const campId = (n: number): string =>
  `64b2030000000000000000${String(n).padStart(2, '0')}`;
const outId = (n: number): string =>
  `64b2050000000000000000${String(n).padStart(2, '0')}`;

@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(),
      useValue: { models: {}, model: () => ({}) },
    },
    {
      provide: LegalDocumentService,
      useValue: {},
    },
  ],
  exports: [getConnectionToken(), LegalDocumentService],
})
class FakeConnectionModule {}

describePostgres('CampaignMemberReads recorded parity (postgres 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  let consumer: CampaignOutboxConsumerService;
  const replayedHttp = new Set<string>();
  const replayedCalls = new Set<string>();
  const savedEnv = new Map<string, string | undefined>();

  const sentEmails: unknown[][] = [];

  let currentAdmin: Record<string, unknown> = {
    sub: 'reads-admin',
    email: 'reads@gogocash.co',
    role: 'superadmin',
    scope: HQ_SCOPE,
  };
  let currentMemberSub = mId(1);

  const asHq = () => {
    currentAdmin = {
      sub: 'reads-admin',
      email: 'reads@gogocash.co',
      role: 'superadmin',
      scope: HQ_SCOPE,
    };
  };

  const asCountry = (countries: string[]) => {
    currentAdmin = {
      sub: 'reads-admin',
      email: 'reads@gogocash.co',
      role: 'admin',
      scope: { kind: 'country', countryCodes: countries },
    };
  };

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    await applyAllMigrations(pool, SCHEMA);

    const rawUrl =
      (pool as unknown as { options?: { connectionString?: string } }).options
        ?.connectionString ?? 'postgresql://localhost:5432/postgres';
    const parsed = new URL(rawUrl);
    parsed.search = '?sslmode=require';

    for (const [k, v] of [
      ['DATA_STORE', 'postgres'],
      ['POSTGRES_URL', parsed.toString()],
      ['CAMPAIGN_INBOX_ENABLED', '1'],
      ['PROMO_UPDATES_ENABLED', '1'],
      ['NOTIFICATION_CAMPAIGNS_ENABLED', '1'],
      ['OPS_ALERT_EMAIL', 'ops@gogocash.co'],
    ] as const) {
      savedEnv.set(k, process.env[k]);
      process.env[k] = v;
    }

    const adminGuard: CanActivate = {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest<{ user?: unknown }>();
        req.user = { ...currentAdmin };
        return true;
      },
    };
    const memberGuard: CanActivate = {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest<{ user?: unknown }>();
        req.user = { sub: currentMemberSub };
        return true;
      },
    };
    const allowGuard: CanActivate = { canActivate: () => true };

    const emailStandIn = {
      sendEmail: jest.fn(async (payload: Record<string, unknown>) => {
        sentEmails.push([
          {
            to: payload.to,
            subject: payload.subject,
            tags: payload.tags,
          },
        ]);
      }),
    };

    const realConfig = new ConfigService({
      env: { OPS_ALERT_EMAIL: 'ops@gogocash.co' },
    });

    moduleRef = await Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        NotificationCampaignModule,
      ],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .overrideProvider(EmailService)
      .useValue(emailStandIn)
      .overrideProvider(BrandedEmailRenderer)
      .useValue({
        renderNotification: jest.fn(async () => '<html>campaign</html>'),
        renderCampaign: jest.fn(async () => '<html>campaign</html>'),
      })
      .overrideProvider(ConfigService)
      .useValue(realConfig)
      .overrideGuard(AuthAdminGuard)
      .useValue(adminGuard)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(memberGuard)
      .overrideGuard(RolesGuard)
      .useValue(allowGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allowGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(allowGuard)
      .compile();

    consumer = moduleRef.get(CampaignOutboxConsumerService);
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

    await seedHttpFixtures();

    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
      ],
    });
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      const missing: string[] = [];
      if (existsSync(HTTP_DIR)) {
        for (const f of readdirSync(HTTP_DIR).sort()) {
          if (f.endsWith('.json') && !replayedHttp.has(f)) {
            missing.push(f);
          }
        }
      }
      if (existsSync(CALLS_DIR)) {
        for (const f of readdirSync(CALLS_DIR).sort()) {
          if (f.endsWith('.json') && !replayedCalls.has(f)) {
            missing.push(`calls/${f}`);
          }
        }
      }
      checkEveryStepReplayed(missing, HTTP_DIR, jestRunFilter());
    } finally {
      if (app) {
        await app.close();
      } else {
        await moduleRef?.close();
        await pool?.end();
      }
      await server?.stop();
      for (const [key, value] of savedEnv.entries()) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  async function seedUser(row: {
    id: string;
    email?: string | null;
    email_verified?: boolean | null;
    market?: string | null;
    country?: string | null;
    membership_tier?: string | null;
    locale?: string | null;
    email_enabled?: boolean;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO "${SCHEMA}".users (
         id, id_firebase, email, email_verified, market, country,
         membership_tier, locale, extra
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '{}'::jsonb)`,
      [
        row.id,
        `fb-${row.id}`,
        row.email ?? null,
        row.email_verified ?? null,
        row.market ?? null,
        row.country ?? null,
        row.membership_tier ?? null,
        row.locale ?? null,
      ],
    );
    if (row.email_enabled !== undefined) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".notification_preferences (
           id, user_id, email_enabled, line_enabled, push_enabled,
           marketing_in_app_enabled, created_at, updated_at
         ) VALUES ($1, $2, $3, false, false, true, $4::timestamptz, $4::timestamptz)`,
        [
          new Types.ObjectId().toHexString(),
          row.id,
          row.email_enabled,
          NOW.toISOString(),
        ],
      );
    }
  }

  async function seedHttpFixtures(): Promise<void> {
    // TH members matching 01-members-hq-default-th
    await seedUser({
      id: mId(1),
      email: 'member-1@example.com',
      email_verified: true,
      market: 'TH',
      country: 'TH',
      membership_tier: 'gogopass',
      locale: 'th',
      email_enabled: true,
    });
    await seedUser({
      id: mId(2),
      email: 'member-2@example.com',
      email_verified: true,
      market: 'TH',
      locale: 'fr',
      email_enabled: true,
    });
    await seedUser({
      id: mId(3),
      email: 'member-3@example.com',
      email_verified: true,
      market: 'TH',
      country: 'LA',
      membership_tier: 'standard',
      email_enabled: true,
    });
    await seedUser({
      id: mId(4),
      email: 'member-4@example.com',
      email_verified: true,
      market: 'TH',
      country: 'TH',
      membership_tier: 'gogopass',
      email_enabled: true,
    });
    await seedUser({
      id: mId(13),
      email: 'member-13@example.com',
      email_verified: true,
      market: 'TH',
      membership_tier: 'gogopass',
      email_enabled: true,
    });

    // VN members
    await seedUser({
      id: mId(14),
      email: 'member-14@example.com',
      email_verified: true,
      market: 'VN',
      country: 'VN',
      membership_tier: 'gogopass',
      email_enabled: true,
    });
    await seedUser({
      id: mId(15),
      email: 'member-15@example.com',
      email_verified: true,
      market: 'VN',
      country: 'VN',
      email_enabled: true,
    });

    // Excluded TH members (unverified / opted-out)
    await seedUser({
      id: mId(16),
      email: 'unverified@example.com',
      email_verified: false,
      market: 'TH',
      country: 'TH',
      email_enabled: true,
    });
    await seedUser({
      id: mId(17),
      email: 'optedout@example.com',
      email_verified: true,
      market: 'TH',
      country: 'TH',
      email_enabled: false,
    });

    // Admin roster
    const admins = [
      ['super-one@example.com', 'superadmin'],
      ['super-two@example.com', 'super_admin'],
      ['approver@example.com', 'approver'],
      ['admin@example.com', 'admin'],
      ['accountant@example.com', 'accountant'],
      ['padded@example.com', 'accountant'],
    ];
    for (const [email, role] of admins) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_admins (id, email, role)
         VALUES ($1, $2, $3)`,
        [new Types.ObjectId().toHexString(), email, role],
      );
    }
  }

  async function seedConsumerCallFixtures(): Promise<void> {
    await pool.query(
      `TRUNCATE "${SCHEMA}".notification_preferences, "${SCHEMA}".users, "${SCHEMA}".notification_campaigns, "${SCHEMA}".campaign_outbox, "${SCHEMA}".campaign_recipients CASCADE`,
    );

    const consumers = [
      { id: cId(1), email: 'consumer-1@example.com', locale: 'th' },
      { id: cId(2), email: 'consumer-2@example.com', locale: 'vi' },
      { id: cId(3), email: 'consumer-3@example.com', locale: 'en' },
      { id: cId(4), email: 'consumer-4@example.com', locale: null },
      { id: cId(12), email: 'consumer-12@example.com', locale: 'vi' },
    ];
    for (const c of consumers) {
      await seedUser({
        id: c.id,
        email: c.email,
        email_verified: true,
        market: 'TH',
        country: 'SG',
        locale: c.locale,
        email_enabled: true,
      });
    }
    // Non-opted-in member in KH for c04
    await seedUser({
      id: cId(20),
      email: 'no-opt-in@example.com',
      email_verified: true,
      market: 'TH',
      country: 'KH',
      locale: 'en',
      email_enabled: false,
    });
  }

  async function replayHttp(name: string, req: RecordedRequest): Promise<void> {
    const fileName = `${name}.json`;
    replayedHttp.add(fileName);
    const method = req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const res = await request(app.getHttpServer())[method](req.path);
    const json = /\bjson\b/.test(String(res.headers['content-type']));
    const liveResponse = {
      status: res.status,
      headers: Object.fromEntries(
        Object.keys(res.headers)
          .filter((header) => !TRANSPORT_HEADERS.has(header))
          .sort()
          .map((header) => [header, res.headers[header]]),
      ),
      body: json ? JSON.parse(res.text) : res.text,
    };
    const recorded = JSON.parse(
      readFileSync(path.join(HTTP_DIR, fileName), 'utf8'),
    ) as {
      request: RecordedRequest;
      response: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      };
    };
    expect(req).toStrictEqual(recorded.request);
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(res.text).toBe(
      json ? JSON.stringify(recorded.response.body) : recorded.response.body,
    );
  }

  async function replayCall(
    name: string,
    campaignNum: number,
    outboxNum: number,
    country: string,
  ): Promise<void> {
    const fileName = `${name}.json`;
    replayedCalls.add(fileName);
    const recorded = JSON.parse(
      readFileSync(path.join(CALLS_DIR, fileName), 'utf8'),
    ) as {
      call: { outbox: Record<string, unknown> };
      output: unknown;
      effects: { emails: unknown[] };
    };
    const ob = recorded.call.outbox;

    await pool.query(
      `TRUNCATE "${SCHEMA}".notification_campaigns, "${SCHEMA}".campaign_outbox, "${SCHEMA}".campaign_recipients CASCADE`,
    );

    await pool.query(
      `INSERT INTO "${SCHEMA}".notification_campaigns (
         id, name, market, status, copy, audience, channels, category,
         send_token, recipient_count, dispatched_count, created_at, updated_at
       ) VALUES (
         $1, $2, 'TH', 'sending', $3::jsonb, $4::jsonb, ARRAY['email']::text[],
         'service', $5, 0, 0, $6::timestamptz, $6::timestamptz
       )`,
      [
        campId(campaignNum),
        `Campaign ${campaignNum}`,
        JSON.stringify({
          en: { title: 'Recorded EN title', body: 'Recorded EN body' },
          th: { title: 'Recorded TH title', body: 'Recorded TH body' },
          vi: { title: 'Recorded VI title', body: 'Recorded VI title' },
        }),
        JSON.stringify({ countries: [country] }),
        String(ob.send_token),
        AVAILABLE_AT,
      ],
    );

    await pool.query(
      `INSERT INTO "${SCHEMA}".campaign_outbox (
         id, campaign_id, send_token, batch_number, cursor_after,
         idempotency_key, status, attempts, available_at, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, 'retryable', $7, $8::timestamptz, $8::timestamptz, $8::timestamptz
       )`,
      [
        outId(outboxNum),
        campId(campaignNum),
        String(ob.send_token),
        Number(ob.batch_number),
        ob.cursor_after ?? null,
        String(ob.idempotency_key),
        Number(ob.attempts ?? 0),
        AVAILABLE_AT,
      ],
    );

    sentEmails.length = 0;
    const output = await (
      consumer as unknown as { drainOne: () => Promise<boolean> }
    ).drainOne();

    expect(output).toStrictEqual(recorded.output);
    expect(JSON.parse(JSON.stringify(sentEmails))).toStrictEqual(
      recorded.effects.emails,
    );
  }

  it('01 GET /admin/emails/members hq default TH', async () => {
    asHq();
    await replayHttp('01-members-hq-default-th', {
      method: 'GET',
      path: '/admin/emails/members',
    });
  });

  it('02 GET /admin/emails/members limit=2&page=2', async () => {
    asHq();
    await replayHttp('02-members-limit-2-page-2', {
      method: 'GET',
      path: '/admin/emails/members?page=2&limit=2',
    });
  });

  it('03 GET /admin/emails/members?market=VN', async () => {
    asHq();
    await replayHttp('03-members-market-vn', {
      method: 'GET',
      path: '/admin/emails/members?market=VN',
    });
  });

  it('04 GET /admin/emails/members page past end', async () => {
    asHq();
    await replayHttp('04-members-page-past-the-end', {
      method: 'GET',
      path: '/admin/emails/members?page=9&limit=2',
    });
  });

  it('05 GET /admin/emails/members clamped page & limit', async () => {
    asHq();
    await replayHttp('05-members-limit-above-max-and-bad-page', {
      method: 'GET',
      path: '/admin/emails/members?page=0&limit=500',
    });
  });

  it('06 GET /admin/emails/members country admin defaults to own market', async () => {
    asCountry(['VN']);
    await replayHttp('06-members-country-admin-defaults-to-own-market', {
      method: 'GET',
      path: '/admin/emails/members',
    });
  });

  it('07 GET /admin/emails/members out-of-scope country refused', async () => {
    asCountry(['TH']);
    await replayHttp('07-members-country-admin-out-of-scope-refused', {
      method: 'GET',
      path: '/admin/emails/members?market=VN',
    });
  });

  it('08 GET /admin/emails/members unregistered market refused', async () => {
    asHq();
    await replayHttp('08-members-unregistered-market-refused', {
      method: 'GET',
      path: '/admin/emails/members?market=ZZ',
    });
  });

  it('09 GET /admin/emails/ops-routing', async () => {
    asHq();
    await replayHttp('09-ops-routing', {
      method: 'GET',
      path: '/admin/emails/ops-routing',
    });
  });

  it('10 GET /notifications/updates reads stored locale', async () => {
    currentMemberSub = mId(1);
    await replayHttp('10-updates-list-stored-locale', {
      method: 'GET',
      path: '/notifications/updates',
    });
  });

  it('11 GET /notifications/updates?locale=vi skips user read', async () => {
    currentMemberSub = mId(1);
    await replayHttp('11-updates-list-requested-locale-skips-the-read', {
      method: 'GET',
      path: '/notifications/updates?locale=vi',
    });
  });

  it('12 GET /notifications/updates/summary unknown stored locale', async () => {
    currentMemberSub = mId(2);
    await replayHttp('12-updates-summary-unknown-stored-locale', {
      method: 'GET',
      path: '/notifications/updates/summary',
    });
  });

  it('13 GET /notifications/updates/summary member without locale', async () => {
    currentMemberSub = mId(3);
    await replayHttp('13-updates-summary-member-without-locale', {
      method: 'GET',
      path: '/notifications/updates/summary',
    });
  });

  it('14 GET /notifications/updates/summary member without user row', async () => {
    currentMemberSub = mId(99);
    await replayHttp('14-updates-summary-member-without-row', {
      method: 'GET',
      path: '/notifications/updates/summary',
    });
  });

  it('c01 drainOne first page reads audience and email rows', async () => {
    await seedConsumerCallFixtures();
    await replayCall(
      'c01-first-page-reads-audience-and-email-rows',
      1,
      1,
      'SG',
    );
  });

  it('c02 drainOne resumed page reads after cursor', async () => {
    await replayCall('c02-resumed-page-reads-after-the-cursor', 2, 2, 'SG');
  });

  it('c03 drainOne non-objectId cursor reads from start', async () => {
    await replayCall(
      'c03-cursor-not-an-object-id-reads-from-the-start',
      3,
      3,
      'SG',
    );
  });

  it('c04 drainOne no opted-in member skips email read', async () => {
    await replayCall('c04-no-opted-in-member-skips-the-email-read', 4, 4, 'KH');
  });

  it('c05 drainOne empty audience finishes campaign', async () => {
    await replayCall('c05-empty-audience-finishes-the-campaign', 5, 5, 'BN');
  });
});
