import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresExecutorOf,
  PostgresTransactionAdapter,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describePartnerReversalPortContract,
  type PartnerReversalContractHarness,
  type PartnerReversalOptionalStore,
  type PartnerReversalStoreKind,
} from './partner-reversal.port.contract';
import { PostgresPartnerReversalAdapter } from './partner-reversal.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[partner-reversal postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

function toHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

async function seedKind(
  exec: PgQueryExecutor,
  schema: string,
  kind: PartnerReversalStoreKind,
  rows: Row[],
  syntheticState: { nextId: number; seenConvIds: Set<number> },
): Promise<void> {
  if (kind === 'conversions') {
    const conversionsTable = pgTable('conversions', schema);
    for (const c of rows) {
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      const extra: Record<string, unknown> = {};
      const known = new Set([
        '_id',
        'conversion_id',
        'source',
        'provider_account',
        'provider_conversion_id',
        'offer_id',
        'user_id',
        'payout',
        'sale_amount',
        'currency',
        'conversion_status',
        'datetime_conversion',
        'partner_status',
        'partner_approved_at',
        'partner_paid_at',
        'partner_reversal_open_at',
        'partner_reversal_count',
      ]);
      for (const [k, v] of Object.entries(c)) {
        if (!known.has(k)) extra[k] = v;
      }
      for (const f of [
        'conversion_id',
        'source',
        'provider_account',
        'provider_conversion_id',
        'offer_id',
        'user_id',
        'payout',
        'sale_amount',
        'currency',
        'conversion_status',
        'datetime_conversion',
        'partner_status',
        'partner_approved_at',
        'partner_paid_at',
        'partner_reversal_open_at',
        'partner_reversal_count',
      ]) {
        if (!(f in c)) absentKeys.push(f);
        else if (c[f] === null) nullKeys.push(f);
      }

      let convId: number;
      if (
        typeof c.conversion_id === 'number' &&
        !syntheticState.seenConvIds.has(c.conversion_id)
      ) {
        convId = c.conversion_id;
        syntheticState.seenConvIds.add(c.conversion_id);
      } else {
        convId = -syntheticState.nextId++;
      }
      const sourceKind = !('source' in c)
        ? 'absent'
        : c.source === null
          ? 'null'
          : 'string';

      await exec.execute(
        pgSql`INSERT INTO ${conversionsTable} (
                id, id_kind, conversion_id, source, source_kind,
                provider_account, provider_conversion_id, offer_id, offer_name, merchant_id,
                user_id, payout, sale_amount, currency, conversion_status, datetime_conversion,
                partner_status, partner_approved_at, partner_paid_at,
                partner_reversal_open_at, partner_reversal_count,
                stored_absent_keys, stored_null_keys, extra
              ) VALUES (
                ${toHex(c._id)},
                ${c._id instanceof Types.ObjectId ? 'objectid' : 'text'},
                ${convId},
                ${typeof c.source === 'string' ? c.source : null},
                ${sourceKind},
                ${typeof c.provider_account === 'string' ? c.provider_account : null},
                ${typeof c.provider_conversion_id === 'string' ? c.provider_conversion_id : null},
                ${typeof c.offer_id === 'number' ? c.offer_id : 0},
                ${'Synthetic Shop'},
                ${0},
                ${c.user_id instanceof Types.ObjectId ? c.user_id.toHexString() : null},
                ${String(typeof c.payout === 'number' ? c.payout : 0)}::numeric,
                ${String(typeof c.sale_amount === 'number' ? c.sale_amount : 0)}::numeric,
                ${typeof c.currency === 'string' ? c.currency : 'THB'},
                ${typeof c.conversion_status === 'string' ? c.conversion_status : 'approved'},
                ${c.datetime_conversion instanceof Date ? c.datetime_conversion.toISOString() : '2026-10-10T00:00:00.000Z'}::timestamptz,
                ${typeof c.partner_status === 'string' ? c.partner_status : null},
                ${c.partner_approved_at instanceof Date ? c.partner_approved_at.toISOString() : null}::timestamptz,
                ${c.partner_paid_at instanceof Date ? c.partner_paid_at.toISOString() : null}::timestamptz,
                ${c.partner_reversal_open_at instanceof Date ? c.partner_reversal_open_at.toISOString() : null}::timestamptz,
                ${typeof c.partner_reversal_count === 'number' ? c.partner_reversal_count : null},
                ${absentKeys.length > 0 ? absentKeys : null}::text[],
                ${nullKeys.length > 0 ? nullKeys : null}::text[],
                ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
              )`,
      );
    }
    return;
  }

  if (kind === 'offers') {
    const offersTable = pgTable('offers', schema);
    for (const o of rows) {
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      const extra: Record<string, unknown> = {};
      for (const f of [
        'offer_id',
        'source',
        'max_cap',
        'upsize_max_cap',
        'upsize_start_date',
        'upsize_end_date',
        'upsize_start_time',
        'upsize_end_time',
      ]) {
        if (!(f in o)) absentKeys.push(f);
        else if (o[f] === null) nullKeys.push(f);
      }
      if (absentKeys.length > 0) extra.__absent_keys = absentKeys;

      await exec.execute(
        pgSql`INSERT INTO ${offersTable} (
                id, offer_id, offer_name, source, max_cap,
                upsize_max_cap, upsize_start_date, upsize_end_date,
                upsize_start_time, upsize_end_time,
                stored_null_keys, extra
              ) VALUES (
                ${toHex(o._id)},
                ${typeof o.offer_id === 'number' ? o.offer_id : null},
                ${typeof o.offer_name === 'string' ? o.offer_name : 'Shop'},
                ${typeof o.source === 'string' ? o.source : null},
                ${typeof o.max_cap === 'number' ? String(o.max_cap) : null}::numeric,
                ${typeof o.upsize_max_cap === 'number' ? String(o.upsize_max_cap) : null}::numeric,
                ${typeof o.upsize_start_date === 'string' ? o.upsize_start_date : null},
                ${typeof o.upsize_end_date === 'string' ? o.upsize_end_date : null},
                ${typeof o.upsize_start_time === 'string' ? o.upsize_start_time : null},
                ${typeof o.upsize_end_time === 'string' ? o.upsize_end_time : null},
                ${nullKeys.length > 0 ? nullKeys : null}::text[],
                ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
              )`,
      );
    }
    return;
  }

  if (kind === 'feeRates') {
    const feeRatesTable = pgTable('fee_rates', schema);
    for (const f of rows) {
      const extra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(f)) {
        if (!['_id', 'system', 'max_cap'].includes(k)) extra[k] = v;
      }
      await exec.execute(
        pgSql`INSERT INTO ${feeRatesTable} (
                id, system, system_stored, system_kind,
                max_cap, max_cap_stored, max_cap_kind, extra
              ) VALUES (
                ${toHex(f._id)},
                ${typeof f.system === 'number' ? String(f.system) : null}::numeric,
                ${'system' in f},
                ${typeof f.system === 'number' ? 'number' : null},
                ${typeof f.max_cap === 'number' ? String(f.max_cap) : null}::numeric,
                ${'max_cap' in f},
                ${typeof f.max_cap === 'number' ? 'number' : null},
                ${JSON.stringify(extra)}::jsonb
              )`,
      );
    }
    return;
  }

  if (kind === 'users') {
    const usersTable = pgTable('users', schema);
    for (const u of rows) {
      const idHex = toHex(u._id);
      const nullKeys: string[] = [];
      let mergedHex: string | null = null;
      let mergedRaw: string | null = null;
      if (u.merged_into_user_id instanceof Types.ObjectId) {
        mergedHex = u.merged_into_user_id.toHexString();
      } else if (u.merged_into_user_id === null) {
        nullKeys.push('merged_into_user_id');
      } else if (u.merged_into_user_id !== undefined) {
        mergedRaw = JSON.stringify(u.merged_into_user_id);
      }

      await exec.execute(
        pgSql`INSERT INTO ${usersTable} (
                id, id_firebase, username, email, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
              ) VALUES (
                ${idHex},
                ${`fb-${idHex}`},
                ${`user-${idHex.slice(-8)}`},
                ${`${idHex.slice(-8)}@test.example`},
                ${mergedHex},
                ${mergedRaw}::jsonb,
                ${nullKeys.length > 0 ? nullKeys : null}::text[]
              )`,
      );
    }
    return;
  }

  if (kind === 'walletAdjustments') {
    const waTable = pgTable('wallet_adjustments', schema);
    for (const w of rows) {
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      const extra: Record<string, unknown> = {};
      const known = new Set([
        '_id',
        'user_id',
        'type',
        'amount',
        'currency',
        'reason',
        'partner_reversal',
        'admin_id',
        'admin_name',
        'idempotency_key',
        'idempotency_effect_hash',
        'createdAt',
        'updatedAt',
        '__v',
      ]);
      for (const [k, v] of Object.entries(w)) {
        if (!known.has(k)) extra[k] = v;
      }
      if ('__v' in w) extra.__v = w.__v;
      for (const f of ['currency', 'createdAt', 'updatedAt', '__v']) {
        if (!(f in w)) absentKeys.push(f);
        else if (w[f] === null) nullKeys.push(f);
      }

      const pr = w.partner_reversal as Row | undefined;
      await exec.execute(
        pgSql`INSERT INTO ${waTable} (
                id, user_id, type, amount, currency, reason,
                partner_reversal_kind, partner_reversal_conversion_object_id,
                partner_reversal_conversion_id, partner_reversal_source,
                partner_reversal_episode, partner_reversal_partner_status,
                partner_reversal_reason_type, partner_reversal_brand,
                partner_reversal_subject, partner_reversal_bonus_conversion_object_id,
                partner_reversal_final,
                admin_id, admin_name, idempotency_key, idempotency_effect_hash,
                created_at, updated_at, stored_absent_keys, stored_null_keys, extra
              ) VALUES (
                ${toHex(w._id)},
                ${toHex(w.user_id)},
                ${String(w.type)},
                ${String(w.amount)}::numeric,
                ${typeof w.currency === 'string' ? w.currency : null},
                ${String(w.reason)},
                ${pr ? String(pr.kind) : null},
                ${pr ? toHex(pr.conversion_object_id) : null},
                ${pr ? String(pr.conversion_id) : null},
                ${pr ? String(pr.source) : null},
                ${pr ? Number(pr.episode) : null},
                ${pr ? String(pr.partner_status) : null},
                ${pr && pr.reason_type !== undefined ? String(pr.reason_type) : null},
                ${pr ? String(pr.brand) : null},
                ${pr && pr.subject !== undefined ? String(pr.subject) : null},
                ${pr && pr.bonus_conversion_object_id !== undefined ? toHex(pr.bonus_conversion_object_id) : null},
                ${pr && pr.final !== undefined ? Boolean(pr.final) : null},
                ${String(w.admin_id)},
                ${String(w.admin_name)},
                ${String(w.idempotency_key)},
                ${String(w.idempotency_effect_hash)},
                ${w.createdAt instanceof Date ? w.createdAt.toISOString() : null}::timestamptz,
                ${w.updatedAt instanceof Date ? w.updatedAt.toISOString() : null}::timestamptz,
                ${absentKeys.length > 0 ? absentKeys : null}::text[],
                ${nullKeys.length > 0 ? nullKeys : null}::text[],
                ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
              )`,
      );
    }
  }
}

