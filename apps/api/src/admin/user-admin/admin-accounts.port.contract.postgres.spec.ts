import {
  asIsoOrNull,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminAccountsPortContract,
  type SeedAccount,
} from './admin-accounts.port.contract';
import { PostgresAdminAccountsAdapter } from './admin-accounts.postgres.adapter';
import { describeAdminRosterContract } from './admin-accounts.roster.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-accounts postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;

const KNOWN_KEYS = new Set([
  '_id',
  'username',
  'password',
  'email',
  'session_version',
  'role',
  'scope',
  'createdAt',
  'updatedAt',
]);

const RESERVED_EXTRA_KEYS = new Set([
  'email_stored_null',
  'username_stored_null',
  'password_stored_null',
  'scope_stored_null',
  'scope_extra',
]);

type StoredAdminSqlRow = {
  id: string;
  username: string | null;
  password: string | null;
  email: string | null;
  session_version: string | number | null;
  session_version_stored_null: boolean | null;
  session_version_text: string | null;
  role: string | null;
  role_stored_null: boolean | null;
  scope_kind: string | null;
  scope_region_ids: string[] | null;
  scope_country_codes: string[] | null;
  created_at: string | null;
  updated_at: string | null;
  extra: unknown;
};

async function seedAdmin(
  pool: Pool,
  schema: string,
  row: SeedAccount,
): Promise<void> {
  const extra: Record<string, unknown> = {};

  let username: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'username')) {
    if (typeof row.username === 'string' && row.username.length > 0) {
      username = row.username;
    } else {
      extra.username = row.username;
    }
  }

  let password: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'password')) {
    if (typeof row.password === 'string' && row.password.length > 0) {
      password = row.password;
    } else {
      extra.password = row.password;
    }
  }

  let email: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'email')) {
    if (typeof row.email === 'string' && row.email.length > 0) {
      email = row.email;
    } else {
      extra.email = row.email;
    }
  }

  let role: string | null = null;
  let roleStoredNull: boolean | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'role')) {
    if (row.role === null) {
      roleStoredNull = true;
    } else if (typeof row.role === 'string') {
      role = row.role;
    } else {
      extra.role = row.role;
    }
  }

  let sessionVersion: number | null = null;
  let sessionVersionStoredNull: boolean | null = null;
  let sessionVersionText: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'session_version')) {
    if (row.session_version === null) {
      sessionVersionStoredNull = true;
    } else if (
      typeof row.session_version === 'number' &&
      Number.isInteger(row.session_version) &&
      row.session_version >= 0
    ) {
      sessionVersion = row.session_version;
    } else if (typeof row.session_version === 'string') {
      sessionVersionText = row.session_version;
    } else {
      extra.session_version = row.session_version;
    }
  }

  let scopeKind: string | null = null;
  let scopeRegionIds: string[] | null = null;
  let scopeCountryCodes: string[] | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'scope')) {
    if (row.scope === null) {
      extra.scope_stored_null = true;
    } else if (
      typeof row.scope === 'object' &&
      !Array.isArray(row.scope) &&
      row.scope !== null
    ) {
      const s = row.scope as Record<string, unknown>;
      if (typeof s.kind === 'string') scopeKind = s.kind;
      if (Array.isArray(s.regionIds)) {
        scopeRegionIds = s.regionIds.map((v) => String(v));
      }
      if (Array.isArray(s.countryCodes)) {
        scopeCountryCodes = s.countryCodes.map((v) => String(v));
      }
      const scopeExtra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(s)) {
        if (k !== 'kind' && k !== 'regionIds' && k !== 'countryCodes') {
          scopeExtra[k] = v;
        }
      }
      if (Object.keys(scopeExtra).length > 0) {
        extra.scope_extra = scopeExtra;
      }
    }
  }

  for (const [k, v] of Object.entries(row)) {
    if (!KNOWN_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }

  await pool.query(
    `INSERT INTO "${schema}".user_admins (
       id, username, password, email,
       session_version, session_version_stored_null, session_version_text,
       role, role_stored_null,
       scope_kind, scope_region_ids, scope_country_codes,
       extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6, $7,
       $8, $9,
       $10, $11, $12,
       $13::jsonb, $14::timestamptz, $15::timestamptz
     )`,
    [
      row._id.toLowerCase(),
      username,
      password,
      email,
      sessionVersion,
      sessionVersionStoredNull,
      sessionVersionText,
      role,
      roleStoredNull,
      scopeKind,
      scopeRegionIds,
      scopeCountryCodes,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      asIsoOrNull(row.createdAt),
      asIsoOrNull(row.updatedAt),
    ],
  );
}

