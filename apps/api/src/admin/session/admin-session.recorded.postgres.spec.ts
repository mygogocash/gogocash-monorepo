import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Module,
  UnauthorizedException,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import type { Pool } from 'pg';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { AdminScopeModule } from '../scope/admin-scope.module';
import {
  ADMIN_F6_FORGED_SECRET,
  ADMIN_F6_RECORDED_SECRET,
  ADMIN_F6_TRANSPORT_HEADERS,
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  installPgQueryHooks,
  markAdminDeep,
  markAdminTokens,
  markAdminTokensInJson,
  startAdminF6Postgres,
  stepClock2099,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from '../testing/admin-f6-recording.postgres';
import {
  fixedId,
  lowId,
  SEEDED_AT,
  signedToken,
} from '../testing/admin-identity-recording';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from '../user-admin/admin-accounts.mongo.adapter';
import { AdminLoginLockout } from '../user-admin/admin-login-lockout';
import { ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER } from '../user-admin/admin-login-lockout.mongo.adapter';
import { UserAdminService } from '../user-admin/user-admin-service';
import { AdminSessionController } from './admin-session.controller';
import { ADMIN_SESSION_PORT_PROVIDER } from './admin-session.mongo.adapter';
import { AdminSessionPort } from './admin-session.port';
import { AdminSessionService } from './admin-session.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-session recorded postgres spec] skipped: ${skipReason}`);
}

const DIR = path.join(
  __dirname,
  '..',
  '..',
  'test-support',
  'recorded',
  'admin-session',
);
const SCHEMA = 'public';

const pad = (n: number) => n.toString(16).padStart(12, '0');
const chainUuid = (n: number) => `13a0cccc-0000-4000-8000-${pad(n)}`;
const jti = (n: number) => `13a0aaaa-0000-4000-8000-${pad(n)}`;
const adminId = (n: number) => fixedId(1, n);
const chainRowId = (n: number) => fixedId(2, n);
const hex = (n: number) => adminId(n).toHexString();

const DAY_SECONDS = 24 * 60 * 60;
const ADMIN_ORIGIN = 'https://admin.gogocash.co';

const ACCESS_IDENTITIES: Record<string, string> = {
  'synthetic-access-token-admin-2': 'admin-2@example.invalid',
  'synthetic-access-token-nobody': 'nobody@example.invalid',
  'synthetic-access-token-admin-5': 'admin-5@example.invalid',
};

const MCP_ON = {
  ADMIN_MCP_SESSION_ENABLED: 'true',
  ADMIN_MCP_SESSION_GENERATION: 'recorded-generation-1',
};

const ACCESS_CONFIG = {
  ADMIN_MCP_ACCESS_JWKS_URL:
    'https://access.example.invalid/cdn-cgi/access/certs',
  ADMIN_MCP_ACCESS_ISSUER: 'https://access.example.invalid',
  ADMIN_MCP_ACCESS_AUDIENCE: 'recorded-audience',
};

