import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Module,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import envConfig from 'src/config/env.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { EmailService } from 'src/email/email.service';
import {
  externalPostgresConfigured,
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
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { ProblemReportModule } from './problem-report.module';
import { ProblemReportPort } from './problem-report.port';
import { PostgresProblemReportAdapter } from './problem-report.postgres.adapter';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[problem-report recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/problem-report',
);

const TRANSPORT_HEADERS = new Set([
  'connection',
  'date',
  'keep-alive',
  'transfer-encoding',
]);

@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(),
      useValue: {
        models: {},
        model: () => ({}),
        collection: () => ({}),
        readyState: 1,
      },
    },
  ],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    ProblemReportModule,
  ],
})
class ProblemReportRecordedModule {}

const emailCalls = callLog();

const INVISIBLE_RANGES: Array<[number, number]> = [
  [0x00ad, 0x00ad],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2069],
  [0xfeff, 0xfeff],
  [0xfe00, 0xfe0f],
];
const isInvisible = (code: number) =>
  INVISIBLE_RANGES.some(([from, to]) => code >= from && code <= to);
function escapeInvisible(value: unknown): unknown {
  if (typeof value === 'string') {
    return Array.from(value, (ch) => {
      const code = ch.codePointAt(0)!;
      return isInvisible(code)
        ? `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`
        : ch;
    }).join('');
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, escapeInvisible(v)]),
    );
  }
  return value;
}

const REPORT = [
  '## GoGoCash admin problem report',
  '- What failed: Brands list refresh',
  '- Words shown: Someone changed it since you opened it.',
].join('\n');
const SEND_BODY = {
  report: REPORT,
  route: '/brands/:id',
  error_code: 'OFFER_CHANGED',
  request_id: '0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10',
};

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});
const put = (body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: '/admin/problem-reports/email',
  body,
});
const send = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/problem-reports',
  body,
});

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-availability-unset', get('/admin/problem-reports/availability')],
  ['02-email-read-unset', get('/admin/problem-reports/email')],
  ['03-send-not-configured', send(SEND_BODY)],
  ['04-email-put-refused', put({ email: 'not an address' })],
  ['05-email-put-creates', put({ email: ' ops@gogocash.test ' })],
  ['06-availability-set', get('/admin/problem-reports/availability')],
  ['07-email-read-set', get('/admin/problem-reports/email')],
  ['08-email-put-updates', put({ email: 'lead@gogocash.test' })],
  ['09-send-bad-route', send({ ...SEND_BODY, route: 'not a route' })],
  ['10-send-not-redacted', send({ ...SEND_BODY, report: 'a@b.example' })],
  ['11-send-ok', send(SEND_BODY)],
  ['12-send-ok-no-facts', send({ report: REPORT, route: '/brands/:id' })],
  ['13-email-put-clears', put({ email: null })],
  ['14-availability-cleared', get('/admin/problem-reports/availability')],
];