function sqlRowToStored(row: StoredAdminSqlRow): Record<string, unknown> {
  const extra =
    row.extra !== null &&
    typeof row.extra === 'object' &&
    !Array.isArray(row.extra)
      ? (row.extra as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.username !== null) {
    out.username = row.username;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'username')) {
    out.username = extra.username;
  }
  if (row.email !== null) {
    out.email = row.email;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'email')) {
    out.email = extra.email;
  }
  if (row.password !== null) {
    out.password = row.password;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'password')) {
    out.password = extra.password;
  }
  if (row.role !== null) {
    out.role = row.role;
  } else if (row.role_stored_null === true) {
    out.role = null;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'role')) {
    out.role = extra.role;
  }
  if (row.session_version !== null) {
    out.session_version = Number(row.session_version);
  } else if (row.session_version_stored_null === true) {
    out.session_version = null;
  } else if (row.session_version_text !== null) {
    out.session_version = row.session_version_text;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'session_version')) {
    out.session_version = extra.session_version;
  }

  if (extra.scope_stored_null === true) {
    out.scope = null;
  } else if (
    row.scope_kind !== null ||
    row.scope_region_ids !== null ||
    row.scope_country_codes !== null
  ) {
    const scope: Record<string, unknown> = {};
    if (row.scope_kind !== null) scope.kind = row.scope_kind;
    if (row.scope_region_ids !== null) scope.regionIds = row.scope_region_ids;
    if (row.scope_country_codes !== null) {
      scope.countryCodes = row.scope_country_codes;
    }
    if (
      extra.scope_extra !== undefined &&
      extra.scope_extra !== null &&
      typeof extra.scope_extra === 'object' &&
      !Array.isArray(extra.scope_extra)
    ) {
      Object.assign(scope, extra.scope_extra);
    }
    out.scope = scope;
  }

  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);

  for (const [k, v] of Object.entries(extra)) {
    if (
      RESERVED_EXTRA_KEYS.has(k) ||
      k === 'username' ||
      k === 'email' ||
      k === 'password' ||
      k === 'role' ||
      k === 'session_version'
    ) {
      continue;
    }
    out[k] = v;
  }

  return out;
}

describePostgres('PostgresAdminAccountsAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('acct');
    brokenSchema = await server.createSchema('acctbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".user_admins AS
         SELECT ''::text AS id, ''::text AS username, ''::text AS password, ''::text AS email,
                0::bigint AS session_version, false AS session_version_stored_null,
                ''::text AS session_version_text, ''::text AS role, false AS role_stored_null,
                ''::text AS scope_kind, ARRAY[]::text[] AS scope_region_ids,
                ARRAY[]::text[] AS scope_country_codes,
                now() AS created_at, now() AS updated_at,
                0::bigint AS seq, NULL::jsonb AS extra
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".admin_security_locks AS
         SELECT ''::text AS id, 0::bigint AS sequence
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = () => ({
    port: () => new PostgresAdminAccountsAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".user_admins, "${schema}".admin_security_locks`,
      );
    },
    store: async (rows: SeedAccount[]) => {
      for (const row of rows) {
        await seedAdmin(pool, schema, row);
      }
    },
    stored: async () => {
      const result = await pool.query<StoredAdminSqlRow>(
        `SELECT id, username, password, email,
                session_version, session_version_stored_null, session_version_text,
                role, role_stored_null,
                scope_kind, scope_region_ids, scope_country_codes,
                ${utcCol('created_at')}, ${utcCol('updated_at')}, extra
         FROM "${schema}".user_admins
         ORDER BY seq ASC NULLS LAST, id ASC`,
      );
      return result.rows.map(sqlRowToStored);
    },
    storedLocks: async () => {
      const result = await pool.query<{
        id: string;
        sequence: string | number;
      }>(
        `SELECT id, sequence FROM "${schema}".admin_security_locks ORDER BY id ASC`,
      );
      return result.rows.map((row) => ({
        _id: row.id,
        sequence: Number(row.sequence),
      }));
    },
    idOf: (hex: string) => hex.toLowerCase(),
    brokenPort: () => new PostgresAdminAccountsAdapter(pool, brokenSchema),
    isStoreDownError: (error: unknown) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000';
    },
  });

  describeAdminAccountsPortContract('PostgreSQL', makeHarness);
  describeAdminRosterContract('PostgreSQL', makeHarness);

  it('preserves UTC timestamps under a non-UTC session TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminAccountsAdapter(tzPool, schema);
    await pool.query(`TRUNCATE "${schema}".user_admins`);

    const created = await tzAdapter.createAdmin(
      {
        username: 'TZ Admin',
        email: 'tz-admin@example.invalid',
        password: 'synthetic-hash-tz',
      },
      null,
    );
    const found = await tzAdapter.findAdminByEmail('tz-admin@example.invalid');
    expect(found?.createdAt?.toISOString()).toBe(
      created.createdAt?.toISOString(),
    );
    expect(found?.updatedAt?.toISOString()).toBe(
      created.updatedAt?.toISOString(),
    );
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminAccountsAdapter({} as PgPoolConnection, 'Bad-Schema'),
    ).toThrow(/schema/);
  });
});
