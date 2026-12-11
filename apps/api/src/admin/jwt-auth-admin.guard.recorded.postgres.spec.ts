import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Controller,
  Get,
  Module,
  Post,
  Req,
  UseGuards,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { AdminMcpRead, AdminMcpWrite } from './admin-mcp-write';
import {
  AdminReadOperation,
  AdminWriteOperation,
  AuthAdminGuard,
} from './jwt-auth-admin.guard';
import { Public } from './public.decorator';
import { Roles } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import {
  fixedId,
  lowId,
  SEEDED_AT,
  signedToken,
  unsignedToken,
} from './testing/admin-identity-recording';
import {
  ADMIN_F6_FORGED_SECRET,
  ADMIN_F6_RECORDED_SECRET,
  ADMIN_F6_TRANSPORT_HEADERS,
  applyEnvOverrides,
  checkF6Replayed,
  installPgQueryHooks,
  markAdminDeep,
  markAdminTokens,
  markAdminTokensInJson,
  startAdminF6Postgres,
  stepClock2099,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from './testing/admin-f6-recording.postgres';
import { AdminGuardAccountsPort } from './user-admin/admin-guard-accounts.port';
import { PostgresAdminGuardAccountsAdapter } from './user-admin/admin-guard-accounts.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[jwt-auth-admin.guard recorded postgres spec] skipped: ${skipReason}`,
  );
}

const DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'admin-auth-guard',
);
const SCHEMA = 'public';

const adminId = (n: number) => fixedId(1, n);
const hex = (n: number) => adminId(n).toHexString();

type ProbeRequest = { user?: unknown };
const echo = (req: ProbeRequest) => ({ user: req.user ?? null });

