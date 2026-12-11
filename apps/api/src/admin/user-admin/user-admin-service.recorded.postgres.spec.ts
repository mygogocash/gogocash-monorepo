import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { HttpException, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import type { AdminActor } from '../activity/admin-activity.actor';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { permissionsForAdminRole } from '../roles/built-in-admin-roles';
import { AdminRoleService } from '../roles/admin-role.service';
import {
  HQ_ACCESS,
  resolveAccessFromUser,
  type AdminGeoAccess,
  type AdminRegionRecord,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  ADMIN_F6_RECORDED_SECRET,
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  installPgQueryHooks,
  startAdminF6Postgres,
  stepClock2099,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from '../testing/admin-f6-recording.postgres';
import { SEEDED_AT } from '../testing/admin-identity-recording';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from './admin-accounts.mongo.adapter';
import { AdminLoginLockout } from './admin-login-lockout';
import { UserAdminService } from './user-admin-service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[user-admin-service recorded postgres spec] skipped: ${skipReason}`,
  );
}

const DIR = path.join(
  __dirname,
  '..',
  '..',
  'test-support',
  'recorded',
  'admin-accounts',
);
const SCHEMA = 'public';

const PASSWORDS = {
  A: 'Synthetic-Pass-14-A',
  B: 'Synthetic-Pass-14-B',
  C: 'Synthetic-Pass-14-C',
  D72: `Synthetic-Pass-14-D-${'d'.repeat(52)}`,
} as const;
const OVER_LIMIT = `${PASSWORDS.D72}e`;
const HASH = {
  A: bcrypt.hashSync(PASSWORDS.A, 4),
  C: bcrypt.hashSync(PASSWORDS.C, 4),
  D72: bcrypt.hashSync(PASSWORDS.D72, 4),
};

function fixedId(group: number, n: number): string {
  return `14a${group.toString(16).padStart(3, '0')}${n.toString(16).padStart(18, '0')}`;
}
const hex = (n: number) => fixedId(1, n);
const UNKNOWN_ID = '000000000000000000000e14';

const SELF: AdminActor = { id: hex(2), label: 'admin-2@example.invalid' };
const MANAGER: AdminActor = {
  id: 'synthetic-manager-14',
  label: 'manager@example.invalid',
  role: 'superadmin',
};
const COUNTRY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const REGION_ACCESS: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'PH'],
};
const CLIENT = '203.0.113.14';

const REGIONS: AdminRegionRecord[] = [
  { slug: 'north', label: 'North (synthetic)', countryCodes: ['VN'] },
  {
    slug: 'sea',
    label: 'Southeast Asia (synthetic)',
    countryCodes: ['TH', 'VN', 'PH'],
  },
];

const BCRYPT_HASH = /\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/g;
const bcryptMarkers = new Map<string, string>();
function bcryptMarker(hash: string): string {
  const known = bcryptMarkers.get(hash);
  if (known) return known;
  for (const [name, password] of Object.entries(PASSWORDS)) {
    if (bcrypt.compareSync(password, hash)) {
      const m = `<bcrypt, cost ${hash.slice(4, 6)}, of password ${name}>`;
      bcryptMarkers.set(hash, m);
      return m;
    }
  }
  return hash;
}

const TOKEN = /eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+/g;
function tokenMarker(token: string): string {
  const [head, body, signature] = token.split('.');
  const headText = Buffer.from(head, 'base64url').toString('utf8');
  const bodyText = Buffer.from(body, 'base64url').toString('utf8');
  const canonical = (text: string, part: string) =>
    Buffer.from(text, 'utf8').toString('base64url') === part;
  if (!canonical(headText, head) || !canonical(bodyText, body)) return token;
  const expected = createHmac('sha256', ADMIN_F6_RECORDED_SECRET)
    .update(`${head}.${body}`)
    .digest('base64url');
  return signature === expected
    ? `<token signed with the recorded secret ${headText}.${bodyText}>`
    : token;
}

function markText(text: string): string {
  return text.replace(BCRYPT_HASH, bcryptMarker).replace(TOKEN, tokenMarker);
}

function marked(value: unknown): unknown {
  if (typeof value === 'string') return markText(value);
  if (Array.isArray(value)) return value.map(marked);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[markText(k)] = marked(v);
    }
    return out;
  }
  return value;
}

function typed(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  ) {
    return { $oid: (value as { toHexString: () => string }).toHexString() };
  }
  if (Array.isArray(value)) return value.map(typed);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '_id' && typeof v === 'string' && /^[0-9a-f]{24}$/.test(v)) {
        out[k] = { $oid: v };
      } else {
        out[k] = typed(v);
      }
    }
    return out;
  }
  return value;
}

type AdminSeed = {
  id: string;
  username?: string;
  email?: string;
  password?: string;
  role?: string | null;
  session_version?: unknown;
  scope?: { kind?: string; regionIds?: string[]; countryCodes?: string[] };
};

