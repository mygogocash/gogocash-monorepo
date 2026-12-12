import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeUserReadPortContract,
  type UserReadContractHarness,
} from './user-read.port.contract';
import { PostgresUserReadAdapter } from './user-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const PRESENT = '639900000000000000000001';
const SLOW_STEPS = 30;
const SLOW_MS_PER_ROW = 250;
const SLOW_READ_MS = SLOW_STEPS * SLOW_MS_PER_ROW;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Expected ObjectId or 24-hex string, got ${String(value)}`);
}

/**
 * The merge pointer as the move's encoder stores it: an ObjectId in the
 * column, a hex string in the column and raw, anything else raw only.
 */
function encodeMergePointer(value: unknown): {
  column: string | null;
  raw: string | null;
} {
  if (value === undefined || value === null) return { column: null, raw: null };
  if (value instanceof Types.ObjectId) {
    return { column: value.toHexString().toLowerCase(), raw: null };
  }
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return { column: value.toLowerCase(), raw: JSON.stringify(value) };
  }
  return { column: null, raw: JSON.stringify(value) };
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function pgCodeOf(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  return typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  slowSchema: string,
  roundTripAllowanceMs: number,
): UserReadContractHarness {
  return {
    port: () => new PostgresUserReadAdapter(pool, schema),
    brokenPort: () => new PostgresUserReadAdapter(pool, brokenSchema),
    slowPort: () => new PostgresUserReadAdapter(pool, slowSchema),
    msPerRow: SLOW_MS_PER_ROW,
    slowReadMs: SLOW_READ_MS,
    roundTripAllowanceMs,
    isTimeLimitError: (error) => pgCodeOf(error) === '57014',
    isStoreDownError: (error) => pgCodeOf(error) === '42P01',
    supportsExplicitNullKeys: false,
    supportsNonObjectIdMergePointers: false,
    supportsNonObjectIdMergeLinks: true,
    async reset() {
      await pool.query(`TRUNCATE TABLE "${schema}".users CASCADE`);
    },
    async store(row: Record<string, unknown>) {
      const id = oidHex(row._id);
      const mergePointer = encodeMergePointer(row.merged_into_user_id);
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, email, username, market, country,
           mobile, verified_phone_e164, disabled, wallet_frozen,
           wallet_frozen_at, membership_tier, merged_into_user_id,
           anonymized_at, email_verified, deletion_scheduled_for,
           deletion_requested_at, terms_version_accepted,
           terms_content_sha256_accepted, terms_accepted_at,
           age_attested_at, created_at, merged_into_user_id_raw
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11::timestamptz, $12, $13,
           $14::timestamptz, $15, $16::timestamptz,
           $17::timestamptz, $18,
           $19, $20::timestamptz,
           $21::timestamptz, $22::timestamptz, $23::jsonb
         )`,
        [
          id,
          row.id_firebase ?? id,
          row.email ?? null,
          row.username ?? null,
          row.market ?? null,
          row.country ?? null,
          row.mobile ?? null,
          row.verified_phone_e164 ?? null,
          row.disabled ?? null,
          row.wallet_frozen ?? null,
          isoOrNull(row.wallet_frozen_at),
          row.membership_tier ?? null,
          mergePointer.column,
          isoOrNull(row.anonymized_at),
          row.email_verified ?? null,
          isoOrNull(row.deletion_scheduled_for),
          isoOrNull(row.deletion_requested_at),
          row.terms_version_accepted ?? null,
          row.terms_content_sha256_accepted ?? null,
          isoOrNull(row.terms_accepted_at),
          isoOrNull(row.age_attested_at),
          isoOrNull(row.createdAt),
          mergePointer.raw,
        ],
      );

      if (Array.isArray(row.mycashback_linked_ids)) {
        for (let idx = 0; idx < row.mycashback_linked_ids.length; idx += 1) {
          await pool.query(
            `INSERT INTO "${schema}".user_mycashback_links (
               user_id, array_index, mycashback_id
             ) VALUES ($1, $2, $3)`,
            [id, idx, oidHex(row.mycashback_linked_ids[idx])],
          );
        }
      }
    },
    async stored() {
      const usersRes = await pool.query<{
        id: string;
        id_firebase: string;
        email: string | null;
        username: string | null;
        market: string | null;
        country: string | null;
        mobile: string | null;
        verified_phone_e164: string | null;
        disabled: boolean | null;
        wallet_frozen: boolean | null;
        wallet_frozen_at: string | null;
        membership_tier: string | null;
        merged_into_user_id: string | null;
        anonymized_at: string | null;
        email_verified: boolean | null;
        deletion_scheduled_for: string | null;
        deletion_requested_at: string | null;
        terms_version_accepted: string | null;
        terms_content_sha256_accepted: string | null;
        terms_accepted_at: string | null;
        age_attested_at: string | null;
        created_at: string | null;
      }>(
        `SELECT id, id_firebase, email, username, market, country,
                mobile, verified_phone_e164, disabled, wallet_frozen,
                ${utc('wallet_frozen_at')}, membership_tier, merged_into_user_id,
                ${utc('anonymized_at')}, email_verified, ${utc('deletion_scheduled_for')},
                ${utc('deletion_requested_at')}, terms_version_accepted,
                terms_content_sha256_accepted, ${utc('terms_accepted_at')},
                ${utc('age_attested_at')}, ${utc('created_at')}
         FROM "${schema}".users
         ORDER BY id COLLATE "C" ASC`,
      );
      const linksRes = await pool.query<{
        user_id: string;
        mycashback_id: string;
      }>(
        `SELECT user_id, mycashback_id
         FROM "${schema}".user_mycashback_links
         ORDER BY user_id COLLATE "C" ASC, array_index ASC`,
      );
      const linksByUser = new Map<string, Types.ObjectId[]>();
      for (const link of linksRes.rows) {
        const list = linksByUser.get(link.user_id) ?? [];
        list.push(new Types.ObjectId(link.mycashback_id));
        linksByUser.set(link.user_id, list);
      }

      return usersRes.rows.map((r) => {
        const out: Record<string, unknown> = { id_firebase: r.id_firebase };
        if (r.email !== null) out.email = r.email;
        if (r.username !== null) out.username = r.username;
        if (r.market !== null) out.market = r.market;
        if (r.country !== null) out.country = r.country;
        if (r.mobile !== null) out.mobile = r.mobile;
        if (r.verified_phone_e164 !== null) {
          out.verified_phone_e164 = r.verified_phone_e164;
        }
        if (r.disabled !== null) out.disabled = r.disabled;
        if (r.wallet_frozen !== null) out.wallet_frozen = r.wallet_frozen;
        if (r.wallet_frozen_at !== null) {
          out.wallet_frozen_at = new Date(r.wallet_frozen_at);
        }
        if (r.membership_tier !== null) {
          out.membership_tier = r.membership_tier;
        }
        if (r.merged_into_user_id !== null) {
          out.merged_into_user_id = new Types.ObjectId(r.merged_into_user_id);
        }
        if (r.anonymized_at !== null) {
          out.anonymized_at = new Date(r.anonymized_at);
        }
        if (r.email_verified !== null) out.email_verified = r.email_verified;
        if (r.deletion_scheduled_for !== null) {
          out.deletion_scheduled_for = new Date(r.deletion_scheduled_for);
        }
        if (r.deletion_requested_at !== null) {
          out.deletion_requested_at = new Date(r.deletion_requested_at);
        }
        if (r.terms_version_accepted !== null) {
          out.terms_version_accepted = r.terms_version_accepted;
        }
        if (r.terms_content_sha256_accepted !== null) {
          out.terms_content_sha256_accepted = r.terms_content_sha256_accepted;
        }
        if (r.terms_accepted_at !== null) {
          out.terms_accepted_at = new Date(r.terms_accepted_at);
        }
        if (r.age_attested_at !== null) {
          out.age_attested_at = new Date(r.age_attested_at);
        }
        if (r.created_at !== null) out.createdAt = new Date(r.created_at);
        const linked = linksByUser.get(r.id);
        if (linked && linked.length > 0) out.mycashback_linked_ids = linked;
        return out;
      });
    },
  };
}

