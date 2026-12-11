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
  describeWithdrawReadPortContract,
  type WithdrawReadContractHarness,
} from './withdraw-read.port.contract';
import { PostgresWithdrawReadAdapter } from './withdraw-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[withdraw-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

function toHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/.test(value)) return value;
  return new Types.ObjectId().toHexString();
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): WithdrawReadContractHarness {
  let nextSyntheticId = 1000;
  return {
    runsUpsizeCap: true,
    port: () => new PostgresWithdrawReadAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresWithdrawReadAdapter(getPool(), getBrokenSchema()),
    async reset() {
      nextSyntheticId = 1000;
      await getPool().query(
        `TRUNCATE TABLE
           "${getSchema()}".user_mycashback_links,
           "${getSchema()}".user_mycashback_balances,
           "${getSchema()}".user_mycashbacks,
           "${getSchema()}".wallet_adjustments,
           "${getSchema()}".withdraws,
           "${getSchema()}".conversions,
           "${getSchema()}".offers,
           "${getSchema()}".fee_rates,
           "${getSchema()}".users
         RESTART IDENTITY CASCADE`,
      );
    },
    async store(kind, ...rows) {
      const pool = getPool();
      const schema = getSchema();

      if (kind === 'users') {
        for (const u of rows) {
          const isStringId = typeof u._id === 'string';
          const idHex = toHex(u._id);
          const extra: Record<string, unknown> = {};
          const raw: Record<string, unknown> = {};
          const known = new Set([
            '_id',
            'username',
            'email',
            'market',
            'wallet_frozen',
            'credit_score',
            'mycashback_linked_ids',
          ]);
          for (const [k, v] of Object.entries(u)) {
            if (!known.has(k)) extra[k] = v;
          }
          if (isStringId) extra.__id_kind = 'text';
          let creditScore: string | null = null;
          if (typeof u.credit_score === 'number') {
            creditScore = String(u.credit_score);
          } else if (u.credit_score !== undefined) {
            raw.credit_score = u.credit_score;
          }
          if (Object.keys(raw).length > 0) extra.__raw = raw;

          await pool.query(
            `INSERT INTO "${schema}".users (
               id, id_firebase, username, email, market, wallet_frozen,
               credit_score, extra
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8::jsonb)
             ON CONFLICT (id) DO UPDATE SET
               extra = EXCLUDED.extra`,
            [
              idHex,
              `fb-${idHex}-${nextSyntheticId++}`,
              typeof u.username === 'string'
                ? u.username
                : `User-${idHex.slice(-4)}`,
              typeof u.email === 'string'
                ? u.email
                : `${idHex.slice(-4)}-${nextSyntheticId}@example.com`,
              typeof u.market === 'string' ? u.market : null,
              typeof u.wallet_frozen === 'boolean' ? u.wallet_frozen : null,
              creditScore,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            ],
          );

          if (Array.isArray(u.mycashback_linked_ids)) {
            for (const [idx, item] of u.mycashback_linked_ids.entries()) {
              if (item instanceof Types.ObjectId) {
                const mcbHex = item.toHexString();
                await pool.query(
                  `DELETE FROM "${schema}".user_mycashback_links WHERE mycashback_id = $1`,
                  [mcbHex],
                );
                await pool.query(
                  `INSERT INTO "${schema}".user_mycashback_links (user_id, array_index, mycashback_id)
                   VALUES ($1, $2, $3)`,
                  [idHex, idx, mcbHex],
                );
              }
            }
          }
        }
        return;
      }

      if (kind === 'feeRates') {
        for (const f of rows) {
          const extra: Record<string, unknown> = {};
          const known = new Set([
            '_id',
            'system',
            'max_cap',
            'fee_withdraw_thb',
            'fee_withdraw_usd',
            'minimum_withdraw',
            'minimum_withdraw_thb',
            'minimum_withdraw_usd',
            'withdraw_regions',
            'global_max_cap_mode',
          ]);
          for (const [k, v] of Object.entries(f)) {
            if (!known.has(k)) extra[k] = v;
          }
          const numOrRaw = (v: unknown) =>
            typeof v === 'number'
              ? { num: String(v), raw: null }
              : v !== undefined && v !== null
                ? { num: null, raw: String(v) }
                : { num: null, raw: null };
          const sys = numOrRaw(f.system);
          const cap = numOrRaw(f.max_cap);
          const fThb = numOrRaw(f.fee_withdraw_thb);
          const fUsd = numOrRaw(f.fee_withdraw_usd);
          await pool.query(
            `INSERT INTO "${schema}".fee_rates (
               id, system, system_stored, system_kind, system_raw,
               max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
               fee_withdraw_thb, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
               fee_withdraw_usd, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
               withdraw_regions, global_max_cap_mode, extra
             ) VALUES (
               $1, $2::numeric, $3, $4, $5,
               $6::numeric, $7, $8, $9,
               $10::numeric, $11, $12,
               $13::numeric, $14, $15,
               $16::jsonb, $17, $18::jsonb
             )`,
            [
              toHex(f._id),
              sys.num,
              'system' in f,
              sys.num !== null ? 'number' : sys.raw !== null ? 'text' : null,
              sys.raw,
              cap.num,
              'max_cap' in f,
              cap.num !== null ? 'number' : cap.raw !== null ? 'text' : null,
              cap.raw,
              fThb.num,
              fThb.num !== null ? 'number' : fThb.raw !== null ? 'text' : null,
              fThb.raw,
              fUsd.num,
              fUsd.num !== null ? 'number' : fUsd.raw !== null ? 'text' : null,
              fUsd.raw,
              Array.isArray(f.withdraw_regions)
                ? JSON.stringify(f.withdraw_regions)
                : null,
              typeof f.global_max_cap_mode === 'string'
                ? f.global_max_cap_mode
                : null,
              JSON.stringify(extra),
            ],
          );
        }
        return;
      }

      if (kind === 'offers') {
        for (const o of rows) {
          const absentKeys: string[] = [];
          const nullKeys: string[] = [];
          const extra: Record<string, unknown> = {};
          const known = new Set([
            '_id',
            'offer_id',
            'name',
            'offer_name',
            'source',
            'max_cap',
            'upsize_max_cap',
            'upsize_start_date',
            'upsize_end_date',
            'upsize_start_time',
            'upsize_end_time',
          ]);
          for (const [k, v] of Object.entries(o)) {
            if (!known.has(k)) extra[k] = v;
          }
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

          const offerIdNum =
            typeof o.offer_id === 'number' ? o.offer_id : -nextSyntheticId++;
          const offerIdRaw =
            typeof o.offer_id === 'string' ? JSON.stringify(o.offer_id) : null;

          await pool.query(
            `INSERT INTO "${schema}".offers (
               id, offer_id, offer_id_raw, offer_name, source, max_cap,
               upsize_max_cap, upsize_start_date, upsize_end_date,
               upsize_start_time, upsize_end_time,
               stored_null_keys, extra
             ) VALUES (
               $1, $2, $3::jsonb, $4, $5, $6::numeric,
               $7::numeric, $8, $9, $10, $11,
               $12::text[], $13::jsonb
             )`,
            [
              toHex(o._id),
              offerIdNum,
              offerIdRaw,
              typeof o.name === 'string'
                ? o.name
                : typeof o.offer_name === 'string'
                  ? o.offer_name
                  : 'Shop',
              typeof o.source === 'string' ? o.source : null,
              typeof o.max_cap === 'number' ? String(o.max_cap) : null,
              typeof o.upsize_max_cap === 'number'
                ? String(o.upsize_max_cap)
                : null,
              typeof o.upsize_start_date === 'string'
                ? o.upsize_start_date
                : null,
              typeof o.upsize_end_date === 'string' ? o.upsize_end_date : null,
              typeof o.upsize_start_time === 'string'
                ? o.upsize_start_time
                : null,
              typeof o.upsize_end_time === 'string' ? o.upsize_end_time : null,
              nullKeys.length > 0 ? nullKeys : null,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            ],
          );
        }
        return;
      }

      if (kind === 'conversions') {
        for (const c of rows) {
          const absentKeys: string[] = [];
          const nullKeys: string[] = [];
          const raw: Record<string, unknown> = {};
          const extra: Record<string, unknown> = {};
          const known = new Set([
            '_id',
            'user_id',
            'aff_sub1',
            'conversion_id',
            'offer_id',
            'source',
            'catalog_offer_id',
            'catalog_offer_source',
            'attribution_source',
            'catalog_max_cap',
            'catalog_currency',
            'catalog_policy_version',
            'original_currency',
            'currency',
            'conversion_status',
            'payout',
            'sale_amount',
            'datetime_conversion',
            'partner_status',
            'partner_approved_at',
            'partner_paid_at',
            'partner_reversal_open_at',
            'upsize_window_matched',
            'upsize_max_cap_snapshot',
            'upsize_snapshot_at',
            'quest_synthetic_reward',
            'offer_name',
            'flagged',
            'flag_reason',
            'flag_source',
            'createdAt',
            'updatedAt',
          ]);
          for (const [k, v] of Object.entries(c)) {
            if (!known.has(k)) extra[k] = v;
          }
          for (const f of known) {
            if (f === '_id') continue;
            if (!(f in c)) absentKeys.push(f);
            else if (c[f] === null) nullKeys.push(f);
          }

          let userIdHex: string | null = null;
          let userIdKind: string | null = null;
          let userIdRaw: string | null = null;
          if (c.user_id instanceof Types.ObjectId) {
            userIdHex = c.user_id.toHexString();
            userIdKind = 'objectid';
          } else if (typeof c.user_id === 'string') {
            userIdKind = 'text';
            userIdRaw = JSON.stringify(c.user_id);
          }

          const convIdNum =
            typeof c.conversion_id === 'number'
              ? c.conversion_id
              : -nextSyntheticId++;
          const convIdKind =
            typeof c.conversion_id === 'string' ? 'text' : null;
          const convIdRaw =
            typeof c.conversion_id === 'string'
              ? JSON.stringify(c.conversion_id)
              : null;

          const offerIdNum = typeof c.offer_id === 'number' ? c.offer_id : 0;
          const offerIdRaw =
            typeof c.offer_id === 'string' ? JSON.stringify(c.offer_id) : null;

          let catOfferIdNum: number | null = null;
          if (typeof c.catalog_offer_id === 'number') {
            catOfferIdNum = c.catalog_offer_id;
          } else if (typeof c.catalog_offer_id === 'string') {
            raw.catalog_offer_id = c.catalog_offer_id;
          }

          const statusStr =
            typeof c.conversion_status === 'string'
              ? c.conversion_status
              : '__array__';
          const statusRaw = Array.isArray(c.conversion_status)
            ? JSON.stringify(c.conversion_status)
            : null;

          if (Object.keys(raw).length > 0) extra.__raw = raw;

          const sourceKind = !('source' in c)
            ? 'absent'
            : c.source === null
              ? 'null'
              : 'string';

          await pool.query(
            `INSERT INTO "${schema}".conversions (
               id, id_kind, user_id, user_id_kind, user_id_raw, aff_sub1,
               conversion_id, conversion_id_kind, conversion_id_raw,
               offer_id, offer_id_raw, source, source_kind,
               catalog_offer_id, catalog_offer_source, attribution_source,
               catalog_max_cap, catalog_currency, catalog_policy_version,
               original_currency, currency, conversion_status, conversion_status_raw,
               payout, sale_amount, merchant_id, offer_name,
               datetime_conversion, partner_status, partner_approved_at, partner_paid_at,
               partner_reversal_open_at,
               upsize_window_matched, upsize_window_matched_is_null,
               upsize_max_cap_snapshot, upsize_snapshot_at,
               quest_synthetic_reward, flagged, flag_reason, flag_source,
               created_at, updated_at, stored_absent_keys, stored_null_keys, extra
             ) VALUES (
               $1, $2, $3, $4, $5::jsonb, $6,
               $7, $8, $9::jsonb,
               $10, $11::jsonb, $12, $13,
               $14, $15, $16,
               $17::numeric, $18, $19,
               $20, $21, $22, $23::jsonb,
               $24::numeric, $25::numeric, $26, $27,
               $28::timestamptz, $29, $30::timestamptz, $31::timestamptz,
               $32::timestamptz,
               $33, $34, $35::numeric, $36::timestamptz,
               $37, $38, $39, $40,
               $41::timestamptz, $42::timestamptz, $43::text[], $44::text[], $45::jsonb
             )`,
            [
              toHex(c._id),
              c._id instanceof Types.ObjectId ? 'objectid' : 'text',
              userIdHex,
              userIdKind,
              userIdRaw,
              typeof c.aff_sub1 === 'string' ? c.aff_sub1 : null,
              convIdNum,
              convIdKind,
              convIdRaw,
              offerIdNum,
              offerIdRaw,
              typeof c.source === 'string' ? c.source : null,
              sourceKind,
              catOfferIdNum,
              typeof c.catalog_offer_source === 'string'
                ? c.catalog_offer_source
                : null,
              typeof c.attribution_source === 'string'
                ? c.attribution_source
                : null,
              typeof c.catalog_max_cap === 'number'
                ? String(c.catalog_max_cap)
                : null,
              typeof c.catalog_currency === 'string'
                ? c.catalog_currency
                : null,
              typeof c.catalog_policy_version === 'number'
                ? c.catalog_policy_version
                : null,
              typeof c.original_currency === 'string'
                ? c.original_currency
                : null,
              typeof c.currency === 'string' ? c.currency : 'THB',
              statusStr,
              statusRaw,
              String(typeof c.payout === 'number' ? c.payout : 0),
              String(typeof c.sale_amount === 'number' ? c.sale_amount : 0),
              0,
              typeof c.offer_name === 'string'
                ? c.offer_name
                : 'Synthetic Shop',
              c.datetime_conversion instanceof Date
                ? c.datetime_conversion.toISOString()
                : '2026-10-01T00:00:00.000Z',
              typeof c.partner_status === 'string' ? c.partner_status : null,
              c.partner_approved_at instanceof Date
                ? c.partner_approved_at.toISOString()
                : null,
              c.partner_paid_at instanceof Date
                ? c.partner_paid_at.toISOString()
                : null,
              c.partner_reversal_open_at instanceof Date
                ? c.partner_reversal_open_at.toISOString()
                : null,
              typeof c.upsize_window_matched === 'boolean'
                ? c.upsize_window_matched
                : null,
              'upsize_window_matched' in c && c.upsize_window_matched === null
                ? true
                : null,
              typeof c.upsize_max_cap_snapshot === 'number'
                ? String(c.upsize_max_cap_snapshot)
                : null,
              c.upsize_snapshot_at instanceof Date
                ? c.upsize_snapshot_at.toISOString()
                : null,
              typeof c.quest_synthetic_reward === 'boolean'
                ? c.quest_synthetic_reward
                : null,
              typeof c.flagged === 'boolean' ? c.flagged : null,
              typeof c.flag_reason === 'string' ? c.flag_reason : null,
              typeof c.flag_source === 'string' ? c.flag_source : null,
              c.createdAt instanceof Date ? c.createdAt.toISOString() : null,
              c.updatedAt instanceof Date ? c.updatedAt.toISOString() : null,
              absentKeys.length > 0 ? absentKeys : null,
              nullKeys.length > 0 ? nullKeys : null,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            ],
          );
        }
        return;
      }

      if (kind === 'withdraws') {
        for (const w of rows) {
          const absentKeys: string[] = [];
          const nullKeys: string[] = [];
          const extra: Record<string, unknown> = {};
          const known = new Set([
            '_id',
            'user_id',
            'status',
            'currency',
            'amount_total',
            'amount_net',
            'percent_fee',
            'method',
            'mycashback_id',
            'mycashback_voided_at',
            'createdAt',
            'updatedAt',
          ]);
          for (const [k, v] of Object.entries(w)) {
            if (!known.has(k)) extra[k] = v;
          }
          for (const f of known) {
            if (f === '_id') continue;
            if (!(f in w)) absentKeys.push(f);
            else if (w[f] === null) nullKeys.push(f);
          }

          const isStringUser = typeof w.user_id === 'string';
          const userIdHex = toHex(w.user_id);

          const mcbArr = Array.isArray(w.mycashback_id)
            ? w.mycashback_id.map((x) => toHex(x))
            : null;

          const totalNum =
            typeof w.amount_total === 'number' ? String(w.amount_total) : '0';
          const totalRaw =
            typeof w.amount_total === 'string'
              ? JSON.stringify(w.amount_total)
              : null;

          const netNum =
            typeof w.amount_net === 'number' ? String(w.amount_net) : '0';
          const netKind = typeof w.amount_net === 'string' ? 'text' : null;
          const netRaw =
            typeof w.amount_net === 'string'
              ? JSON.stringify(w.amount_net)
              : null;

          await pool.query(
            `INSERT INTO "${schema}".withdraws (
               id, user_id, user_id_kind, status, currency,
               amount_total, amount_total_raw,
               amount_net, amount_net_kind, amount_net_raw,
               percent_fee, method, conversion_id, mycashback_id, mycashback_voided_at,
               created_at, updated_at, stored_absent_keys, stored_null_keys, extra
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6::numeric, $7::jsonb,
               $8::numeric, $9, $10::jsonb,
               $11::numeric, $12, $13::bigint[], $14::text[], $15::timestamptz,
               $16::timestamptz, $17::timestamptz, $18::text[], $19::text[], $20::jsonb
             )`,
            [
              toHex(w._id),
              userIdHex,
              isStringUser ? 'text' : 'objectid',
              typeof w.status === 'string' ? w.status : 'pending',
              typeof w.currency === 'string' ? w.currency : 'THB',
              totalNum,
              totalRaw,
              netNum,
              netKind,
              netRaw,
              String(typeof w.percent_fee === 'number' ? w.percent_fee : 0),
              typeof w.method === 'string' ? w.method : 'bank',
              [],
              mcbArr,
              w.mycashback_voided_at instanceof Date
                ? w.mycashback_voided_at.toISOString()
                : null,
              w.createdAt instanceof Date ? w.createdAt.toISOString() : null,
              w.updatedAt instanceof Date ? w.updatedAt.toISOString() : null,
              absentKeys.length > 0 ? absentKeys : null,
              nullKeys.length > 0 ? nullKeys : null,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            ],
          );
        }
        return;
      }

      if (kind === 'walletAdjustments') {
        for (const a of rows) {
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
            'admin_id',
            'admin_name',
            'idempotency_key',
            'idempotency_effect_hash',
            'createdAt',
            'updatedAt',
          ]);
          for (const [k, v] of Object.entries(a)) {
            if (!known.has(k)) extra[k] = v;
          }
          if (typeof a.user_id === 'string') extra.__user_id_kind = 'text';
          for (const f of ['currency', 'createdAt', 'updatedAt']) {
            if (!(f in a)) absentKeys.push(f);
            else if (a[f] === null) nullKeys.push(f);
          }

          await pool.query(
            `INSERT INTO "${schema}".wallet_adjustments (
               id, user_id, type, amount, currency, reason,
               admin_id, admin_name, idempotency_key, idempotency_effect_hash,
               created_at, updated_at, stored_absent_keys, stored_null_keys, extra
             ) VALUES (
               $1, $2, $3, $4::numeric, $5, $6,
               $7, $8, $9, $10,
               $11::timestamptz, $12::timestamptz, $13::text[], $14::text[], $15::jsonb
             )`,
            [
              toHex(a._id),
              toHex(a.user_id),
              typeof a.type === 'string' ? a.type : 'credit',
              String(typeof a.amount === 'number' ? a.amount : 10),
              typeof a.currency === 'string' ? a.currency : null,
              typeof a.reason === 'string' ? a.reason : 'Synthetic',
              typeof a.admin_id === 'string' ? a.admin_id : 'admin-1',
              typeof a.admin_name === 'string' ? a.admin_name : 'Admin',
              typeof a.idempotency_key === 'string'
                ? a.idempotency_key
                : `k-${nextSyntheticId++}`,
              typeof a.idempotency_effect_hash === 'string'
                ? a.idempotency_effect_hash
                : 'h'.repeat(64),
              a.createdAt instanceof Date ? a.createdAt.toISOString() : null,
              a.updatedAt instanceof Date ? a.updatedAt.toISOString() : null,
              absentKeys.length > 0 ? absentKeys : null,
              nullKeys.length > 0 ? nullKeys : null,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            ],
          );
        }
        return;
      }

      if (kind === 'myCashbackAccounts') {
        for (const m of rows) {
          const idHex = toHex(m._id);
          const balanceStored = Array.isArray(m.balance);
          await pool.query(
            `INSERT INTO "${schema}".user_mycashbacks (
               id, buyer_id, buyer_token, balance_stored, banned_stored
             ) VALUES ($1, $2, $3, $4, false)`,
            [
              idHex,
              typeof m.buyerId === 'string' ? m.buyerId : null,
              typeof m.buyerToken === 'string' ? m.buyerToken : null,
              balanceStored,
            ],
          );
          if (balanceStored) {
            const entries = m.balance as Row[];
            for (const [idx, entry] of entries.entries()) {
              await pool.query(
                `INSERT INTO "${schema}".user_mycashback_balances (
                   user_mycashback_id, balance_stored, array_index, amount, currency
                 ) VALUES ($1, true, $2, $3::numeric, $4)`,
                [
                  idHex,
                  idx,
                  typeof entry.amount === 'number'
                    ? String(entry.amount)
                    : null,
                  typeof entry.currency === 'string' ? entry.currency : null,
                ],
              );
            }
          }
        }
      }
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
    'users',
    'user_mycashback_links',
    'fee_rates',
    'conversions',
    'offers',
    'withdraws',
    'wallet_adjustments',
    'user_mycashbacks',
    'user_mycashback_balances',
  ]) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${tbl} AS
       SELECT * FROM "${schema}".${tbl} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresWithdrawReadAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('wread');
    brokenSchema = await server.createSchema('wreadbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeWithdrawReadPortContract('PostgreSQL 19', () =>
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

    describeWithdrawReadPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(
        () => zonePool,
        () => schema,
        () => brokenSchema,
      ),
    );
  });
});
