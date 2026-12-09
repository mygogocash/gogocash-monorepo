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

import { NotificationCampaignModule } from './notification-campaign.module';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[campaign-updates recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/campaign-updates',
);
const SCHEMA = 'public';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const MEMBER = '639a00000000000000000001';
const OTHER = '639a00000000000000000002';
const NO_USER = '639a00000000000000000003';
const EMPTY = '639a00000000000000000004';
const SCAN_USER = '639a00000000000000000005';

const cid = (n: number): string =>
  `65b100000${String(n).padStart(3, '0')}000000000000`;
const iid = (prefix: string, n: number): string =>
  `${prefix}00000${String(n).padStart(3, '0')}000000000000`;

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

describePostgres('CampaignUpdates recorded parity (postgres 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  const replayed = new Set<string>();
  const savedEnv = new Map<string, string | undefined>();

  let currentSub = MEMBER;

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
    ] as const) {
      savedEnv.set(k, process.env[k]);
      process.env[k] = v;
    }

    const memberGuard: CanActivate = {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest<{ user?: unknown }>();
        req.user = { sub: currentSub };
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
      .useValue({ sendEmail: jest.fn(async () => undefined) })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(memberGuard)
      .overrideGuard(AuthAdminGuard)
      .useValue(allowGuard)
      .overrideGuard(RolesGuard)
      .useValue(allowGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allowGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(allowGuard)
      .compile();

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
      const missing = existsSync(RECORDINGS_DIR)
        ? readdirSync(RECORDINGS_DIR)
            .filter((file) => file.endsWith('.json') && !replayed.has(file))
            .sort()
        : [];
      checkEveryStepReplayed(missing, RECORDINGS_DIR, jestRunFilter());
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

  async function insertUser(id: string, locale: string): Promise<void> {
    await pool.query(
      `INSERT INTO "${SCHEMA}".users (id, id_firebase, locale, extra)
       VALUES ($1, $2, $3, '{}'::jsonb)`,
      [id, `fb-${id}`, locale],
    );
  }

  async function insertCampaign(row: {
    id: string;
    category: 'service' | 'promotional';
    copy: Record<string, unknown>;
    path?: string | null;
    expires_at?: string | null;
    retracted_at?: string | null;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO "${SCHEMA}".notification_campaigns (
         id, name, market, status, copy, audience, channels, path,
         category, expires_at, retracted_at, created_at, updated_at
       ) VALUES (
         $1, $2, 'TH', 'sent', $3::jsonb, '{}'::jsonb, ARRAY['inbox']::text[],
         $4, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz, $8::timestamptz
       )`,
      [
        row.id,
        `Campaign ${row.id}`,
        JSON.stringify(row.copy),
        row.path ?? null,
        row.category,
        row.expires_at ?? null,
        row.retracted_at ?? null,
        NOW.toISOString(),
      ],
    );
  }

  async function insertInboxItem(
    id: string,
    userId: string,
    campaignId: string,
    createdAt: Date,
  ): Promise<void> {
    await pool.query(
      `INSERT INTO "${SCHEMA}".campaign_inbox_items (
         id, user_id, campaign_id, created_at
       ) VALUES ($1, $2, $3, $4::timestamptz)`,
      [id, userId, campaignId, createdAt.toISOString()],
    );
  }

  async function seedFixtures(): Promise<void> {
    await insertUser(MEMBER, 'th');
    await insertUser(OTHER, 'en');
    await insertUser(EMPTY, 'th');
    await insertUser(SCAN_USER, 'en');

    await insertCampaign({
      id: cid(1),
      category: 'service',
      path: '/wallet',
      copy: {
        en: { title: 'EN title 1', body: 'EN body 1' },
        th: { title: 'TH title 1', body: 'TH body 1', cta_label: 'เปิด' },
      },
    });
    await insertCampaign({
      id: cid(2),
      category: 'promotional',
      path: '/wallet',
      expires_at: '2026-12-01T00:00:00.000Z',
      copy: {
        en: { title: 'EN title 2', body: 'EN body 2' },
        th: { title: 'TH title 2', body: 'TH body 2', cta_label: 'เปิด' },
      },
    });
    await insertCampaign({
      id: cid(3),
      category: 'service',
      retracted_at: '2026-11-14T00:00:00.000Z',
      copy: {
        en: { title: 'Retracted', body: 'Retracted' },
        th: { title: 'Retracted', body: 'Retracted' },
      },
    });
    await insertCampaign({
      id: cid(5),
      category: 'service',
      expires_at: '2026-11-13T05:00:00.000Z',
      copy: {
        en: { title: 'EN title 5', body: 'EN body 5' },
        th: { title: 'TH title 5', body: 'TH body 5' },
      },
    });
    await insertCampaign({
      id: cid(8),
      category: 'service',
      copy: {
        en: { title: 'Only EN', body: 'Only EN body' },
      },
    });
    await insertCampaign({
      id: cid(10),
      category: 'service',
      copy: {
        en: { title: 'EN title 10', body: 'EN body 10' },
        th: { title: 'TH title 10', body: 'TH body 10' },
      },
    });

    // MEMBER inbox items (note cid(6) has no campaign row)
    await insertInboxItem(
      iid('65b2', 1),
      MEMBER,
      cid(1),
      new Date('2026-11-01T10:00:00.000Z'),
    );
    await insertInboxItem(
      iid('65b2', 2),
      MEMBER,
      cid(2),
      new Date('2026-11-02T10:00:00.000Z'),
    );
    await insertInboxItem(
      iid('65b2', 3),
      MEMBER,
      cid(3),
      new Date('2026-11-03T10:00:00.000Z'),
    );
    await insertInboxItem(
      iid('65b2', 5),
      MEMBER,
      cid(5),
      new Date('2026-11-05T10:00:00.000Z'),
    );
    await insertInboxItem(
      iid('65b2', 6),
      MEMBER,
      cid(6),
      new Date('2026-11-06T10:00:00.000Z'),
    );
    await insertInboxItem(
      iid('65b2', 8),
      MEMBER,
      cid(8),
      new Date('2026-11-07T10:00:00.000Z'),
    );
    await insertInboxItem(
      iid('65b2', 10),
      MEMBER,
      cid(10),
      new Date('2026-11-09T10:00:00.000Z'),
    );

    // OTHER inbox item
    await insertInboxItem(
      iid('65b2', 99),
      OTHER,
      cid(1),
      new Date('2026-11-12T10:00:00.000Z'),
    );

    // SCAN_USER: 240 retracted rows + 5 live rows (one retracted campaign per item to satisfy uniq_campaign_inbox_item)
    for (let i = 0; i < 240; i += 1) {
      const retractedCid = `65b400000${String(i).padStart(3, '0')}000000000000`;
      await insertCampaign({
        id: retractedCid,
        category: 'service',
        retracted_at: '2026-11-14T00:00:00.000Z',
        copy: {
          en: { title: 'Retracted', body: 'Retracted' },
          th: { title: 'Retracted', body: 'Retracted' },
        },
      });
      await insertInboxItem(
        iid('65b3', i),
        SCAN_USER,
        retractedCid,
        new Date(Date.UTC(2026, 10, 14, 0, 0, 0) - i * 60_000),
      );
    }
    for (let k = 1; k <= 5; k += 1) {
      const c = cid(400 + k);
      await insertCampaign({
        id: c,
        category: 'service',
        copy: {
          en: { title: `EN title ${400 + k}`, body: `EN body ${400 + k}` },
        },
      });
      await insertInboxItem(
        iid('65b3', 400 + k),
        SCAN_USER,
        c,
        new Date(Date.UTC(2026, 10, 10, 0, 0, 0) - (k - 1) * 60_000),
      );
    }
  }

  async function snapshotCursors(): Promise<unknown[]> {
    const res = await pool.query<{
      user_id: string;
      read_through_at: Date;
      created_at: Date | null;
      updated_at: Date | null;
    }>(
      `SELECT user_id, read_through_at, created_at, updated_at
       FROM "${SCHEMA}".campaign_inbox_cursors
       ORDER BY user_id COLLATE "C" ASC`,
    );
    return res.rows.map((r) => ({
      user_id: r.user_id,
      __v: 0,
      createdAt: (r.created_at ?? NOW).toISOString(),
      read_through_at: r.read_through_at.toISOString(),
      updatedAt: (r.updated_at ?? NOW).toISOString(),
    }));
  }

  async function replay(name: string, req: RecordedRequest): Promise<void> {
    const fileName = `${name}.json`;
    replayed.add(fileName);

    const method = req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const call = request(app.getHttpServer())[method](req.path);
    const res = await (req.body === undefined
      ? call
      : call.send(req.body as object));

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
      readFileSync(path.join(RECORDINGS_DIR, fileName), 'utf8'),
    ) as {
      request: RecordedRequest;
      response: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      };
      effects: { cursors: unknown[] };
    };

    expect(req).toStrictEqual(recorded.request);
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(res.text).toBe(
      json ? JSON.stringify(recorded.response.body) : recorded.response.body,
    );
    expect(await snapshotCursors()).toStrictEqual(recorded.effects.cursors);
  }

  it('01 list default th', async () => {
    currentSub = MEMBER;
    await replay('01-list-default-th', {
      method: 'GET',
      path: '/notifications/updates',
    });
  });

  it('02 list limit 2 page 1', async () => {
    currentSub = MEMBER;
    await replay('02-list-limit-2-page-1', {
      method: 'GET',
      path: '/notifications/updates?limit=2',
    });
  });

  it('03 list limit 2 page 2', async () => {
    currentSub = MEMBER;
    await replay('03-list-limit-2-page-2', {
      method: 'GET',
      path: '/notifications/updates?limit=2&cursor=MTc5NDA0NTYwMDAwMDo2NWIyMDAwMDAwMDgwMDAwMDAwMDAwMDA',
    });
  });

  it('04 list locale en', async () => {
    currentSub = MEMBER;
    await replay('04-list-locale-en', {
      method: 'GET',
      path: '/notifications/updates?locale=en',
    });
  });

  it('05 list member without user row', async () => {
    currentSub = NO_USER;
    await replay('05-list-member-without-user-row', {
      method: 'GET',
      path: '/notifications/updates',
    });
  });

  it('06 list member with no rows', async () => {
    currentSub = EMPTY;
    await replay('06-list-member-with-no-rows', {
      method: 'GET',
      path: '/notifications/updates',
    });
  });

  it('07 list other member sees only own row', async () => {
    currentSub = OTHER;
    await replay('07-list-other-member-sees-only-own-row', {
      method: 'GET',
      path: '/notifications/updates',
    });
  });

  it('08 list subject not an object id', async () => {
    currentSub = 'not-an-object-id';
    await replay('08-list-subject-not-an-object-id', {
      method: 'GET',
      path: '/notifications/updates',
    });
  });

  it('09 list forged cursor refused', async () => {
    currentSub = MEMBER;
    await replay('09-list-forged-cursor-refused', {
      method: 'GET',
      path: '/notifications/updates?cursor=not-a-cursor',
    });
  });

  it('10 list limit zero refused', async () => {
    currentSub = MEMBER;
    await replay('10-list-limit-zero-refused', {
      method: 'GET',
      path: '/notifications/updates?limit=0',
    });
  });

  it('11 list unknown query refused', async () => {
    currentSub = MEMBER;
    await replay('11-list-unknown-query-refused', {
      method: 'GET',
      path: '/notifications/updates?member=x',
    });
  });

  it('12 list scan stops after four rounds', async () => {
    currentSub = SCAN_USER;
    await replay('12-list-scan-stops-after-four-rounds', {
      method: 'GET',
      path: '/notifications/updates',
    });
  });

  it('13 list scan resumed', async () => {
    currentSub = SCAN_USER;
    await replay('13-list-scan-resumed', {
      method: 'GET',
      path: '/notifications/updates?cursor=MTc5NDYwMDA2MDAwMDo2NWIzMDAwMDAyMzkwMDAwMDAwMDAwMDA',
    });
  });

  it('14 summary before any read', async () => {
    currentSub = MEMBER;
    await replay('14-summary-before-any-read', {
      method: 'GET',
      path: '/notifications/updates/summary',
    });
  });

  it('15 summary member with no rows', async () => {
    currentSub = EMPTY;
    await replay('15-summary-member-with-no-rows', {
      method: 'GET',
      path: '/notifications/updates/summary',
    });
  });

  it('16 one own update', async () => {
    currentSub = MEMBER;
    await replay('16-one-own-update', {
      method: 'GET',
      path: `/notifications/updates/${cid(1)}`,
    });
  });

  it('17 one expired update', async () => {
    currentSub = MEMBER;
    await replay('17-one-expired-update', {
      method: 'GET',
      path: `/notifications/updates/${cid(5)}?locale=en`,
    });
  });

  it('18 one update of another member refused', async () => {
    currentSub = EMPTY;
    await replay('18-one-update-of-another-member-refused', {
      method: 'GET',
      path: `/notifications/updates/${cid(1)}`,
    });
  });

  it('19 one update deleted after delivery refused', async () => {
    currentSub = MEMBER;
    await replay('19-one-update-deleted-after-delivery-refused', {
      method: 'GET',
      path: `/notifications/updates/${cid(6)}`,
    });
  });

  it('20 one retracted update refused', async () => {
    currentSub = MEMBER;
    await replay('20-one-retracted-update-refused', {
      method: 'GET',
      path: `/notifications/updates/${cid(3)}`,
    });
  });

  it('21 one malformed id refused', async () => {
    currentSub = MEMBER;
    await replay('21-one-malformed-id-refused', {
      method: 'GET',
      path: '/notifications/updates/not-an-id',
    });
  });

  it('22 read first use creates the cursor', async () => {
    currentSub = MEMBER;
    await replay('22-read-first-use-creates-the-cursor', {
      method: 'POST',
      path: '/notifications/updates/read',
      body: { through_sent_at: '2026-11-04T10:00:00.000Z' },
    });
  });

  it('23 summary after read', async () => {
    currentSub = MEMBER;
    await replay('23-summary-after-read', {
      method: 'GET',
      path: '/notifications/updates/summary',
    });
  });

  it('24 read older time moves nothing', async () => {
    currentSub = MEMBER;
    await replay('24-read-older-time-moves-nothing', {
      method: 'POST',
      path: '/notifications/updates/read',
      body: { through_sent_at: '2026-11-01T00:00:00.000Z' },
    });
  });

  it('25 read forward', async () => {
    currentSub = MEMBER;
    await replay('25-read-forward', {
      method: 'POST',
      path: '/notifications/updates/read',
      body: { through_sent_at: '2026-11-07T10:00:00.000Z' },
    });
  });

  it('26 read future time clamped to now', async () => {
    currentSub = MEMBER;
    await replay('26-read-future-time-clamped-to-now', {
      method: 'POST',
      path: '/notifications/updates/read',
      body: { through_sent_at: '2030-01-01T00:00:00.000Z' },
    });
  });

  it('27 summary everything read', async () => {
    currentSub = MEMBER;
    await replay('27-summary-everything-read', {
      method: 'GET',
      path: '/notifications/updates/summary',
    });
  });

  it('28 read another member first use', async () => {
    currentSub = OTHER;
    await replay('28-read-another-member-first-use', {
      method: 'POST',
      path: '/notifications/updates/read',
      body: { through_sent_at: '2026-11-12T10:00:00.000Z' },
    });
  });

  it('29 read subject not an object id', async () => {
    currentSub = 'not-an-object-id';
    await replay('29-read-subject-not-an-object-id', {
      method: 'POST',
      path: '/notifications/updates/read',
      body: { through_sent_at: '2026-11-12T10:00:00.000Z' },
    });
  });

  it('30 read not a time refused', async () => {
    currentSub = MEMBER;
    await replay('30-read-not-a-time-refused', {
      method: 'POST',
      path: '/notifications/updates/read',
      body: { through_sent_at: 'yesterday' },
    });
  });

  it('31 read missing body refused', async () => {
    currentSub = MEMBER;
    await replay('31-read-missing-body-refused', {
      method: 'POST',
      path: '/notifications/updates/read',
      body: {},
    });
  });

  it('32 feed switched off', async () => {
    process.env.CAMPAIGN_INBOX_ENABLED = '0';
    try {
      currentSub = MEMBER;
      await replay('32-feed-switched-off', {
        method: 'GET',
        path: '/notifications/updates',
      });
    } finally {
      process.env.CAMPAIGN_INBOX_ENABLED = '1';
    }
  });
});