@Controller('admin/guard-probe')
@UseGuards(AuthAdminGuard)
class GuardProbeController {
  @Get('read')
  read(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @AdminMcpRead()
  @Get('mcp-read')
  mcpRead(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @Post('write')
  write(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @AdminMcpWrite()
  @Post('mcp-write')
  mcpWrite(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @AdminWriteOperation()
  @AdminMcpWrite()
  @Get('declared-write')
  declaredWrite(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @AdminWriteOperation()
  @Get('declared-write-off-the-list')
  declaredWriteOffTheList(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @AdminReadOperation()
  @AdminMcpRead()
  @Post('declared-read')
  declaredRead(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @AdminReadOperation()
  @AdminWriteOperation()
  @AdminMcpRead()
  @Post('declared-both')
  declaredBoth(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @Public()
  @Get('public')
  open(@Req() req: ProbeRequest) {
    return echo(req);
  }

  @UseGuards(RolesGuard)
  @Roles('approver')
  @Get('approver')
  approver(@Req() req: ProbeRequest) {
    return echo(req);
  }
}

@Controller('admin/guard-probe-public')
@Public()
@UseGuards(AuthAdminGuard)
class PublicGuardProbeController {
  @Get()
  open(@Req() req: ProbeRequest) {
    return echo(req);
  }
}

function accessClaims(
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    sub: hex(2),
    typ: 'admin_access',
    session_channel: 'web',
    email: 'admin-2@example.invalid',
    username: 'Synthetic Admin 2',
    role: 'superadmin',
    session_version: 3,
    ...over,
  };
}

const MCP_ON = {
  ADMIN_MCP_SESSION_ENABLED: 'true',
  ADMIN_MCP_SESSION_GENERATION: 'recorded-generation-1',
};
const MCP_WRITES_ON = { ...MCP_ON, ADMIN_MCP_WRITES_ENABLED: 'true' };

const mcpClaims = (over: Record<string, unknown> = {}) =>
  accessClaims({
    session_channel: 'mcp',
    session_generation: 'recorded-generation-1',
    ...over,
  });

function without(
  row: Record<string, unknown>,
  ...keys: string[]
): Record<string, unknown> {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

describePostgres('AuthAdminGuard recorded parity (postgres 19)', () => {
  jest.setTimeout(60_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();
  const logEffect = everyLogEffect();

  beforeAll(async () => {
    pg = await startAdminF6Postgres(SCHEMA, 4);
    pool = pg.pool;

    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
      JWT_ADMIN_SECRET: ADMIN_F6_RECORDED_SECRET,
      ADMIN_MCP_SESSION_ENABLED: undefined,
      ADMIN_MCP_SESSION_GENERATION: undefined,
      ADMIN_MCP_WRITES_ENABLED: undefined,
    });

    @Module({
      imports: [
        JwtModule.registerAsync({
          useFactory: () => ({
            secret: process.env.JWT_ADMIN_SECRET,
            signOptions: { expiresIn: '7d' },
          }),
        }),
      ],
      controllers: [GuardProbeController, PublicGuardProbeController],
      providers: [
        AuthAdminGuard,
        RolesGuard,
        {
          provide: AdminGuardAccountsPort,
          useFactory: () => new PostgresAdminGuardAccountsAdapter(pool, SCHEMA),
        },
      ],
    })
    class GuardProbePgModule {}

    moduleRef = await Test.createTestingModule({
      imports: [GuardProbePgModule],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

    await seedAdmins();
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      checkF6Replayed(DIR, replayed);
    } finally {
      if (app) {
        await app.close();
      } else {
        await moduleRef?.close();
      }
      await pg?.stop();
      restoreEnv?.();
    }
  });

  async function seedAdmins(): Promise<void> {
    const rows: Array<{
      id: string;
      username: string;
      email: string;
      role: string;
      session_version: number | null;
      scope_kind: string | null;
      scope_country_codes: string[] | null;
      extra: Record<string, unknown>;
    }> = [
      {
        id: hex(1),
        username: 'Synthetic Admin 2',
        email: 'admin-2-twin@example.invalid',
        role: 'superadmin',
        session_version: 3,
        scope_kind: 'country',
        scope_country_codes: ['TH'],
        extra: {},
      },
      {
        id: hex(2),
        username: 'Synthetic Admin 2',
        email: 'admin-2@example.invalid',
        role: 'superadmin',
        session_version: 3,
        scope_kind: 'country',
        scope_country_codes: ['TH'],
        extra: {},
      },
      {
        id: hex(3),
        username: 'Synthetic Admin 3',
        email: 'admin-3@example.invalid',
        role: 'viewer',
        session_version: null,
        scope_kind: null,
        scope_country_codes: null,
        extra: {},
      },
      {
        id: hex(4),
        username: 'Synthetic Admin 4',
        email: 'admin-4@example.invalid',
        role: 'viewer',
        session_version: 0,
        scope_kind: 'country',
        scope_country_codes: ['TH'],
        extra: {},
      },
      {
        id: hex(6),
        username: 'Synthetic Admin 6',
        email: 'admin-6@example.invalid',
        role: 'superadmin',
        session_version: null,
        scope_kind: 'country',
        scope_country_codes: ['TH'],
        extra: { session_version: -1 },
      },
      {
        id: hex(7),
        username: 'Synthetic Admin 7',
        email: 'admin-7@example.invalid',
        role: 'superadmin',
        session_version: null,
        scope_kind: 'country',
        scope_country_codes: ['TH'],
        extra: { session_version: 1.5 },
      },
      {
        id: hex(8),
        username: 'Synthetic Admin 8',
        email: 'admin-8@example.invalid',
        role: 'admin',
        session_version: 3,
        scope_kind: 'country',
        scope_country_codes: ['TH'],
        extra: {},
      },
    ];

    for (const r of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_admins (
           id, username, email, password, role, session_version,
           scope_kind, scope_country_codes, extra, created_at, updated_at
         ) VALUES (
           $1, $2, $3, 'not-a-password-hash', $4, $5, $6, $7, $8::jsonb,
           $9::timestamptz, $9::timestamptz
         )`,
        [
          r.id,
          r.username,
          r.email,
          r.role,
          r.session_version,
          r.scope_kind,
          r.scope_country_codes,
          JSON.stringify(r.extra),
          SEEDED_AT.toISOString(),
        ],
      );
    }
  }

  function probe(
    method: 'GET' | 'POST',
    route: string,
    authorization?: string,
  ): RecordedRequest {
    return {
      method,
      path: `/admin/${route}`,
      ...(authorization === undefined ? {} : { headers: { authorization } }),
    };
  }

  const bearer =
    (
      method: 'GET' | 'POST',
      route: string,
      claims: Record<string, unknown>,
      options: Parameters<typeof signedToken>[1] = {},
    ) =>
    () =>
      probe(method, route, `Bearer ${signedToken(claims, options)}`);

  async function runStep(
    name: string,
    makeReq: RecordedRequest | (() => RecordedRequest),
    options: {
      env?: Record<string, string | undefined>;
      hooks?: PgQueryHook[];
    } = {},
  ): Promise<void> {
    const file = `${name}.json`;
    replayed.add(file);
    const recorded = JSON.parse(readFileSync(path.join(DIR, file), 'utf8')) as {
      request: unknown;
      response: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      };
      effects: {
        logs: unknown[];
      };
    };

    jest.useFakeTimers({
      now: stepClock2099(name),
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
      ],
    });
    const undoStepEnv = options.env
      ? applyEnvOverrides(options.env)
      : undefined;
    const undoHooks = options.hooks
      ? installPgQueryHooks(pool, options.hooks)
      : undefined;

    try {
      const req = typeof makeReq === 'function' ? makeReq() : makeReq;
      await logEffect.begin();
      const method = req.method.toLowerCase() as 'get' | 'post';
      const call = request(app.getHttpServer())[method](req.path);
      for (const [h, v] of Object.entries(req.headers ?? {})) {
        call.set(h, v);
      }
      const res = await call;
      const logs = await logEffect.end();

      const isJson = /\bjson\b/.test(String(res.headers['content-type']));
      const text = isJson
        ? markAdminTokensInJson(res.text)
        : markAdminTokens(res.text);
      const body = isJson ? JSON.parse(text) : text;

      expect(markAdminDeep(req)).toStrictEqual(recorded.request);
      expect(res.status).toBe(recorded.response.status);
      for (const [h, v] of Object.entries(recorded.response.headers)) {
        if (ADMIN_F6_TRANSPORT_HEADERS.has(h.toLowerCase())) continue;
        expect(markAdminDeep(res.headers[h.toLowerCase()])).toBe(v);
      }
      expect(body).toStrictEqual(recorded.response.body);
      expect(markAdminDeep(JSON.parse(JSON.stringify(logs)))).toStrictEqual(
        recorded.effects.logs,
      );
    } finally {
      undoHooks?.();
      undoStepEnv?.();
      jest.useRealTimers();
    }
  }

  const step = (
    name: string,
    makeReq: RecordedRequest | (() => RecordedRequest),
    options?: {
      env?: Record<string, string | undefined>;
      hooks?: PgQueryHook[];
    },
  ) => it(name, () => runStep(name, makeReq, options));

  describe('the header and the signature', () => {
    step(
      '100-a-request-with-no-authorization-header-is-refused',
      probe('GET', 'guard-probe/read'),
    );
    step(
      '101-a-basic-authorization-header-is-refused',
      probe('GET', 'guard-probe/read', 'Basic synthetic-credentials'),
    );
    step(
      '102-a-bearer-value-that-is-not-a-token-is-refused',
      probe('GET', 'guard-probe/read', 'Bearer not-a-token'),
    );
    step(
      '103-a-token-signed-with-another-secret-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims(), {
        secret: ADMIN_F6_FORGED_SECRET,
      }),
    );
    step(
      '104-a-token-that-expires-at-the-step-clock-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims(), {
        expiresInSeconds: 0,
      }),
    );
    step(
      '105-a-token-one-second-from-expiry-is-let-in',
      bearer('GET', 'guard-probe/read', accessClaims(), {
        expiresInSeconds: 1,
      }),
    );
    step('106-an-unsigned-token-is-refused', () =>
      probe(
        'GET',
        'guard-probe/read',
        `Bearer ${unsignedToken(accessClaims())}`,
      ),
    );
  });

  describe('the claims', () => {
    step(
      '110-a-token-with-no-type-is-refused',
      bearer('GET', 'guard-probe/read', without(accessClaims(), 'typ')),
    );
    step(
      '111-a-refresh-token-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims({ typ: 'admin_refresh' })),
    );
    step(
      '112-a-token-with-no-channel-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        without(accessClaims(), 'session_channel'),
      ),
    );
    step(
      '113-a-token-of-the-retired-native-channel-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ session_channel: 'native' }),
      ),
    );
    step(
      '114-a-subject-that-is-not-an-admin-id-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ sub: 'recorder-admin' }),
      ),
    );
    step(
      '115-a-twelve-character-subject-is-refused-before-any-read',
      bearer('GET', 'guard-probe/read', accessClaims({ sub: 'recorder-adm' })),
    );
    step(
      '116-a-subject-with-spaces-around-it-is-trimmed',
      bearer('GET', 'guard-probe/read', accessClaims({ sub: ` ${hex(2)} ` })),
    );
    step(
      '117-a-numeric-subject-is-read-as-text',
      bearer('GET', 'guard-probe/read', accessClaims({ sub: 12345 })),
    );
    step(
      '118-a-token-with-no-subject-is-refused',
      bearer('GET', 'guard-probe/read', without(accessClaims(), 'sub')),
    );
  });

  describe('the stored identity', () => {
    step(
      '120-the-stored-identity-is-written-over-the-token-claims',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({
          email: 'old-address@example.invalid',
          username: 'Old Display Name',
          role: 'viewer',
          permissions: ['conversion:manage'],
        }),
      ),
    );
    step(
      '121-an-unknown-admin-below-every-stored-id-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ sub: lowId(1).toHexString() }),
      ),
    );
    step(
      '122-the-admin-lookup-fails',
      bearer('GET', 'guard-probe/read', accessClaims()),
      {
        hooks: [
          {
            match: /FROM[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    step(
      '123-a-token-version-the-admin-moved-past-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims({ session_version: 2 })),
    );
    step(
      '124-a-token-with-no-version-is-let-in-for-a-row-with-none',
      bearer(
        'GET',
        'guard-probe/read',
        without(
          accessClaims({ sub: hex(3), role: 'viewer' }),
          'session_version',
        ),
      ),
    );
    step(
      '125-a-token-with-no-version-is-refused-for-a-row-at-version-three',
      bearer(
        'GET',
        'guard-probe/read',
        without(accessClaims(), 'session_version'),
      ),
    );
    step(
      '126-a-version-sent-as-text-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims({ session_version: '3' })),
    );
    step(
      '127-a-negative-version-on-both-sides-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ sub: hex(6), session_version: -1 }),
      ),
    );
    step(
      '128-a-fractional-version-on-both-sides-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ sub: hex(7), session_version: 1.5 }),
      ),
    );
    step(
      '129-the-stored-role-decides-the-role-gate',
      bearer(
        'GET',
        'guard-probe/approver',
        accessClaims({ sub: hex(4), role: 'superadmin', session_version: 0 }),
      ),
    );
    step(
      '130-a-stored-admin-page-role-passes-the-approver-gate',
      bearer(
        'GET',
        'guard-probe/approver',
        accessClaims({ sub: hex(8), role: 'viewer' }),
      ),
    );
    step(
      '131-a-web-token-may-write',
      bearer('POST', 'guard-probe/write', accessClaims()),
    );
    step(
      '132-a-lookup-failure-that-is-not-an-error-is-logged-as-unknown',
      bearer('GET', 'guard-probe/read', accessClaims()),
      {
        hooks: [
          {
            match: /FROM[\s\S]*user_admins/i,
            call: 1,
            reject: 'store unreachable',
          },
        ],
      },
    );
  });

  describe('the MCP channel', () => {
    step(
      '140-an-mcp-token-is-refused-while-mcp-sessions-are-off',
      bearer('GET', 'guard-probe/mcp-read', mcpClaims()),
    );
    step(
      '141-an-mcp-token-of-another-generation-is-refused',
      bearer(
        'GET',
        'guard-probe/mcp-read',
        mcpClaims({ session_generation: 'recorded-generation-0' }),
      ),
      { env: MCP_ON },
    );
    step(
      '142-an-mcp-token-with-no-generation-is-refused',
      bearer(
        'GET',
        'guard-probe/mcp-read',
        without(mcpClaims(), 'session_generation'),
      ),
      { env: MCP_ON },
    );
    step(
      '143-an-mcp-token-may-read-a-route-on-the-read-list',
      bearer('GET', 'guard-probe/mcp-read', mcpClaims()),
      { env: MCP_ON },
    );
    step(
      '144-an-mcp-token-may-not-read-a-route-off-the-read-list',
      bearer('GET', 'guard-probe/read', mcpClaims()),
      { env: MCP_ON },
    );
    step(
      '145-an-mcp-token-may-not-write-while-mcp-writes-are-off',
      bearer('POST', 'guard-probe/mcp-write', mcpClaims()),
      { env: MCP_ON },
    );
    step(
      '146-an-mcp-token-may-write-a-route-on-the-write-list',
      bearer('POST', 'guard-probe/mcp-write', mcpClaims()),
      { env: MCP_WRITES_ON },
    );
    step(
      '147-an-mcp-token-may-not-write-a-route-off-the-write-list',
      bearer('POST', 'guard-probe/write', mcpClaims()),
      { env: MCP_WRITES_ON },
    );
    step(
      '148-a-get-declared-a-write-needs-the-write-switch',
      bearer('GET', 'guard-probe/declared-write', mcpClaims()),
      { env: MCP_ON },
    );
    step(
      '149-a-get-declared-a-write-is-let-in-from-the-write-list',
      bearer('GET', 'guard-probe/declared-write', mcpClaims()),
      { env: MCP_WRITES_ON },
    );
    step(
      '150-a-get-declared-a-write-off-the-write-list-is-refused',
      bearer('GET', 'guard-probe/declared-write-off-the-list', mcpClaims()),
      { env: MCP_WRITES_ON },
    );
    step(
      '151-a-post-declared-a-read-is-a-read-for-mcp',
      bearer('POST', 'guard-probe/declared-read', mcpClaims()),
      { env: MCP_ON },
    );
    step(
      '152-a-declared-write-wins-over-a-declared-read',
      bearer('POST', 'guard-probe/declared-both', mcpClaims()),
      { env: MCP_ON },
    );
    step(
      '153-the-stored-admin-is-checked-before-the-operation-lists',
      bearer(
        'GET',
        'guard-probe/read',
        mcpClaims({ sub: lowId(1).toHexString() }),
      ),
      { env: MCP_ON },
    );
  });

  describe('public routes', () => {
    step(
      '160-a-public-route-needs-no-token',
      probe('GET', 'guard-probe/public'),
    );
    step(
      '161-a-public-route-never-reads-the-token',
      probe('GET', 'guard-probe/public', 'Bearer not-a-token'),
    );
    step(
      '162-a-route-of-a-public-controller-needs-no-token',
      probe('GET', 'guard-probe-public'),
    );
  });
});
