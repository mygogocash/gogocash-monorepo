import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeUserContactOtpPortContract,
  type UserContactOtpHarness,
} from './user-contact-otp.port.contract';
import { PostgresUserContactOtpAdapter } from './user-contact-otp.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user-contact-otp postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type UserSqlRow = {
  id: string;
  market: string | null;
  email: string | null;
  mobile: string | null;
  provider: string | null;
  id_firebase: string;
  id_google: string | null;
  id_facebook: string | null;
  id_password: string | null;
  verified_phone_e164: string | null;
  id_line: string | null;
  id_telegram: string | null;
  email_verified: boolean | null;
  username: string | null;
  anonymized_at_utc: string | null;
  stored_null_keys: string[] | null;
};

type OtpSqlRow = {
  id: string;
  user_id: string;
  channel: string;
  target: string;
  otp_hash: string;
  expires_at_utc: string;
  attempts: number;
  verified: boolean;
};

function toHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): UserContactOtpHarness {
  return {
    port: () => new PostgresUserContactOtpAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresUserContactOtpAdapter(getPool(), getBrokenSchema()),
    async reset() {
      const pool = getPool();
      const schema = getSchema();
      await pool.query(
        `TRUNCATE TABLE "${schema}".user_contact_otps, "${schema}".user_identities, "${schema}".users RESTART IDENTITY CASCADE`,
      );
    },
    async seed(data) {
      const pool = getPool();
      const schema = getSchema();
      for (const user of data.users ?? []) {
        const nullKeys: string[] = [];
        for (const field of [
          'anonymized_at',
          'email',
          'mobile',
          'provider',
          'id_google',
          'id_facebook',
          'id_password',
          'verified_phone_e164',
          'id_line',
          'id_telegram',
        ]) {
          if (field in user && user[field] === null) {
            nullKeys.push(field);
          }
        }
        await pool.query(
          `INSERT INTO "${schema}".users (
             id, id_firebase, market, email, mobile, provider,
             id_google, verified_phone_e164, anonymized_at, stored_null_keys
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::text[]
           )`,
          [
            toHex(user._id),
            user.id_firebase ?? `fb-${toHex(user._id)}`,
            user.market ?? null,
            user.email ?? null,
            user.mobile ?? null,
            user.provider ?? null,
            user.id_google ?? null,
            user.verified_phone_e164 ?? null,
            user.anonymized_at instanceof Date
              ? user.anonymized_at.toISOString()
              : null,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }

      for (const otp of data.otps ?? []) {
        await pool.query(
          `INSERT INTO "${schema}".user_contact_otps (
             id, user_id, channel, target, otp_hash, expires_at, attempts, verified
           ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8)`,
          [
            toHex(otp._id ?? new Types.ObjectId()),
            toHex(otp.userId),
            otp.channel,
            otp.target,
            otp.otpHash,
            (otp.expiresAt as Date).toISOString(),
            otp.attempts ?? 0,
            Boolean(otp.verified),
          ],
        );
      }

      for (const ident of data.identities ?? []) {
        await pool.query(
          `INSERT INTO "${schema}".user_identities (
             id, user_id, provider, external_user_id, released
           ) VALUES ($1, $2, $3, $4, $5)`,
          [
            toHex(ident._id ?? new Types.ObjectId()),
            toHex(ident.user_id),
            ident.provider,
            ident.subject,
            Boolean(ident.released),
          ],
        );
      }
    },
    async storedUsers() {
      const res = await getPool().query<UserSqlRow>(
        `SELECT
           id, market, email, mobile, provider, id_firebase, id_google,
           id_facebook, id_password, verified_phone_e164, id_line, id_telegram,
           email_verified, username,
           to_char(anonymized_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS anonymized_at_utc,
           stored_null_keys
         FROM "${getSchema()}".users
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => {
        const nullKeys = new Set(row.stored_null_keys ?? []);
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(row.id),
          id_firebase: row.id_firebase,
        };
        if (row.market !== null) out.market = row.market;
        if (row.email !== null) out.email = row.email;
        else if (nullKeys.has('email')) out.email = null;
        if (row.mobile !== null) out.mobile = row.mobile;
        else if (nullKeys.has('mobile')) out.mobile = null;
        if (row.provider !== null) out.provider = row.provider;
        if (row.id_google !== null) out.id_google = row.id_google;
        if (row.verified_phone_e164 !== null) {
          out.verified_phone_e164 = row.verified_phone_e164;
        }
        if (row.email_verified !== null) {
          out.email_verified = row.email_verified;
        }
        if (row.username !== null) out.username = row.username;
        if (row.anonymized_at_utc !== null) {
          out.anonymized_at = new Date(row.anonymized_at_utc);
        } else if (nullKeys.has('anonymized_at')) {
          out.anonymized_at = null;
        }
        return out;
      });
    },
    async storedOtps() {
      const res = await getPool().query<OtpSqlRow>(
        `SELECT
           id, user_id, channel, target, otp_hash,
           to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at_utc,
           attempts, verified
         FROM "${getSchema()}".user_contact_otps
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => ({
        _id: new Types.ObjectId(row.id),
        userId: new Types.ObjectId(row.user_id),
        channel: row.channel,
        target: row.target,
        otpHash: row.otp_hash,
        expiresAt: new Date(row.expires_at_utc),
        attempts: Number(row.attempts),
        verified: row.verified,
      }));
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const tbl of ['users', 'user_contact_otps', 'user_identities']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${tbl} AS
       SELECT * FROM "${schema}".${tbl} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresUserContactOtpAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('contactotp');
    brokenSchema = await server.createSchema('contactotpbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeUserContactOtpPortContract('PostgreSQL 19', () =>
    createHarness(
      () => pool,
      () => schema,
      () => brokenSchema,
    ),
  );

  describeZones(`TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(6);
      const { rows } = await zonePool.query<{ TimeZone: string }>(
        'SHOW TimeZone',
      );
      expect(rows[0]?.TimeZone).toBe(ZONE);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeUserContactOtpPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(
        () => zonePool,
        () => schema,
        () => brokenSchema,
      ),
    );
  });
});
