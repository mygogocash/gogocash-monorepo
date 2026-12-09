import { randomBytes } from 'node:crypto';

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
  describeMemberSummaryPortContract,
  type MemberSummaryContractHarness,
  type MemberSummaryStoreKind,
} from './member-summary.port.contract';
import { PostgresMemberSummaryAdapter } from './member-summary.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[member-summary postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const LOWER_OBJECT_ID_HEX = /^[0-9a-f]{24}$/;

function objectIdHex(value: unknown): string | undefined {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return undefined;
}

function defaultHex(): string {
  return randomBytes(12).toString('hex');
}

function encodeUserIdField(
  raw: unknown,
  requiredLowerHex: boolean,
): {
  value: string | null;
  kind: string | null;
  rawJson: string | null;
} {
  const oidHex = objectIdHex(raw);
  if (oidHex) {
    return { value: oidHex, kind: 'objectid', rawJson: null };
  }
  if (typeof raw === 'string') {
    if (LOWER_OBJECT_ID_HEX.test(raw)) {
      return {
        value: raw,
        kind: 'string',
        rawJson: JSON.stringify(raw),
      };
    }
    return {
      value: requiredLowerHex
        ? OBJECT_ID_HEX.test(raw)
          ? raw.toLowerCase()
          : defaultHex()
        : null,
      kind: 'string',
      rawJson: JSON.stringify(raw),
    };
  }
  return {
    value: requiredLowerHex ? defaultHex() : null,
    kind: raw === undefined ? 'absent' : 'null',
    rawJson: raw === null ? 'null' : null,
  };
}

function encodeTextField(raw: unknown): {
  value: string | null;
  kind: string | null;
  rawJson: string | null;
  absent: boolean;
  isNull: boolean;
} {
  if (raw === undefined) {
    return {
      value: null,
      kind: 'absent',
      rawJson: null,
      absent: true,
      isNull: false,
    };
  }
  if (raw === null) {
    return {
      value: null,
      kind: 'null',
      rawJson: 'null',
      absent: false,
      isNull: true,
    };
  }
  if (typeof raw === 'string') {
    return {
      value: raw,
      kind: 'string',
      rawJson: null,
      absent: false,
      isNull: false,
    };
  }
  return {
    value: null,
    kind: typeof raw,
    rawJson: JSON.stringify(raw),
    absent: false,
    isNull: false,
  };
}

