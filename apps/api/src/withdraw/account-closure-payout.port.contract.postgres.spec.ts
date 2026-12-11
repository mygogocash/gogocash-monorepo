import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAccountClosureCancelPortContract,
  type AccountClosureCancelHarness,
} from './account-closure-payout-cancel.port.contract';
import {
  describeAccountClosurePayoutPortContract,
  type AccountClosurePayoutHarness,
} from './account-closure-payout.port.contract';
import { PostgresAccountClosurePayoutAdapter } from './account-closure-payout.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[account-closure-payout postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

function toHex(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

async function resetTables(pool: Pool, schema: string): Promise<void> {
  await pool.query(
    `TRUNCATE TABLE "${schema}".withdraw_methods, "${schema}".withdraws, "${schema}".users RESTART IDENTITY CASCADE`,
  );
}

async function seedUsers(
  pool: Pool,
  schema: string,
  users: Row[],
): Promise<void> {
  for (const u of users) {
    const nullKeys: string[] = [];
    const absentKeys: string[] = [];
    const raw: Record<string, unknown> = {};
    const extra: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(u)) {
      if (
        [
          '_id',
          'id_firebase',
          'username',
          'email',
          'market',
          'wallet_frozen',
          'withdraw_lock_seq',
          'anonymized_at',
          'deletion_requested_at',
          'createdAt',
          'updatedAt',
        ].includes(k)
      ) {
        continue;
      }
      extra[k] = v;
    }

    for (const f of [
      'market',
      'wallet_frozen',
      'withdraw_lock_seq',
      'anonymized_at',
      'deletion_requested_at',
    ]) {
      if (!(f in u)) absentKeys.push(f);
      else if (u[f] === null) nullKeys.push(f);
    }

    let market: string | null = null;
    if (typeof u.market === 'string') market = u.market;
    else if (u.market !== undefined && u.market !== null) raw.market = u.market;

    let walletFrozen: boolean | null = null;
    if (typeof u.wallet_frozen === 'boolean') walletFrozen = u.wallet_frozen;
    else if (u.wallet_frozen !== undefined && u.wallet_frozen !== null) {
      raw.wallet_frozen = u.wallet_frozen;
    }

    let anonymizedAt: string | null = null;
    if (u.anonymized_at instanceof Date) {
      anonymizedAt = u.anonymized_at.toISOString();
    } else if (u.anonymized_at !== undefined && u.anonymized_at !== null) {
      raw.anonymized_at = u.anonymized_at;
    }

    let deletionRequestedAt: string | null = null;
    if (u.deletion_requested_at instanceof Date) {
      deletionRequestedAt = u.deletion_requested_at.toISOString();
    } else if (
      u.deletion_requested_at !== undefined &&
      u.deletion_requested_at !== null
    ) {
      raw.deletion_requested_at = u.deletion_requested_at;
    }

    if (Object.keys(raw).length > 0) extra.__raw = raw;
    if (absentKeys.length > 0) extra.__absent_keys = absentKeys;

    await pool.query(
      `INSERT INTO "${schema}".users (
         id, id_firebase, username, email, market, wallet_frozen,
         withdraw_lock_seq, anonymized_at, deletion_requested_at,
         created_at, updated_at, stored_null_keys, extra
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz,
         $10::timestamptz, $11::timestamptz, $12::text[], $13::jsonb
       )`,
      [
        toHex(u._id),
        u.id_firebase ?? `fb-${toHex(u._id)}`,
        u.username ?? null,
        u.email !== undefined && u.email !== null
          ? `${toHex(u._id)}-${String(u.email)}`
          : null,
        market,
        walletFrozen,
        typeof u.withdraw_lock_seq === 'number' ? u.withdraw_lock_seq : null,
        anonymizedAt,
        deletionRequestedAt,
        u.createdAt instanceof Date ? u.createdAt.toISOString() : null,
        u.updatedAt instanceof Date ? u.updatedAt.toISOString() : null,
        nullKeys.length > 0 ? nullKeys : null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      ],
    );
  }
}