function adminSeed(n: number, over: Partial<AdminSeed> = {}): AdminSeed {
  return {
    id: hex(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: HASH.C,
    role: 'superadmin',
    session_version: 3,
    scope: { kind: 'hq' },
    ...over,
  };
}

function pairSeed(
  target: Partial<AdminSeed> = {},
  twin: Partial<AdminSeed> = {},
): AdminSeed[] {
  return [
    adminSeed(1, {
      username: 'Synthetic Admin 2',
      email: 'admin-2-twin@example.invalid',
      ...twin,
    }),
    adminSeed(2, { password: HASH.A, ...target }),
  ];
}

function emaillessAdmin(hash: string): AdminSeed {
  return adminSeed(6, {
    username: 'Synthetic Admin 2',
    password: hash,
    email: undefined,
  });
}

describePostgres('UserAdminService recorded parity (postgres 19)', () => {
  jest.setTimeout(90_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let moduleRef: TestingModule;
  let service: UserAdminService;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();
  const logEffect = everyLogEffect();

  const standInCalls: Array<Record<string, unknown>> = [];
  let reserveFailure: unknown = undefined;

  beforeAll(async () => {
    pg = await startAdminF6Postgres(SCHEMA, 4);
    pool = pg.pool;

    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
      JWT_ADMIN_SECRET: ADMIN_F6_RECORDED_SECRET,
    });

    const lockoutStandIn = {
      async reserveAttempt(email: unknown, clientKey: unknown): Promise<void> {
        standInCalls.push({
          standIn: 'AdminLoginLockout.reserveAttempt',
          email: typed(email),
          clientKey,
        });
        if (reserveFailure !== undefined) throw reserveFailure;
      },
      async recordSuccess(email: unknown, clientKey: unknown): Promise<void> {
        standInCalls.push({
          standIn: 'AdminLoginLockout.recordSuccess',
          email: typed(email),
          clientKey,
        });
      },
    };

    const scopeStandIn = {
      async resolveFromUser(
        user: { scope?: unknown } | null | undefined,
      ): Promise<AdminGeoAccess> {
        standInCalls.push({
          standIn: 'AdminScopeService.resolveFromUser',
          user: typed(user),
        });
        return resolveAccessFromUser(user, REGIONS);
      },
      async listRegions(): Promise<AdminRegionRecord[]> {
        standInCalls.push({ standIn: 'AdminScopeService.listRegions' });
        return REGIONS.map((r) => ({
          ...r,
          countryCodes: [...r.countryCodes],
        }));
      },
    };

    const rolesStandIn = {
      async permissionsForRole(
        role: string | null | undefined,
      ): Promise<string[]> {
        standInCalls.push({
          standIn: 'AdminRoleService.permissionsForRole',
          role,
        });
        return permissionsForAdminRole(role);
      },
    };

    const FakeConnModule = createAdminF6FakeConnectionModule();

    @Module({
      imports: [FakeConnModule, DataAccessModule, JwtModule.register({})],
      providers: [
        UserAdminService,
        ADMIN_ACCOUNTS_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        AdminActivityService,
        ADMIN_ACTIVITY_PORT_PROVIDER,
        { provide: AdminLoginLockout, useValue: lockoutStandIn },
        { provide: AdminScopeService, useValue: scopeStandIn },
        { provide: AdminRoleService, useValue: rolesStandIn },
      ],
    })
    class AdminAccountsPgModule {}

    moduleRef = await Test.createTestingModule({
      imports: [AdminAccountsPgModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .compile();

    service = moduleRef.get(UserAdminService);
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      checkF6Replayed(DIR, replayed);
    } finally {
      await moduleRef?.close();
      await pg?.server.stop();
      restoreEnv?.();
    }
  });

  async function seedAdmins(rows: AdminSeed[]): Promise<void> {
    await pool.query(
      `TRUNCATE "${SCHEMA}".user_admins, "${SCHEMA}".admin_activity_events CASCADE`,
    );
    for (const r of rows) {
      let sv: number | null = null;
      let svNull: boolean | null = null;
      let svText: string | null = null;
      const extra: Record<string, unknown> = {};

      if (r.session_version === null) {
        svNull = true;
      } else if (typeof r.session_version === 'string') {
        svText = r.session_version;
      } else if (typeof r.session_version === 'number') {
        if (
          Number.isInteger(r.session_version) &&
          r.session_version >= 0 &&
          r.session_version <= Number.MAX_SAFE_INTEGER
        ) {
          sv = r.session_version;
        } else {
          extra.session_version = r.session_version;
        }
      }

      const roleStoredNull = r.role === null ? true : null;
      const roleVal = r.role === null || r.role === undefined ? null : r.role;

      await pool.query(
        `INSERT INTO "${SCHEMA}".user_admins (
           id, username, email, password, role, role_stored_null,
           session_version, session_version_stored_null, session_version_text,
           scope_kind, scope_region_ids, scope_country_codes,
           created_at, updated_at, extra
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
           $13::timestamptz, $13::timestamptz, $14::jsonb
         )`,
        [
          r.id,
          r.username ?? null,
          r.email ?? null,
          r.password ?? null,
          roleVal,
          roleStoredNull,
          sv,
          svNull,
          svText,
          r.scope?.kind ?? null,
          r.scope?.regionIds ?? null,
          r.scope?.countryCodes ?? null,
          SEEDED_AT.toISOString(),
          JSON.stringify(extra),
        ],
      );
    }
  }

  async function snapshotRows() {
    const adminRes = await pool.query<{
      id: string;
      username: string | null;
      email: string | null;
      password: string | null;
      role: string | null;
      session_version: string | number | null;
      session_version_stored_null: boolean | null;
      session_version_text: string | null;
      scope_kind: string | null;
      scope_region_ids: string[] | null;
      scope_country_codes: string[] | null;
      extra: Record<string, unknown> | null;
      created_at: Date | string | null;
      updated_at: Date | string | null;
    }>(`SELECT * FROM "${SCHEMA}".user_admins`);
    const admins = new Map<string, Record<string, unknown>>();
    for (const r of adminRes.rows) {
      const sv =
        r.session_version !== null
          ? Number(r.session_version)
          : r.session_version_stored_null === true
            ? null
            : r.session_version_text !== null
              ? r.session_version_text
              : (r.extra?.session_version ?? undefined);
      const scope =
        r.scope_kind !== null
          ? {
              kind: r.scope_kind,
              ...(r.scope_region_ids !== null
                ? { regionIds: r.scope_region_ids }
                : {}),
              ...(r.scope_country_codes !== null
                ? { countryCodes: r.scope_country_codes }
                : {}),
            }
          : undefined;
      admins.set(r.id, {
        _id: { $oid: r.id },
        ...(r.created_at
          ? { createdAt: { $date: new Date(r.created_at).toISOString() } }
          : {}),
        ...(r.email !== null ? { email: r.email } : {}),
        ...(r.password !== null ? { password: r.password } : {}),
        ...(r.role !== null ? { role: r.role } : {}),
        ...(scope !== undefined ? { scope } : {}),
        ...(sv !== undefined ? { session_version: sv } : {}),
        ...(r.updated_at
          ? { updatedAt: { $date: new Date(r.updated_at).toISOString() } }
          : {}),
        ...(r.username !== null ? { username: r.username } : {}),
      });
    }

    const actRes = await pool.query<{
      id: string;
      action: string;
      actor_id: string | null;
      actor_label: string | null;
      actor_type: string;
      entity_id: string | null;
      entity_type: string;
      metadata: Record<string, unknown> | null;
      occurred_at: Date | string;
      summary: string;
    }>(`SELECT * FROM "${SCHEMA}".admin_activity_events`);
    const activity = new Map<string, Record<string, unknown>>();
    for (const r of actRes.rows) {
      activity.set(r.id, {
        action: r.action,
        actor_id: r.actor_id,
        actor_label: r.actor_label,
        actor_type: r.actor_type,
        entity_id: r.entity_id,
        entity_type: r.entity_type,
        ...(r.metadata !== null && Object.keys(r.metadata).length > 0
          ? { metadata: r.metadata }
          : {}),
        occurred_at: { $date: new Date(r.occurred_at).toISOString() },
        summary: r.summary,
      });
    }
    return { admins, activity };
  }

  function diffMap(
    before: Map<string, Record<string, unknown>>,
    after: Map<string, Record<string, unknown>>,
  ) {
    const out: Array<{ op: string; row: Record<string, unknown> }> = [];
    for (const [id, b] of before.entries()) {
      const a = after.get(id);
      if (!a) out.push({ op: 'deleted', row: b });
      else if (JSON.stringify(a) !== JSON.stringify(b)) {
        out.push({ op: 'updated', row: a });
      }
    }
    for (const [id, a] of after.entries()) {
      if (!before.has(id)) out.push({ op: 'inserted', row: a });
    }
    return out;
  }

  async function outcome(run: () => Promise<unknown>): Promise<unknown> {
    try {
      const answer = await run();
      return marked(
        JSON.parse(JSON.stringify({ answered: typed(answer) ?? null })),
      );
    } catch (error) {
      if (error instanceof HttpException) {
        return marked({
          threw: error.name,
          status: error.getStatus(),
          response: error.getResponse(),
        });
      }
      const failure = error as Error & { code?: unknown };
      return marked({
        threw: failure?.name ?? typeof error,
        message: String(failure?.message ?? error),
        ...(failure?.code === undefined ? {} : { code: failure.code }),
      });
    }
  }

  function stripInsertedId(row: Record<string, unknown>) {
    const copy = { ...row };
    delete copy._id;
    return copy;
  }

  function stripScopeEmptyLists(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stripScopeEmptyLists);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (k === '__v') {
          continue;
        } else if (
          k === 'scope' &&
          v &&
          typeof v === 'object' &&
          !Array.isArray(v)
        ) {
          const s = { ...(v as Record<string, unknown>) };
          if (Array.isArray(s.regionIds) && s.regionIds.length === 0) {
            delete s.regionIds;
          }
          if (Array.isArray(s.countryCodes) && s.countryCodes.length === 0) {
            delete s.countryCodes;
          }
          out[k] = s;
        } else {
          out[k] = stripScopeEmptyLists(v);
        }
      }
      return out;
    }
    return value;
  }

  async function runStep(
    name: string,
    run: () => Promise<unknown>,
    plan: {
      admins?: () => AdminSeed[];
      hooks?: PgQueryHook[];
      reserveFails?: unknown;
      driverErrorStep?: boolean;
    } = {},
  ): Promise<void> {
    const file = `${name}.json`;
    replayed.add(file);
    const recorded = JSON.parse(readFileSync(path.join(DIR, file), 'utf8')) as {
      output: Record<string, unknown>;
      effects: {
        rows: Record<
          string,
          Array<{ op: string; row: Record<string, unknown> }>
        >;
        logs: unknown[];
        standIns: Array<Record<string, unknown>>;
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
        'setTimeout',
        'clearTimeout',
      ],
    });
    standInCalls.length = 0;
    reserveFailure = plan.reserveFails;

    await seedAdmins(plan.admins?.() ?? []);
    const before = await snapshotRows();
    await logEffect.begin();

    const undoHooks = plan.hooks
      ? installPgQueryHooks(pool, plan.hooks)
      : undefined;
    let out: unknown;
    try {
      out = await outcome(run);
    } finally {
      undoHooks?.();
      reserveFailure = undefined;
    }

    const logs = await logEffect.end();
    const after = await snapshotRows();
    jest.useRealTimers();

    if (plan.driverErrorStep) {
      expect((out as Record<string, unknown>).threw).toBeDefined();
    } else if (recorded.output.threw === 'CastError') {
      expect(out).toStrictEqual({
        threw: 'Error',
        message: 'Invalid admin ObjectId: not-an-id',
      });
    } else {
      const stripDynamicId = (v: unknown): unknown => {
        const cleaned = stripScopeEmptyLists(v);
        if (
          cleaned &&
          typeof cleaned === 'object' &&
          'answered' in cleaned &&
          cleaned.answered &&
          typeof cleaned.answered === 'object' &&
          !Array.isArray(cleaned.answered) &&
          (name.startsWith('601-') ||
            name.startsWith('602-') ||
            name.startsWith('701-'))
        ) {
          return {
            answered: {
              ...(cleaned.answered as Record<string, unknown>),
              _id: '<generated-id>',
            },
          };
        }
        return cleaned;
      };
      expect(stripDynamicId(out)).toStrictEqual(
        stripDynamicId(recorded.output),
      );
    }

    const normActRow = (r: Record<string, unknown>) =>
      name.startsWith('601-') ||
      name.startsWith('602-') ||
      name.startsWith('701-')
        ? { ...r, entity_id: '<generated-id>' }
        : r;
    const rowsDiff: Record<
      string,
      Array<{ op: string; row: Record<string, unknown> }>
    > = {};
    const aDiff = diffMap(before.admins, after.admins).map((d) => ({
      op: d.op,
      row: d.op === 'inserted' ? stripInsertedId(d.row) : d.row,
    }));
    if (aDiff.length > 0) rowsDiff.useradmins = aDiff;
    const actDiff = diffMap(before.activity, after.activity).map((d) => ({
      op: d.op,
      row: normActRow(stripInsertedId(d.row)),
    }));
    if (actDiff.length > 0) rowsDiff.admin_activity_events = actDiff;

    const normRecordedRows: Record<string, unknown[]> = {};
    for (const [col, items] of Object.entries(recorded.effects.rows)) {
      normRecordedRows[col] = items.map((d) => {
        const base = stripScopeEmptyLists(
          d.op === 'inserted' ? stripInsertedId(d.row) : d.row,
        ) as Record<string, unknown>;
        return {
          op: d.op,
          row: col === 'admin_activity_events' ? normActRow(base) : base,
        };
      });
    }
    expect(marked(stripScopeEmptyLists(rowsDiff))).toStrictEqual(
      normRecordedRows,
    );
    expect(JSON.parse(JSON.stringify(logs))).toStrictEqual(
      recorded.effects.logs,
    );
    expect(marked(stripScopeEmptyLists(standInCalls))).toStrictEqual(
      stripScopeEmptyLists(recorded.effects.standIns),
    );
  }

  const login = (
    name: string,
    args: {
      email?: unknown;
      password?: string;
      rememberMe?: boolean;
      clientKey?: string | null;
    },
    plan: {
      admins?: () => AdminSeed[];
      hooks?: PgQueryHook[];
      reserveFails?: unknown;
    } = {},
  ) => {
    const email = args.email ?? 'admin-2@example.invalid';
    const password = args.password ?? PASSWORDS.A;
    const clientKey = args.clientKey === undefined ? CLIENT : args.clientKey;
    const dto = {
      email: email as string,
      password,
      ...(args.rememberMe === undefined ? {} : { rememberMe: args.rememberMe }),
    };
    it(name, () =>
      runStep(
        name,
        () =>
          clientKey === null
            ? service.login(dto)
            : service.login(dto, clientKey),
        { admins: () => pairSeed(), ...plan },
      ),
    );
  };

  describe('login', () => {
    login(
      '101-the-right-password-signs-in-and-answers-the-admin-without-its-hash',
      {},
    );
    login('102-remember-me-signs-a-thirty-day-token', { rememberMe: true });
    login('103-remember-me-false-signs-a-seven-day-token', {
      rememberMe: false,
    });
    login('104-a-wrong-password-is-refused-with-the-generic-answer', {
      password: PASSWORDS.C,
    });
    login('105-an-unknown-email-is-refused-with-the-same-answer', {
      email: 'nobody@example.invalid',
    });
    login('106-an-email-in-another-case-is-not-matched', {
      email: 'Admin-2@Example.Invalid',
    });
    login(
      '107-an-admin-stored-without-a-role-a-generation-or-a-scope-signs-in-at-the-defaults',
      {},
      {
        admins: () =>
          pairSeed({
            role: undefined,
            session_version: undefined,
            scope: undefined,
          }),
      },
    );
    login(
      '108-a-generation-stored-as-text-signs-in-as-a-number',
      {},
      { admins: () => pairSeed({ session_version: '4' }) },
    );
    login(
      '109-a-null-role-and-a-null-generation-are-kept-and-the-token-says-zero',
      {},
      { admins: () => pairSeed({ role: null, session_version: null }) },
    );
    login(
      '110-a-region-admin-answers-its-region-and-countries',
      {},
      {
        admins: () =>
          pairSeed({
            role: 'admin',
            scope: { kind: 'region', regionIds: ['sea'] },
          }),
      },
    );
    login(
      '111-the-lockout-refuses-before-any-read',
      {},
      {
        reserveFails: new HttpException(
          { statusCode: 429, message: 'Too many attempts' },
          429,
        ),
      },
    );
    login(
      '112-the-admin-read-fails-and-no-success-is-recorded',
      {},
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
    login('113-an-email-given-as-a-one-element-list-is-read-as-its-text', {
      email: ['admin-2@example.invalid'],
    });
    login(
      '114-an-admin-stored-without-a-password-fails-the-compare',
      {},
      { admins: () => pairSeed({ password: undefined }) },
    );
    login('115-with-no-client-key-the-lockout-is-keyed-to-the-default', {
      clientKey: null,
    });
    login(
      '116-an-admin-stored-first-without-an-email-is-passed-over-and-admin-2-signs-in',
      {},
      { admins: () => [emaillessAdmin(HASH.C), ...pairSeed()] },
    );
    login(
      '117-an-unknown-email-is-refused-though-an-admin-without-an-email-has-that-password',
      { email: 'nobody@example.invalid' },
      { admins: () => [emaillessAdmin(HASH.A), ...pairSeed()] },
    );
  });

  const byEmail = (
    name: string,
    email: string,
    plan: { admins?: () => AdminSeed[]; hooks?: PgQueryHook[] } = {},
  ) =>
    it(name, () =>
      runStep(name, () => service.findByEmail(email), {
        admins: () => pairSeed(),
        ...plan,
      }),
    );

  describe('findByEmail', () => {
    byEmail(
      '201-an-exact-email-answers-the-admin-without-its-hash',
      'admin-2@example.invalid',
    );
    byEmail('202-an-unknown-email-answers-null', 'nobody@example.invalid');
    byEmail(
      '203-an-email-in-another-case-answers-null',
      'ADMIN-2@example.invalid',
    );
    byEmail(
      '204-an-admin-stored-without-a-role-or-a-generation-answers-the-defaults',
      'admin-2@example.invalid',
      {
        admins: () => pairSeed({ role: undefined, session_version: undefined }),
      },
    );
    byEmail('205-the-read-fails', 'admin-2@example.invalid', {
      hooks: [
        {
          match: /FROM[\s\S]*user_admins/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
    byEmail(
      '206-an-admin-stored-first-without-an-email-is-passed-over-for-the-exact-email',
      'admin-2@example.invalid',
      { admins: () => [emaillessAdmin(HASH.C), ...pairSeed()] },
    );
    byEmail(
      '207-an-unknown-email-answers-null-though-an-admin-without-an-email-is-stored',
      'nobody@example.invalid',
      { admins: () => [emaillessAdmin(HASH.C), ...pairSeed()] },
    );
  });

  const byId = (
    name: string,
    id: string,
    plan: { admins?: () => AdminSeed[]; hooks?: PgQueryHook[] } = {},
  ) =>
    it(name, () =>
      runStep(name, () => service.findById(id), {
        admins: () => pairSeed(),
        ...plan,
      }),
    );

  describe('findById', () => {
    byId('301-an-id-answers-the-admin-without-its-hash', hex(2));
    byId('302-an-unknown-id-answers-null', UNKNOWN_ID);
    byId('303-a-text-that-is-not-an-id-rejects-before-any-read', 'not-an-id');
    byId(
      '304-an-admin-stored-without-a-role-a-generation-or-a-scope-answers-the-defaults',
      hex(2),
      {
        admins: () =>
          pairSeed({
            role: undefined,
            session_version: undefined,
            scope: undefined,
          }),
      },
    );
    byId('305-the-read-fails', hex(2), {
      hooks: [
        {
          match: /FROM[\s\S]*user_admins/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
  });

  const rename = (
    name: string,
    username: string,
    plan: {
      id?: string;
      admins?: () => AdminSeed[];
      hooks?: PgQueryHook[];
    } = {},
  ) => {
    const id = plan.id ?? hex(2);
    it(name, () =>
      runStep(name, () => service.updateOwnProfile(id, username, SELF), {
        admins: () => pairSeed(),
        ...plan,
      }),
    );
  };

  describe('updateOwnProfile', () => {
    rename(
      '401-a-display-name-is-trimmed-written-and-audited-with-the-previous-name',
      '  Renamed Admin  ',
      { admins: () => pairSeed({}, { username: 'Synthetic Admin 1' }) },
    );
    rename(
      '402-a-name-of-one-character-after-trimming-is-refused-before-any-read',
      '  a  ',
    );
    rename('403-a-name-of-two-characters-is-written', 'ab');
    rename('404-a-name-of-eighty-characters-is-written', 'n'.repeat(80));
    rename(
      '405-a-name-of-eighty-one-characters-is-refused-before-any-read',
      'n'.repeat(81),
    );
    rename(
      '406-an-unknown-admin-is-refused-before-any-write',
      'Renamed Admin',
      { id: UNKNOWN_ID },
    );
    rename(
      '407-an-admin-removed-after-the-read-is-refused-and-nothing-is-audited',
      'Renamed Admin',
      {
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `DELETE FROM "${SCHEMA}".user_admins WHERE id = $1`,
                [hex(2)],
              );
            },
          },
        ],
      },
    );
    rename('408-the-previous-read-fails', 'Renamed Admin', {
      hooks: [
        {
          match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
    rename('409-the-name-write-fails', 'Renamed Admin', {
      hooks: [
        {
          match: /UPDATE[\s\S]*user_admins/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
    rename(
      '410-the-audit-write-fails-after-the-name-is-written',
      'Renamed Admin',
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_activity_events/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    rename('411-an-admin-stored-without-a-name-gets-one', 'Renamed Admin', {
      admins: () => pairSeed({ username: undefined }),
    });
    rename(
      '412-an-admin-stored-without-an-email-is-audited-by-the-new-name',
      'Renamed Admin',
      { admins: () => pairSeed({ email: undefined }) },
    );
    rename(
      '413-a-text-that-is-not-an-id-rejects-before-any-write',
      'Renamed Admin',
      { id: 'not-an-id' },
    );
    rename(
      '414-an-admin-stored-after-the-read-is-refused-before-any-write',
      'Renamed Admin',
      {
        id: hex(3),
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `INSERT INTO "${SCHEMA}".user_admins (id, username, email, password, role, session_version, scope_kind, created_at, updated_at, extra)
                 VALUES ($1, 'Synthetic Admin 3', 'admin-3@example.invalid', $2, 'superadmin', 3, 'hq', $3::timestamptz, $3::timestamptz, '{}'::jsonb)`,
                [hex(3), HASH.C, SEEDED_AT.toISOString()],
              );
            },
          },
        ],
      },
    );
  });

  const atGeneration = (version: unknown) => () =>
    pairSeed({ session_version: version }, { session_version: version });

  const changePassword = (
    name: string,
    args: { current?: string; next?: string; id?: string },
    plan: { admins?: () => AdminSeed[]; hooks?: PgQueryHook[] } = {},
  ) => {
    const id = args.id ?? hex(2);
    const current = args.current ?? PASSWORDS.A;
    const next = args.next ?? PASSWORDS.B;
    it(name, () =>
      runStep(name, () => service.changeOwnPassword(id, current, next, SELF), {
        admins: () => pairSeed(),
        ...plan,
      }),
    );
  };

  describe('changeOwnPassword', () => {
    changePassword(
      '501-the-current-password-sets-the-new-one-and-moves-the-generation-on',
      {},
    );
    changePassword(
      '502-an-admin-at-generation-zero-is-matched-through-the-stored-zero',
      {},
      { admins: atGeneration(0) },
    );
    changePassword(
      '503-an-admin-stored-with-no-generation-is-matched-and-the-increment-creates-it',
      {},
      { admins: atGeneration(undefined) },
    );
    changePassword(
      '504-a-generation-moved-on-after-the-read-is-refused-and-nothing-commits',
      {},
      {
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `UPDATE "${SCHEMA}".user_admins SET session_version = session_version + 1 WHERE id = $1`,
                [hex(2)],
              );
            },
          },
        ],
      },
    );
    changePassword(
      '505-at-generation-zero-a-generation-moved-on-after-the-read-is-refused',
      {},
      {
        admins: atGeneration(0),
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `UPDATE "${SCHEMA}".user_admins SET session_version = 1 WHERE id = $1`,
                [hex(2)],
              );
            },
          },
        ],
      },
    );
    changePassword(
      '506-with-no-generation-a-generation-stored-after-the-read-is-refused',
      {},
      {
        admins: atGeneration(undefined),
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `UPDATE "${SCHEMA}".user_admins SET session_version = 1 WHERE id = $1`,
                [hex(2)],
              );
            },
          },
        ],
      },
    );
    changePassword(
      '507-a-generation-stored-as-null-is-refused-and-nothing-commits',
      {},
      { admins: atGeneration(null) },
    );
    changePassword(
      '508-a-fractional-generation-is-refused-and-nothing-commits',
      {},
      { admins: atGeneration(1.5) },
    );
    changePassword(
      '509-a-negative-generation-is-refused-and-nothing-commits',
      {},
      { admins: atGeneration(-1) },
    );
    changePassword(
      '510-generation-one-is-matched-exactly',
      {},
      { admins: atGeneration(1) },
    );
    changePassword(
      '511-the-largest-safe-generation-is-matched-exactly',
      {},
      { admins: atGeneration(Number.MAX_SAFE_INTEGER) },
    );
    changePassword(
      '512-a-generation-past-the-largest-safe-integer-is-refused',
      {},
      { admins: atGeneration(Number.MAX_SAFE_INTEGER + 1) },
    );
    changePassword('514-the-same-password-twice-is-refused-before-any-read', {
      next: PASSWORDS.A,
    });
    changePassword(
      '515-a-current-password-over-seventy-two-bytes-is-refused-before-any-read',
      { current: OVER_LIMIT },
    );
    changePassword(
      '516-a-new-password-over-seventy-two-bytes-is-refused-before-any-read',
      { next: OVER_LIMIT },
    );
    changePassword(
      '517-passwords-of-exactly-seventy-two-bytes-pass-the-length-check',
      { current: PASSWORDS.D72, next: PASSWORDS.B },
      { admins: () => pairSeed({ password: HASH.D72 }) },
    );
    changePassword('518-an-unknown-admin-is-refused-before-any-session', {
      id: UNKNOWN_ID,
    });
    changePassword(
      '519-a-wrong-current-password-is-refused-before-any-session',
      { current: PASSWORDS.C },
    );
    changePassword(
      '520-an-admin-stored-without-a-password-fails-the-compare',
      {},
      { admins: () => pairSeed({ password: undefined }) },
    );
    changePassword(
      '521-the-account-write-fails-and-nothing-commits',
      {},
      {
        hooks: [
          {
            match: /UPDATE[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    changePassword(
      '522-the-audit-write-fails-after-the-account-write-and-it-rolls-back',
      {},
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_activity_events/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    changePassword(
      '523-an-audit-row-written-and-then-failed-rolls-every-write-back',
      {},
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_activity_events/i,
            call: 1,
            after: () => {
              throw new Error('mongo down after the write');
            },
          },
        ],
      },
    );
    changePassword(
      '524-a-commit-that-fails-once-runs-the-change-again-and-commits-it-once',
      {},
      {
        hooks: [
          {
            match: /^COMMIT\b/i,
            call: 1,
            instead: async (orig) => {
              await orig('ROLLBACK');
              throw Object.assign(new Error('serialization_failure'), {
                code: '40001',
              });
            },
          },
        ],
      },
    );
    changePassword(
      '525-the-admin-read-fails-before-any-session',
      {},
      {
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    changePassword(
      '526-an-admin-stored-without-an-email-is-audited-by-the-actor-label',
      {},
      { admins: () => pairSeed({ email: undefined }) },
    );
    changePassword('527-a-text-that-is-not-an-id-rejects-before-any-session', {
      id: 'not-an-id',
    });
    changePassword(
      '528-the-same-over-long-password-twice-is-refused-as-the-same-password',
      { current: OVER_LIMIT, next: OVER_LIMIT },
    );
    changePassword(
      '529-a-generation-removed-after-the-read-is-refused-and-nothing-commits',
      {},
      {
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `UPDATE "${SCHEMA}".user_admins SET session_version = NULL, session_version_stored_null = NULL WHERE id = $1`,
                [hex(2)],
              );
            },
          },
        ],
      },
    );
    changePassword(
      '530-a-generation-set-to-null-after-the-read-is-refused-and-nothing-commits',
      {},
      {
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `UPDATE "${SCHEMA}".user_admins SET session_version = NULL, session_version_stored_null = true WHERE id = $1`,
                [hex(2)],
              );
            },
          },
        ],
      },
    );
  });

  const register = (
    name: string,
    args: { email?: string; access?: AdminGeoAccess },
    plan: {
      admins?: () => AdminSeed[];
      hooks?: PgQueryHook[];
      driverErrorStep?: boolean;
    } = {},
  ) => {
    const body = {
      email: args.email ?? 'new.admin@example.invalid',
      username: 'New Synthetic Admin',
      password: PASSWORDS.B,
    };
    it(name, () =>
      runStep(
        name,
        () =>
          args.access === undefined
            ? service.register(body, MANAGER)
            : service.register(body, MANAGER, args.access),
        { admins: () => pairSeed(), ...plan },
      ),
    );
  };

  describe('register', () => {
    register('601-a-head-office-actor-registers-a-head-office-admin', {});
    register('602-a-head-office-access-given-explicitly-registers-the-same', {
      access: HQ_ACCESS,
    });
    register('603-a-country-actor-is-refused-before-any-write', {
      access: COUNTRY_ACCESS,
    });
    register('604-a-region-actor-is-refused-before-any-write', {
      access: REGION_ACCESS,
    });
    register(
      '605-an-email-already-stored-is-refused-by-the-unique-index',
      { email: 'admin-2@example.invalid' },
      { driverErrorStep: true },
    );
    register(
      '606-the-admin-write-fails',
      {},
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    register(
      '607-the-audit-write-fails-after-the-admin-is-stored',
      {},
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_activity_events/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
  });

  const create = (
    name: string,
    fields: Record<string, unknown>,
    plan: { driverErrorStep?: boolean } = {},
  ) =>
    it(name, () =>
      runStep(name, () => service.create(fields as never, MANAGER), {
        admins: () => pairSeed(),
        ...plan,
      }),
    );

  describe('create', () => {
    create('701-the-fields-are-stored-as-given-and-audited', {
      email: 'created.admin@example.invalid',
      username: 'Created Synthetic Admin',
      password: HASH.A,
      role: 'support',
    });
    create(
      '702-an-email-already-stored-is-refused-and-nothing-is-audited',
      {
        email: 'admin-2@example.invalid',
        username: 'Created Synthetic Admin',
        password: HASH.A,
      },
      { driverErrorStep: true },
    );
    create(
      '703-fields-the-schema-requires-are-refused-before-any-write',
      {},
      { driverErrorStep: true },
    );
  });

  describe('findAll', () => {
    const list = (
      name: string,
      plan: { admins?: () => AdminSeed[]; hooks?: PgQueryHook[] } = {},
    ) => it(name, () => runStep(name, () => service.findAll(), plan));

    list('801-every-admin-is-listed-in-stored-order-without-hashes', {
      admins: () => [
        adminSeed(5, { role: 'viewer' }),
        adminSeed(3, {
          role: undefined,
          session_version: undefined,
          scope: undefined,
        }),
        adminSeed(4, { scope: { kind: 'country', countryCodes: ['TH'] } }),
      ],
    });
    list('802-no-admins-answers-an-empty-list', { admins: () => [] });
    list('803-the-read-fails', {
      admins: () => pairSeed(),
      hooks: [
        {
          match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
  });

  describe('findOne', () => {
    const one = (
      name: string,
      id: unknown,
      plan: { hooks?: PgQueryHook[] } = {},
    ) =>
      it(name, () =>
        runStep(name, () => service.findOne(id as number), {
          admins: () => pairSeed(),
          ...plan,
        }),
      );
    one('901-an-id-answers-the-admin-without-its-hash', hex(2));
    one('902-an-unknown-id-answers-null', UNKNOWN_ID);
    one('903-a-text-that-is-not-an-id-rejects', 'not-an-id');
    one('904-the-read-fails', hex(2), {
      hooks: [
        {
          match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
  });

  describe('update', () => {
    const update = (
      name: string,
      patch: Record<string, unknown>,
      plan: {
        id?: string;
        admins?: () => AdminSeed[];
        hooks?: PgQueryHook[];
      } = {},
    ) => {
      const id = plan.id ?? hex(2);
      it(name, () =>
        runStep(
          name,
          () =>
            service.update(id as unknown as number, patch as never, MANAGER),
          { admins: () => pairSeed(), ...plan },
        ),
      );
    };

    update(
      '1001-a-role-change-is-written-and-audited-with-the-previous-role',
      { role: 'approver' },
      { admins: () => pairSeed({}, { role: 'viewer' }) },
    );
    update(
      '1002-a-region-scope-is-checked-against-the-regions-and-stored-in-lower-case',
      { scope: { kind: 'region', regionIds: ['SEA'] } },
    );
    update('1003-a-scope-naming-an-unknown-region-is-refused-after-the-read', {
      scope: { kind: 'region', regionIds: ['atlantis'] },
    });
    update(
      '1004-an-unknown-admin-answers-null-and-nothing-is-audited',
      { role: 'approver' },
      { id: UNKNOWN_ID },
    );
    update('1005-fields-outside-the-schema-are-not-stored', {
      role: 'support',
      expectedRole: 'superadmin',
    });
    update(
      '1006-the-previous-read-fails',
      { role: 'approver' },
      {
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    update(
      '1007-the-write-fails',
      { role: 'approver' },
      {
        hooks: [
          {
            match: /UPDATE[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    update(
      '1008-the-audit-write-fails-after-the-write',
      { role: 'approver' },
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_activity_events/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    update(
      '1009-a-role-written-to-an-admin-stored-without-one',
      { role: 'approver' },
      { admins: () => pairSeed({ role: undefined }) },
    );
    update(
      '1010-an-admin-stored-without-an-email-is-audited-by-name',
      { role: 'approver' },
      { admins: () => pairSeed({ email: undefined }) },
    );
    update(
      '1011-an-admin-stored-after-the-read-is-written-with-no-previous-role',
      { role: 'approver' },
      {
        id: hex(3),
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `INSERT INTO "${SCHEMA}".user_admins (id, username, email, password, role, session_version, scope_kind, created_at, updated_at, extra)
                 VALUES ($1, 'Synthetic Admin 3', 'admin-3@example.invalid', $2, 'superadmin', 3, 'hq', $3::timestamptz, $3::timestamptz, '{}'::jsonb)`,
                [hex(3), HASH.C, SEEDED_AT.toISOString()],
              );
            },
          },
        ],
      },
    );
  });

  describe('remove', () => {
    const remove = (
      name: string,
      id: string,
      plan: { hooks?: PgQueryHook[] } = {},
    ) =>
      it(name, () =>
        runStep(name, () => service.remove(id as unknown as number), {
          admins: () => pairSeed(),
          ...plan,
        }),
      );
    remove('1101-an-id-deletes-that-admin-only', hex(2));
    remove('1102-an-unknown-id-deletes-nothing', UNKNOWN_ID);
    remove('1103-a-text-that-is-not-an-id-rejects', 'not-an-id');
    remove('1104-the-delete-fails', hex(2), {
      hooks: [
        {
          match: /DELETE FROM[\s\S]*user_admins/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
  });
});
