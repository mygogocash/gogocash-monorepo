import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { isPgUniqueViolation } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminMoneyOperationsReadsContract,
  type AdminMoneyOperationsReadsHarness,
} from './admin-money-operations-reads.port.contract';
import {
  describeAdminMoneyOperationsPortContract,
  idOf,
  type AdminMoneyOperationsContractHarness,
  type IndexShape,
  type SeedRow,
  type StoredRow,
} from './admin-money-operations.port.contract';
import { PostgresAdminMoneyOperationsAdapter } from './admin-money-operations.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-money-operations postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const ISO_TS_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function reviveDates<T>(value: T): T {
  if (typeof value === 'string' && ISO_TS_RE.test(value)) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => reviveDates(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        reviveDates(v),
      ]),
    ) as T;
  }
  return value;
}

const CONVERSION_DECLARED_KEYS = new Set([
  'id',
  '_id',
  'conversion_id',
  'provider_conversion_id',
  'provider_account',
  'offer_id',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
  'offer_name',
  'market',
  'merchant_id',
  'source',
  'network_account',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'tap_id',
  'tap_occurred_at',
  'tap_partner',
  'tap_flow',
  'tap_client_platform',
  'tap_client_version',
  'user_id',
  'merged_from_user_id',
  'attribution_source',
  'activation_event_id',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'order_number_keys',
  'conversion_status',
  'partner_status',
  'partner_paid_at',
  'partner_approved_at',
  'partner_reversal_open_at',
  'partner_reversal_count',
  'datetime_conversion',
  'affiliate_remarks',
  'rejection_reason_type',
  'currency',
  'sale_amount',
  'payout',
  'base_payout',
  'bonus_payout',
  'original_currency',
  'original_sale_amount',
  'original_payout',
  'original_base_payout',
  'original_bonus_payout',
  'ingest_fx_rate',
  'ingest_fx_at',
  'ingest_fx_pending',
  'ingest_fx_source',
  'ingest_fx_bot_day',
  'ingest_fx_last_good',
  'raw',
  'add_point',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'hold_release',
  'hold_keep',
  'programme_cashback_held_at',
  'cap_currency_held_at',
  'quest_payout_key',
  'quest_synthetic_reward',
  'createdAt',
  'updatedAt',
]);

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."admin_money_operations" AS
    SELECT
      NULL::text AS id,
      NULL::text AS idempotency_key,
      NULL::text AS operation,
      NULL::text AS lock_key,
      NULL::text AS status,
      NULL::text AS actor_id,
      NULL::text AS actor_label,
      NULL::text AS reason,
      NULL::text AS params_key,
      NULL::text AS preview_token,
      NULL::jsonb AS before,
      NULL::jsonb AS after,
      NULL::jsonb AS result,
      NULL::jsonb AS progress,
      NULL::text AS error,
      NULL::jsonb AS late_outcome,
      NULL::timestamptz AS started_at,
      NULL::timestamptz AS finished_at
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."admin_money_operation_previews" AS
    SELECT
      NULL::text AS id,
      NULL::text AS token,
      NULL::text AS kind,
      NULL::text AS actor_id,
      NULL::text AS params_key,
      NULL::text AS state_hash,
      NULL::jsonb AS summary,
      NULL::timestamptz AS expires_at
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."conversions" AS
    SELECT
      NULL::text AS id,
      NULL::bigint AS conversion_id,
      NULL::jsonb AS conversion_id_raw,
      NULL::bigint AS offer_id,
      NULL::jsonb AS offer_id_raw,
      NULL::text AS offer_name,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::text AS aff_sub1,
      NULL::numeric AS payout,
      NULL::jsonb AS payout_raw,
      NULL::text AS conversion_status,
      NULL::numeric AS sale_amount,
      NULL::jsonb AS sale_amount_raw,
      NULL::text AS currency,
      NULL::text AS market,
      NULL::text AS flag_reason,
      NULL::boolean AS ingest_fx_pending,
      NULL::timestamptz AS created_at,
      NULL::timestamptz AS datetime_conversion,
      NULL::jsonb AS hold_release,
      NULL::jsonb AS hold_keep,
      NULL::jsonb AS raw,
      NULL::bigint AS merchant_id,
      NULL::jsonb AS merchant_id_raw,
      NULL::text AS source,
      NULL::text AS source_kind,
      NULL::text AS adv_sub1,
      NULL::text AS adv_sub2,
      NULL::text AS adv_sub3,
      NULL::text AS adv_sub4,
      NULL::text AS adv_sub5,
      NULL::text[] AS order_number_keys,
      NULL::text AS quest_payout_key,
      NULL::text AS reward_idempotency_key,
      NULL::text[] AS stored_null_keys,
      NULL::text[] AS stored_absent_keys,
      NULL::text AS provider_conversion_id,
      NULL::text AS provider_account,
      NULL::bigint AS catalog_offer_id,
      NULL::text AS catalog_offer_source,
      NULL::numeric AS catalog_max_cap,
      NULL::text AS catalog_currency,
      NULL::integer AS catalog_policy_version,
      NULL::text AS network_account,
      NULL::text AS aff_sub2,
      NULL::text AS aff_sub3,
      NULL::text AS aff_sub4,
      NULL::text AS aff_sub5,
      NULL::text AS tap_id,
      NULL::timestamptz AS tap_occurred_at,
      NULL::text AS tap_partner,
      NULL::text AS tap_flow,
      NULL::text AS tap_client_platform,
      NULL::text AS tap_client_version,
      NULL::text AS merged_from_user_id,
      NULL::text AS attribution_source,
      NULL::text AS activation_event_id,
      NULL::text AS partner_status,
      NULL::timestamptz AS partner_paid_at,
      NULL::timestamptz AS partner_approved_at,
      NULL::timestamptz AS partner_reversal_open_at,
      NULL::integer AS partner_reversal_count,
      NULL::text AS affiliate_remarks,
      NULL::text AS rejection_reason_type,
      NULL::numeric AS base_payout,
      NULL::numeric AS bonus_payout,
      NULL::text AS original_currency,
      NULL::numeric AS original_sale_amount,
      NULL::numeric AS original_payout,
      NULL::numeric AS original_base_payout,
      NULL::numeric AS original_bonus_payout,
      NULL::numeric AS ingest_fx_rate,
      NULL::timestamptz AS ingest_fx_at,
      NULL::text AS ingest_fx_source,
      NULL::text AS ingest_fx_bot_day,
      NULL::boolean AS ingest_fx_last_good,
      NULL::boolean AS add_point,
      NULL::boolean AS flagged,
      NULL::text AS admin_flag_reason,
      NULL::text AS flag_source,
      NULL::boolean AS admin_flag_reason_flagged,
      NULL::timestamptz AS programme_cashback_held_at,
      NULL::timestamptz AS cap_currency_held_at,
      NULL::boolean AS quest_synthetic_reward,
      NULL::timestamptz AS updated_at,
      NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."missingorders" AS
    SELECT
      NULL::text AS id,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::text AS order_id,
      NULL::text AS status,
      NULL::timestamptz AS created_at,
      NULL::jsonb AS extra,
      NULL::text[] AS stored_null_keys,
      NULL::text[] AS stored_absent_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

