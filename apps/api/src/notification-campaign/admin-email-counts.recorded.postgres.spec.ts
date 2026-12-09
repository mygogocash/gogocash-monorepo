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
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_SCOPE } from 'src/admin/scope/admin-geo-scope';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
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
    `[admin-email-counts recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/admin-email-counts',
);
const SCHEMA = 'public';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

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

describePostgres('AdminEmailCounts recorded parity (postgres 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  const replayed = new Set<string>();
  const savedEnv = new Map<string, string | undefined>();

  let currentAdmin: Record<string, unknown> = {
    sub: 'counts-admin',
    email: 'counts@gogocash.co',
    role: 'superadmin',
    scope: HQ_SCOPE,
  };

  const asCountry = (countries: string[]) => {
    currentAdmin = {
      sub: 'counts-admin',
      email: 'counts@gogocash.co',
      role: 'admin',
      scope: { kind: 'country', countryCodes: countries },
    };
  };

  const asHq = () => {
    currentAdmin = {
      sub: 'counts-admin',
      email: 'counts@gogocash.co',
      role: 'superadmin',
      scope: HQ_SCOPE,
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
    const allowGuard: CanActivate = {
      canActivate: () => true,
    };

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
      .overrideGuard(AuthAdminGuard)
      .useValue(adminGuard)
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

  async function seedLedgerRows(): Promise<void> {
    const userId = new Types.ObjectId().toHexString();
    let seq = 0;
    const insertMember = async (
      eventKey: string,
      channel: string,
      status: string,
      createdAt: string,
      opts: { sentAt?: string; errorKind?: string } = {},
    ) => {
      seq += 1;
      await pool.query(
        `INSERT INTO "${SCHEMA}".notification_deliveries (
           id, user_id, event_key, channel, idempotency_key, status,
           sent_at, provider_error_kind, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7::timestamptz, $8, $9::timestamptz, $9::timestamptz
         )`,
        [
          new Types.ObjectId().toHexString(),
          userId,
          eventKey,
          channel,
          `idem-${seq}`,
          status,
          opts.sentAt ?? null,
          opts.errorKind ?? null,
          createdAt,
        ],
      );
    };

    const insertOps = async (
      eventKey: string,
      channel: string,
      status: string,
      createdAt: string,
      opts: { sentAt?: string; errorKind?: string } = {},
    ) => {
      seq += 1;
      await pool.query(
        `INSERT INTO "${SCHEMA}".ops_alert_deliveries (
           event_key, recipient, channel, idempotency_key, status,
           sent_at, provider_error_kind, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6::timestamptz, $7, $8::timestamptz, $8::timestamptz
         )`,
        [
          eventKey,
          'ops@gogocash.co',
          channel,
          `ops-idem-${seq}`,
          status,
          opts.sentAt ?? null,
          opts.errorKind ?? null,
          createdAt,
        ],
      );
    };

    const insertSkip = async (
      day: string,
      eventKey: string,
      channel: string,
      reason: string,
      count: number,
    ) => {
      await pool.query(
        `INSERT INTO "${SCHEMA}".notification_skip_counts (
           id, day, event_key, channel, reason, count
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          new Types.ObjectId().toHexString(),
          day,
          eventKey,
          channel,
          reason,
          count,
        ],
      );
    };

    // Member rows
    await insertMember(
      'withdrawal.paid',
      'email',
      'sent',
      '2026-11-15T04:59:59.999Z',
      {
        sentAt: '2026-11-15T05:00:02.999Z',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'email',
      'sent',
      '2026-11-10T05:00:00.000Z',
      {
        sentAt: '2026-11-10T05:00:02.000Z',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'email',
      'sent',
      '2026-11-01T05:00:00.000Z',
      {
        sentAt: '2026-11-01T05:00:02.000Z',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'email',
      'failed',
      '2026-11-12T05:00:00.000Z',
      {
        errorKind: 'rate_limited',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'email',
      'failed',
      '2026-11-11T05:00:00.000Z',
      {
        errorKind: 'rate_limited',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'email',
      'failed',
      '2026-11-09T05:00:00.000Z',
      {
        errorKind: 'network',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'email',
      'failed',
      '2026-11-08T05:00:00.000Z',
    );
    await insertMember(
      'withdrawal.paid',
      'email',
      'claimed',
      '2026-11-07T05:00:00.000Z',
    );

    await insertMember(
      'withdrawal.paid',
      'push',
      'sent',
      '2026-10-24T05:00:00.000Z',
      {
        sentAt: '2026-10-24T05:00:03.000Z',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'push',
      'failed',
      '2026-10-24T06:00:00.000Z',
    );

    await insertMember(
      'withdrawal.paid',
      'in_app',
      'sent',
      '2026-10-23T06:00:00.000Z',
      {
        sentAt: '2026-10-23T06:00:03.000Z',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'in_app',
      'sent',
      '2026-10-22T06:00:00.000Z',
      {
        sentAt: '2026-10-22T06:00:03.000Z',
      },
    );
    await insertMember(
      'withdrawal.paid',
      'in_app',
      'sent',
      '2026-10-21T06:00:00.000Z',
      {
        sentAt: '2026-10-21T06:00:03.000Z',
      },
    );

    await insertMember(
      'security.new_sign_in',
      'email',
      'sent',
      '2026-10-30T08:00:00.000Z',
      {
        sentAt: '2026-10-30T08:00:03.000Z',
      },
    );
    await insertMember(
      'account.welcome',
      'email',
      'sent',
      '2026-11-03T08:00:00.000Z',
      {
        sentAt: '2026-11-03T08:00:03.000Z',
      },
    );
    await insertMember(
      'account.welcome',
      'in_app',
      'sent',
      '2026-11-03T08:00:00.000Z',
      {
        sentAt: '2026-11-03T08:00:04.000Z',
      },
    );

    // Ops rows
    await insertOps(
      'ops.withdrawal.sla_due',
      'email',
      'sent',
      '2026-11-05T01:00:00.000Z',
      {
        sentAt: '2026-11-05T01:00:03.000Z',
      },
    );
    await insertOps(
      'ops.withdrawal.sla_due',
      'email',
      'sent',
      '2026-11-04T01:00:00.000Z',
      {
        sentAt: '2026-11-04T01:00:03.000Z',
      },
    );
    await insertOps(
      'ops.withdrawal.sla_due',
      'email',
      'failed',
      '2026-11-03T01:00:00.000Z',
      {
        errorKind: 'rejected',
      },
    );
    await insertOps(
      'ops.withdrawal.sla_due',
      'email',
      'claimed',
      '2026-11-02T01:00:00.000Z',
    );

    // Skip rows
    await insertSkip('2026-10-17', 'withdrawal.paid', 'email', 'opted_out', 5);
    await insertSkip('2026-11-15', 'withdrawal.paid', 'email', 'duplicate', 1);
    await insertSkip('2026-11-15', 'withdrawal.paid', 'push', 'channel_off', 4);
    await insertSkip(
      '2026-11-15',
      'ops.withdrawal.sla_due',
      'email',
      'duplicate',
      5,
    );
  }

  async function replay(name: string, req: RecordedRequest): Promise<void> {
    const fileName = `${name}.json`;
    replayed.add(fileName);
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
      readFileSync(path.join(RECORDINGS_DIR, fileName), 'utf8'),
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

  it('01 country-scoped admin is refused with 403', async () => {
    asCountry(['TH']);
    await replay('01-country-scope-refused', {
      method: 'GET',
      path: '/admin/emails/counts',
    });
  });

  it('02 missing count index refuses with 503', async () => {
    asHq();
    await replay('02-count-index-not-built-refused', {
      method: 'GET',
      path: '/admin/emails/counts',
    });
  });

  it('03 returns counts without skip counter when skip counter unique index is absent', async () => {
    asHq();
    await pool.query(
      `CREATE INDEX IF NOT EXISTS event_key_1_channel_1_createdAt_neg1
       ON "${SCHEMA}".notification_deliveries (event_key, channel, created_at DESC)`,
    );
    await pool.query(
      `DROP INDEX IF EXISTS "${SCHEMA}".notification_skip_count_unique_v1`,
    );
    await seedLedgerRows();
    await replay('03-counts-without-skip-counter', {
      method: 'GET',
      path: '/admin/emails/counts',
    });
  });

  it('04 returns counts with skip counter once unique index exists', async () => {
    asHq();
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS notification_skip_count_unique_v1
       ON "${SCHEMA}".notification_skip_counts (day, event_key, channel, reason)`,
    );
    await replay('04-counts-with-skip-counter', {
      method: 'GET',
      path: '/admin/emails/counts',
    });
  });

  it('05 returns empty window counts when no rows exist', async () => {
    asHq();
    jest.setSystemTime(new Date('2027-06-01T05:00:00.000Z'));
    await replay('05-window-holding-no-rows', {
      method: 'GET',
      path: '/admin/emails/counts',
    });
  });
});