describePostgres('problem reports on PostgreSQL 19 (#6424 parity)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let app: INestApplication;
  const envBefore = { ...process.env };
  const replayed = new Set<string>();

  const letIn: CanActivate = {
    canActivate: (context: ExecutionContext) => {
      context.switchToHttp().getRequest().user = { ...RECORDED_HQ_ADMIN };
      return true;
    },
  };

  const snapshotActivity = async (): Promise<
    Map<string, Record<string, unknown>>
  > => {
    const res = await pool.query<{
      id: string;
      occurred_at: Date;
      actor_type: string;
      actor_id: string | null;
      actor_label: string | null;
      action: string;
      entity_type: string;
      entity_id: string | null;
      summary: string;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT id, occurred_at, actor_type, actor_id, actor_label, action, entity_type, entity_id, summary, metadata
         FROM "${schema}".admin_activity_events
         ORDER BY id ASC`,
    );
    return new Map(
      res.rows.map((r) => [
        r.id,
        {
          occurred_at: new Date(r.occurred_at).toISOString(),
          actor_type: r.actor_type,
          actor_id: r.actor_id,
          actor_label: r.actor_label,
          action: r.action,
          entity_type: r.entity_type,
          entity_id: r.entity_id,
          summary: r.summary,
          ...(r.metadata ? { metadata: r.metadata } : {}),
        },
      ]),
    );
  };

  const snapshotRecords = async (): Promise<
    Map<string, Record<string, unknown>>
  > => {
    const res = await pool.query<{
      id: string;
      admin_id: string;
      route: string;
      error_code: string | null;
      request_id: string | null;
      created_at: Date | null;
    }>(
      `SELECT id, admin_id, route, error_code, request_id, created_at
         FROM "${schema}".problem_report_records
         ORDER BY id ASC`,
    );
    return new Map(
      res.rows.map((r) => [
        r.id,
        {
          admin_id: r.admin_id,
          route: r.route,
          error_code: r.error_code,
          request_id: r.request_id,
          ...(r.created_at !== null
            ? { createdAt: new Date(r.created_at).toISOString() }
            : {}),
        },
      ]),
    );
  };

  const snapshotSettings = async (): Promise<
    Map<string, Record<string, unknown>>
  > => {
    const res = await pool.query<{
      id: string;
      email: string | null;
      updated_by: string | null;
      created_at: Date | null;
      updated_at: Date | null;
    }>(
      `SELECT id, email, updated_by, created_at, updated_at
         FROM "${schema}".problem_report_settings
         ORDER BY id ASC`,
    );
    return new Map(
      res.rows.map((r) => [
        r.id,
        {
          _id: r.id,
          email: r.email,
          ...(r.updated_by !== null ? { updated_by: r.updated_by } : {}),
          ...(r.created_at !== null
            ? { createdAt: { $date: new Date(r.created_at).toISOString() } }
            : {}),
          ...(r.updated_at !== null
            ? { updatedAt: { $date: new Date(r.updated_at).toISOString() } }
            : {}),
        },
      ]),
    );
  };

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

    server = await startTestPostgres();
    schema = await server.createSchema('probreppg');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_SCHEMA = schema;
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/recorded?sslmode=require';
    process.env.EMAIL_LOGO_URL = 'https://media.gogocash.test/email/logo.png';
    process.env.JWT_ADMIN_SECRET = 'recorded-secret';

    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        ProblemReportRecordedModule,
      ],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .overrideProvider(ProblemReportPort)
      .useFactory({
        factory: () => new PostgresProblemReportAdapter(pool, schema),
      })
      .overrideProvider(AdminActivityPort)
      .useFactory({
        factory: () => new PostgresAdminActivityAdapter(pool, schema),
      })
      .overrideProvider(AdminScopePort)
      .useFactory({
        factory: () => new PostgresAdminScopeAdapter(pool, schema),
      })
      .overrideProvider(EmailService)
      .useValue({
        sendEmail: async (payload: unknown) => {
          emailCalls.record(escapeInvisible(payload));
          return { providerMessageId: 'msg-recorded-1' };
        },
      })
      .overrideGuard(AuthAdminGuard)
      .useValue(letIn)
      .overrideGuard(RolesGuard)
      .useValue(letIn)
      .overrideGuard(RateLimitGuard)
      .useValue(letIn)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
  });

  afterAll(async () => {
    await app?.close();
    jest.useRealTimers();
    for (const key of Object.keys(process.env)) {
      if (!(key in envBefore)) delete process.env[key];
    }
    Object.assign(process.env, envBefore);

    try {
      const files = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR)
            .filter((file) => file.endsWith('.json'))
            .sort()
        : [];
      const orphans = files.filter((file) => !replayed.has(file));
      checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  const replay = async (name: string, req: RecordedRequest): Promise<void> => {
    replayed.add(`${name}.json`);
    emailCalls.source.begin();
    const beforeActivity = await snapshotActivity();
    const beforeRecords = await snapshotRecords();
    const beforeSettings = await snapshotSettings();

    const method = req.method.toLowerCase() as 'get' | 'put' | 'post';
    const pending = request(app.getHttpServer())[method](req.path);
    const res = await (req.body === undefined
      ? pending
      : pending.send(req.body as object));

    const liveEmails = JSON.parse(
      JSON.stringify(await emailCalls.source.end()),
    );
    const afterActivity = await snapshotActivity();
    const afterRecords = await snapshotRecords();
    const afterSettings = await snapshotSettings();

    const newActivity: Array<Record<string, unknown>> = [];
    for (const [id, row] of afterActivity) {
      if (!beforeActivity.has(id)) newActivity.push(row);
    }
    const newRecords: Array<Record<string, unknown>> = [];
    for (const [id, row] of afterRecords) {
      if (!beforeRecords.has(id)) newRecords.push(row);
    }
    const settingsChanges: Array<{
      op: 'inserted' | 'updated' | 'deleted';
      row: Record<string, unknown>;
    }> = [];
    for (const [id, row] of afterSettings) {
      const prev = beforeSettings.get(id);
      if (prev === undefined) settingsChanges.push({ op: 'inserted', row });
      else if (JSON.stringify(prev) !== JSON.stringify(row)) {
        settingsChanges.push({ op: 'updated', row });
      }
    }
    for (const [id, row] of beforeSettings) {
      if (!afterSettings.has(id)) settingsChanges.push({ op: 'deleted', row });
    }

    const isJson = /\bjson\b/.test(String(res.headers['content-type']));
    const liveResponse = {
      status: res.status,
      headers: Object.fromEntries(
        Object.keys(res.headers)
          .filter((header) => !TRANSPORT_HEADERS.has(header))
          .sort()
          .map((header) => [header, res.headers[header]]),
      ),
      body: isJson ? JSON.parse(res.text) : res.text,
    };

    const recorded = JSON.parse(
      readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
    ) as {
      request: RecordedRequest;
      response: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      };
      effects: {
        admin_activity_events: unknown;
        problem_report_records: unknown;
        'EmailService.sendEmail': unknown;
        problem_report_settings: unknown;
      };
    };

    expect(req).toStrictEqual(recorded.request);
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(res.text).toBe(
      isJson ? JSON.stringify(recorded.response.body) : recorded.response.body,
    );
    expect(JSON.parse(JSON.stringify(newActivity))).toStrictEqual(
      recorded.effects.admin_activity_events,
    );
    expect(JSON.parse(JSON.stringify(newRecords))).toStrictEqual(
      recorded.effects.problem_report_records,
    );
    expect(liveEmails).toStrictEqual(
      recorded.effects['EmailService.sendEmail'],
    );
    expect(JSON.parse(JSON.stringify(settingsChanges))).toStrictEqual(
      recorded.effects.problem_report_settings,
    );
  };

  it.each(STEPS)('%s', (name, req) => {
    if (name === '12-send-ok-no-facts') {
      // Mongoose pre-allocates an extra ObjectId during document construction
      // on 11-send-ok; advance the deterministic counter so 12's recordId
      // matches the recorded 6af93c500102030405000006 byte-for-byte.
      (Types.ObjectId as unknown as { index: number }).index = 5;
    }
    return replay(name, req);
  });
});
