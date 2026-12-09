import { Types } from 'mongoose';

import { toIsoParam } from 'src/admin/admin-b2-pg.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeWithdrawFeeCouponsPortContract,
  type SeedRow,
  type WithdrawFeeCouponsContractHarness,
} from './withdraw-fee-coupons.port.contract';
import { PostgresWithdrawFeeCouponsAdapter } from './withdraw-fee-coupons.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const PLACEHOLDER_HEX = '000000000000000000000000';
const HEX_24 = /^[0-9a-f]{24}$/i;
const SLOW_MS_PER_ROW = 2600;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcIso(col: string, alias: string = col) {
  return pgRaw(`to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`);
}

describePostgres(
  'PostgresWithdrawFeeCouponsAdapter contract on PostgreSQL',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: ReturnType<TestPostgres['newPool']>;
    let schema: string;
    let slowSchema: string;
    let brokenSchema: string;
    let transactions: PostgresTransactionAdapter;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool();
      schema = await server.createSchema('wfcmain');
      const slowRowsSchema = await server.createSchema('wfcslowrows');
      slowSchema = await server.createSchema('wfcslow');
      brokenSchema = await server.createSchema('wfcbroken');

      await applyAllMigrations(pool, schema);
      await pool.query(
        `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET TimeZone TO ''America/New_York''', current_database()); END $$;`,
      );
      await pool.end();
      pool = server.newPool();
      transactions = new PostgresTransactionAdapter(pool);

      await applyAllMigrations(pool, slowRowsSchema);
      await pool.query(`
        INSERT INTO "${slowRowsSchema}".withdraw_fee_coupons (
          id, code, name, discount_mode, discount_value, currency,
          start_at, end_at, disabled, quantity, quantity_used,
          unlimited_quantity, usage_per_user, applies_to, created_at, updated_at, version
        ) VALUES
          ('6405c0000000000000000001', 'SLOW1', 'Slow 1', 'percent', 10, 'THB', '2099-11-01T00:00:00Z', '2099-12-01T00:00:00Z', false, 50, 0, false, 1, ARRAY['bank_transfer'], '2099-11-01T05:00:00Z', '2099-11-01T05:00:00Z', 0),
          ('6405c0000000000000000002', 'SLOW2', 'Slow 2', 'percent', 10, 'THB', '2099-11-01T00:00:00Z', '2099-12-01T00:00:00Z', false, 50, 0, false, 1, ARRAY['bank_transfer'], '2099-11-01T06:00:00Z', '2099-11-01T06:00:00Z', 0)
      `);
      await pool.query(`
        INSERT INTO "${slowRowsSchema}".withdraw_fee_coupon_redemptions (
          id, coupon_id, user_id, withdraw_id, code_snapshot,
          base_fee, discount_amount, final_fee, created_at, updated_at, version
        ) VALUES
          ('6405a5000000000000000001', '6405c0000000000000000001', '${PLACEHOLDER_HEX}', '6405d0000000000000000001', 'COUPON1', 20, 10, 10, '2099-11-01T05:00:00Z', '2099-11-01T05:00:00Z', 0),
          ('6405a5000000000000000002', '6405c0000000000000000001', '${PLACEHOLDER_HEX}', '6405d0000000000000000002', 'COUPON1', 20, 10, 10, '2099-11-01T06:00:00Z', '2099-11-01T06:00:00Z', 0)
      `);
      await pool.query(`
        INSERT INTO "${slowRowsSchema}".withdraws (
          id, amount_total, amount_net, percent_fee, status, method,
          user_id, conversion_id, currency
        ) VALUES
          ('6405d0000000000000000001', 100, 90, 10, 'pending', 'bank_transfer', '${PLACEHOLDER_HEX}', '{}'::bigint[], 'THB'),
          ('6405d0000000000000000002', 100, 90, 10, 'pending', 'bank_transfer', '${PLACEHOLDER_HEX}', '{}'::bigint[], 'THB')
      `);
      for (const tbl of [
        'withdraw_fee_coupons',
        'withdraw_fee_coupon_redemptions',
        'withdraws',
      ]) {
        await pool.query(`
          CREATE VIEW "${slowSchema}".${tbl} AS
          SELECT r.* FROM "${slowRowsSchema}".${tbl} r
          WHERE pg_sleep(${SLOW_MS_PER_ROW / 1000})::text IS NOT NULL
        `);
        await pool.query(`
          CREATE VIEW "${brokenSchema}".${tbl} AS
          SELECT * FROM "${schema}".${tbl}
          WHERE (SELECT 1 / 0) = 1
          UNION ALL
          SELECT * FROM "${schema}".${tbl}
          WHERE false
        `);
      }
    });

    afterAll(async () => {
      await pool?.end();
      await server?.stop();
    });

    const couponsTable = () => pgTable('withdraw_fee_coupons', schema);
    const usesTable = () => pgTable('withdraw_fee_coupon_redemptions', schema);
    const withdrawsTable = () => pgTable('withdraws', schema);

    const storeCoupons = async (rows: SeedRow[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const nullKeys: string[] = [];
        const absentKeys: string[] = [];
        for (const opt of [
          'description',
          'disabled',
          'quantity',
          'unlimited_quantity',
          'applies_to',
          'min_withdraw_amount',
        ]) {
          if (!Object.prototype.hasOwnProperty.call(row, opt)) {
            absentKeys.push(opt);
          } else if (row[opt] === null) {
            nullKeys.push(opt);
          }
        }
        if (!Object.prototype.hasOwnProperty.call(row, '__v')) {
          absentKeys.push('__v');
        }
        const extra: Record<string, unknown> = {};
        if (nullKeys.length > 0) extra.__null_keys = nullKeys;
        if (absentKeys.length > 0) extra.__absent_keys = absentKeys;

        await exec.execute(pgSql`
          INSERT INTO ${couponsTable()} (
            id, code, name, description, discount_mode, discount_value, currency,
            start_at, end_at, disabled, quantity, quantity_used,
            unlimited_quantity, usage_per_user, applies_to, min_withdraw_amount,
            created_at, updated_at, version, extra
          ) VALUES (
            ${String(row._id).toLowerCase()},
            ${String(row.code)},
            ${String(row.name)},
            ${typeof row.description === 'string' ? row.description : null},
            ${String(row.discount_mode)},
            ${String(row.discount_value)}::numeric,
            ${String(row.currency)},
            ${toIsoParam(row.start_at as Date)}::timestamptz,
            ${toIsoParam(row.end_at as Date)}::timestamptz,
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${typeof row.quantity === 'number' ? row.quantity : null},
            ${Number(row.quantity_used ?? 0)},
            ${typeof row.unlimited_quantity === 'boolean' ? row.unlimited_quantity : null},
            ${Number(row.usage_per_user ?? 1)},
            ${Array.isArray(row.applies_to) ? (row.applies_to as string[]) : null}::text[],
            ${typeof row.min_withdraw_amount === 'number' ? String(row.min_withdraw_amount) : null}::numeric,
            ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
            ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
            ${typeof row.__v === 'number' ? row.__v : null},
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    };

    const storeUses = async (rows: SeedRow[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        let discountVal: string | null = null;
        let discountKind: string | null = null;
        let discountRaw: string | null = null;
        if (!Object.prototype.hasOwnProperty.call(row, 'discount_amount')) {
          absentKeys.push('discount_amount');
          discountVal = '0';
        } else if (row.discount_amount === null) {
          nullKeys.push('discount_amount');
          discountVal = '0';
          discountKind = 'null';
        } else if (typeof row.discount_amount === 'number') {
          discountVal = String(row.discount_amount);
          discountKind = 'number';
        } else {
          discountVal = '0';
          discountKind = 'text';
          discountRaw = JSON.stringify(row.discount_amount);
        }

        const rawUserId = row.user_id;
        const userIdHex =
          rawUserId instanceof Types.ObjectId
            ? rawUserId.toHexString().toLowerCase()
            : typeof rawUserId === 'string' && HEX_24.test(rawUserId)
              ? rawUserId.toLowerCase()
              : PLACEHOLDER_HEX;

        const rawId: unknown = row._id;
        await exec.execute(pgSql`
          INSERT INTO ${usesTable()} (
            id, coupon_id, user_id, withdraw_id, code_snapshot,
            base_fee, discount_amount, final_fee,
            discount_amount_kind, discount_amount_raw,
            stored_absent_keys, stored_null_keys,
            created_at, updated_at, version
          ) VALUES (
            ${rawId instanceof Types.ObjectId ? rawId.toHexString().toLowerCase() : String(rawId).toLowerCase()},
            ${row.coupon_id instanceof Types.ObjectId ? row.coupon_id.toHexString().toLowerCase() : String(row.coupon_id).toLowerCase()},
            ${userIdHex},
            ${row.withdraw_id instanceof Types.ObjectId ? row.withdraw_id.toHexString().toLowerCase() : String(row.withdraw_id).toLowerCase()},
            ${String(row.code ?? 'COUPON')},
            ${'0'}::numeric,
            ${discountVal}::numeric,
            ${'0'}::numeric,
            ${discountKind},
            ${discountRaw}::jsonb,
            ${absentKeys.length > 0 ? absentKeys : null}::text[],
            ${nullKeys.length > 0 ? nullKeys : null}::text[],
            ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
            ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
            ${0}
          )
        `);
      }
    };

    const storeWithdrawals = async (rows: SeedRow[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        let currency = 'THB';
        let currencyKind: string | null = 'string';
        let currencyRaw: string | null = null;
        if (!Object.prototype.hasOwnProperty.call(row, 'currency')) {
          absentKeys.push('currency');
        } else if (row.currency === null) {
          nullKeys.push('currency');
          currencyKind = 'null';
        } else if (typeof row.currency === 'string') {
          currency = row.currency;
        } else {
          currencyKind = 'other';
          currencyRaw = JSON.stringify(row.currency);
        }

        const extra: Record<string, unknown> = {};
        if (typeof row.amount === 'number') extra.amount = row.amount;

        const rawId: unknown = row._id;
        await exec.execute(pgSql`
          INSERT INTO ${withdrawsTable()} (
            id, amount_total, amount_net, percent_fee, status, method,
            user_id, conversion_id, currency, currency_kind, currency_raw,
            stored_absent_keys, stored_null_keys, created_at, extra
          ) VALUES (
            ${rawId instanceof Types.ObjectId ? rawId.toHexString().toLowerCase() : String(rawId).toLowerCase()},
            ${String(typeof row.amount === 'number' ? row.amount : 0)}::numeric,
            ${'0'}::numeric,
            ${'0'}::numeric,
            ${String(row.status ?? 'pending')},
            ${String(row.method ?? 'bank_transfer')},
            ${PLACEHOLDER_HEX},
            ${'{}'}::bigint[],
            ${currency},
            ${currencyKind},
            ${currencyRaw}::jsonb,
            ${absentKeys.length > 0 ? absentKeys : null}::text[],
            ${nullKeys.length > 0 ? nullKeys : null}::text[],
            ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    };

    const storedCoupons = async (): Promise<Array<Record<string, unknown>>> => {
      const exec = toPgExecutor(pool);
      const rows = await exec.query<Record<string, unknown>>(pgSql`
        SELECT
          id, code, name, description, discount_mode, discount_value::text AS discount_value,
          currency, ${utcIso('start_at')}, ${utcIso('end_at')}, disabled,
          quantity, quantity_used, unlimited_quantity, usage_per_user, applies_to,
          min_withdraw_amount::text AS min_withdraw_amount,
          ${utcIso('created_at')}, ${utcIso('updated_at')}, version, extra
        FROM ${couponsTable()}
        ORDER BY seq ASC NULLS LAST, id ASC
      `);
      const adapter = new PostgresWithdrawFeeCouponsAdapter(pool, { schema });
      return rows.map(
        (row) =>
          (adapter as unknown as { constructor: never }) && mapStoredRow(row),
      );
    };

    function mapStoredRow(
      raw: Record<string, unknown>,
    ): Record<string, unknown> {
      const extra = (raw.extra as Record<string, unknown> | null) ?? null;
      const nullKeys = new Set(
        Array.isArray(extra?.__null_keys)
          ? (extra.__null_keys as unknown[]).filter(
              (v): v is string => typeof v === 'string',
            )
          : [],
      );
      const absentKeys = new Set(
        Array.isArray(extra?.__absent_keys)
          ? (extra.__absent_keys as unknown[]).filter(
              (v): v is string => typeof v === 'string',
            )
          : [],
      );
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(String(raw.id)),
        code: raw.code,
        name: raw.name,
      };
      for (const [k, v] of [
        ['description', raw.description],
        ['discount_mode', raw.discount_mode],
        ['discount_value', Number(raw.discount_value)],
        ['currency', raw.currency],
        ['start_at', new Date(String(raw.start_at))],
        ['end_at', new Date(String(raw.end_at))],
        ['disabled', raw.disabled],
        ['quantity', raw.quantity],
        ['quantity_used', Number(raw.quantity_used)],
        ['unlimited_quantity', raw.unlimited_quantity],
        ['usage_per_user', Number(raw.usage_per_user)],
        ['applies_to', raw.applies_to],
        [
          'min_withdraw_amount',
          raw.min_withdraw_amount === null
            ? null
            : Number(raw.min_withdraw_amount),
        ],
        [
          'createdAt',
          raw.created_at ? new Date(String(raw.created_at)) : undefined,
        ],
        [
          'updatedAt',
          raw.updated_at ? new Date(String(raw.updated_at)) : undefined,
        ],
        ['__v', raw.version],
      ] as const) {
        if (absentKeys.has(k)) continue;
        if (v === null || v === undefined) {
          if (nullKeys.has(k)) out[k] = null;
        } else {
          out[k] = v;
        }
      }
      return out;
    }

    const harness = (): WithdrawFeeCouponsContractHarness => ({
      port: () => new PostgresWithdrawFeeCouponsAdapter(pool, { schema }),
      transactions: () => transactions,
      reset: async () => {
        const exec = toPgExecutor(pool);
        await exec.execute(
          pgSql`TRUNCATE ${pgJoin([pgSql`${usesTable()}`, pgSql`${withdrawsTable()}`, pgSql`${couponsTable()}`], ', ')} RESTART IDENTITY`,
        );
      },
      storeCoupons,
      storeUses,
      storeWithdrawals,
      storedCoupons,
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () =>
        new PostgresWithdrawFeeCouponsAdapter(pool, { schema: brokenSchema }),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return code === '22012' || code === '55000';
      },
      slowPort: async () =>
        new PostgresWithdrawFeeCouponsAdapter(pool, { schema: slowSchema }),
      isTimeLimitError: (error) =>
        (error as { code?: unknown } | null)?.code === '57014',
    });

    describeWithdrawFeeCouponsPortContract('PostgreSQL', harness);
  },
);
