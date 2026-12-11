import { Types } from 'mongoose';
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
  describePersonProfileSyncPortContract,
  type PersonProfileStoreKind,
  type PersonProfileSyncContractHarness,
} from './person-profile-sync.port.contract';
import { PostgresPersonProfileSyncAdapter } from './person-profile-sync.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[person-profile-sync postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

async function installBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".conversions AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS user_id,
      ''::text COLLATE "C" AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      ''::text AS conversion_status,
      NULL::jsonb AS conversion_status_raw,
      NULL::timestamptz AS datetime_conversion,
      ''::text COLLATE "C" AS datetime_conversion_kind,
      NULL::jsonb AS datetime_conversion_raw,
      0::numeric AS payout,
      ''::text COLLATE "C" AS payout_kind,
      NULL::jsonb AS payout_raw,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      '{}'::text[] COLLATE "C" AS stored_absent_keys
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".points AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS user_id,
      ''::text COLLATE "C" AS user_id_kind,
      ''::text COLLATE "C" AS type,
      NULL::jsonb AS type_raw,
      0::double precision AS point,
      ''::text COLLATE "C" AS point_kind,
      NULL::jsonb AS point_raw
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".users AS
    SELECT
      ''::text COLLATE "C" AS id,
      false::boolean AS disabled,
      NULL::timestamptz AS anonymized_at,
      NULL::jsonb AS anonymized_at_raw,
      ''::text AS country,
      ''::text COLLATE "C" AS country_kind,
      NULL::jsonb AS country_raw,
      ''::text AS locale,
      ''::text COLLATE "C" AS locale_kind,
      NULL::jsonb AS locale_raw,
      '{}'::text[] COLLATE "C" AS stored_null_keys
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".pdpa_consents AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS user_id,
      ''::text COLLATE "C" AS method,
      '[]'::jsonb AS purposes,
      NULL::timestamptz AS created_at,
      NULL::jsonb AS extra
    WHERE (1 / 0) = 0
  `);
}

function encodeObjectIdOrRaw(val: unknown): {
  hex: string | null;
  kind: string | null;
  raw: unknown;
} {
  if (val === undefined) return { hex: null, kind: null, raw: null };
  if (val === null) return { hex: null, kind: 'null', raw: null };
  if (val instanceof Types.ObjectId) {
    return {
      hex: val.toHexString().toLowerCase(),
      kind: 'objectid',
      raw: null,
    };
  }
  if (typeof val === 'string') {
    return { hex: null, kind: 'string', raw: val };
  }
  return { hex: null, kind: 'json', raw: val };
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): PersonProfileSyncContractHarness {
  const exec = toPgExecutor(pool);
  const conversionsTable = pgTable('conversions', schema);
  const pointsTable = pgTable('points', schema);
  const usersTable = pgTable('users', schema);
  const consentsTable = pgTable('pdpa_consents', schema);
  let seqCounter = 0;

  const storeConversion = async (row: Record<string, unknown>) => {
    seqCounter += 1;
    const id = (row._id as Types.ObjectId).toHexString().toLowerCase();
    const user = encodeObjectIdOrRaw(row.user_id);

    const nullKeys: string[] = [];
    const absentKeys: string[] = [];

    let status = '__absent__';
    let statusRaw: unknown = null;
    if (!('conversion_status' in row)) {
      absentKeys.push('conversion_status');
      statusRaw = { __absent: true };
    } else if (row.conversion_status === null) {
      nullKeys.push('conversion_status');
      status = '__null__';
      statusRaw = null;
    } else if (typeof row.conversion_status === 'string') {
      status = row.conversion_status;
    } else {
      status = '__raw__';
      statusRaw = row.conversion_status;
    }

    let dt = EPOCH_ISO;
    let dtKind: string | null = 'date';
    let dtRaw: unknown = null;
    if (!('datetime_conversion' in row)) {
      absentKeys.push('datetime_conversion');
      dtKind = 'absent';
    } else if (row.datetime_conversion === null) {
      nullKeys.push('datetime_conversion');
      dtKind = 'null';
    } else if (row.datetime_conversion instanceof Date) {
      dt = row.datetime_conversion.toISOString();
    } else {
      dtKind = 'text';
      dtRaw = row.datetime_conversion;
    }

    let payout = 0;
    let payoutKind: string | null = 'number';
    let payoutRaw: unknown = null;
    if (!('payout' in row)) {
      absentKeys.push('payout');
      payoutKind = 'absent';
    } else if (row.payout === null) {
      nullKeys.push('payout');
      payoutKind = 'null';
    } else if (typeof row.payout === 'number') {
      payout = row.payout;
    } else {
      payoutKind = 'text';
      payoutRaw = row.payout;
    }

    await exec.query(pgSql`
      INSERT INTO ${conversionsTable} (
        id, conversion_id, offer_id, offer_name, merchant_id,
        conversion_status, conversion_status_raw,
        datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
        currency, sale_amount, payout, payout_kind, payout_raw,
        user_id, user_id_kind, user_id_raw,
        stored_null_keys, stored_absent_keys
      ) VALUES (
        ${id}, ${seqCounter}, 1, 'Contract Offer', 1,
        ${status}, ${statusRaw === null ? null : JSON.stringify(statusRaw)}::jsonb,
        ${dt}::timestamptz, ${dtKind},
        ${dtRaw === null ? null : JSON.stringify(dtRaw)}::jsonb,
        'THB', 100, ${payout}, ${payoutKind},
        ${payoutRaw === null ? null : JSON.stringify(payoutRaw)}::jsonb,
        ${user.hex}, ${user.kind},
        ${user.raw === null ? null : JSON.stringify(user.raw)}::jsonb,
        ${nullKeys.length > 0 ? nullKeys : null}::text[],
        ${absentKeys.length > 0 ? absentKeys : null}::text[]
      )
    `);
  };

  const storePoint = async (row: Record<string, unknown>) => {
    const id = (row._id as Types.ObjectId).toHexString().toLowerCase();
    const user =
      row.user_id instanceof Types.ObjectId
        ? { hex: row.user_id.toHexString().toLowerCase(), kind: 'objectid' }
        : { hex: String(row.user_id ?? ''), kind: 'string' };

    let typeCol = '__absent__';
    let typeRaw: unknown = null;
    if (!('type' in row) || row.type === undefined) {
      typeRaw = { __absent: true };
    } else if (typeof row.type === 'string') {
      typeCol = row.type;
    } else {
      typeRaw = row.type;
    }

    let pointVal = 0;
    let pointKind: string | null = 'number';
    let pointRaw: unknown = null;
    if (typeof row.point === 'number') {
      pointVal = row.point;
    } else {
      pointKind = 'text';
      pointRaw = row.point ?? null;
    }

    await exec.query(pgSql`
      INSERT INTO ${pointsTable} (
        id, user_id, user_id_kind, point, point_kind, point_raw,
        type, type_raw, action
      ) VALUES (
        ${id}, ${user.hex}, ${user.kind}, ${pointVal}, ${pointKind},
        ${pointRaw === null ? null : JSON.stringify(pointRaw)}::jsonb,
        ${typeCol}, ${typeRaw === null ? null : JSON.stringify(typeRaw)}::jsonb,
        'quest'
      )
    `);
  };

  const storeUser = async (row: Record<string, unknown>) => {
    const id = (row._id as Types.ObjectId).toHexString().toLowerCase();
    const nullKeys: string[] = [];

    let disabled: boolean | null = null;
    let disabledText: string | null = null;
    if ('disabled' in row) {
      if (row.disabled === null) nullKeys.push('disabled');
      else if (typeof row.disabled === 'boolean') disabled = row.disabled;
      else disabledText = String(row.disabled);
    }

    let anonymizedAt: string | null = null;
    let anonymizedAtRaw: unknown = null;
    if ('anonymized_at' in row) {
      if (row.anonymized_at === null) nullKeys.push('anonymized_at');
      else if (row.anonymized_at instanceof Date) {
        anonymizedAt = row.anonymized_at.toISOString();
      } else {
        anonymizedAtRaw = row.anonymized_at;
      }
    }

    let country: string | null = null;
    let countryKind: string | null = null;
    let countryRaw: unknown = null;
    if ('country' in row) {
      if (row.country === null) {
        nullKeys.push('country');
        countryKind = 'null';
      } else if (typeof row.country === 'string') {
        country = row.country;
        countryKind = 'string';
      } else {
        countryKind = 'json';
        countryRaw = row.country;
      }
    }

    let locale: string | null = null;
    let localeKind: string | null = null;
    let localeRaw: unknown = null;
    if ('locale' in row) {
      if (row.locale === null) {
        nullKeys.push('locale');
        localeKind = 'null';
      } else if (typeof row.locale === 'string') {
        locale = row.locale;
        localeKind = 'string';
      } else {
        localeKind = 'json';
        localeRaw = row.locale;
      }
    }

    await exec.query(pgSql`
      INSERT INTO ${usersTable} (
        id, id_firebase, disabled, disabled_text,
        anonymized_at, anonymized_at_raw,
        country, country_kind, country_raw,
        locale, locale_kind, locale_raw,
        stored_null_keys
      ) VALUES (
        ${id}, ${`__synthetic_pps_${id}`}, ${disabled}, ${disabledText},
        ${anonymizedAt}::timestamptz,
        ${anonymizedAtRaw === null ? null : JSON.stringify(anonymizedAtRaw)}::jsonb,
        ${country}, ${countryKind},
        ${countryRaw === null ? null : JSON.stringify(countryRaw)}::jsonb,
        ${locale}, ${localeKind},
        ${localeRaw === null ? null : JSON.stringify(localeRaw)}::jsonb,
        ${nullKeys.length > 0 ? nullKeys : null}::text[]
      )
    `);
  };

  const storeConsent = async (row: Record<string, unknown>) => {
    const id = (row._id as Types.ObjectId).toHexString().toLowerCase();
    let userId: string | null = null;
    let extra: Record<string, unknown> | null = null;
    if (row.userId instanceof Types.ObjectId) {
      userId = row.userId.toHexString().toLowerCase();
    } else if (typeof row.userId === 'string') {
      userId = /^[0-9a-f]{24}$/i.test(row.userId)
        ? row.userId.toLowerCase()
        : null;
      extra = { user_id_kind: 'string', user_id_raw: row.userId };
    }
    const method = typeof row.method === 'string' ? row.method : null;
    const createdAt =
      row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
    const purposes = JSON.stringify(row.purposes ?? []);

    await exec.query(pgSql`
      INSERT INTO ${consentsTable} (
        id, consent_id, user_id, method, purposes, created_at, extra
      ) VALUES (
        ${id}, ${`consent-${id}`}, ${userId}, ${method},
        ${purposes}::jsonb, ${createdAt}::timestamptz,
        ${extra === null ? null : JSON.stringify(extra)}::jsonb
      )
    `);
  };

  return {
    port: () => new PostgresPersonProfileSyncAdapter(pool, schema),
    brokenPort: () => new PostgresPersonProfileSyncAdapter(pool, brokenSchema),
    reset: async () => {
      seqCounter = 0;
      await exec.query(pgSql`TRUNCATE TABLE ${conversionsTable} CASCADE`);
      await exec.query(pgSql`TRUNCATE TABLE ${pointsTable} CASCADE`);
      await exec.query(pgSql`TRUNCATE TABLE ${usersTable} CASCADE`);
      await exec.query(pgSql`TRUNCATE TABLE ${consentsTable} CASCADE`);
    },
    store: async (kind: PersonProfileStoreKind, ...rows) => {
      for (const row of rows) {
        if (kind === 'conversions') await storeConversion(row);
        else if (kind === 'points') await storePoint(row);
        else if (kind === 'users') await storeUser(row);
        else await storeConsent(row);
      }
    },
  };
}

describePostgres(
  'PostgresPersonProfileSyncAdapter on PostgreSQL (#6466 Part 12)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('ppsmain');
      brokenSchema = await server.createSchema('ppsbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await installBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema name', () => {
      expect(
        () =>
          new PostgresPersonProfileSyncAdapter(
            {} as PgConnection,
            'bad-schema!',
          ),
      ).toThrow(/schema/i);
    });

    describe('contract assertions', () => {
      let inner: PersonProfileSyncContractHarness;
      beforeAll(() => {
        inner = createHarness(pool, schema, brokenSchema);
      });
      describePersonProfileSyncPortContract('PostgreSQL', () => ({
        port: () => inner.port(),
        brokenPort: () => inner.brokenPort(),
        reset: () => inner.reset(),
        store: (kind, ...rows) => inner.store(kind, ...rows),
      }));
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

      let zonedInner: PersonProfileSyncContractHarness;
      beforeAll(() => {
        zonedInner = createHarness(zonedPool, schema, brokenSchema);
      });
      describePersonProfileSyncPortContract(`PostgreSQL (${ZONE})`, () => ({
        port: () => zonedInner.port(),
        brokenPort: () => zonedInner.brokenPort(),
        reset: () => zonedInner.reset(),
        store: (kind, ...rows) => zonedInner.store(kind, ...rows),
      }));
    });
  },
);