function encodeDecimalField(raw: unknown): {
  value: string | null;
  kind: string | null;
  rawJson: string | null;
  absent: boolean;
  isNull: boolean;
} {
  if (raw === undefined) {
    return {
      value: null,
      kind: 'absent',
      rawJson: null,
      absent: true,
      isNull: false,
    };
  }
  if (raw === null) {
    return {
      value: null,
      kind: 'null',
      rawJson: 'null',
      absent: false,
      isNull: true,
    };
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return {
      value: String(raw),
      kind: 'number',
      rawJson: null,
      absent: false,
      isNull: false,
    };
  }
  return {
    value: null,
    kind: typeof raw,
    rawJson: JSON.stringify(raw),
    absent: false,
    isNull: false,
  };
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."conversions" AS
    SELECT
      NULL::text AS id,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::text AS conversion_status,
      NULL::jsonb AS conversion_status_raw,
      NULL::text AS currency,
      NULL::numeric AS locked_cashback,
      NULL::text AS locked_cashback_kind,
      NULL::jsonb AS locked_cashback_raw,
      NULL::text[] AS stored_absent_keys,
      NULL::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."withdraws" AS
    SELECT
      NULL::text AS id,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::text AS status,
      NULL::text AS status_kind,
      NULL::jsonb AS status_raw,
      NULL::text AS currency,
      NULL::text AS currency_kind,
      NULL::jsonb AS currency_raw,
      NULL::numeric AS amount_net,
      NULL::text AS amount_net_kind,
      NULL::jsonb AS amount_net_raw,
      NULL::text AS parent_withdraw_id,
      NULL::text AS parent_withdraw_id_kind,
      NULL::jsonb AS parent_withdraw_id_raw,
      NULL::text[] AS stored_absent_keys,
      NULL::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): MemberSummaryContractHarness {
  const insertConversion = async (row: Record<string, unknown>) => {
    const id = objectIdHex(row._id) ?? defaultHex();
    const user = encodeUserIdField(row.user_id, false);
    const status = encodeTextField(row.conversion_status);
    const currency = encodeTextField(row.currency);
    const locked = encodeDecimalField(row.locked_cashback);
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    if (status.absent) absentKeys.push('conversion_status');
    if (status.isNull) nullKeys.push('conversion_status');
    if (currency.absent) absentKeys.push('currency');
    if (currency.isNull) nullKeys.push('currency');
    if (locked.absent) absentKeys.push('locked_cashback');
    if (locked.isNull) nullKeys.push('locked_cashback');

    await pool.query(
      `INSERT INTO "${schema}".conversions (
        id, conversion_id, offer_id, offer_name, merchant_id,
        user_id, user_id_kind, user_id_raw,
        conversion_status, conversion_status_raw,
        datetime_conversion,
        currency,
        sale_amount, payout,
        locked_cashback, locked_cashback_kind, locked_cashback_raw,
        stored_absent_keys, stored_null_keys
      ) VALUES (
        $1, $2, 0, 'seed', 0,
        $3, $4, $5::jsonb,
        $6, $7::jsonb,
        $8,
        $9,
        0, 0,
        $10, $11, $12::jsonb,
        $13, $14
      )`,
      [
        id,
        typeof row.conversion_id === 'number' ? row.conversion_id : 1,
        user.value,
        user.kind,
        user.rawJson,
        status.value ?? '',
        status.rawJson,
        row.datetime_conversion instanceof Date
          ? row.datetime_conversion
          : new Date('2026-11-01T03:00:00.000Z'),
        currency.value ?? '',
        locked.value,
        locked.kind,
        locked.rawJson,
        absentKeys.length > 0 ? absentKeys : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  };

  const insertWithdraw = async (row: Record<string, unknown>) => {
    const id = objectIdHex(row._id) ?? defaultHex();
    const user = encodeUserIdField(row.user_id, true);
    const parent = encodeUserIdField(row.parent_withdraw_id, false);
    const status = encodeTextField(row.status);
    const currency = encodeTextField(row.currency);
    const net = encodeDecimalField(row.amount_net);
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    if (status.absent) absentKeys.push('status');
    if (status.isNull) nullKeys.push('status');
    if (currency.absent) absentKeys.push('currency');
    if (currency.isNull) nullKeys.push('currency');
    if (net.absent) absentKeys.push('amount_net');
    if (net.isNull) nullKeys.push('amount_net');

    await pool.query(
      `INSERT INTO "${schema}".withdraws (
        id, user_id, user_id_kind, user_id_raw,
        amount_total, amount_net, amount_net_kind, amount_net_raw,
        percent_fee, status, status_kind, status_raw,
        method, conversion_id, currency, currency_kind, currency_raw,
        parent_withdraw_id, parent_withdraw_id_kind, parent_withdraw_id_raw,
        created_at, stored_absent_keys, stored_null_keys
      ) VALUES (
        $1, $2, $3, $4::jsonb,
        $5, $6, $7, $8::jsonb,
        0, $9, $10, $11::jsonb,
        'bank', '{}', $12, $13, $14::jsonb,
        $15, $16, $17::jsonb,
        $18, $19, $20
      )`,
      [
        id,
        user.value,
        user.kind,
        user.rawJson,
        typeof row.amount_total === 'number' ? String(row.amount_total) : '0',
        net.value ?? '0',
        net.kind,
        net.rawJson,
        status.value ?? '',
        status.kind,
        status.rawJson,
        currency.value ?? '',
        currency.kind,
        currency.rawJson,
        parent.value,
        parent.kind,
        parent.rawJson,
        row.createdAt instanceof Date
          ? row.createdAt
          : new Date('2026-11-01T03:00:00.000Z'),
        absentKeys.length > 0 ? absentKeys : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  };

  return {
    port: () => new PostgresMemberSummaryAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".conversions, "${schema}".withdraws`,
      );
    },
    store: async (kind: MemberSummaryStoreKind, ...rows) => {
      for (const row of rows) {
        if (kind === 'conversions') await insertConversion(row);
        else await insertWithdraw(row);
      }
    },
    brokenPort: () => new PostgresMemberSummaryAdapter(pool, brokenSchema),
  };
}

describePostgres(
  'PostgresMemberSummaryAdapter contract on PostgreSQL (Wave 3D-6b)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('membersummary');
      brokenSchema = await server.createSchema('membersummarybroken');
      pool = server.newPool(6);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema identifier', () => {
      expect(
        () => new PostgresMemberSummaryAdapter({} as Pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    describeMemberSummaryPortContract('PostgreSQL', () =>
      createHarness(pool, schema, brokenSchema),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(6);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeMemberSummaryPortContract(`PostgreSQL, ${ZONE}`, () =>
        createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