function adapterOptions(
  schema: string,
  missing?: PartnerReversalOptionalStore,
) {
  return {
    schemaName: schema,
    hasWalletAdjustments: missing !== 'walletAdjustments',
    hasFeeRates: missing !== 'feeRates',
    hasUsers: missing !== 'users',
  };
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
  txMode: 'pool-adapter' | 'direct-pg' = 'pool-adapter',
): PartnerReversalContractHarness {
  const syntheticState = { nextId: 1000, seenConvIds: new Set<number>() };

  return {
    port: () =>
      new PostgresPartnerReversalAdapter(
        getPool(),
        adapterOptions(getSchema()),
      ),
    portWithout: (missing) =>
      new PostgresPartnerReversalAdapter(
        getPool(),
        adapterOptions(getSchema(), missing),
      ),
    brokenPort: (missing) =>
      new PostgresPartnerReversalAdapter(
        getPool(),
        adapterOptions(getBrokenSchema(), missing),
      ),
    racedPort: (rival) => {
      let raced = false;
      return new PostgresPartnerReversalAdapter(
        getPool(),
        adapterOptions(getSchema()),
        {
          onBeforeLineInsert: async (exec: PgQueryExecutor) => {
            if (raced) return;
            raced = true;
            await seedKind(
              exec,
              getSchema(),
              'walletAdjustments',
              [rival],
              syntheticState,
            );
          },
        },
      );
    },
    failingCreatePort: (failure) =>
      new PostgresPartnerReversalAdapter(
        getPool(),
        adapterOptions(getSchema()),
        {
          onBeforeLineInsert: async () => {
            throw failure;
          },
        },
      ),
    transactions: () =>
      txMode === 'direct-pg'
        ? new DirectPgTransactionAdapter(getPool())
        : new PostgresTransactionAdapter(getPool()),
    async reset() {
      syntheticState.nextId = 1000;
      syntheticState.seenConvIds.clear();
      await getPool().query(
        `TRUNCATE TABLE
           "${getSchema()}".wallet_adjustments,
           "${getSchema()}".conversions,
           "${getSchema()}".offers,
           "${getSchema()}".fee_rates,
           "${getSchema()}".users
         RESTART IDENTITY CASCADE`,
      );
    },
    async store(kind, ...rows) {
      await seedKind(
        toPgExecutor(getPool()),
        getSchema(),
        kind,
        rows,
        syntheticState,
      );
    },
    async storeInRun(tx: TransactionToken, kind, ...rows) {
      const exec = postgresExecutorOf(tx);
      await seedKind(exec, getSchema(), kind, rows, syntheticState);
    },
    async stored(kind) {
      const pool = getPool();
      const schema = getSchema();
      if (kind === 'conversions') {
        const res = await pool.query<{
          id: string;
          payout: string;
          partner_reversal_open_at_utc: string | null;
          partner_reversal_count: number | null;
          stored_absent_keys: string[] | null;
          stored_null_keys: string[] | null;
        }>(
          `SELECT
             id, payout::text,
             to_char(partner_reversal_open_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_reversal_open_at_utc,
             partner_reversal_count, stored_absent_keys, stored_null_keys
           FROM "${schema}".conversions
           ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
        );
        return res.rows.map((r) => {
          const absent = new Set(r.stored_absent_keys ?? []);
          const nulls = new Set(r.stored_null_keys ?? []);
          const out: Row = {
            _id: new Types.ObjectId(r.id),
            payout: Number(r.payout),
          };
          if (!absent.has('partner_reversal_open_at')) {
            if (r.partner_reversal_open_at_utc !== null) {
              out.partner_reversal_open_at = new Date(
                r.partner_reversal_open_at_utc,
              );
            } else if (nulls.has('partner_reversal_open_at')) {
              out.partner_reversal_open_at = null;
            }
          }
          if (!absent.has('partner_reversal_count')) {
            if (r.partner_reversal_count !== null) {
              out.partner_reversal_count = r.partner_reversal_count;
            } else if (nulls.has('partner_reversal_count')) {
              out.partner_reversal_count = null;
            }
          }
          return out;
        });
      }
      if (kind === 'walletAdjustments') {
        const res = await pool.query<{
          id: string;
          user_id: string;
          type: string;
          amount: string;
          currency: string | null;
          reason: string;
          partner_reversal_kind: string | null;
          partner_reversal_conversion_object_id: string | null;
          partner_reversal_conversion_id: string | null;
          partner_reversal_source: string | null;
          partner_reversal_episode: number | null;
          partner_reversal_partner_status: string | null;
          partner_reversal_reason_type: string | null;
          partner_reversal_brand: string | null;
          partner_reversal_subject: string | null;
          partner_reversal_bonus_conversion_object_id: string | null;
          partner_reversal_final: boolean | null;
          admin_id: string;
          admin_name: string;
          idempotency_key: string;
          idempotency_effect_hash: string;
          created_at_utc: string | null;
          updated_at_utc: string | null;
          stored_absent_keys: string[] | null;
          stored_null_keys: string[] | null;
          extra: Record<string, unknown> | null;
        }>(
          `SELECT
             id, user_id, type, amount::text, currency, reason,
             partner_reversal_kind, partner_reversal_conversion_object_id,
             partner_reversal_conversion_id, partner_reversal_source,
             partner_reversal_episode, partner_reversal_partner_status,
             partner_reversal_reason_type, partner_reversal_brand,
             partner_reversal_subject, partner_reversal_bonus_conversion_object_id,
             partner_reversal_final,
             admin_id, admin_name, idempotency_key, idempotency_effect_hash,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
             to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
             stored_absent_keys, stored_null_keys, extra
           FROM "${schema}".wallet_adjustments
           ORDER BY id COLLATE "C" ASC`,
        );
        return res.rows.map((r) => {
          const absent = new Set(r.stored_absent_keys ?? []);
          const extra = r.extra ?? {};
          const out: Row = {
            _id: new Types.ObjectId(r.id),
            user_id: new Types.ObjectId(r.user_id),
            type: r.type,
            amount: Number(r.amount),
            reason: r.reason,
            admin_id: r.admin_id,
            admin_name: r.admin_name,
            idempotency_key: r.idempotency_key,
            idempotency_effect_hash: r.idempotency_effect_hash,
          };
          for (const [k, v] of Object.entries(extra)) {
            if (k === '__raw' || k === '__v') continue;
            out[k] = v;
          }
          if ('__v' in extra) out.__v = extra.__v;
          else if (!absent.has('__v')) out.__v = 0;
          if (!absent.has('currency') && r.currency !== null) {
            out.currency = r.currency;
          }
          if (r.partner_reversal_kind !== null) {
            const pr: Row = {
              kind: r.partner_reversal_kind,
              conversion_object_id: new Types.ObjectId(
                r.partner_reversal_conversion_object_id!,
              ),
              conversion_id: r.partner_reversal_conversion_id,
              source: r.partner_reversal_source,
              episode: r.partner_reversal_episode,
              partner_status: r.partner_reversal_partner_status,
              brand: r.partner_reversal_brand,
            };
            if (r.partner_reversal_reason_type !== null) {
              pr.reason_type = r.partner_reversal_reason_type;
            }
            if (r.partner_reversal_subject !== null) {
              pr.subject = r.partner_reversal_subject;
            }
            if (r.partner_reversal_bonus_conversion_object_id !== null) {
              pr.bonus_conversion_object_id = new Types.ObjectId(
                r.partner_reversal_bonus_conversion_object_id,
              );
            }
            if (r.partner_reversal_final !== null) {
              pr.final = r.partner_reversal_final;
            }
            out.partner_reversal = pr;
          }
          if (!absent.has('createdAt') && r.created_at_utc !== null) {
            out.createdAt = new Date(r.created_at_utc);
          }
          if (!absent.has('updatedAt') && r.updated_at_utc !== null) {
            out.updatedAt = new Date(r.updated_at_utc);
          }
          return out;
        });
      }
      return [];
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const tbl of [
    'conversions',
    'offers',
    'fee_rates',
    'users',
    'wallet_adjustments',
  ]) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${tbl} AS
       SELECT * FROM "${schema}".${tbl} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresPartnerReversalAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('partnerrev');
    brokenSchema = await server.createSchema('partnerrevbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describePartnerReversalPortContract('PostgreSQL 19', () =>
    createHarness(
      () => pool,
      () => schema,
      () => brokenSchema,
      'pool-adapter',
    ),
  );

  describePartnerReversalPortContract(
    'PostgreSQL 19 (DirectPgTransactionAdapter)',
    () =>
      createHarness(
        () => pool,
        () => schema,
        () => brokenSchema,
        'direct-pg',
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

    describePartnerReversalPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(
        () => zonePool,
        () => schema,
        () => brokenSchema,
        'pool-adapter',
      ),
    );
  });
});