describePostgres('PostgresUserReadAdapter on PostgreSQL (#6399)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let slowSchema: string;
  let pool: Pool;
  let roundTripAllowanceMs = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    slowSchema = await server.createSchema('slow');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await applyAllMigrations(pool, slowSchema);

    await pool.query(`ALTER TABLE "${slowSchema}".users RENAME TO users_rows`);
    // users' insert trigger (0055) takes its seq from the sequence named after
    // the table (assign_row_seq, 0043), so the sequence follows the table.
    // Without this the insert below fails with 42P01 (#9100).
    await pool.query(
      `ALTER SEQUENCE "${slowSchema}".users_seq RENAME TO users_rows_seq`,
    );
    await pool.query(
      `INSERT INTO "${slowSchema}".users_rows (id, id_firebase, market)
       VALUES ($1, $1, 'TH')`,
      [PRESENT],
    );
    await pool.query(
      `CREATE VIEW "${slowSchema}".users AS
       SELECT r.* FROM "${slowSchema}".users_rows r
       WHERE (
         SELECT count(*)
         FROM generate_series(1, ${SLOW_STEPS}) g
         WHERE pg_sleep(${SLOW_MS_PER_ROW / 1000}) IS NOT NULL
       ) = ${SLOW_STEPS}`,
    );

    const probeStart = Date.now();
    await pool.query('SELECT 1');
    roundTripAllowanceMs = Math.min(250, Math.max(0, Date.now() - probeStart));
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeUserReadPortContract('PostgreSQL', () =>
    createHarness(pool, schema, brokenSchema, slowSchema, roundTripAllowanceMs),
  );

  it('refuses an invalid schema identifier', () => {
    expect(
      () => new PostgresUserReadAdapter({} as PgPoolConnection, 'bad"; DROP'),
    ).toThrow(/schema/i);
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeUserReadPortContract(`PostgreSQL, ${ZONE}`, () =>
      createHarness(
        zonePool,
        schema,
        brokenSchema,
        slowSchema,
        roundTripAllowanceMs,
      ),
    );
  });
});