function parsePgIndex(tablename: string, indexdef: string): IndexShape | null {
  if (indexdef.includes('USING btree (id)')) return null;
  if (tablename === 'admin_money_operations') {
    if (indexdef.includes('(idempotency_key)')) {
      return { keys: { idempotency_key: 1 }, unique: true };
    }
    if (
      indexdef.includes('(lock_key)') &&
      indexdef.includes("status = 'running'")
    ) {
      return {
        keys: { lock_key: 1 },
        unique: true,
        onlyWhere: { status: 'running' },
      };
    }
    if (indexdef.includes('(operation, started_at DESC)')) {
      return { keys: { operation: 1, started_at: -1 }, unique: false };
    }
  }
  if (tablename === 'admin_money_operation_previews') {
    if (indexdef.includes('(token)')) {
      return { keys: { token: 1 }, unique: true };
    }
    if (indexdef.includes('(expires_at)')) {
      return { keys: { expires_at: 1 }, unique: false, forgetAfterSeconds: 0 };
    }
  }
  return null;
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  slowSchema: string,
): {
  journalHarness: () => AdminMoneyOperationsContractHarness;
  readsHarness: () => AdminMoneyOperationsReadsHarness;
} {
  const reset = async () => {
    await pool.query(
      `TRUNCATE "${schema}".admin_money_operations, "${schema}".admin_money_operation_previews, "${schema}".conversions, "${schema}".missingorders, "${schema}".user_mycashback_links, "${schema}".user_mycashback_balances, "${schema}".user_mycashbacks, "${schema}".withdraws, "${schema}".deeplinks, "${schema}".offers, "${schema}".users, "${schema}".admin_activity_events CASCADE`,
    );
  };

  const journalHarness = (): AdminMoneyOperationsContractHarness => ({
    port: () => new PostgresAdminMoneyOperationsAdapter(pool, schema),
    brokenPort: () =>
      new PostgresAdminMoneyOperationsAdapter(pool, brokenSchema),
    reset,
    seedRuns: async (rows: readonly SeedRow[]) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".admin_money_operations (
            id, idempotency_key, operation, lock_key, status,
            actor_id, actor_label, reason, params_key, preview_token,
            before, after, result, progress, error, late_outcome,
            started_at, finished_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9, $10,
            $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb, $15, $16::jsonb,
            $17::timestamptz, $18::timestamptz
          )`,
          [
            row.id,
            row.idempotency_key,
            row.operation,
            row.lock_key,
            row.status,
            row.actor_id,
            row.actor_label,
            row.reason,
            row.params_key,
            row.preview_token,
            row.before !== undefined ? JSON.stringify(row.before) : null,
            row.after !== undefined ? JSON.stringify(row.after) : null,
            row.result !== undefined ? JSON.stringify(row.result) : null,
            row.progress !== undefined ? JSON.stringify(row.progress) : null,
            row.error ?? null,
            row.late_outcome !== undefined
              ? JSON.stringify(row.late_outcome)
              : null,
            (row.started_at as Date).toISOString(),
            row.finished_at instanceof Date
              ? row.finished_at.toISOString()
              : null,
          ],
        );
      }
    },
    seedPreviews: async (rows: readonly SeedRow[]) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".admin_money_operation_previews (
            id, token, kind, actor_id, params_key, state_hash, summary, expires_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)`,
          [
            row.id,
            row.token,
            row.kind,
            row.actor_id,
            row.params_key,
            row.state_hash,
            JSON.stringify(row.summary),
            (row.expires_at as Date).toISOString(),
          ],
        );
      }
    },
    storedRuns: async (): Promise<StoredRow[]> => {
      const res = await pool.query<Record<string, unknown>>(
        `SELECT
          id, idempotency_key, operation, lock_key, status, actor_id, actor_label,
          reason, params_key, preview_token, before, after, result, progress, error,
          late_outcome,
          to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS started_at_iso,
          to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS finished_at_iso
         FROM "${schema}".admin_money_operations
         ORDER BY id ASC`,
      );
      return res.rows.map((r) => {
        const out: StoredRow = {
          _id: String(r.id),
          idempotency_key: r.idempotency_key,
          operation: r.operation,
          lock_key: r.lock_key,
          status: r.status,
          actor_id: r.actor_id,
          actor_label: r.actor_label,
          reason: r.reason,
          params_key: r.params_key,
          preview_token: r.preview_token,
          started_at: new Date(String(r.started_at_iso)),
        };
        if (r.before !== null) out.before = reviveDates(r.before);
        if (r.after !== null) out.after = reviveDates(r.after);
        if (r.result !== null) out.result = reviveDates(r.result);
        if (r.progress !== null) out.progress = reviveDates(r.progress);
        if (r.error !== null) out.error = r.error;
        if (r.late_outcome !== null) {
          out.late_outcome = reviveDates(r.late_outcome);
        }
        if (r.finished_at_iso !== null) {
          out.finished_at = new Date(String(r.finished_at_iso));
        }
        return out;
      });
    },
    storedPreviews: async (): Promise<StoredRow[]> => {
      const res = await pool.query<Record<string, unknown>>(
        `SELECT
          id, token, kind, actor_id, params_key, state_hash, summary,
          to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at_iso
         FROM "${schema}".admin_money_operation_previews
         ORDER BY id ASC`,
      );
      return res.rows.map((r) => ({
        _id: String(r.id),
        token: r.token,
        kind: r.kind,
        actor_id: r.actor_id,
        params_key: r.params_key,
        state_hash: r.state_hash,
        summary: reviveDates(r.summary),
        expires_at: new Date(String(r.expires_at_iso)),
      }));
    },
    dropIndexes: async () => {
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".uniq_admin_money_operation_idempotency_key, "${schema}".uniq_running_lock_key, "${schema}".idx_admin_money_operation_op_started, "${schema}".uniq_admin_money_operation_preview_token, "${schema}".ttl_expires_at_admin_money_operation_previews`,
      );
    },
    indexes: async () => {
      const res = await pool.query<{ tablename: string; indexdef: string }>(
        `SELECT tablename, indexdef
         FROM pg_indexes
         WHERE schemaname = $1
           AND tablename IN ('admin_money_operations', 'admin_money_operation_previews')`,
        [schema],
      );
      const runs: IndexShape[] = [];
      const previews: IndexShape[] = [];
      for (const row of res.rows) {
        const parsed = parsePgIndex(row.tablename, row.indexdef);
        if (!parsed) continue;
        if (row.tablename === 'admin_money_operations') runs.push(parsed);
        else previews.push(parsed);
      }
      return { runs, previews };
    },
    isStoreDuplicate: (error: unknown) => isPgUniqueViolation(error),
  });

  const readsHarness = (): AdminMoneyOperationsReadsHarness => ({
    port: () => new PostgresAdminMoneyOperationsAdapter(pool, schema),
    brokenPort: () =>
      new PostgresAdminMoneyOperationsAdapter(pool, brokenSchema),
    reset,
    seedConversions: async (rows: readonly SeedRow[]) => {
      for (const row of rows) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        for (const k of [
          'source',
          'user_id',
          'market',
          'aff_sub1',
          'adv_sub1',
          'adv_sub2',
          'quest_payout_key',
          'raw',
          'hold_release',
          'hold_keep',
          'email_hint',
        ]) {
          if (!Object.prototype.hasOwnProperty.call(row, k)) {
            absentKeys.push(k);
          } else if (row[k] === null) {
            nullKeys.push(k);
          }
        }
        const merchantNum =
          typeof row.merchant_id === 'number' ? row.merchant_id : 0;
        const merchantRaw =
          typeof row.merchant_id === 'string'
            ? JSON.stringify(row.merchant_id)
            : null;

        const userKind = !Object.prototype.hasOwnProperty.call(row, 'user_id')
          ? 'absent'
          : row.user_id === null
            ? 'null'
            : row.user_id instanceof Types.ObjectId
              ? 'objectid'
              : 'string';
        const userIdText =
          row.user_id instanceof Types.ObjectId
            ? row.user_id.toHexString()
            : null;
        const userIdRaw =
          typeof row.user_id === 'string' ? JSON.stringify(row.user_id) : null;

        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          if (!CONVERSION_DECLARED_KEYS.has(k)) {
            extra[k] = v;
          }
        }

        await pool.query(
          `INSERT INTO "${schema}".conversions (
            id, conversion_id, provider_conversion_id, offer_id, offer_name,
            market, merchant_id, merchant_id_raw, source, source_kind,
            user_id, user_id_kind, user_id_raw, aff_sub1, adv_sub1, adv_sub2,
            quest_payout_key, conversion_status, flag_reason, ingest_fx_pending,
            datetime_conversion, currency, sale_amount, payout,
            hold_release, hold_keep, raw, created_at, updated_at,
            extra, stored_null_keys, stored_absent_keys
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8::jsonb, $9, $10,
            $11, $12, $13::jsonb, $14, $15, $16,
            $17, $18, $19, $20,
            $21::timestamptz, $22, $23, $24,
            $25::jsonb, $26::jsonb, $27::jsonb, $28::timestamptz, $29::timestamptz,
            $30::jsonb, $31::text[], $32::text[]
          )`,
          [
            row.id,
            row.conversion_id,
            row.provider_conversion_id ?? null,
            row.offer_id,
            row.offer_name,
            row.market ?? null,
            merchantNum,
            merchantRaw,
            row.source ?? null,
            row.source === null
              ? 'null'
              : row.source === undefined
                ? 'absent'
                : 'string',
            userIdText,
            userKind,
            userIdRaw,
            row.aff_sub1 ?? null,
            row.adv_sub1 ?? null,
            row.adv_sub2 ?? null,
            row.quest_payout_key ?? null,
            row.conversion_status,
            row.flag_reason ?? null,
            row.ingest_fx_pending ?? null,
            (row.datetime_conversion as Date).toISOString(),
            row.currency,
            row.sale_amount,
            row.payout,
            row.hold_release ? JSON.stringify(row.hold_release) : null,
            row.hold_keep ? JSON.stringify(row.hold_keep) : null,
            row.raw ? JSON.stringify(row.raw) : null,
            (row.createdAt as Date).toISOString(),
            (row.updatedAt as Date).toISOString(),
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            nullKeys.length > 0 ? nullKeys : null,
            absentKeys.length > 0 ? absentKeys : null,
          ],
        );
      }
    },
    seedClaims: async (rows: readonly SeedRow[]) => {
      for (const row of rows) {
        const absentKeys: string[] = [];
        for (const k of [
          'status',
          'user_id',
          'order_id',
          'orderId',
          'offer_snapshot',
        ]) {
          if (!Object.prototype.hasOwnProperty.call(row, k)) {
            absentKeys.push(k);
          }
        }
        const userHex =
          row.user_id instanceof Types.ObjectId
            ? row.user_id.toHexString()
            : typeof row.user_id === 'string'
              ? row.user_id
              : null;
        const extra: Record<string, unknown> = {};
        if (row.orderId !== undefined) extra.orderId = row.orderId;
        if (row.offer_snapshot !== undefined) {
          extra.offer_snapshot = row.offer_snapshot;
        }
        await pool.query(
          `INSERT INTO "${schema}".missingorders (
            id, user_id, user_id_kind, order_id, status, remarks, created_at,
            extra, stored_absent_keys
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7::timestamptz,
            $8::jsonb, $9::text[]
          )`,
          [
            row.id,
            userHex,
            row.user_id instanceof Types.ObjectId ? 'objectid' : null,
            row.order_id ?? null,
            row.status ?? null,
            row.remarks ?? null,
            (row.createdAt as Date).toISOString(),
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            absentKeys.length > 0 ? absentKeys : null,
          ],
        );
      }
    },
    slowClaimsPort: async (msPerRow: number) => {
      await pool.query(
        `CREATE OR REPLACE VIEW "${slowSchema}"."missingorders" AS
         SELECT
           id, user_id, user_id_kind, user_id_raw, order_id, status,
           created_at, extra, stored_null_keys, stored_absent_keys
         FROM "${schema}"."missingorders"
         WHERE pg_sleep(${msPerRow / 1000}) IS NOT DISTINCT FROM NULL`,
      );
      return new PostgresAdminMoneyOperationsAdapter(pool, slowSchema);
    },
    isTimeLimit: (error: unknown) => sqlStateOf(error) === '57014',
  });

  return { journalHarness, readsHarness };
}