async function seedWithdraws(
  pool: Pool,
  schema: string,
  withdraws: Row[],
): Promise<void> {
  for (const w of withdraws) {
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    const known = new Set([
      '_id',
      'user_id',
      'idempotency_key',
      'status',
      'rejection_reason',
      'coupon_id',
      'parent_withdraw_id',
      'mycashback_voided_at',
      'amount_net',
      'amount_total',
      'percent_fee',
      'withdraw_fee_final',
      'method',
      'conversion_id',
      'currency',
      'account_name',
      'account_number',
      'bank_name',
      'createdAt',
      'updatedAt',
    ]);
    const extra: Record<string, unknown> = {};
    const raw: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(w)) {
      if (!known.has(k)) extra[k] = v;
    }
    let couponId: string | null = null;
    if (w.coupon_id !== undefined && w.coupon_id !== null) {
      const hex = toHex(w.coupon_id);
      if (hex && /^[0-9a-f]{24}$/.test(hex)) couponId = hex;
      else raw.coupon_id = w.coupon_id;
    }
    if (Object.keys(raw).length > 0) extra.__raw = raw;
    for (const k of [
      'idempotency_key',
      'status',
      'rejection_reason',
      'coupon_id',
      'parent_withdraw_id',
      'mycashback_voided_at',
      'withdraw_fee_final',
      'amount_net',
      'amount_total',
      'currency',
      'account_name',
      'account_number',
      'bank_name',
      'createdAt',
      'updatedAt',
    ]) {
      if (!(k in w)) absentKeys.push(k);
      else if (w[k] === null) nullKeys.push(k);
    }

    const userIdKind =
      w.user_id instanceof Types.ObjectId ? 'objectid' : 'text';
    const parentIdKind =
      w.parent_withdraw_id === undefined
        ? null
        : w.parent_withdraw_id instanceof Types.ObjectId
          ? 'objectid'
          : 'text';

    const hasRawStatus = 'status' in w && typeof w.status !== 'string';
    // NULL marks a plain string status, as the app's own writes store it.
    const statusKind = hasRawStatus ? 'raw' : null;
    const statusRaw = hasRawStatus ? JSON.stringify(w.status) : null;
    const statusText = typeof w.status === 'string' ? w.status : '';

    await pool.query(
      `INSERT INTO "${schema}".withdraws (
         id, user_id, user_id_kind, idempotency_key, status, status_kind, status_raw,
         rejection_reason, coupon_id, parent_withdraw_id, parent_withdraw_id_kind,
         mycashback_voided_at, amount_net, amount_total, percent_fee,
         withdraw_fee_final, method, conversion_id, currency,
         account_name, account_number, bank_name,
         created_at, updated_at, stored_absent_keys, stored_null_keys, extra
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12::timestamptz,
         $13::numeric, $14::numeric, $15::numeric, $16::numeric, $17,
         $18::bigint[], $19, $20, $21, $22,
         $23::timestamptz, $24::timestamptz, $25::text[], $26::text[], $27::jsonb
       )`,
      [
        toHex(w._id),
        toHex(w.user_id),
        userIdKind,
        w.idempotency_key ?? null,
        hasRawStatus ? statusText : (w.status ?? 'pending'),
        statusKind,
        statusRaw,
        w.rejection_reason ?? null,
        couponId,
        toHex(w.parent_withdraw_id),
        parentIdKind,
        w.mycashback_voided_at instanceof Date
          ? w.mycashback_voided_at.toISOString()
          : null,
        String(w.amount_net ?? 0),
        String(w.amount_total ?? 0),
        String(w.percent_fee ?? 0),
        w.withdraw_fee_final !== undefined
          ? String(w.withdraw_fee_final)
          : null,
        w.method ?? 'bank',
        Array.isArray(w.conversion_id) ? w.conversion_id : [],
        w.currency ?? 'THB',
        w.account_name ?? null,
        w.account_number ?? null,
        w.bank_name ?? null,
        w.createdAt instanceof Date ? w.createdAt.toISOString() : null,
        w.updatedAt instanceof Date ? w.updatedAt.toISOString() : null,
        absentKeys.length > 0 ? absentKeys : null,
        nullKeys.length > 0 ? nullKeys : null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      ],
    );
  }
}

