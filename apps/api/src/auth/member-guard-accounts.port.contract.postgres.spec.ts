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
  describeMemberGuardAccountsPortContract,
  type MemberGuardAccountsContractHarness,
  type MemberGuardAccountsSeed,
} from './member-guard-accounts.port.contract';
import { PostgresMemberGuardAccountsAdapter } from './member-guard-accounts.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[member-guard-accounts postgres spec] skipped: ${skipReason}`);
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
      false::boolean AS disabled,
      ''::text COLLATE "C" AS disabled_text,
      0::bigint AS session_version,
      ''::text COLLATE "C" AS session_version_text,
      ''::text COLLATE "C" AS merged_into_user_id,
      NULL::jsonb AS merged_into_user_id_raw,
      NULL::timestamptz AS anonymized_at,
      NULL::jsonb AS anonymized_at_raw,
      NULL::timestamptz AS sessions_revoked_at,
      ''::text COLLATE "C" AS verified_phone_e164,
      ''::text COLLATE "C" AS verified_phone_e164_kind,
      NULL::jsonb AS verified_phone_e164_raw,
      ''::text COLLATE "C" AS id_firebase,
      ''::text COLLATE "C" AS id_password,
      ''::text COLLATE "C" AS id_google,
      ''::text COLLATE "C" AS id_facebook,
      ''::text AS provider,
      '{}'::text[] AS retired_password_uids,
      false::boolean AS email_verified,
      NULL::jsonb AS email_verified_raw,
      ''::text COLLATE "C" AS email,
      0::bigint AS seq,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      NULL::jsonb AS extra
    WHERE (1 / 0) = 0
  `);
}

function buildUserRowColumns(row: MemberGuardAccountsSeed) {
  const nullKeys: string[] = [];
  const extraRaw: Record<string, unknown> = {};

  const trackNullOrValue = (key: string) => {
    if (key in row && row[key] === null) {
      nullKeys.push(key);
      return true;
    }
    return false;
  };

  let disabled: boolean | null = null;
  let disabledText: string | null = null;
  if (!trackNullOrValue('disabled') && 'disabled' in row) {
    if (typeof row.disabled === 'boolean') disabled = row.disabled;
    else if (typeof row.disabled === 'string') disabledText = row.disabled;
    else extraRaw.disabled = row.disabled;
  }

  let sessionVersion: number | null = null;
  let sessionVersionText: string | null = null;
  if (!trackNullOrValue('session_version') && 'session_version' in row) {
    if (typeof row.session_version === 'number') {
      sessionVersion = row.session_version;
    } else if (typeof row.session_version === 'string') {
      sessionVersionText = row.session_version;
    } else {
      extraRaw.session_version = row.session_version;
    }
  }

  let mergedInto: string | null = null;
  let mergedIntoRaw: unknown = null;
  if (
    !trackNullOrValue('merged_into_user_id') &&
    'merged_into_user_id' in row
  ) {
    const val = row.merged_into_user_id;
    if (typeof val === 'string') {
      mergedIntoRaw = val;
      if (/^[0-9a-f]{24}$/i.test(val)) mergedInto = val.toLowerCase();
    } else if (val && typeof val === 'object' && '_bsontype' in val) {
      mergedInto = String(val).toLowerCase();
    } else {
      mergedIntoRaw = val;
    }
  }

  let anonymizedAt: string | null = null;
  let anonymizedAtRaw: unknown = null;
  if (!trackNullOrValue('anonymized_at') && 'anonymized_at' in row) {
    if (row.anonymized_at instanceof Date) {
      anonymizedAt = row.anonymized_at.toISOString();
    } else {
      anonymizedAtRaw = row.anonymized_at;
    }
  }

  let sessionsRevokedAt: string | null = null;
  if (
    !trackNullOrValue('sessions_revoked_at') &&
    'sessions_revoked_at' in row
  ) {
    if (row.sessions_revoked_at instanceof Date) {
      sessionsRevokedAt = row.sessions_revoked_at.toISOString();
    } else {
      extraRaw.sessions_revoked_at = row.sessions_revoked_at;
    }
  }

  let verifiedPhone: string | null = null;
  let verifiedPhoneKind: string | null = null;
  let verifiedPhoneRaw: unknown = null;
  if (trackNullOrValue('verified_phone_e164')) {
    verifiedPhoneKind = 'null';
  } else if ('verified_phone_e164' in row) {
    if (typeof row.verified_phone_e164 === 'string') {
      verifiedPhone = row.verified_phone_e164;
    } else {
      verifiedPhoneRaw = row.verified_phone_e164;
    }
  }

  const plainString = (key: string): string | null => {
    if (trackNullOrValue(key) || !(key in row)) return null;
    if (typeof row[key] === 'string') return row[key] as string;
    extraRaw[key] = row[key];
    return null;
  };

  let emailVerified: boolean | null = null;
  let emailVerifiedRaw: unknown = null;
  if (!trackNullOrValue('email_verified') && 'email_verified' in row) {
    if (typeof row.email_verified === 'boolean') {
      emailVerified = row.email_verified;
    } else {
      emailVerifiedRaw = row.email_verified;
    }
  }

  let retiredPasswords: string[] | null = null;
  if (
    !trackNullOrValue('retired_password_uids') &&
    'retired_password_uids' in row
  ) {
    if (Array.isArray(row.retired_password_uids)) {
      retiredPasswords = row.retired_password_uids as string[];
    } else {
      extraRaw.retired_password_uids = row.retired_password_uids;
    }
  }

  const idHex = row._id.toHexString().toLowerCase();
  const idFirebase = plainString('id_firebase') ?? `__synthetic_fb_${idHex}`;
  const email = plainString('email');
  const idPassword = plainString('id_password');
  const idGoogle = plainString('id_google');
  const idFacebook = plainString('id_facebook');
  const provider = plainString('provider');
  const username = plainString('username');
  const mobile = plainString('mobile');

  const extra =
    Object.keys(extraRaw).length > 0
      ? JSON.stringify({ __pg_raw: extraRaw })
      : null;

  return {
    id: idHex,
    idFirebase,
    email,
    emailVerified,
    emailVerifiedRaw:
      emailVerifiedRaw === null ? null : JSON.stringify(emailVerifiedRaw),
    username,
    mobile,
    idGoogle,
    idFacebook,
    idPassword,
    retiredPasswords,
    disabled,
    disabledText,
    sessionsRevokedAt,
    verifiedPhone,
    verifiedPhoneKind,
    verifiedPhoneRaw:
      verifiedPhoneRaw === null ? null : JSON.stringify(verifiedPhoneRaw),
    provider,
    mergedInto,
    mergedIntoRaw:
      mergedIntoRaw === null ? null : JSON.stringify(mergedIntoRaw),
    anonymizedAt,
    anonymizedAtRaw:
      anonymizedAtRaw === null ? null : JSON.stringify(anonymizedAtRaw),
    sessionVersion,
    sessionVersionText,
    nullKeys: nullKeys.length > 0 ? nullKeys : null,
    extra,
  };
}

function makeHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): MemberGuardAccountsContractHarness {
  const exec = toPgExecutor(pool);
  const table = pgTable('users', schema);
  return {
    port: () => new PostgresMemberGuardAccountsAdapter(pool, schema),
    brokenPort: () =>
      new PostgresMemberGuardAccountsAdapter(pool, brokenSchema),
    brokenErrorMatch: { message: expect.any(String) },
    reset: async () => {
      await exec.query(pgSql`TRUNCATE TABLE ${table} CASCADE`);
    },
    seed: async (rows) => {
      for (const row of rows) {
        const c = buildUserRowColumns(row);
        await exec.query(pgSql`
          INSERT INTO ${table} (
            id, id_firebase, email, email_verified, email_verified_raw,
            username, mobile, id_google, id_facebook, id_password,
            retired_password_uids, disabled, disabled_text, sessions_revoked_at,
            verified_phone_e164, verified_phone_e164_kind, verified_phone_e164_raw,
            provider, merged_into_user_id, merged_into_user_id_raw,
            anonymized_at, anonymized_at_raw, session_version,
            session_version_text, stored_null_keys, extra
          ) VALUES (
            ${c.id}, ${c.idFirebase}, ${c.email}, ${c.emailVerified},
            ${c.emailVerifiedRaw}::jsonb, ${c.username}, ${c.mobile},
            ${c.idGoogle}, ${c.idFacebook}, ${c.idPassword},
            ${c.retiredPasswords}::text[], ${c.disabled}, ${c.disabledText},
            ${c.sessionsRevokedAt}::timestamptz, ${c.verifiedPhone},
            ${c.verifiedPhoneKind}, ${c.verifiedPhoneRaw}::jsonb,
            ${c.provider}, ${c.mergedInto}, ${c.mergedIntoRaw}::jsonb,
            ${c.anonymizedAt}::timestamptz, ${c.anonymizedAtRaw}::jsonb,
            ${c.sessionVersion}, ${c.sessionVersionText},
            ${c.nullKeys}::text[], ${c.extra}::jsonb
          )
        `);
      }
    },
  };
}

describePostgres(
  'PostgresMemberGuardAccountsAdapter on PostgreSQL (#6399 Part 10)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('mgamain');
      brokenSchema = await server.createSchema('mgabroken');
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
          new PostgresMemberGuardAccountsAdapter(
            {} as PgConnection,
            'bad-schema!',
          ),
      ).toThrow(/schema/i);
    });

    describe('contract assertions', () => {
      let harness: MemberGuardAccountsContractHarness;
      const proxy: MemberGuardAccountsContractHarness = {
        port: () => harness.port(),
        brokenPort: () => harness.brokenPort(),
        brokenErrorMatch: { message: expect.any(String) },
        reset: () => harness.reset(),
        seed: (rows) => harness.seed(rows),
      };
      beforeAll(() => {
        harness = makeHarness(pool, schema, brokenSchema);
      });
      describeMemberGuardAccountsPortContract('PostgreSQL', proxy);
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

      let zonedHarness: MemberGuardAccountsContractHarness;
      const zonedProxy: MemberGuardAccountsContractHarness = {
        port: () => zonedHarness.port(),
        brokenPort: () => zonedHarness.brokenPort(),
        brokenErrorMatch: { message: expect.any(String) },
        reset: () => zonedHarness.reset(),
        seed: (rows) => zonedHarness.seed(rows),
      };
      beforeAll(() => {
        zonedHarness = makeHarness(zonedPool, schema, brokenSchema);
      });
      describeMemberGuardAccountsPortContract(
        `PostgreSQL (${ZONE})`,
        zonedProxy,
      );
    });
  },
);
