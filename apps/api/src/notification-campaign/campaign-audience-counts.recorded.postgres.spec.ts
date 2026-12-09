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
import { getConnectionToken } from '@nestjs/mongoose';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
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
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { campaignApprovalHash } from './campaign-inbox-rules';
import { NotificationCampaignModule } from './notification-campaign.module';
import { NotificationCampaignService } from './notification-campaign.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[campaign-audience-counts recorded postgres spec] skipped: ${skipReason}`,
  );
}

const HTTP_DIR = path.join(
  __dirname,
  '../test-support/recorded/campaign-audience-counts',
);
const CALLS_DIR = path.join(HTTP_DIR, 'calls');
const SCHEMA = 'public';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const PAST = new Date('2026-11-15T04:00:00.000Z');
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'etag', 'keep-alive']);

const oid = (prefix: string, n: number): string =>
  `${prefix}${String(n).padStart(18, '0')}`;
const thMember = (n: number): string => oid('64c301', n);
const pagedMember = (n: number): string => oid('64c302', n);
const sendMember = (n: number): string => oid('64c303', n);
const scheduleMember = (n: number): string => oid('64c304', n);
const campaignOid = (n: number): string => oid('64c305', n);
const deviceOid = (n: number): string => oid('64c306', n);
const prefOid = (n: number): string => oid('64c307', n);

const COPY = {
  en: { title: 'Recorded EN title', body: 'Recorded EN body' },
  th: { title: 'Recorded TH title', body: 'Recorded TH body' },
};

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