async function seedMethods(
  pool: Pool,
  schema: string,
  methods: Row[],
): Promise<void> {
  for (const m of methods) {
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    const raw: Record<string, unknown> = {};
    const extra: Record<string, unknown> = {};
    const known = new Set([
      '_id',
      'user_id',
      'account_no',
      'account_name',
      'bank_name',
      'bank_code',
      'is_default',
      'needs_update_at',
      'needs_update_reason',
      'createdAt',
      'updatedAt',
    ]);
    for (const [k, v] of Object.entries(m)) {
      if (!known.has(k)) extra[k] = v;
    }
    for (const k of [
      'is_default',
      'needs_update_at',
      'needs_update_reason',
      'createdAt',
      'updatedAt',
    ]) {
      if (!(k in m)) absentKeys.push(k);
      else if (m[k] === null) nullKeys.push(k);
    }

    let accountNo = String(m.account_no ?? '');
    if (typeof m.account_no !== 'string') raw.account_no = m.account_no;
    let isDefault: boolean | null = null;
    if (typeof m.is_default === 'boolean') isDefault = m.is_default;
    else if (m.is_default !== undefined && m.is_default !== null) {
      raw.is_default = m.is_default;
    }
    let createdAt: string | null = null;
    if (m.createdAt instanceof Date) createdAt = m.createdAt.toISOString();
    else if (m.createdAt !== undefined && m.createdAt !== null) {
      raw.createdAt = m.createdAt;
    }
    let updatedAt: string | null = null;
    if (m.updatedAt instanceof Date) updatedAt = m.updatedAt.toISOString();
    else if (m.updatedAt !== undefined && m.updatedAt !== null) {
      raw.updatedAt = m.updatedAt;
    }

    if (Object.keys(raw).length > 0) extra.__raw = raw;

    await pool.query(
      `INSERT INTO "${schema}".withdraw_methods (
         id, user_id, user_id_kind, account_no, account_name,
         bank_name, bank_code, is_default, needs_update_at, needs_update_reason,
         created_at, updated_at, stored_null_keys, stored_absent_keys, extra
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10,
         $11::timestamptz, $12::timestamptz, $13::text[], $14::text[], $15::jsonb
       )`,
      [
        toHex(m._id),
        toHex(m.user_id),
        m.user_id instanceof Types.ObjectId ? 'objectid' : 'text',
        accountNo,
        m.account_name,
        m.bank_name,
        m.bank_code,
        isDefault,
        m.needs_update_at instanceof Date
          ? m.needs_update_at.toISOString()
          : null,
        m.needs_update_reason ?? null,
        createdAt,
        updatedAt,
        nullKeys.length > 0 ? nullKeys : null,
        absentKeys.length > 0 ? absentKeys : null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      ],
    );
  }
}

function createPlanHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): AccountClosurePayoutHarness {
  return {
    port: () => new PostgresAccountClosurePayoutAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresAccountClosurePayoutAdapter(getPool(), getBrokenSchema()),
    readErrorMatch: { message: expect.any(String) },
    supportsMixedBsonTypeSameUserIdKey: false,
    reset: () => resetTables(getPool(), getSchema()),
    async seed(rows) {
      if (rows.users) await seedUsers(getPool(), getSchema(), rows.users);
      if (rows.withdraws) {
        await seedWithdraws(getPool(), getSchema(), rows.withdraws);
      }
      if (rows.withdrawmethods) {
        await seedMethods(getPool(), getSchema(), rows.withdrawmethods);
      }
    },
  };
}

function createCancelHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): AccountClosureCancelHarness {
  return {
    port: () => new PostgresAccountClosurePayoutAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresAccountClosurePayoutAdapter(getPool(), getBrokenSchema()),
    transactions: () => new PostgresTransactionAdapter(getPool()),
    brokenTransactions: () => new DirectPgTransactionAdapter(getPool()),
    readErrorMatch: { message: expect.any(String) },
    writeErrorMatch: { message: expect.any(String) },
    nullIncrementErrorMatch: { message: expect.any(String) },
    supportsMixedBsonTypeSameUserIdKey: false,
    sessionTokenOf: (tx) => tx,
    reset: () => resetTables(getPool(), getSchema()),
    async seed(rows) {
      if (rows.users) await seedUsers(getPool(), getSchema(), rows.users);
      if (rows.withdraws) {
        await seedWithdraws(getPool(), getSchema(), rows.withdraws);
      }
    },
    async stored(name) {
      const pool = getPool();
      const schema = getSchema();
      if (name === 'users') {
        const res = await pool.query<{
          id: string;
          id_firebase: string;
          market: string | null;
          withdraw_lock_seq: string | null;
          deletion_requested_at_utc: string | null;
          anonymized_at_utc: string | null;
          created_at_utc: string | null;
          updated_at_utc: string | null;
          stored_null_keys: string[] | null;
          extra: Record<string, unknown> | null;
        }>(
          `SELECT
             id, id_firebase, market, withdraw_lock_seq::text,
             to_char(deletion_requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS deletion_requested_at_utc,
             to_char(anonymized_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS anonymized_at_utc,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
             to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
             stored_null_keys, extra
           FROM "${schema}".users
           ORDER BY id COLLATE "C" ASC`,
        );
        return res.rows.map((r) => {
          const nullKeys = new Set(r.stored_null_keys ?? []);
          const absentKeys = new Set(
            Array.isArray(r.extra?.__absent_keys)
              ? r.extra.__absent_keys.map(String)
              : [],
          );
          const out: Row = {
            _id: new Types.ObjectId(r.id),
            id_firebase: r.id_firebase,
          };
          if (r.market !== null) out.market = r.market;
          if (r.withdraw_lock_seq !== null) {
            out.withdraw_lock_seq = Number(r.withdraw_lock_seq);
          } else if (nullKeys.has('withdraw_lock_seq')) {
            out.withdraw_lock_seq = null;
          }
          if (!absentKeys.has('deletion_requested_at')) {
            out.deletion_requested_at =
              r.deletion_requested_at_utc !== null
                ? new Date(r.deletion_requested_at_utc)
                : null;
          }
          if (!absentKeys.has('anonymized_at')) {
            out.anonymized_at =
              r.anonymized_at_utc !== null
                ? new Date(r.anonymized_at_utc)
                : null;
          }
          if (r.created_at_utc !== null) {
            out.createdAt = new Date(r.created_at_utc);
          }
          if (r.updated_at_utc !== null) {
            out.updatedAt = new Date(r.updated_at_utc);
          }
          return out;
        });
      }

      const res = await pool.query<{
        id: string;
        user_id: string;
        user_id_kind: string | null;
        idempotency_key: string | null;
        status: string;
        rejection_reason: string | null;
        coupon_id: string | null;
        parent_withdraw_id: string | null;
        parent_withdraw_id_kind: string | null;
        mycashback_voided_at_utc: string | null;
        amount_net: string;
        amount_total: string;
        withdraw_fee_final: string | null;
        currency: string;
        created_at_utc: string | null;
        updated_at_utc: string | null;
        stored_absent_keys: string[] | null;
        stored_null_keys: string[] | null;
        extra: Record<string, unknown> | null;
      }>(
        `SELECT
           id, user_id, user_id_kind, idempotency_key, status,
           rejection_reason, coupon_id, parent_withdraw_id, parent_withdraw_id_kind,
           to_char(mycashback_voided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS mycashback_voided_at_utc,
           amount_net::text, amount_total::text, withdraw_fee_final::text, currency,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
           to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
           stored_absent_keys, stored_null_keys, extra
         FROM "${schema}".withdraws
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((r) => {
        const absent = new Set(r.stored_absent_keys ?? []);
        const nulls = new Set(r.stored_null_keys ?? []);
        const raw =
          r.extra?.__raw && typeof r.extra.__raw === 'object'
            ? (r.extra.__raw as Record<string, unknown>)
            : null;
        const out: Row = {
          _id: new Types.ObjectId(r.id),
          user_id:
            r.user_id_kind === 'text'
              ? r.user_id
              : new Types.ObjectId(r.user_id),
        };
        if (!absent.has('idempotency_key') && r.idempotency_key !== null) {
          out.idempotency_key = r.idempotency_key;
        }
        if (!absent.has('status')) out.status = r.status;
        if (!absent.has('rejection_reason') && r.rejection_reason !== null) {
          out.rejection_reason = r.rejection_reason;
        }
        if (!absent.has('coupon_id')) {
          if (raw && 'coupon_id' in raw) {
            out.coupon_id = raw.coupon_id;
          } else if (r.coupon_id !== null) {
            out.coupon_id = /^[0-9a-f]{24}$/.test(r.coupon_id)
              ? new Types.ObjectId(r.coupon_id)
              : r.coupon_id;
          }
        }
        if (
          !absent.has('parent_withdraw_id') &&
          r.parent_withdraw_id !== null
        ) {
          out.parent_withdraw_id =
            r.parent_withdraw_id_kind === 'text'
              ? r.parent_withdraw_id
              : new Types.ObjectId(r.parent_withdraw_id);
        }
        if (!absent.has('mycashback_voided_at')) {
          if (r.mycashback_voided_at_utc !== null) {
            out.mycashback_voided_at = new Date(r.mycashback_voided_at_utc);
          } else if (nulls.has('mycashback_voided_at')) {
            out.mycashback_voided_at = null;
          }
        }
        if (!absent.has('amount_net')) out.amount_net = Number(r.amount_net);
        if (!absent.has('amount_total')) {
          out.amount_total = Number(r.amount_total);
        }
        if (
          !absent.has('withdraw_fee_final') &&
          r.withdraw_fee_final !== null
        ) {
          out.withdraw_fee_final = Number(r.withdraw_fee_final);
        }
        if (!absent.has('currency')) out.currency = r.currency;
        if (!absent.has('createdAt') && r.created_at_utc !== null) {
          out.createdAt = new Date(r.created_at_utc);
        }
        if (!absent.has('updatedAt') && r.updated_at_utc !== null) {
          out.updatedAt = new Date(r.updated_at_utc);
        }
        return out;
      });
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const tbl of ['users', 'withdraws', 'withdraw_methods']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${tbl} AS
       SELECT * FROM "${schema}".${tbl} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresAccountClosurePayoutAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('closurepayout');
    brokenSchema = await server.createSchema('closurepayoutbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAccountClosurePayoutPortContract('PostgreSQL 19', () =>
    createPlanHarness(
      () => pool,
      () => schema,
      () => brokenSchema,
    ),
  );

  describeAccountClosureCancelPortContract('PostgreSQL 19', () =>
    createCancelHarness(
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

    describeAccountClosurePayoutPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createPlanHarness(
        () => zonePool,
        () => schema,
        () => brokenSchema,
      ),
    );

    describeAccountClosureCancelPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createCancelHarness(
        () => zonePool,
        () => schema,
        () => brokenSchema,
      ),
    );
  });
});
