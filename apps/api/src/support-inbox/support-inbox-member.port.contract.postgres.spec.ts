import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSupportInboxMemberPortContract,
  type StoredMemberFixture,
  type SupportInboxMemberContractHarness,
} from './support-inbox-member.port.contract';
import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[support-inbox-member postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function installBrokenUsersView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".users AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS id_firebase,
      ''::text COLLATE "C" AS id_line,
      ''::text COLLATE "C" AS merged_into_user_id,
      NULL::jsonb AS merged_into_user_id_raw,
      '{}'::text[] AS merged_account_ids,
      NULL::jsonb AS merged_account_ids_raw,
      NULL::timestamptz AS anonymized_at,
      NULL::jsonb AS anonymized_at_raw,
      NULL::timestamptz AS deletion_requested_at,
      ''::text AS market,
      ''::text AS country,
      ''::text COLLATE "C" AS country_kind,
      NULL::jsonb AS country_raw,
      ''::text AS locale,
      ''::text COLLATE "C" AS locale_kind,
      NULL::jsonb AS locale_raw,
      0::bigint AS seq,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      NULL::jsonb AS extra
    WHERE (1 / 0) = 0
  `);
}

function encodeFixture(row: StoredMemberFixture) {
  const nullKeys: string[] = [];
  const extraRaw: Record<string, unknown> = {};

  const isNull = (key: keyof StoredMemberFixture): boolean => {
    if (key in row && row[key] === null) {
      nullKeys.push(key);
      return true;
    }
    return false;
  };

  let mergedInto: string | null = null;
  let mergedIntoRaw: unknown = null;
  if (!isNull('merged_into_user_id') && 'merged_into_user_id' in row) {
    const val = row.merged_into_user_id;
    if (typeof val === 'object' && val !== null && 'id' in val) {
      mergedInto = String((val as { id: string }).id).toLowerCase();
    } else {
      mergedIntoRaw = val;
    }
  }

  let mergedAccountIds: string[] | null = null;
  let mergedAccountIdsRaw: unknown = null;
  if (!isNull('merged_account_ids') && 'merged_account_ids' in row) {
    const val = row.merged_account_ids;
    if (
      Array.isArray(val) &&
      val.every(
        (item) => typeof item === 'object' && item !== null && 'id' in item,
      )
    ) {
      mergedAccountIds = val.map((item) =>
        String((item as { id: string }).id).toLowerCase(),
      );
    } else if (Array.isArray(val)) {
      mergedAccountIdsRaw = val.map((item) =>
        typeof item === 'object' && item !== null && 'id' in item
          ? { __pg_oid: String((item as { id: string }).id).toLowerCase() }
          : item,
      );
    } else {
      mergedAccountIdsRaw = val;
    }
  }

  let anonymizedAt: string | null = null;
  if (!isNull('anonymized_at') && row.anonymized_at instanceof Date) {
    anonymizedAt = row.anonymized_at.toISOString();
  }

  let deletionRequestedAt: string | null = null;
  if (
    !isNull('deletion_requested_at') &&
    row.deletion_requested_at instanceof Date
  ) {
    deletionRequestedAt = row.deletion_requested_at.toISOString();
  }

  let country: string | null = null;
  let countryKind: string | null = null;
  let countryRaw: unknown = null;
  if (isNull('country')) {
    countryKind = 'null';
  } else if ('country' in row) {
    if (typeof row.country === 'string') country = row.country;
    else {
      countryKind = 'json';
      countryRaw = row.country;
    }
  }

  let locale: string | null = null;
  let localeKind: string | null = null;
  let localeRaw: unknown = null;
  if (isNull('locale')) {
    localeKind = 'null';
  } else if ('locale' in row) {
    if (typeof row.locale === 'string') locale = row.locale;
    else {
      localeKind = 'json';
      localeRaw = row.locale;
    }
  }

  let market: string | null = null;
  if (!isNull('market') && 'market' in row) {
    if (typeof row.market === 'string') market = row.market;
    else extraRaw.market = row.market;
  }

  let idLine: string | null = null;
  if (!isNull('id_line') && typeof row.id_line === 'string') {
    idLine = row.id_line;
  }

  const idHex = row._id.toLowerCase();
  const extra =
    Object.keys(extraRaw).length > 0
      ? JSON.stringify({ __pg_raw: extraRaw })
      : null;

  return {
    id: idHex,
    idFirebase: `__synthetic_sim_${idHex}`,
    username: row.username ?? null,
    market,
    country,
    countryKind,
    countryRaw: countryRaw === null ? null : JSON.stringify(countryRaw),
    locale,
    localeKind,
    localeRaw: localeRaw === null ? null : JSON.stringify(localeRaw),
    idLine,
    anonymizedAt,
    deletionRequestedAt,
    mergedInto,
    mergedIntoRaw:
      mergedIntoRaw === null ? null : JSON.stringify(mergedIntoRaw),
    mergedAccountIds,
    mergedAccountIdsRaw:
      mergedAccountIdsRaw === null ? null : JSON.stringify(mergedAccountIdsRaw),
    nullKeys: nullKeys.length > 0 ? nullKeys : null,
    extra,
  };
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): SupportInboxMemberContractHarness {
  const exec = toPgExecutor(pool);
  const table = pgTable('users', schema);
  return {
    port: () => new PostgresSupportInboxMemberAdapter(pool, schema),
    brokenPort: () => new PostgresSupportInboxMemberAdapter(pool, brokenSchema),
    reset: async () => {
      await exec.query(pgSql`TRUNCATE TABLE ${table} CASCADE`);
    },
    storeMember: async (row) => {
      const c = encodeFixture(row);
      await exec.query(pgSql`
        INSERT INTO ${table} (
          id, id_firebase, username, market,
          country, country_kind, country_raw,
          locale, locale_kind, locale_raw,
          id_line, anonymized_at, deletion_requested_at,
          merged_into_user_id, merged_into_user_id_raw,
          merged_account_ids, merged_account_ids_raw,
          stored_null_keys, extra
        ) VALUES (
          ${c.id}, ${c.idFirebase}, ${c.username}, ${c.market},
          ${c.country}, ${c.countryKind}, ${c.countryRaw}::jsonb,
          ${c.locale}, ${c.localeKind}, ${c.localeRaw}::jsonb,
          ${c.idLine}, ${c.anonymizedAt}::timestamptz,
          ${c.deletionRequestedAt}::timestamptz,
          ${c.mergedInto}, ${c.mergedIntoRaw}::jsonb,
          ${c.mergedAccountIds}::text[], ${c.mergedAccountIdsRaw}::jsonb,
          ${c.nullKeys}::text[], ${c.extra}::jsonb
        )
      `);
    },
  };
}

describePostgres(
  'PostgresSupportInboxMemberAdapter on PostgreSQL (#6468 Part 10a)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('simmain');
      brokenSchema = await server.createSchema('simbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await installBrokenUsersView(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema name', () => {
      expect(
        () =>
          new PostgresSupportInboxMemberAdapter(
            {} as PgConnection,
            'bad-schema!',
          ),
      ).toThrow(/schema/i);
    });

    describe('contract assertions', () => {
      describeSupportInboxMemberPortContract('PostgreSQL', () =>
        createHarness(pool, schema, brokenSchema),
      );
    });

    describeZones(`with database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const res = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (res.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeSupportInboxMemberPortContract(`PostgreSQL (${ZONE})`, () =>
        createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
