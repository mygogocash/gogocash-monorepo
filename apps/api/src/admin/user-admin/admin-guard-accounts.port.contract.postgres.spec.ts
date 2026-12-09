import { asIsoOrNull } from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminGuardAccountsPortContract,
  type SeedAccount,
} from './admin-guard-accounts.port.contract';
import { PostgresAdminGuardAccountsAdapter } from './admin-guard-accounts.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-guard-accounts postgres spec] skipped: ${skipReason}`);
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

describePostgres('PostgresAdminGuardAccountsAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let readCount = 0;

  const countingConnection = (): PgPoolConnection => ({
    query: ((text: string, values?: readonly unknown[]) => {
      readCount += 1;
      return pool.query(text, values as unknown[]);
    }) as Pool['query'],
    connect: pool.connect.bind(pool) as Pool['connect'],
  });

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('guardacct');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminGuardAccountsPortContract('PostgreSQL', () => ({
    port: () =>
      new PostgresAdminGuardAccountsAdapter(countingConnection(), schema),
    reset: async () => {
      readCount = 0;
      await pool.query(`TRUNCATE "${schema}".user_admins`);
    },
    store: async (rows: SeedAccount[]) => {
      for (const row of rows) {
        await seedAdmin(pool, schema, row);
      }
    },
    idOf: (hex: string) => hex.toLowerCase(),
    countReads: async (run) => {
      const start = readCount;
      await run();
      return readCount - start;
    },
    observeStoreFailure: async (run) => {
      const storeError = new Error('synthetic postgres failure');
      const brokenConn: PgPoolConnection = {
        query: (async () => {
          throw storeError;
        }) as Pool['query'],
        connect: (async () => ({
          query: (async () => {
            throw storeError;
          }) as Pool['query'],
          release: () => undefined,
        })) as Pool['connect'],
      };
      const brokenPort = new PostgresAdminGuardAccountsAdapter(
        brokenConn,
        schema,
      );
      const result = await run(brokenPort);
      return { result, storeError };
    },
  }));

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminGuardAccountsAdapter(
          {} as PgPoolConnection,
          'Bad-Schema',
        ),
    ).toThrow(/schema/);
  });
});
