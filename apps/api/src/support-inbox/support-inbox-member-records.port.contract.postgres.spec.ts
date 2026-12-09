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
  describeSupportInboxMemberRecordsPortContract,
  type StoredMemberRecordFixture,
  type SupportInboxMemberRecordsContractHarness,
} from './support-inbox-member-records.port.contract';
import { PostgresSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[support-inbox-member-records postgres spec] skipped: ${skipReason}`,
  );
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
    CREATE OR REPLACE VIEW "${brokenSchema}".mission_orders AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS user_id,
      ''::text COLLATE "C" AS user_id_kind,
      ''::text COLLATE "C" AS status,
      ''::text COLLATE "C" AS currency,
      NULL::timestamptz AS purchase_date,
      ''::text COLLATE "C" AS purchase_date_kind,
      NULL::jsonb AS purchase_date_raw,
      NULL::timestamptz AS created_at,
      ''::text COLLATE "C" AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      NULL::jsonb AS offer_snapshot,
      NULL::jsonb AS extra
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".withdraws AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS user_id,
      ''::text COLLATE "C" AS user_id_kind,
      ''::text COLLATE "C" AS status,
      ''::text AS currency,
      NULL::timestamptz AS created_at,
      ''::text COLLATE "C" AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      '{}'::text[] COLLATE "C" AS stored_absent_keys,
      NULL::jsonb AS extra
    WHERE (1 / 0) = 0
  `);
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
      NULL::timestamptz AS created_at,
      ''::text COLLATE "C" AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      0::bigint AS seq,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      '{}'::text[] COLLATE "C" AS stored_absent_keys,
      NULL::jsonb AS extra
    WHERE (1 / 0) = 0
  `);
}

function encodeUserLink(val: unknown): {
  userId: string | null;
  kind: string | null;
  raw: unknown;
} {
  if (val === undefined) return { userId: null, kind: null, raw: null };
  if (val === null) return { userId: null, kind: 'null', raw: null };
  if (typeof val === 'object' && val !== null && 'id' in val) {
    return {
      userId: String((val as { id: string }).id).toLowerCase(),
      kind: 'objectid',
      raw: null,
    };
  }
  if (typeof val === 'string') {
    return { userId: val, kind: 'string', raw: null };
  }
  return { userId: null, kind: 'json', raw: val };
}

function encodeDateMarker(val: unknown): {
  date: string | null;
  kind: string | null;
  raw: unknown;
} {
  if (val === undefined) return { date: null, kind: null, raw: null };
  if (val === null) return { date: null, kind: 'null', raw: null };
  if (val instanceof Date) {
    return { date: val.toISOString(), kind: 'date', raw: null };
  }
  if (typeof val === 'string') {
    return { date: null, kind: 'text', raw: val };
  }
  return { date: null, kind: 'number', raw: val };
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): SupportInboxMemberRecordsContractHarness {
  const exec = toPgExecutor(pool);
  const claimsTable = pgTable('mission_orders', schema);
  const withdrawsTable = pgTable('withdraws', schema);
  const conversionsTable = pgTable('conversions', schema);
  let seqCounter = 0;

  return {
    port: () => new PostgresSupportInboxMemberRecordsAdapter(pool, schema),
    brokenPort: () =>
      new PostgresSupportInboxMemberRecordsAdapter(pool, brokenSchema),
    reset: async () => {
      seqCounter = 0;
      await exec.query(pgSql`TRUNCATE TABLE ${claimsTable} CASCADE`);
      await exec.query(pgSql`TRUNCATE TABLE ${withdrawsTable} CASCADE`);
      await exec.query(pgSql`TRUNCATE TABLE ${conversionsTable} CASCADE`);
    },
    storeClaim: async (row: StoredMemberRecordFixture) => {
      const id = row._id.toLowerCase();
      const user = encodeUserLink(row.user_id);
      const purchaseDate = encodeDateMarker(row.purchase_date);
      const createdAt = encodeDateMarker(row.createdAt);

      const nullKeys: string[] = [];
      const extraRaw: Record<string, unknown> = {};

      let status: string | null = null;
      if ('status' in row) {
        if (row.status === null) nullKeys.push('status');
        else if (typeof row.status === 'string') status = row.status;
        else extraRaw.status = row.status;
      }

      let currency: string | null = null;
      if ('currency' in row) {
        if (row.currency === null) nullKeys.push('currency');
        else if (typeof row.currency === 'string') currency = row.currency;
        else extraRaw.currency = row.currency;
      }

      let offerSnapshot: unknown = null;
      if ('offer_snapshot' in row) {
        if (row.offer_snapshot === null) nullKeys.push('offer_snapshot');
        else offerSnapshot = row.offer_snapshot;
      }

      const extraObj: Record<string, unknown> = {};
      if (nullKeys.length > 0) extraObj.__pg_null_keys = nullKeys;
      if (Object.keys(extraRaw).length > 0) extraObj.__pg_raw = extraRaw;
      const extraJson =
        Object.keys(extraObj).length > 0 ? JSON.stringify(extraObj) : null;

      await exec.query(pgSql`
        INSERT INTO ${claimsTable} (
          id, user_id, user_id_kind, user_id_raw,
          status, currency,
          purchase_date, purchase_date_kind, purchase_date_raw,
          created_at, created_at_kind, created_at_raw,
          offer_snapshot, extra
        ) VALUES (
          ${id}, ${user.userId}, ${user.kind},
          ${user.raw === null ? null : JSON.stringify(user.raw)}::jsonb,
          ${status}, ${currency},
          ${purchaseDate.date}::timestamptz, ${purchaseDate.kind},
          ${purchaseDate.raw === null ? null : JSON.stringify(purchaseDate.raw)}::jsonb,
          ${createdAt.date}::timestamptz, ${createdAt.kind},
          ${createdAt.raw === null ? null : JSON.stringify(createdAt.raw)}::jsonb,
          ${offerSnapshot === null ? null : JSON.stringify(offerSnapshot)}::jsonb,
          ${extraJson}::jsonb
        )
      `);
    },
    storeWithdrawal: async (row: StoredMemberRecordFixture) => {
      const id = row._id.toLowerCase();
      const user = encodeUserLink(row.user_id);
      const createdAt = encodeDateMarker(row.createdAt);

      const nullKeys: string[] = [];
      const absentKeys: string[] = [];
      const extraRaw: Record<string, unknown> = {};

      let status = 'pending';
      if (!('status' in row)) {
        absentKeys.push('status');
      } else if (row.status === null) {
        nullKeys.push('status');
      } else if (typeof row.status === 'string') {
        status = row.status;
      } else {
        extraRaw.status = row.status;
      }

      let currency = 'THB';
      if (!('currency' in row)) {
        absentKeys.push('currency');
      } else if (row.currency === null) {
        nullKeys.push('currency');
      } else if (typeof row.currency === 'string') {
        currency = row.currency;
      } else {
        extraRaw.currency = row.currency;
      }

      let createdAtKind = createdAt.kind;
      if (!('createdAt' in row)) {
        absentKeys.push('createdAt');
        createdAtKind = 'absent';
      } else if (row.createdAt === null) {
        nullKeys.push('createdAt');
        createdAtKind = 'null';
      }

      const extraJson =
        Object.keys(extraRaw).length > 0
          ? JSON.stringify({ __pg_raw: extraRaw })
          : null;

      await exec.query(pgSql`
        INSERT INTO ${withdrawsTable} (
          id, user_id, user_id_kind,
          amount_total, amount_net, percent_fee,
          status, method, conversion_id, currency,
          created_at, created_at_kind, created_at_raw,
          stored_null_keys, stored_absent_keys, extra
        ) VALUES (
          ${id}, ${user.userId ?? '000000000000000000000000'}, ${user.kind},
          0, 0, 0,
          ${status}, 'bank', ${'{}'}::bigint[], ${currency},
          ${createdAt.date}::timestamptz, ${createdAtKind},
          ${createdAt.raw === null ? null : JSON.stringify(createdAt.raw)}::jsonb,
          ${nullKeys.length > 0 ? nullKeys : null}::text[],
          ${absentKeys.length > 0 ? absentKeys : null}::text[],
          ${extraJson}::jsonb
        )
      `);
    },
    storeConversion: async (row: StoredMemberRecordFixture) => {
      seqCounter += 1;
      const id = row._id.toLowerCase();
      const user = encodeUserLink(row.user_id);
      const dt = encodeDateMarker(row.datetime_conversion);
      const created = encodeDateMarker(row.createdAt);

      const nullKeys: string[] = [];
      const absentKeys: string[] = [];

      let convStatus = 'approved';
      let convStatusRaw: unknown = null;
      if (!('conversion_status' in row)) {
        absentKeys.push('conversion_status');
      } else if (row.conversion_status === null) {
        nullKeys.push('conversion_status');
      } else if (typeof row.conversion_status === 'string') {
        convStatus = row.conversion_status;
      } else {
        convStatusRaw = row.conversion_status;
      }

      let dtKind = dt.kind;
      if (!('datetime_conversion' in row)) {
        absentKeys.push('datetime_conversion');
        dtKind = 'absent';
      } else if (row.datetime_conversion === null) {
        nullKeys.push('datetime_conversion');
        dtKind = 'null';
      }

      let createdKind = created.kind;
      if (!('createdAt' in row)) {
        absentKeys.push('createdAt');
        createdKind = 'absent';
      } else if (row.createdAt === null) {
        nullKeys.push('createdAt');
        createdKind = 'null';
      }

      const convUserId = user.kind === 'objectid' ? user.userId : null;
      const convUserIdRaw = user.kind === 'string' ? row.user_id : user.raw;

      await exec.query(pgSql`
        INSERT INTO ${conversionsTable} (
          id, conversion_id, offer_id, offer_name, merchant_id,
          conversion_status, conversion_status_raw,
          datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
          currency, sale_amount, payout,
          user_id, user_id_kind, user_id_raw,
          created_at, created_at_kind, created_at_raw,
          stored_null_keys, stored_absent_keys
        ) VALUES (
          ${id}, ${seqCounter}, 1, 'Contract Offer', 1,
          ${convStatus},
          ${convStatusRaw === null ? null : JSON.stringify(convStatusRaw)}::jsonb,
          ${dt.date ?? EPOCH_ISO}::timestamptz, ${dtKind},
          ${dt.raw === null ? null : JSON.stringify(dt.raw)}::jsonb,
          'THB', 100, 10,
          ${convUserId},
          ${user.kind},
          ${convUserIdRaw === null ? null : JSON.stringify(convUserIdRaw)}::jsonb,
          ${created.date}::timestamptz, ${createdKind},
          ${created.raw === null ? null : JSON.stringify(created.raw)}::jsonb,
          ${nullKeys.length > 0 ? nullKeys : null}::text[],
          ${absentKeys.length > 0 ? absentKeys : null}::text[]
        )
      `);
    },
  };
}

describePostgres(
  'PostgresSupportInboxMemberRecordsAdapter on PostgreSQL (#6468 Part 10b)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('simrmain');
      brokenSchema = await server.createSchema('simrbroken');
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
          new PostgresSupportInboxMemberRecordsAdapter(
            {} as PgConnection,
            'bad-schema!',
          ),
      ).toThrow(/schema/i);
    });

    describe('contract assertions', () => {
      describeSupportInboxMemberRecordsPortContract('PostgreSQL', () =>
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

      describeSupportInboxMemberRecordsPortContract(
        `PostgreSQL (${ZONE})`,
        () => createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