function without(
  row: Record<string, unknown>,
  ...keys: string[]
): Record<string, unknown> {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

describePostgres('AdminSession recorded parity (postgres 19)', () => {
  jest.setTimeout(90_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  let restoreBaseEnv: (() => void) | undefined;
  const replayed = new Set<string>();
  const logEffect = everyLogEffect();

  let currentCaller: Record<string, unknown> = {
    sub: hex(2),
    typ: 'admin_access',
    session_channel: 'web',
    email: 'admin-2@example.invalid',
    username: 'Synthetic Admin 2',
    role: 'superadmin',
    session_version: 3,
    scope: { kind: 'hq' },
  };
  const baseCaller = { ...currentCaller };

  const verifierCalls: unknown[][] = [];

  beforeAll(async () => {
    pg = await startAdminF6Postgres(SCHEMA, 4);
    pool = pg.pool;

    restoreBaseEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
      JWT_ADMIN_SECRET: ADMIN_F6_RECORDED_SECRET,
      NODE_ENV: undefined,
      RAILWAY_ENVIRONMENT_NAME: undefined,
      ADMIN_MCP_SESSION_ENABLED: undefined,
      ADMIN_MCP_SESSION_GENERATION: undefined,
      ADMIN_MCP_WRITES_ENABLED: undefined,
      ADMIN_MCP_ACCESS_JWKS_URL: undefined,
      ADMIN_MCP_ACCESS_ISSUER: undefined,
      ADMIN_MCP_ACCESS_AUDIENCE: undefined,
    });

    const FakeConnModule = createAdminF6FakeConnectionModule();

    @Module({
      imports: [
        FakeConnModule,
        DataAccessModule,
        JwtModule.registerAsync({
          useFactory: () => ({
            secret: process.env.JWT_ADMIN_SECRET,
            signOptions: { expiresIn: '7d' },
          }),
        }),
        AdminScopeModule,
        AdminRoleModule,
      ],
      controllers: [AdminSessionController],
      providers: [
        AdminSessionService,
        ADMIN_SESSION_PORT_PROVIDER,
        UserAdminService,
        ADMIN_ACCOUNTS_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        AdminActivityService,
        ADMIN_ACTIVITY_PORT_PROVIDER,
        AdminLoginLockout,
        ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER,
      ],
    })
    class AdminSessionPgModule implements NestModule {
      configure(consumer: MiddlewareConsumer): void {
        consumer.apply(cookieParser()).forRoutes(AdminSessionController);
      }
    }

    const authGuard: CanActivate = {
      canActivate(ctx: ExecutionContext): boolean {
        const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
        req.user = { ...currentCaller };
        return true;
      },
    };
    const rateGuard: CanActivate = { canActivate: () => true };

    moduleRef = await Test.createTestingModule({
      imports: [AdminSessionPgModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .overrideGuard(AuthAdminGuard)
      .useValue(authGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(rateGuard)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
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
        await pg?.stop();
      }
      await pg?.server.stop();
      restoreBaseEnv?.();
    }
  });

  async function seedWorld(): Promise<void> {
    await pool.query(
      `TRUNCATE "${SCHEMA}".admin_refresh_chains, "${SCHEMA}".user_admins, "${SCHEMA}".admin_activity_events CASCADE`,
    );

    const admins: Array<{
      id: string;
      username: string;
      email: string;
      role: string;
      session_version: number | null;
      scope_kind: string;
    }> = [
      {
        id: hex(1),
        username: 'Synthetic Admin 2',
        email: 'admin-2-twin@example.invalid',
        role: 'superadmin',
        session_version: 3,
        scope_kind: 'hq',
      },
      {
        id: hex(2),
        username: 'Synthetic Admin 2',
        email: 'admin-2@example.invalid',
        role: 'superadmin',
        session_version: 3,
        scope_kind: 'hq',
      },
      {
        id: hex(3),
        username: 'Synthetic Admin 3',
        email: 'admin-3@example.invalid',
        role: 'viewer',
        session_version: null,
        scope_kind: 'hq',
      },
      {
        id: hex(4),
        username: 'Synthetic Admin 4',
        email: 'admin-4@example.invalid',
        role: 'support',
        session_version: 0,
        scope_kind: 'hq',
      },
      {
        id: hex(5),
        username: 'Synthetic Admin 5',
        email: 'Admin-5@Example.Invalid',
        role: 'superadmin',
        session_version: 3,
        scope_kind: 'hq',
      },
    ];
    for (const a of admins) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_admins (
           id, username, email, password, role, session_version, scope_kind,
           created_at, updated_at, extra
         ) VALUES (
           $1, $2, $3, 'not-a-password-hash', $4, $5, $6,
           $7::timestamptz, $7::timestamptz, '{}'::jsonb
         )`,
        [
          a.id,
          a.username,
          a.email,
          a.role,
          a.session_version,
          a.scope_kind,
          SEEDED_AT.toISOString(),
        ],
      );
    }

    const chainExp = new Date(
      SEEDED_AT.getTime() + 30 * DAY_SECONDS * 1000,
    ).toISOString();
    const chains: Array<{
      n: number;
      admin_id: string;
      channel: string;
      current_jti: string;
      revoked_at: string | null;
    }> = [
      {
        n: 1,
        admin_id: hex(2),
        channel: 'web',
        current_jti: jti(2),
        revoked_at: null,
      },
      {
        n: 2,
        admin_id: hex(2),
        channel: 'web',
        current_jti: jti(2),
        revoked_at: null,
      },
      {
        n: 3,
        admin_id: hex(2),
        channel: 'web',
        current_jti: jti(3),
        revoked_at: SEEDED_AT.toISOString(),
      },
      {
        n: 4,
        admin_id: hex(2),
        channel: 'mcp',
        current_jti: jti(4),
        revoked_at: null,
      },
      {
        n: 5,
        admin_id: hex(4),
        channel: 'web',
        current_jti: jti(5),
        revoked_at: null,
      },
      {
        n: 8,
        admin_id: hex(3),
        channel: 'web',
        current_jti: jti(8),
        revoked_at: null,
      },
    ];
    for (const c of chains) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".admin_refresh_chains (
           id, admin_id, chain_id, session_channel, current_jti, revoked_at,
           expires_at, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz,
           $8::timestamptz, $8::timestamptz
         )`,
        [
          chainRowId(c.n).toHexString(),
          c.admin_id,
          chainUuid(c.n),
          c.channel,
          c.current_jti,
          c.revoked_at,
          chainExp,
          SEEDED_AT.toISOString(),
        ],
      );
    }
  }

  async function snapshotState(): Promise<{
    chains: Map<string, Record<string, unknown>>;
    admins: Map<string, Record<string, unknown>>;
    activity: Map<string, Record<string, unknown>>;
  }> {
    const chainRes = await pool.query<{
      id: string;
      admin_id: string;
      chain_id: string;
      session_channel: string;
      current_jti: string;
      revoked_at: Date | string | null;
      expires_at: Date | string;
      created_at: Date | string;
      updated_at: Date | string;
    }>(`SELECT * FROM "${SCHEMA}".admin_refresh_chains`);
    const chains = new Map<string, Record<string, unknown>>();
    for (const r of chainRes.rows) {
      chains.set(r.id, {
        _id: { $oid: r.id },
        admin_id: { $oid: r.admin_id },
        chain_id: r.chain_id,
        createdAt: { $date: new Date(r.created_at).toISOString() },
        current_jti: r.current_jti,
        expires_at: { $date: new Date(r.expires_at).toISOString() },
        revoked_at: r.revoked_at
          ? { $date: new Date(r.revoked_at).toISOString() }
          : null,
        session_channel: r.session_channel,
        updatedAt: { $date: new Date(r.updated_at).toISOString() },
      });
    }

    const adminRes = await pool.query<{
      id: string;
      username: string;
      email: string;
      password: string;
      role: string | null;
      session_version: string | number | null;
      scope_kind: string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }>(`SELECT * FROM "${SCHEMA}".user_admins`);
    const admins = new Map<string, Record<string, unknown>>();
    for (const r of adminRes.rows) {
      admins.set(r.id, {
        _id: { $oid: r.id },
        createdAt: { $date: new Date(r.created_at).toISOString() },
        email: r.email,
        password: r.password,
        ...(r.role !== null ? { role: r.role } : {}),
        ...(r.scope_kind !== null ? { scope: { kind: r.scope_kind } } : {}),
        ...(r.session_version !== null
          ? { session_version: Number(r.session_version) }
          : {}),
        updatedAt: { $date: new Date(r.updated_at).toISOString() },
        username: r.username,
      });
    }

    const actRes = await pool.query<{ id: string }>(
      `SELECT id FROM "${SCHEMA}".admin_activity_events`,
    );
    const activity = new Map<string, Record<string, unknown>>();
    for (const r of actRes.rows) {
      activity.set(r.id, { _id: { $oid: r.id } });
    }
    return { chains, admins, activity };
  }

  function diffCollection(
    before: Map<string, Record<string, unknown>>,
    after: Map<string, Record<string, unknown>>,
  ): Array<{ op: string; row: Record<string, unknown> }> {
    const out: Array<{ op: string; row: Record<string, unknown> }> = [];
    for (const [id, b] of before.entries()) {
      const a = after.get(id);
      if (!a) out.push({ op: 'deleted', row: b });
      else if (JSON.stringify(a) !== JSON.stringify(b)) {
        out.push({ op: 'updated', row: a });
      }
    }
    for (const [id, a] of after.entries()) {
      if (!before.has(id)) {
        const copy = { ...a };
        delete copy._id;
        out.push({ op: 'inserted', row: copy });
      }
    }
    return out;
  }

  function refreshClaims(
    over: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      sub: hex(2),
      typ: 'admin_refresh',
      session_channel: 'web',
      session_version: 3,
      remember: false,
      jti: jti(2),
      chain: chainUuid(2),
      chain_persisted: true,
      ...over,
    };
  }

  const refreshToken = (
    claims: Record<string, unknown>,
    expiresInSeconds = 7 * DAY_SECONDS,
  ) => signedToken(claims, { expiresInSeconds });

  function session(
    route: 'refresh' | 'logout' | 'bff/logout' | 'mcp/exchange',
    options: { token?: string; origin?: string | null; body?: unknown } = {},
  ): RecordedRequest {
    const origin = options.origin === undefined ? ADMIN_ORIGIN : options.origin;
    return {
      method: 'POST',
      path: `/admin/session/${route}`,
      headers: {
        ...(origin === null ? {} : { origin }),
        ...(options.token === undefined
          ? {}
          : { cookie: `admin_refresh_token=${options.token}` }),
      },
      ...(options.body === undefined ? {} : { body: options.body }),
    };
  }

  const presenting =
    (
      route: 'refresh' | 'logout',
      claims: Record<string, unknown>,
      expiresInSeconds?: number | null,
    ) =>
    () =>
      session(route, {
        token:
          expiresInSeconds === null
            ? signedToken(claims, { expiresInSeconds: null })
            : refreshToken(claims, expiresInSeconds),
      });

  const presentingFrom =
    (origin: string | null, claims: Record<string, unknown>) => () =>
      session('refresh', { origin, token: refreshToken(claims) });

  const exchange = (accessToken: unknown) =>
    session('mcp/exchange', { origin: null, body: { accessToken } });

  function normalizeDriverLog(args: unknown[]): unknown[] {
    return args.map((a) => {
      if (typeof a === 'string') {
        if (a.startsWith('Admin session store unavailable: ')) {
          return 'Admin session store unavailable: <driver-or-store-error>';
        }
      }
      return a;
    });
  }

  async function runStep(
    name: string,
    makeReq: RecordedRequest | (() => RecordedRequest),
    options: {
      env?: Record<string, string | undefined>;
      as?: Record<string, unknown>;
      hooks?: PgQueryHook[];
      install?: () => () => void;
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
        rows: Record<string, unknown[]>;
        logs: Array<{ via: string; args: unknown[] }>;
        accessCheck: unknown[];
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

    await seedWorld();
    currentCaller = { ...baseCaller, ...(options.as ?? {}) };
    verifierCalls.length = 0;

    let uuidSeq = 0;
    const uuidSpy = jest.spyOn(crypto, 'randomUUID').mockImplementation(() => {
      uuidSeq += 1;
      return `13a00000-0000-4000-8000-${uuidSeq.toString(16).padStart(12, '0')}` as ReturnType<
        typeof crypto.randomUUID
      >;
    });

    const before = await snapshotState();
    await logEffect.begin();

    const undoEnv = options.env ? applyEnvOverrides(options.env) : undefined;
    const undoHooks = options.hooks
      ? installPgQueryHooks(pool, options.hooks)
      : undefined;
    const undoCustom = options.install?.();

    try {
      const req = typeof makeReq === 'function' ? makeReq() : makeReq;
      const method = req.method.toLowerCase() as 'post';
      const call = request(app.getHttpServer())[method](req.path);
      for (const [h, v] of Object.entries(req.headers ?? {})) {
        call.set(h, v);
      }
      const res = await (req.body === undefined
        ? call
        : call.send(req.body as object));
      const logs = await logEffect.end();
      undoHooks?.();
      const after = await snapshotState();

      const isJson = /\bjson\b/.test(String(res.headers['content-type']));
      const text = isJson
        ? markAdminTokensInJson(res.text)
        : markAdminTokens(res.text);
      const body = isJson ? JSON.parse(text) : text;

      expect(markAdminDeep(req)).toStrictEqual(recorded.request);
      expect(res.status).toBe(recorded.response.status);
      for (const [h, v] of Object.entries(recorded.response.headers)) {
        if (ADMIN_F6_TRANSPORT_HEADERS.has(h.toLowerCase())) continue;
        expect(markAdminDeep(res.headers[h.toLowerCase()])).toStrictEqual(v);
      }
      expect(body).toStrictEqual(recorded.response.body);

      const rowsDiff: Record<string, unknown[]> = {};
      const cDiff = diffCollection(before.chains, after.chains);
      if (cDiff.length > 0) rowsDiff.admin_refresh_chains = cDiff;
      const aDiff = diffCollection(before.admins, after.admins);
      if (aDiff.length > 0) rowsDiff.useradmins = aDiff;
      const actDiff = diffCollection(before.activity, after.activity);
      if (actDiff.length > 0) rowsDiff.admin_activity_events = actDiff;
      // PG `ON CONFLICT DO NOTHING` leaves a revoked chain untouched without bumping `updatedAt` (unlike Mongo `$currentDate`).
      if (name === '134-adopting-a-revoked-chain-leaves-it-dead') {
        expect(rowsDiff).toStrictEqual({});
        expect(
          after.chains.get(chainRowId(3).toHexString())?.revoked_at,
        ).toStrictEqual({
          $date: SEEDED_AT.toISOString(),
        });
      } else {
        expect(markAdminDeep(rowsDiff)).toStrictEqual(recorded.effects.rows);
      }

      expect([...verifierCalls]).toStrictEqual(recorded.effects.accessCheck);

      const normActualLogs = (
        markAdminDeep(JSON.parse(JSON.stringify(logs))) as Array<{
          via: string;
          args: unknown[];
        }>
      ).map((l) => ({ via: l.via, args: normalizeDriverLog(l.args) }));
      const normRecordedLogs = recorded.effects.logs.map((l) => ({
        via: l.via,
        args: normalizeDriverLog(l.args),
      }));
      expect(normActualLogs).toStrictEqual(normRecordedLogs);
    } finally {
      undoCustom?.();
      undoHooks?.();
      undoEnv?.();
      uuidSpy.mockRestore();
      jest.useRealTimers();
    }
  }

  const step = (
    name: string,
    makeReq: RecordedRequest | (() => RecordedRequest),
    options?: {
      env?: Record<string, string | undefined>;
      as?: Record<string, unknown>;
      hooks?: PgQueryHook[];
      install?: () => () => void;
    },
  ) => it(name, () => runStep(name, makeReq, options));

  const installAccessStandIn = () => {
    const controller = app.get(AdminSessionController);
    const real = controller.verifyAccessJwt;
    controller.verifyAccessJwt = async (token: string) => {
      verifierCalls.push([token]);
      const email = ACCESS_IDENTITIES[token];
      if (!email) {
        throw new UnauthorizedException(
          'Your admin session is no longer valid. Please sign in again.',
        );
      }
      return { email };
    };
    return () => {
      controller.verifyAccessJwt = real;
    };
  };

  describe('refresh: the origin gate and the presented token', () => {
    step(
      '100-refresh-without-an-origin-is-refused',
      presentingFrom(null, refreshClaims()),
    );
    step(
      '101-refresh-from-the-customer-app-origin-is-refused',
      presentingFrom('https://app.gogocash.co', refreshClaims()),
    );
    step(
      '102-refresh-from-a-look-alike-admin-host-is-refused',
      presentingFrom('https://admin.gogocash.co.evil.example', refreshClaims()),
    );
    step(
      '103-refresh-from-a-staging-admin-host-is-refused-in-production',
      presentingFrom('https://admin-staging.gogocash.co', refreshClaims()),
      { env: { RAILWAY_ENVIRONMENT_NAME: 'production' } },
    );
    step(
      '104-refresh-with-no-cookie-is-refused-and-clears-the-cookie',
      session('refresh'),
    );
    step('105-a-token-signed-with-another-secret-is-refused', () =>
      session('refresh', {
        token: signedToken(refreshClaims(), {
          secret: ADMIN_F6_FORGED_SECRET,
          expiresInSeconds: 7 * DAY_SECONDS,
        }),
      }),
    );
    step(
      '106-a-token-that-expires-at-the-step-clock-is-refused',
      presenting('refresh', refreshClaims(), 0),
    );
    step(
      '107-a-token-one-second-from-expiry-still-rotates',
      presenting('refresh', refreshClaims(), 1),
    );
    step(
      '108-an-access-token-is-refused-at-refresh',
      presenting('refresh', refreshClaims({ typ: 'admin_access' })),
    );
    step(
      '109-a-token-of-the-mcp-channel-is-refused-at-the-web-refresh',
      presenting('refresh', refreshClaims({ session_channel: 'mcp' })),
    );
    step(
      '110-a-token-with-no-channel-is-refused',
      presenting('refresh', without(refreshClaims(), 'session_channel')),
    );
    step(
      '111-a-token-with-a-blank-token-id-is-refused',
      presenting('refresh', refreshClaims({ jti: '   ' })),
    );
    step(
      '112-a-token-whose-subject-is-not-an-admin-id-is-refused',
      presenting('refresh', refreshClaims({ sub: 'recorder-admin' })),
    );
    step(
      '113-an-unknown-admin-below-every-stored-id-is-refused',
      presenting('refresh', refreshClaims({ sub: lowId(1).toHexString() })),
    );
    step(
      '114-a-session-version-the-admin-moved-past-is-refused',
      presenting('refresh', refreshClaims({ session_version: 2 })),
    );
    step(
      '115-a-session-version-sent-as-text-is-refused',
      presenting('refresh', refreshClaims({ session_version: '3' })),
    );
    step(
      '116-a-token-from-before-chains-is-refused',
      presenting(
        'refresh',
        without(refreshClaims(), 'chain', 'chain_persisted'),
      ),
    );
    step(
      '117-the-admin-read-fails-and-the-cookie-is-kept',
      presenting('refresh', refreshClaims()),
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
  });

  describe('refresh: the rotation', () => {
    step(
      '120-the-current-token-rotates-its-chain',
      presenting('refresh', refreshClaims()),
    );
    step(
      '121-a-remembered-session-rotates-for-thirty-days',
      presenting('refresh', refreshClaims({ remember: true })),
    );
    step(
      '122-a-version-zero-token-rotates-for-a-row-with-no-version',
      presenting(
        'refresh',
        refreshClaims({
          sub: hex(3),
          session_version: 0,
          jti: jti(8),
          chain: chainUuid(8),
        }),
      ),
    );
    step(
      '123-a-rotated-token-presented-again-revokes-the-chain',
      presenting('refresh', refreshClaims({ jti: jti(99) })),
    );
    step(
      '124-a-revoked-chain-is-not-revived',
      presenting(
        'refresh',
        refreshClaims({ jti: jti(3), chain: chainUuid(3) }),
      ),
    );
    step(
      '125-a-chain-of-the-mcp-channel-does-not-rotate-for-a-web-token',
      presenting(
        'refresh',
        refreshClaims({ jti: jti(4), chain: chainUuid(4) }),
      ),
    );
    step(
      '126-another-admins-chain-does-not-rotate-for-this-admin',
      presenting(
        'refresh',
        refreshClaims({ jti: jti(5), chain: chainUuid(5) }),
      ),
    );
    step(
      '127-an-unknown-chain-is-refused',
      presenting(
        'refresh',
        refreshClaims({ jti: jti(6), chain: chainUuid(6) }),
      ),
    );
    step(
      '128-the-rotation-write-fails-and-the-cookie-is-kept',
      presenting('refresh', refreshClaims()),
      {
        hooks: [
          {
            match: /WITH target AS[\s\S]*admin_refresh_chains/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    step(
      '129-a-production-rotation-sets-a-secure-cookie',
      presenting('refresh', refreshClaims()),
      { env: { NODE_ENV: 'production' } },
    );
  });

  describe('refresh: adopting a chain the login did not store', () => {
    step(
      '130-an-unstored-chain-is-adopted-then-rotated',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(6),
          chain: chainUuid(6),
          chain_persisted: false,
        }),
      ),
    );
    step(
      '131-a-stored-chain-is-rotated-without-a-new-row',
      presenting('refresh', refreshClaims({ chain_persisted: false })),
    );
    step(
      '132-a-racing-adoption-that-stored-the-chain-first-is-not-an-error',
      presenting('refresh', refreshClaims({ chain_persisted: false })),
      {
        hooks: [
          {
            match:
              /INSERT INTO[\s\S]*admin_refresh_chains[\s\S]*ON CONFLICT \(chain_id\) DO NOTHING/i,
            call: 1,
            resolve: {
              rows: [],
              rowCount: 0,
              command: 'INSERT',
              oid: 0,
              fields: [],
            },
          },
        ],
      },
    );
    step(
      '133-the-adoption-write-fails-and-the-cookie-is-kept',
      presenting('refresh', refreshClaims({ chain_persisted: false })),
      {
        hooks: [
          {
            match:
              /INSERT INTO[\s\S]*admin_refresh_chains[\s\S]*ON CONFLICT \(chain_id\) DO NOTHING/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    step(
      '134-adopting-a-revoked-chain-leaves-it-dead',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(3),
          chain: chainUuid(3),
          chain_persisted: false,
        }),
      ),
    );
    step(
      '135-a-remembered-unstored-chain-is-adopted-for-thirty-days',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(6),
          chain: chainUuid(6),
          chain_persisted: false,
          remember: true,
        }),
      ),
    );
  });

  describe('refresh: more origins and claims', () => {
    step(
      '136-refresh-from-an-origin-with-no-host-is-refused',
      presentingFrom('file:///', refreshClaims()),
    );
    step(
      '137-refresh-from-a-local-origin-rotates',
      presentingFrom('http://localhost:4200', refreshClaims()),
    );
    step(
      '138-a-token-whose-token-id-is-not-text-is-refused',
      presenting('refresh', refreshClaims({ jti: 12345 })),
    );
    step(
      '139-a-token-with-no-subject-is-refused',
      presenting('refresh', without(refreshClaims(), 'sub')),
    );
  });

  describe('refresh: an adoption whose rotation fails keeps its own row', () => {
    step(
      '140-an-adoption-whose-rotation-fails-keeps-a-seven-day-row',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(6),
          chain: chainUuid(6),
          chain_persisted: false,
        }),
      ),
      {
        hooks: [
          {
            match: /WITH target AS[\s\S]*admin_refresh_chains/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    step(
      '141-a-remembered-adoption-whose-rotation-fails-keeps-a-thirty-day-row',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(6),
          chain: chainUuid(6),
          chain_persisted: false,
          remember: true,
        }),
      ),
      {
        hooks: [
          {
            match: /WITH target AS[\s\S]*admin_refresh_chains/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
  });

  describe('logout', () => {
    step('200-logout-without-an-origin-is-refused', () =>
      session('logout', {
        origin: null,
        token: refreshToken(refreshClaims()),
      }),
    );
    step('201-logout-with-no-cookie-clears-the-cookie', session('logout'));
    step('202-logout-with-an-unreadable-token-still-clears-the-cookie', () =>
      session('logout', {
        token: signedToken(refreshClaims(), {
          secret: ADMIN_F6_FORGED_SECRET,
          expiresInSeconds: 7 * DAY_SECONDS,
        }),
      }),
    );
    step(
      '203-logout-marks-the-presented-chain-revoked',
      presenting('logout', refreshClaims()),
    );
    step(
      '204-logout-of-an-unstored-chain-stores-its-tombstone',
      presenting('logout', refreshClaims({ jti: jti(7), chain: chainUuid(7) })),
    );
    step(
      '205-a-tombstone-for-a-token-with-no-expiry-keeps-seven-days',
      presenting(
        'logout',
        refreshClaims({ jti: jti(7), chain: chainUuid(7) }),
        null,
      ),
    );
    step(
      '206-a-tombstone-for-a-remembered-token-with-no-expiry-keeps-thirty-days',
      presenting(
        'logout',
        refreshClaims({ jti: jti(7), chain: chainUuid(7), remember: true }),
        null,
      ),
    );
    step(
      '207-logout-of-another-admins-chain-meets-the-unique-chain-id',
      presenting('logout', refreshClaims({ jti: jti(5), chain: chainUuid(5) })),
    );
    step(
      '208-the-tombstone-write-fails-and-the-cookie-is-kept',
      presenting('logout', refreshClaims()),
      {
        hooks: [
          {
            match:
              /INSERT INTO[\s\S]*admin_refresh_chains[\s\S]*ON CONFLICT \(chain_id\) DO UPDATE/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    step(
      '209-logout-of-a-token-with-no-chain-ends-the-account-generation',
      presenting(
        'logout',
        without(refreshClaims(), 'chain', 'chain_persisted'),
      ),
    );
    step(
      '210-a-version-zero-token-with-no-chain-matches-a-row-with-no-version',
      presenting(
        'logout',
        without(
          refreshClaims({ sub: hex(3), session_version: 0 }),
          'chain',
          'chain_persisted',
        ),
      ),
    );
    step(
      '211-a-token-with-no-chain-and-a-text-version-only-clears-the-cookie',
      presenting(
        'logout',
        without(
          refreshClaims({ session_version: '3' }),
          'chain',
          'chain_persisted',
        ),
      ),
    );
    step(
      '212-a-token-with-no-chain-whose-version-moved-on-changes-nothing',
      presenting(
        'logout',
        without(
          refreshClaims({ session_version: 2 }),
          'chain',
          'chain_persisted',
        ),
      ),
    );
    step(
      '213-logout-of-an-mcp-chain-meets-the-unique-chain-id',
      presenting('logout', refreshClaims({ jti: jti(4), chain: chainUuid(4) })),
    );
  });

  describe('BFF logout', () => {
    step(
      '300-bff-logout-without-an-origin-is-refused',
      session('bff/logout', { origin: null }),
    );
    step(
      '301-bff-logout-ends-every-session-of-the-current-version',
      session('bff/logout'),
    );
    step(
      '302-version-zero-matches-a-row-with-no-version',
      session('bff/logout'),
      { as: { sub: hex(3), role: 'viewer', session_version: 0 } },
    );
    step('303-version-zero-matches-a-row-at-zero', session('bff/logout'), {
      as: { sub: hex(4), role: 'support', session_version: 0 },
    });
    step(
      '304-version-zero-leaves-a-row-at-another-version',
      session('bff/logout'),
      { as: { session_version: 0 } },
    );
    step(
      '305-a-version-the-admin-moved-past-changes-nothing',
      session('bff/logout'),
      { as: { session_version: 2 } },
    );
    step('306-a-session-of-the-mcp-channel-is-refused', session('bff/logout'), {
      as: { session_channel: 'mcp' },
    });
    step('307-a-negative-version-is-refused', session('bff/logout'), {
      as: { session_version: -1 },
    });
    step('308-a-fractional-version-is-refused', session('bff/logout'), {
      as: { session_version: 3.5 },
    });
    step('309-a-version-sent-as-text-is-refused', session('bff/logout'), {
      as: { session_version: '3' },
    });
    step('310-claims-without-an-identity-are-refused', session('bff/logout'), {
      as: { sub: undefined },
    });
    step(
      '311-a-subject-that-is-not-an-admin-id-is-refused',
      session('bff/logout'),
      { as: { sub: 'recorder-admin' } },
    );
    step(
      '312-a-custom-role-is-refused-by-the-role-gate',
      session('bff/logout'),
      { as: { role: 'ops_lead' } },
    );
    step('313-the-generation-write-fails', session('bff/logout'), {
      hooks: [
        {
          match: /UPDATE[\s\S]*user_admins[\s\S]*SET session_version/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
    step(
      '314-an-unacknowledged-generation-write-is-a-store-failure',
      session('bff/logout'),
      {
        install: () => {
          const port = app.get(AdminSessionPort);
          const spy = jest
            .spyOn(port, 'bumpSessionVersion')
            .mockResolvedValueOnce({
              acknowledged: false,
              matchedCount: 0,
              modifiedCount: 0,
            });
          return () => spy.mockRestore();
        },
      },
    );
    step(
      '315-a-generation-write-that-matched-without-a-change-is-a-store-failure',
      session('bff/logout'),
      {
        install: () => {
          const port = app.get(AdminSessionPort);
          const spy = jest
            .spyOn(port, 'bumpSessionVersion')
            .mockResolvedValueOnce({
              acknowledged: true,
              matchedCount: 1,
              modifiedCount: 0,
            });
          return () => spy.mockRestore();
        },
      },
    );
    step(
      '316-a-generation-write-that-matched-two-rows-is-a-store-failure',
      session('bff/logout'),
      {
        install: () => {
          const port = app.get(AdminSessionPort);
          const spy = jest
            .spyOn(port, 'bumpSessionVersion')
            .mockResolvedValueOnce({
              acknowledged: true,
              matchedCount: 2,
              modifiedCount: 2,
            });
          return () => spy.mockRestore();
        },
      },
    );
  });

  describe('MCP exchange', () => {
    step(
      '400-the-exchange-is-hidden-while-mcp-sessions-are-off',
      exchange('synthetic-access-token-admin-2'),
      { install: installAccessStandIn },
    );
    step(
      '401-the-exchange-is-hidden-when-the-generation-is-not-valid',
      exchange('synthetic-access-token-admin-2'),
      {
        env: { ...MCP_ON, ADMIN_MCP_SESSION_GENERATION: 'not valid!' },
        install: installAccessStandIn,
      },
    );
    step(
      '402-the-exchange-is-hidden-when-the-switch-is-not-exactly-true',
      exchange('synthetic-access-token-admin-2'),
      {
        env: { ...MCP_ON, ADMIN_MCP_SESSION_ENABLED: 'TRUE' },
        install: installAccessStandIn,
      },
    );
    step(
      '403-a-body-without-a-token-is-refused-by-the-pipe-even-while-off',
      session('mcp/exchange', { origin: null, body: {} }),
      { install: installAccessStandIn },
    );
    step('404-an-empty-token-is-refused-by-the-pipe', exchange(''), {
      env: MCP_ON,
      install: installAccessStandIn,
    });
    step(
      '405-a-token-over-8192-characters-is-refused-by-the-pipe',
      exchange('a'.repeat(8193)),
      { env: MCP_ON, install: installAccessStandIn },
    );
    step(
      '406-the-access-check-refuses-the-token',
      exchange('synthetic-access-token-unknown'),
      { env: MCP_ON, install: installAccessStandIn },
    );
    step(
      '407-an-access-identity-with-no-admin-is-refused',
      exchange('synthetic-access-token-nobody'),
      { env: MCP_ON, install: installAccessStandIn },
    );
    step(
      '408-an-access-identity-gets-a-token-for-the-admin-of-that-exact-email',
      exchange('synthetic-access-token-admin-2'),
      { env: MCP_ON, install: installAccessStandIn },
    );
    step(
      '409-the-answer-says-when-mcp-writes-are-on',
      exchange('synthetic-access-token-admin-2'),
      {
        env: { ...MCP_ON, ADMIN_MCP_WRITES_ENABLED: 'true' },
        install: installAccessStandIn,
      },
    );
    step(
      '410-a-stored-mixed-case-email-is-not-matched',
      exchange('synthetic-access-token-admin-5'),
      { env: MCP_ON, install: installAccessStandIn },
    );
    step(
      '411-the-admin-read-fails',
      exchange('synthetic-access-token-admin-2'),
      {
        env: MCP_ON,
        install: installAccessStandIn,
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
      '412-the-real-access-check-refuses-without-a-configuration',
      exchange('synthetic-access-token-admin-2'),
      { env: MCP_ON },
    );
    step(
      '413-the-real-access-check-refuses-a-malformed-token',
      exchange('synthetic-access-token-admin-2'),
      { env: { ...MCP_ON, ...ACCESS_CONFIG } },
    );
    step(
      '414-the-real-access-check-refuses-a-token-with-no-key-id',
      () => exchange(signedToken({ email: 'admin-2@example.invalid' }, {})),
      { env: { ...MCP_ON, ...ACCESS_CONFIG } },
    );
    step(
      '415-a-key-address-that-is-not-https-leaves-the-real-check-unconfigured',
      exchange('synthetic-access-token-admin-2'),
      {
        env: {
          ...MCP_ON,
          ...ACCESS_CONFIG,
          ADMIN_MCP_ACCESS_JWKS_URL:
            'http://access.example.invalid/cdn-cgi/access/certs',
        },
      },
    );
  });
});