describePostgres(
  'PostgresAdminMoneyOperationsAdapter contract on PostgreSQL (Wave 3E)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;
    let slowSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('moneyops');
      brokenSchema = await server.createSchema('moneyopsbroken');
      slowSchema = await server.createSchema('moneyopsslow');
      pool = server.newPool(6);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema identifier', () => {
      expect(
        () =>
          new PostgresAdminMoneyOperationsAdapter({} as Pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    const harnesses = () =>
      createHarness(pool, schema, brokenSchema, slowSchema);
    describeAdminMoneyOperationsPortContract('PostgreSQL', () =>
      harnesses().journalHarness(),
    );
    describeAdminMoneyOperationsReadsContract('PostgreSQL', () =>
      harnesses().readsHarness(),
    );

    describe('Postgres-specific Tier-1 adjudication, observations, cohort, and quarantine evidence methods', () => {
      let port: PostgresAdminMoneyOperationsAdapter;

      beforeEach(async () => {
        await harnesses().journalHarness().reset();
        port = new PostgresAdminMoneyOperationsAdapter(pool, schema);
      });

      it('adjudicates a MyCashback link transactionally and detects duplicate ownership / user_gained_link / erased refusals', async () => {
        const u1 = idOf(101);
        const u2 = idOf(102);
        const uErased = idOf(103);
        const mc1 = idOf(201);
        const mc2 = idOf(202);

        await pool.query(
          `INSERT INTO "${schema}".users (id, id_firebase, mobile, email, anonymized_at)
           VALUES
             ($1, 'fb-1', '+66811111111', 'u1@test.local', NULL),
             ($2, 'fb-2', '0811111111', 'u2@test.local', NULL),
             ($3, 'fb-3', NULL, NULL, '2026-11-01T00:00:00.000Z')`,
          [u1, u2, uErased],
        );
        await pool.query(
          `INSERT INTO "${schema}".user_mycashbacks (id, buyer_id, phone_number, email, balance_stored, banned_stored)
           VALUES ($1, 'B-1', '0811111111', 'U1@test.local', TRUE, FALSE),
                  ($2, 'B-2', NULL, NULL, TRUE, FALSE)`,
          [mc1, mc2],
        );
        await pool.query(
          `INSERT INTO "${schema}".user_mycashback_balances (user_mycashback_id, balance_stored, array_index, currency, amount)
           VALUES ($1, TRUE, 0, 'THB', 50)`,
          [mc1],
        );

        const obsBefore = await port.observeMyCashbackAccount(mc1);
        expect(obsBefore.ownerUserId).toBeNull();
        expect(obsBefore.contactClaimantUserIds).toEqual([u1, u2]);
        expect(await port.listStrandedMyCashbackAccounts()).toHaveLength(1);

        let ranAfterLink = false;
        const linked = await port.adjudicateMyCashbackLink({
          userId: u1,
          accountId: mc1,
          linkedBy: 'admin:1',
          afterLink: async (tx) => {
            expect(tx).toBeTruthy();
            ranAfterLink = true;
          },
        });
        expect(linked).toBe('linked');
        expect(ranAfterLink).toBe(true);
        expect(await port.listStrandedMyCashbackAccounts()).toEqual([]);

        const obsAfter = await port.observeMyCashbackAccount(mc1);
        expect(obsAfter.ownerUserId).toBe(u1);

        // Second user attempting to take the already-owned mc1 returns account_already_owned.
        await expect(
          port.adjudicateMyCashbackLink({
            userId: u2,
            accountId: mc1,
            linkedBy: 'admin:1',
          }),
        ).resolves.toBe('account_already_owned');

        // Same user u1 attempting to link a second account mc2 returns user_gained_link.
        await expect(
          port.adjudicateMyCashbackLink({
            userId: u1,
            accountId: mc2,
            linkedBy: 'admin:1',
          }),
        ).resolves.toBe('user_gained_link');

        // Erased user refuses with ConflictException.
        await expect(
          port.adjudicateMyCashbackLink({
            userId: uErased,
            accountId: mc2,
            linkedBy: 'admin:1',
          }),
        ).rejects.toThrow(/personal data was removed/i);

        // runInTransaction rolls back on error.
        await expect(
          port.runInTransaction(async (tx) => {
            expect(tx).toBeTruthy();
            throw new Error('rollback check');
          }),
        ).rejects.toThrow('rollback check');

        expect(await port.findContestUsersByIds([u1])).toMatchObject([
          { _id: new Types.ObjectId(u1), email: 'u1@test.local' },
        ]);
      });

      it('computes cohort stats with cutMoney2 exactness and quarantine evidence lookups', async () => {
        const u1 = idOf(301);
        const brandId = idOf(401);
        const convId = idOf(501);
        const linkId = idOf(601);
        const offerUuid = idOf(701);

        await pool.query(
          `INSERT INTO "${schema}".users (id, id_firebase, username) VALUES ($1, 'fb-u1', 'alice')`,
          [u1],
        );
        await pool.query(
          `INSERT INTO "${schema}".brands (id, brand_name, default_country, is_global)
           VALUES ($1, 'Brand One', 'TH', FALSE)`,
          [brandId],
        );
        await pool.query(
          `INSERT INTO "${schema}".offers (id, offer_id, source, brand_id)
           VALUES ($1, 900, 'involve', $2)`,
          [offerUuid, brandId],
        );
        await pool.query(
          `INSERT INTO "${schema}".deeplinks (
            id, offer_id, offer_id_kind, user_id, user_id_kind, deeplink,
            click_date, click_date_kind, created_at
          ) VALUES (
            $1, 900, 'number', $2, 'objectid', 'https://invl.me/test',
            ARRAY['2026-11-10T02:00:00.000Z']::timestamptz[], 'array',
            '2026-11-10T01:00:00.000Z'::timestamptz
          )`,
          [linkId, u1],
        );
        await pool.query(
          `INSERT INTO "${schema}".conversions (
            id, conversion_id, offer_id, offer_name, merchant_id, source,
            conversion_status, datetime_conversion, currency, sale_amount, payout, updated_at
          ) VALUES (
            $1, 1001, 900, 'Shop One', 1, 'involve',
            'pending', '2026-11-10T03:00:00.000Z'::timestamptz, 'THB', 100, 12.349, '2026-11-10T04:00:00.000Z'::timestamptz
          )`,
          [convId],
        );

        const stats = await port.aggregateCohortStats('2026-11');
        expect(stats).toHaveLength(1);
        expect(stats[0]).toMatchObject({
          cohort: '2026-11',
          totalCount: 1,
          pendingCount: 1,
          pendingPayoutThb: 12.34,
        });

        const lookups = port.quarantineEvidenceLookups(true);
        const links = await lookups.linkedOffers([u1]);
        expect(links).toHaveLength(1);
        expect(links[0].offer_id).toBe(900);
        expect(links[0].clickTimes).toEqual([
          new Date('2026-11-10T02:00:00.000Z'),
        ]);
        await expect(lookups.offerBrands([900])).resolves.toEqual([
          { offer_id: 900, brand_id: new Types.ObjectId(brandId) },
        ]);
        await expect(port.findMemberUsernamesByIds([u1])).resolves.toEqual([
          { _id: new Types.ObjectId(u1), username: 'alice' },
        ]);
      });

      it('adjudicateMyCashbackLink clears mycashback_linked_ids_raw, users.stored_null_keys, and extra.__pg_raw', async () => {
        const port = new PostgresAdminMoneyOperationsAdapter(pool, schema);
        const userId = new Types.ObjectId().toHexString();
        const accountId = new Types.ObjectId().toHexString();
        const now = new Date().toISOString();

        await pool.query(
          `INSERT INTO "${schema}".users (
            id, id_firebase, email, mycashback_linked_ids_kind, mycashback_linked_ids_raw,
            stored_null_keys, extra, created_at, updated_at
          ) VALUES (
            $1, $2, $3, 'null', 'null'::jsonb,
            ARRAY['mycashback_linked_ids', 'mycashback_linked_at', 'mycashback_linked_by', 'updatedAt', 'updated_at'],
            '{"__pg_raw":{"mycashback_linked_ids":null,"updatedAt":"old"}}'::jsonb,
            $4::timestamptz, $4::timestamptz
          )`,
          [userId, `fb-${userId}`, `link-${userId}@example.test`, now],
        );

        const outcome = await port.adjudicateMyCashbackLink({
          userId,
          accountId,
          linkedBy: 'admin-1',
        });
        expect(outcome).toBe('linked');

        const after = await pool.query<{
          mycashback_linked_ids_kind: string | null;
          mycashback_linked_ids_raw: unknown;
          stored_null_keys: string[] | null;
          extra: Record<string, unknown> | null;
        }>(
          `SELECT mycashback_linked_ids_kind, mycashback_linked_ids_raw, stored_null_keys, extra
           FROM "${schema}".users WHERE id = $1`,
          [userId],
        );
        expect(after.rows[0].mycashback_linked_ids_kind).toBe('array');
        expect(after.rows[0].mycashback_linked_ids_raw).toBeNull();
        expect(after.rows[0].stored_null_keys).toBeNull();
        expect(after.rows[0].extra).toBeNull();
      });
    });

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

      const zoned = () =>
        createHarness(zonedPool, schema, brokenSchema, slowSchema);
      describeAdminMoneyOperationsPortContract(`PostgreSQL, ${ZONE}`, () =>
        zoned().journalHarness(),
      );
      describeAdminMoneyOperationsReadsContract(`PostgreSQL, ${ZONE}`, () =>
        zoned().readsHarness(),
      );
    });
  },
);
