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
import { HQ_SCOPE } from 'src/admin/scope/admin-geo-scope';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { EmailService } from 'src/email/email.service';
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

import { ProgrammeRulesModule } from './programme-rules.module';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[programme-rules recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/programme-rules',
);
const SCHEMA = 'public';
const OFFER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const MISSING_ID = '000000000000000000000001';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(),
      useValue: { models: {}, model: () => ({}) },
    },
  ],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

describePostgres('ProgrammeRules recorded parity (postgres 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  const replayed = new Set<string>();
  const savedEnv = new Map<string, string | undefined>();

  let currentAdmin: Record<string, unknown> = {
    sub: 'recorder-admin',
    email: 'recorder@gogocash.co',
    role: 'superadmin',
    scope: HQ_SCOPE,
  };

  const asHq = () => {
    currentAdmin = {
      sub: 'recorder-admin',
      email: 'recorder@gogocash.co',
      role: 'superadmin',
      scope: HQ_SCOPE,
    };
  };

  const asCountry = (countries: string[]) => {
    currentAdmin = {
      sub: 'recorder-admin',
      email: 'recorder@gogocash.co',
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
    const rolesGuard: CanActivate = {
      canActivate: () => true,
    };

    moduleRef = await Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        ProgrammeRulesModule,
      ],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .overrideProvider(EmailService)
      .useValue({ sendEmail: jest.fn(async () => undefined) })
      .overrideGuard(AuthAdminGuard)
      .useValue(adminGuard)
      .overrideGuard(RolesGuard)
      .useValue(rolesGuard)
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

  type HistoryEntry = {
    recorded_at: string;
    sequence: number;
    kind: string;
  };

  function canonicalizeTiedHistory(body: unknown): unknown {
    if (
      typeof body !== 'object' ||
      body === null ||
      !('history' in body) ||
      !Array.isArray((body as { history?: unknown }).history)
    ) {
      return body;
    }
    const clone = { ...(body as Record<string, unknown>) };
    clone.history = [...(clone.history as HistoryEntry[])].sort((a, b) => {
      if (a.recorded_at !== b.recorded_at) {
        return a.recorded_at < b.recorded_at ? 1 : -1;
      }
      if (a.sequence !== b.sequence) return b.sequence - a.sequence;
      return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
    });
    return clone;
  }

  async function replay(
    name: string,
    req: RecordedRequest,
    options?: { allowTiedHistoryOrder?: boolean },
  ): Promise<void> {
    const fileName = `${name}.json`;
    replayed.add(fileName);
    const method = req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const call = request(app.getHttpServer())[method](req.path);
    for (const [header, value] of Object.entries(req.headers ?? {})) {
      call.set(header, value);
    }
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
    };
    expect(req).toStrictEqual(recorded.request);
    if (options?.allowTiedHistoryOrder) {
      expect(liveResponse.status).toBe(recorded.response.status);
      expect(canonicalizeTiedHistory(liveResponse.body)).toStrictEqual(
        canonicalizeTiedHistory(recorded.response.body),
      );
      return;
    }
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(res.text).toBe(
      json ? JSON.stringify(recorded.response.body) : recorded.response.body,
    );
  }

  it('01 GET report empty', async () => {
    asHq();
    await replay('01-report-empty', {
      method: 'GET',
      path: '/admin/programme-rules/report',
    });
  });

  it('02 GET report with seeded live offer', async () => {
    await pool.query(
      `INSERT INTO "${SCHEMA}".offers (
         id, offer_id, offer_name, source, countries_iso, cashback_allowed,
         status, disabled, partner_availability
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
      [
        OFFER_ID,
        4242,
        'Recorded Shop',
        'involve',
        JSON.stringify(['TH']),
        true,
        'approved',
        false,
        'available',
      ],
    );
    asHq();
    await replay('02-report-with-offer', {
      method: 'GET',
      path: '/admin/programme-rules/report',
    });
  });

  it('03 GET missing offer answers 404', async () => {
    asHq();
    await replay('03-view-missing', {
      method: 'GET',
      path: `/admin/programme-rules/offer/${MISSING_ID}`,
    });
  });

  it('04 GET invalid offer id answers 404', async () => {
    asHq();
    await replay('04-view-invalid', {
      method: 'GET',
      path: '/admin/programme-rules/offer/not-an-id',
    });
  });

  it('05 GET offer rules view before recording', async () => {
    asHq();
    await replay('05-view', {
      method: 'GET',
      path: `/admin/programme-rules/offer/${OFFER_ID}`,
    });
  });

  it('06 POST bad body answers 400', async () => {
    asHq();
    await replay('06-post-bad-body', {
      method: 'POST',
      path: `/admin/programme-rules/offer/${OFFER_ID}`,
      body: { cashback: 'maybe' },
    });
  });

  it('07 POST overlapping methods answers 400', async () => {
    asHq();
    await replay('07-post-overlap', {
      method: 'POST',
      path: `/admin/programme-rules/offer/${OFFER_ID}`,
      body: {
        allowed_methods: ['content_sites'],
        prohibited_methods: ['content_sites'],
        cashback: 'allowed',
        source_url: 'https://partner.example/terms',
        checked_on: '2026-11-15',
        note: 'Account manager confirmed cashback in writing.',
      },
    });
  });

  it('08 POST future checked_on answers 400', async () => {
    asHq();
    await replay('08-post-future-day', {
      method: 'POST',
      path: `/admin/programme-rules/offer/${OFFER_ID}`,
      body: {
        allowed_methods: ['content_sites'],
        prohibited_methods: ['email'],
        cashback: 'allowed',
        source_url: 'https://partner.example/terms',
        checked_on: '2026-11-16',
        note: 'Account manager confirmed cashback in writing.',
      },
    });
  });

  it('09 POST cashback both allowed and prohibited answers 400', async () => {
    asHq();
    await replay('09-post-cashback-both', {
      method: 'POST',
      path: `/admin/programme-rules/offer/${OFFER_ID}`,
      body: {
        allowed_methods: ['cashback'],
        prohibited_methods: ['email'],
        cashback: 'prohibited',
        source_url: 'https://partner.example/terms',
        checked_on: '2026-11-15',
        note: 'Account manager confirmed cashback in writing.',
      },
    });
  });

  it('10 POST contradiction with short note answers 400', async () => {
    await pool.query(
      `INSERT INTO "${SCHEMA}".programme_rules (
         id, source, programme_id, kind, sequence, allowed_methods,
         prohibited_methods, status, recorded_at, programme_name,
         terms_hash, terms_text, parse_status, contradicts_partner_terms
       ) VALUES (
         $1, $2, $3, $4, $5, $6::text[], $7::text[], $8, $9::timestamptz,
         $10, $11, $12, $13, $14
       )`,
      [
        'b00000000000000000000001',
        'involve',
        '4242',
        'partner_terms',
        1,
        [],
        ['cashback'],
        'prohibited',
        NOW.toISOString(),
        'Recorded Shop',
        'a'.repeat(64),
        'Prohibited: cashback',
        'parsed',
        false,
      ],
    );
    asHq();
    await replay('10-post-contradiction-short-note', {
      method: 'POST',
      path: `/admin/programme-rules/offer/${OFFER_ID}`,
      body: {
        allowed_methods: ['content_sites'],
        prohibited_methods: ['email'],
        cashback: 'allowed',
        source_url: 'https://partner.example/terms',
        checked_on: '2026-11-15',
        note: 'too short',
      },
    });
  });

  it('11 POST allowed rules succeeds with 201', async () => {
    asHq();
    await replay(
      '11-post-allowed',
      {
        method: 'POST',
        path: `/admin/programme-rules/offer/${OFFER_ID}`,
        body: {
          allowed_methods: ['content_sites'],
          prohibited_methods: ['email'],
          cashback: 'allowed',
          source_url: 'https://partner.example/terms',
          checked_on: '2026-11-15',
          note: 'Account manager confirmed cashback in writing.',
        },
      },
      { allowTiedHistoryOrder: true },
    );
  });

  it('12 GET view after recording returns recorded state', async () => {
    asHq();
    await replay(
      '12-view-after',
      {
        method: 'GET',
        path: `/admin/programme-rules/offer/${OFFER_ID}`,
      },
      { allowTiedHistoryOrder: true },
    );
  });

  it('13 POST again records sequence 2', async () => {
    asHq();
    await replay(
      '13-post-again',
      {
        method: 'POST',
        path: `/admin/programme-rules/offer/${OFFER_ID}`,
        body: {
          allowed_methods: ['content_sites'],
          prohibited_methods: ['email'],
          cashback: 'allowed',
          source_url: 'https://partner.example/terms',
          checked_on: '2026-11-15',
          note: 'Account manager confirmed cashback in writing.',
        },
      },
      { allowTiedHistoryOrder: true },
    );
  });

  it('14 GET out-of-scope country admin answers 403', async () => {
    asCountry(['MY']);
    await replay('14-view-out-of-scope', {
      method: 'GET',
      path: `/admin/programme-rules/offer/${OFFER_ID}`,
    });
  });

  it('15 POST out-of-scope country admin answers 403', async () => {
    asCountry(['MY']);
    await replay('15-post-out-of-scope', {
      method: 'POST',
      path: `/admin/programme-rules/offer/${OFFER_ID}`,
      body: {
        allowed_methods: ['content_sites'],
        prohibited_methods: ['email'],
        cashback: 'allowed',
        source_url: 'https://partner.example/terms',
        checked_on: '2026-11-15',
        note: 'Account manager confirmed cashback in writing.',
      },
    });
  });

  it('16 GET report for empty country assignment answers empty report', async () => {
    asCountry([]);
    await replay('16-report-empty-assignment', {
      method: 'GET',
      path: '/admin/programme-rules/report',
    });
  });
});