describePostgres('CampaignAudienceCounts recorded parity (postgres 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  let campaignService: NotificationCampaignService;
  const replayedHttp = new Set<string>();
  const replayedCalls = new Set<string>();
  const savedEnv = new Map<string, string | undefined>();

  const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };
  const as = (identity: Record<string, unknown>): void => {
    for (const key of Object.keys(caller)) delete caller[key];
    Object.assign(caller, identity);
  };
  const asAdmin = (
    scope: Record<string, unknown> = { kind: 'hq' },
    role = 'superadmin',
  ): void => as({ ...RECORDED_HQ_ADMIN, role, scope });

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
      ['NOTIFICATION_CAMPAIGNS_ENABLED', '1'],
      ['CRON_ENABLED', undefined],
      ['SCHEDULER_LOCK_ENABLED', undefined],
      ['PROMO_UPDATES_ENABLED', undefined],
      ['PROMO_UPDATES_CONSENT_MODE', undefined],
    ] as const) {
      savedEnv.set(k, process.env[k]);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    const adminGuard: CanActivate = {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest<{ user?: unknown }>();
        req.user = { ...caller };
        return true;
      },
    };
    const allowGuard: CanActivate = { canActivate: () => true };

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
      .useValue({ sendEmail: async () => ({ id: 'recorded-email' }) })
      .overrideProvider(BrandedEmailRenderer)
      .useValue({
        renderNotification: jest.fn(async () => '<html>campaign</html>'),
        renderCampaign: jest.fn(async () => '<html>campaign</html>'),
      })
      .overrideGuard(AuthAdminGuard)
      .useValue(adminGuard)
      .overrideGuard(RolesGuard)
      .useValue(allowGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(allowGuard)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(allowGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allowGuard)
      .compile();

    campaignService = moduleRef.get(NotificationCampaignService);
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

    await seedFixtures();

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
      for (const [k, v] of savedEnv) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      // DataAccessModule.onApplicationShutdown closes the shared POSTGRES_POOL.
      if (app) {
        await app.close();
      } else {
        await moduleRef?.close();
        await pool?.end();
      }
      await server?.stop();
    }
  });

  interface UserSeed {
    id: string;
    market: string;
    country?: string;
    membership_tier?: string;
    email?: string | null;
    email_verified?: boolean;
    disabled?: boolean;
    anonymized_at?: Date | null;
  }

  async function insertUser(u: UserSeed): Promise<void> {
    await pool.query(
      `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, email, email_verified, market, country,
           membership_tier, disabled, anonymized_at, extra
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, '{}'::jsonb
         )`,
      [
        u.id,
        `recorded-${u.id}`,
        u.email === undefined ? `member-${u.id}@example.com` : u.email,
        u.email_verified ?? true,
        u.market,
        u.country ?? null,
        u.membership_tier ?? null,
        u.disabled ?? null,
        u.anonymized_at ? u.anonymized_at.toISOString() : null,
      ],
    );
  }

  let prefSeq = 1;
  async function insertPreference(
    userId: string,
    flags: { push?: boolean; email?: boolean; marketing?: boolean },
  ): Promise<void> {
    const id = prefOid(prefSeq++);
    await pool.query(
      `INSERT INTO "${SCHEMA}".notification_preferences (
           id, user_id, email_enabled, line_enabled, push_enabled,
           marketing_in_app_enabled, created_at, updated_at
         ) VALUES ($1, $2, $3, false, $4, $5, $6::timestamptz, $6::timestamptz)`,
      [
        id,
        userId,
        flags.email ?? false,
        flags.push ?? false,
        flags.marketing ?? null,
        PAST.toISOString(),
      ],
    );
  }

  async function insertDevice(n: number, userId: string): Promise<void> {
    await pool.query(
      `INSERT INTO "${SCHEMA}".push_devices (
           id, user_id, transport, token, platform, locale, last_seen_at,
           created_at, updated_at
         ) VALUES ($1, $2, 'expo', $3, 'ios', 'en', $4::timestamptz, $4::timestamptz, $4::timestamptz)`,
      [
        deviceOid(n),
        userId,
        `ExponentPushToken[recorded-${n}]`,
        PAST.toISOString(),
      ],
    );
  }

  async function insertCampaign(
    n: number,
    market: string,
    audience: Record<string, unknown>,
    extra: {
      status?: string;
      scheduled_at?: Date | null;
      scheduled_recipient_count?: number | null;
      schedule_attempts?: number | null;
    } = {},
  ): Promise<string> {
    const id = campaignOid(n);
    const content = {
      market,
      copy: COPY,
      channels: ['push'],
      path: '/wallet',
      audience,
    };
    await pool.query(
      `INSERT INTO "${SCHEMA}".notification_campaigns (
           id, name, market, status, copy, audience, channels, path,
           category, approval_required, approved_by, approved_at,
           approved_content_hash, scheduled_at, scheduled_recipient_count,
           schedule_attempts, dispatched_count, created_by, updated_by,
           created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5::jsonb, $6::jsonb, ARRAY['push']::text[],
           '/wallet', NULL, true, 'recorded-approver', $7::timestamptz,
           $8, $9::timestamptz, $10, $11, 0, 'recorded-author', 'recorded-author',
           $7::timestamptz, $7::timestamptz
         )`,
      [
        id,
        `Recorded campaign ${n}`,
        market,
        extra.status ?? 'draft',
        JSON.stringify(COPY),
        JSON.stringify(audience),
        PAST.toISOString(),
        campaignApprovalHash(content),
        extra.scheduled_at ? extra.scheduled_at.toISOString() : null,
        extra.scheduled_recipient_count ?? null,
        extra.schedule_attempts ?? null,
      ],
    );
    return id;
  }

  async function seedFixtures(): Promise<void> {
    // TH preview audience
    const thMembers: UserSeed[] = [
      {
        id: thMember(1),
        market: 'TH',
        country: 'TH',
        membership_tier: 'gogopass',
      },
      {
        id: thMember(2),
        market: 'TH',
        country: 'TH',
        membership_tier: 'standard',
      },
      {
        id: thMember(3),
        market: 'TH',
        country: 'LA',
        membership_tier: 'gogopass',
        email_verified: false,
      },
      { id: thMember(4), market: 'TH', country: 'TH' },
      {
        id: thMember(5),
        market: 'TH',
        country: 'TH',
        membership_tier: 'gogopass',
      },
      { id: thMember(6), market: 'TH', country: 'TH', disabled: true },
      { id: thMember(7), market: 'TH', country: 'TH', anonymized_at: PAST },
      { id: thMember(8), market: 'TH', country: 'TH', email: '' },
      // In Mongo this member has numeric `email: 12345` (non-string); Postgres enforces text so NULL represents undeliverable.
      { id: thMember(9), market: 'TH', country: 'TH', email: null },
      { id: thMember(10), market: 'TH', country: 'TH', email: null },
      {
        id: thMember(11),
        market: 'TH',
        country: 'TH',
        membership_tier: 'gogopass',
      },
      { id: thMember(12), market: 'TH', country: 'TH', disabled: false },
      { id: thMember(13), market: 'TH' },
      {
        id: thMember(14),
        market: 'VN',
        country: 'VN',
        membership_tier: 'gogopass',
      },
      { id: thMember(15), market: 'VN', country: 'VN' },
    ];
    for (const u of thMembers) await insertUser(u);

    const thPrefs: Array<
      [number, { push?: boolean; email?: boolean; marketing?: boolean }]
    > = [
      [1, { push: true, email: true, marketing: true }],
      [2, { push: true, email: true, marketing: false }],
      [3, { push: true, email: true }],
      [5, { push: false, email: false, marketing: false }],
      [6, { push: true, email: true, marketing: true }],
      [7, { push: true, email: true, marketing: true }],
      [8, { push: true, email: true }],
      [9, { email: true }],
      [10, { email: true }],
      [11, { push: true, email: true, marketing: true }],
      [12, { email: true, marketing: true }],
      [13, { push: true, email: true }],
      [14, { push: true, email: true, marketing: true }],
      [15, { email: true }],
    ];
    for (const [idx, flags] of thPrefs) {
      await insertPreference(thMember(idx), flags);
    }

    const devices: Array<[number, string]> = [
      [1, thMember(1)],
      [2, thMember(3)],
      [3, thMember(5)],
      [4, thMember(6)],
      [5, thMember(11)],
      [6, thMember(11)],
      [7, thMember(13)],
      [8, thMember(14)],
    ];
    for (const [n, uid] of devices) await insertDevice(n, uid);

    // Paged KH members (53 deliverable + 2 excluded from email list)
    for (let i = 1; i <= 53; i += 1) {
      await insertUser({
        id: pagedMember(i),
        market: 'TH',
        country: 'KH',
        membership_tier: (i - 1) % 3 === 0 ? 'gogopass' : undefined,
      });
      await insertPreference(pagedMember(i), { email: true });
    }
    await insertUser({
      id: pagedMember(54),
      market: 'TH',
      country: 'KH',
      email_verified: false,
    });
    await insertPreference(pagedMember(54), { email: true });
    await insertUser({ id: pagedMember(55), market: 'TH', country: 'KH' });
    await insertPreference(pagedMember(55), { email: false });

    // Send SG members
    await insertUser({ id: sendMember(1), market: 'TH', country: 'SG' });
    await insertUser({
      id: sendMember(2),
      market: 'TH',
      country: 'SG',
      membership_tier: 'gogopass',
    });
    await insertUser({
      id: sendMember(3),
      market: 'TH',
      country: 'SG',
      email_verified: false,
    });
    await insertUser({
      id: sendMember(4),
      market: 'TH',
      country: 'SG',
      disabled: true,
    });

    // Schedule MY members
    await insertUser({
      id: scheduleMember(1),
      market: 'MY',
      country: 'MY',
      membership_tier: 'gogopass',
    });
    await insertUser({
      id: scheduleMember(2),
      market: 'MY',
      country: 'MY',
      membership_tier: 'gogopass',
    });
    await insertUser({ id: scheduleMember(3), market: 'MY', country: 'MY' });
    await insertUser({ id: scheduleMember(4), market: 'MY', country: 'SG' });
    await insertUser({
      id: scheduleMember(5),
      market: 'MY',
      country: 'MY',
      anonymized_at: PAST,
    });

    // Send campaigns (1..3)
    await insertCampaign(1, 'TH', { markets: ['TH'], countries: ['SG'] });
    await insertCampaign(2, 'TH', { markets: ['TH'], countries: ['SG'] });
    await insertCampaign(3, 'TH', { markets: ['TH'], countries: ['BN'] });
  }

  async function replayHttp(
    stepName: string,
    req: RecordedRequest,
  ): Promise<void> {
    const fileName = `${stepName}.json`;
    replayedHttp.add(fileName);
    const recorded = JSON.parse(
      readFileSync(path.join(HTTP_DIR, fileName), 'utf8'),
    ) as {
      response: {
        status: number;
        headers: Record<string, string>;
        body: unknown;
      };
    };

    const res = await request(app.getHttpServer())
      .post(req.path)
      .send(req.body as Record<string, unknown>);

    expect(res.status).toBe(recorded.response.status);
    for (const [h, v] of Object.entries(recorded.response.headers)) {
      if (TRANSPORT_HEADERS.has(h.toLowerCase())) continue;
      expect(res.headers[h.toLowerCase()]).toBe(v);
    }
    expect(res.body).toStrictEqual(recorded.response.body);
  }

  const post = (pathAndQuery: string, body: unknown): RecordedRequest => ({
    method: 'POST',
    path: pathAndQuery,
    body,
  });
  const preview = (body: unknown, query = ''): RecordedRequest =>
    post(`/admin/notification-campaigns/preview${query}`, body);
  const sendReq = (n: number, expected: number): RecordedRequest =>
    post(`/admin/notification-campaigns/${campaignOid(n)}/send`, {
      expected_recipient_count: expected,
    });

  async function replayScheduleCall(
    stepName: string,
    n: number,
    audience: Record<string, unknown>,
    approvedCount: number,
  ): Promise<void> {
    const fileName = `${stepName}.json`;
    replayedCalls.add(fileName);
    const recorded = JSON.parse(
      readFileSync(path.join(CALLS_DIR, fileName), 'utf8'),
    ) as {
      output: unknown;
      effects: {
        campaign: {
          row: Record<string, unknown>;
          batches: number;
        };
      };
    };

    const id = await insertCampaign(n, 'MY', audience, {
      status: 'scheduled',
      scheduled_at: PAST,
      scheduled_recipient_count: approvedCount,
      schedule_attempts: 0,
    });

    const output = await campaignService.processDueSchedules(new Date());
    expect(output).toStrictEqual(recorded.output);

    const raw = await pool.query<{
      status: string;
      recipient_count: string | number | null;
      schedule_actual_recipient_count: string | number | null;
      schedule_review_reason: string | null;
      schedule_attempts: number | null;
      sent_at: Date | string | null;
      send_started_at: Date | string | null;
      audience_audit: Record<string, unknown> | null;
    }>(
      `SELECT status, recipient_count, schedule_actual_recipient_count,
                schedule_review_reason, schedule_attempts, sent_at,
                send_started_at, audience_audit
         FROM "${SCHEMA}".notification_campaigns
         WHERE id = $1`,
      [id],
    );
    const r = raw.rows[0];
    expect(r).toBeDefined();

    const projected: Record<string, unknown> = { status: r.status };
    if (r.schedule_attempts !== null) {
      projected.schedule_attempts = Number(r.schedule_attempts);
    }
    if (r.schedule_actual_recipient_count !== null) {
      projected.schedule_actual_recipient_count = Number(
        r.schedule_actual_recipient_count,
      );
    }
    if (r.schedule_review_reason !== null) {
      projected.schedule_review_reason = r.schedule_review_reason;
    }
    if (r.audience_audit !== null) {
      projected.audience_audit = r.audience_audit;
    }
    if (r.recipient_count !== null) {
      projected.recipient_count = Number(r.recipient_count);
    }
    if (r.send_started_at !== null) {
      projected.send_started_at = new Date(r.send_started_at).toISOString();
      projected.sent_at =
        r.sent_at !== null ? new Date(r.sent_at).toISOString() : null;
    }

    const batchesRow = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM "${SCHEMA}".campaign_outbox WHERE campaign_id = $1`,
      [id],
    );

    expect({
      row: JSON.parse(JSON.stringify(projected)),
      batches: Number(batchesRow.rows[0]?.n ?? 0),
    }).toStrictEqual(recorded.effects.campaign);
  }

  describe('preview', () => {
    beforeEach(() => asAdmin());

    it('01-preview-hq-default-th-whole-market', () =>
      replayHttp(
        '01-preview-hq-default-th-whole-market',
        preview({ audience: {} }),
      ));

    it('02-preview-countries-and-tiers', () =>
      replayHttp(
        '02-preview-countries-and-tiers',
        preview({
          audience: {
            countries: ['th', 'LA'],
            membership_tiers: ['gogopass'],
          },
          category: 'service',
        }),
      ));

    it('03-preview-promotional-opt-in', () =>
      replayHttp(
        '03-preview-promotional-opt-in',
        preview({ audience: { countries: ['TH'] }, category: 'promotional' }),
      ));

    it('04-preview-promotional-opt-out', async () => {
      process.env.PROMO_UPDATES_CONSENT_MODE = 'opt_out';
      try {
        await replayHttp(
          '04-preview-promotional-opt-out',
          preview({
            audience: { countries: ['TH'] },
            category: 'promotional',
          }),
        );
      } finally {
        delete process.env.PROMO_UPDATES_CONSENT_MODE;
      }
    });

    it('05-preview-empty-audience-skips-the-reach', () =>
      replayHttp(
        '05-preview-empty-audience-skips-the-reach',
        preview({ audience: { countries: ['BN'] } }),
      ));

    it('06-preview-market-vn', () =>
      replayHttp(
        '06-preview-market-vn',
        preview({ audience: {} }, '?market=VN'),
      ));

    it('07-preview-emails-first-page', () =>
      replayHttp(
        '07-preview-emails-first-page',
        preview({ audience: { countries: ['KH'] }, list_emails: true }),
      ));

    it('08-preview-emails-after-the-cursor', () =>
      replayHttp(
        '08-preview-emails-after-the-cursor',
        preview({
          audience: { countries: ['KH'] },
          list_emails: true,
          emails_cursor: pagedMember(50),
        }),
      ));

    it('09-preview-emails-cursor-not-an-object-id', () =>
      replayHttp(
        '09-preview-emails-cursor-not-an-object-id',
        preview({
          audience: { countries: ['TH'] },
          list_emails: true,
          emails_cursor: 'not-an-object-id',
        }),
      ));

    it('10-preview-emails-not-read-for-an-admin-below-super', () => {
      asAdmin({ kind: 'hq' }, 'admin');
      return replayHttp(
        '10-preview-emails-not-read-for-an-admin-below-super',
        preview({ audience: { countries: ['TH'] }, list_emails: true }),
      );
    });

    it('11-preview-country-admin-out-of-scope-refused', () => {
      asAdmin({ kind: 'country', countryCodes: ['TH'] });
      return replayHttp(
        '11-preview-country-admin-out-of-scope-refused',
        preview({ audience: {} }, '?market=VN'),
      );
    });

    it('12-preview-unregistered-country-refused', () =>
      replayHttp(
        '12-preview-unregistered-country-refused',
        preview({ audience: { countries: ['ZZ'] } }),
      ));

    it('13-preview-foreign-market-in-audience-refused', () =>
      replayHttp(
        '13-preview-foreign-market-in-audience-refused',
        preview({ audience: { markets: ['VN'] } }),
      ));
  });

  describe('send', () => {
    beforeEach(() => asAdmin());

    it('14-send-count-matches-starts-the-send', () =>
      replayHttp('14-send-count-matches-starts-the-send', sendReq(1, 3)));

    it('15-send-count-drifted-refused', () =>
      replayHttp('15-send-count-drifted-refused', sendReq(2, 5)));

    it('16-send-empty-audience-sends-at-once', () =>
      replayHttp('16-send-empty-audience-sends-at-once', sendReq(3, 0)));
  });

  describe('scheduler', () => {
    it('s01-schedule-count-matches-starts-the-send', () =>
      replayScheduleCall(
        's01-schedule-count-matches-starts-the-send',
        11,
        {
          markets: ['MY'],
          countries: ['MY'],
          membership_tiers: ['gogopass'],
        },
        2,
      ));

    it('s02-schedule-audience-drift-parks-for-review', () =>
      replayScheduleCall(
        's02-schedule-audience-drift-parks-for-review',
        12,
        { markets: ['MY'], countries: ['MY'] },
        7,
      ));

    it('s03-schedule-empty-audience-sends-at-once', () =>
      replayScheduleCall(
        's03-schedule-empty-audience-sends-at-once',
        13,
        { markets: ['MY'], countries: ['BN'] },
        0,
      ));
  });
});
