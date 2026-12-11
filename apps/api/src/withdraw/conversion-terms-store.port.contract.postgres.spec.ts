import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import type { OfferMaxCapReader } from './conversion-offer-identity.util';
import {
  describeConversionTermsStorePortContract,
  type ConversionTermsStoreHarness,
} from './conversion-terms-store.port.contract';
import { PostgresConversionTermsStoreAdapter } from './conversion-terms-store.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[conversion-terms-store postgres spec] skipped: ${skipReason}`);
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

function createPgOfferMaxCapReader(
  getPool: () => Pool,
  getSchema: () => string,
): OfferMaxCapReader {
  return {
    find: (filter) => ({
      lean: async () => {
        const pool = getPool();
        const schema = getSchema();
        const orClauses = Array.isArray(filter.$or)
          ? (filter.$or as Array<Record<string, unknown>>)
          : [filter];
        const rows = await pool.query<{
          id: string;
          offer_id: string | null;
          source: string | null;
          max_cap: string | null;
          upsize_max_cap: string | null;
          upsize_start_date: string | null;
          upsize_end_date: string | null;
          upsize_start_time: string | null;
          upsize_end_time: string | null;
          stored_null_keys: string[] | null;
        }>(
          `SELECT
             id, offer_id::text, source, max_cap::text, upsize_max_cap::text,
             upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
             stored_null_keys
           FROM "${schema}".offers`,
        );
        return rows.rows
          .map((r) => {
            const nulls = new Set(r.stored_null_keys ?? []);
            const obj: Record<string, unknown> = {
              _id: new Types.ObjectId(r.id),
            };
            if (r.offer_id !== null) obj.offer_id = Number(r.offer_id);
            if (r.source !== null) obj.source = r.source;
            else if (nulls.has('source')) obj.source = null;
            if (r.max_cap !== null) obj.max_cap = Number(r.max_cap);
            if (r.upsize_max_cap !== null) {
              obj.upsize_max_cap = Number(r.upsize_max_cap);
            }
            if (r.upsize_start_date !== null) {
              obj.upsize_start_date = r.upsize_start_date;
            }
            if (r.upsize_end_date !== null) {
              obj.upsize_end_date = r.upsize_end_date;
            }
            if (r.upsize_start_time !== null) {
              obj.upsize_start_time = r.upsize_start_time;
            }
            if (r.upsize_end_time !== null) {
              obj.upsize_end_time = r.upsize_end_time;
            }
            return obj;
          })
          .filter((doc) =>
            orClauses.some((clause) => {
              const idCond = clause.offer_id;
              const idMatch =
                idCond &&
                typeof idCond === 'object' &&
                '$in' in (idCond as Record<string, unknown>)
                  ? (idCond as { $in: unknown[] }).$in.includes(doc.offer_id)
                  : idCond === undefined || idCond === doc.offer_id;
              if (!idMatch) return false;
              if (!('source' in clause)) return true;
              const srcClause = clause.source;
              if (
                srcClause &&
                typeof srcClause === 'object' &&
                '$in' in (srcClause as Record<string, unknown>)
              ) {
                const list = (srcClause as { $in: unknown[] }).$in;
                return list.includes(doc.source ?? null);
              }
              return doc.source === srcClause;
            }),
          );
      },
    }),
  };
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): ConversionTermsStoreHarness {
  let nextSyntheticConvId = -1;
  return {
    port: (options) =>
      new PostgresConversionTermsStoreAdapter(
        getPool(),
        options?.feeRate ?? true,
        getSchema(),
      ),
    brokenPort: () =>
      new PostgresConversionTermsStoreAdapter(
        getPool(),
        true,
        getBrokenSchema(),
      ),
    storeError: () => ({ message: expect.any(String) }),
    offerModel: () => createPgOfferMaxCapReader(getPool, getSchema),
    async reset() {
      nextSyntheticConvId = -1;
      await getPool().query(
        `TRUNCATE TABLE "${getSchema()}".conversions, "${getSchema()}".fee_rates, "${getSchema()}".offers RESTART IDENTITY CASCADE`,
      );
    },
    async seed(rows) {
      const pool = getPool();
      const schema = getSchema();

      for (const c of rows.conversions ?? []) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        const raw: Record<string, unknown> = {};
        const extra: Record<string, unknown> = {};

        const known = new Set([
          '_id',
          'conversion_id',
          'source',
          'provider_account',
          'provider_conversion_id',
          'offer_id',
          'catalog_offer_id',
          'catalog_offer_source',
          'attribution_source',
          'catalog_max_cap',
          'datetime_conversion',
          'upsize_window_matched',
          'upsize_max_cap_snapshot',
          'upsize_snapshot_at',
          'offer_name',
          'merchant_id',
          'quest_synthetic_reward',
          'catalog_currency',
          'catalog_policy_version',
          'original_currency',
          'currency',
          'conversion_status',
          'payout',
          'sale_amount',
          'locked_cashback',
          'user_id',
          'terms_fee_percent',
          'terms_max_cap',
          'terms_member_rate',
          'terms_snapshot_at',
          'createdAt',
          'updatedAt',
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
          'catalog_offer_id',
          'catalog_offer_source',
          'attribution_source',
          'catalog_max_cap',
          'datetime_conversion',
          'upsize_window_matched',
          'upsize_max_cap_snapshot',
          'upsize_snapshot_at',
          'offer_name',
          'merchant_id',
          'quest_synthetic_reward',
          'catalog_currency',
          'catalog_policy_version',
          'original_currency',
          'currency',
          'conversion_status',
          'payout',
          'sale_amount',
          'locked_cashback',
          'user_id',
          'terms_fee_percent',
          'terms_max_cap',
          'terms_member_rate',
          'terms_snapshot_at',
          'createdAt',
          'updatedAt',
        ]) {
          if (!(f in c)) absentKeys.push(f);
          else if (c[f] === null) nullKeys.push(f);
        }

        const idKind = c._id instanceof Types.ObjectId ? 'objectid' : 'text';
        const sourceKind = !('source' in c)
          ? 'absent'
          : c.source === null
            ? 'null'
            : 'string';

        let dtIso = '1970-01-01T00:00:00.000Z';
        let dtKind: string | null = null;
        let dtRaw: unknown = null;
        if (c.datetime_conversion instanceof Date) {
          dtIso = c.datetime_conversion.toISOString();
        } else if (
          c.datetime_conversion !== undefined &&
          c.datetime_conversion !== null
        ) {
          dtKind = 'raw';
          dtRaw = c.datetime_conversion;
        }

        let createdAtIso: string | null = null;
        let createdAtKind: string | null = null;
        let createdAtRaw: unknown = null;
        if (c.createdAt instanceof Date) {
          createdAtIso = c.createdAt.toISOString();
        } else if (c.createdAt !== undefined && c.createdAt !== null) {
          createdAtKind = 'raw';
          createdAtRaw = c.createdAt;
        }

        const numOrRaw = (field: string): string | null => {
          const v = c[field];
          if (typeof v === 'number') return String(v);
          if (v !== undefined && v !== null) raw[field] = v;
          return null;
        };

        const catalogMaxCap = numOrRaw('catalog_max_cap');
        const offerId = typeof c.offer_id === 'number' ? c.offer_id : 0;
        if (
          c.offer_id !== undefined &&
          c.offer_id !== null &&
          typeof c.offer_id !== 'number'
        ) {
          raw.offer_id = c.offer_id;
        }
        const catOfferId =
          typeof c.catalog_offer_id === 'number' ? c.catalog_offer_id : null;
        if (
          c.catalog_offer_id !== undefined &&
          c.catalog_offer_id !== null &&
          typeof c.catalog_offer_id !== 'number'
        ) {
          raw.catalog_offer_id = c.catalog_offer_id;
        }

        if (Object.keys(raw).length > 0) extra.__raw = raw;

        try {
          await pool.query(
            `INSERT INTO "${schema}".conversions (
               id, id_kind, conversion_id, source, source_kind,
               provider_account, provider_conversion_id, offer_id,
               catalog_offer_id, catalog_offer_source, attribution_source, catalog_max_cap,
               datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
               upsize_window_matched, upsize_window_matched_is_null, upsize_max_cap_snapshot, upsize_snapshot_at,
               offer_name, merchant_id, quest_synthetic_reward, catalog_currency, catalog_policy_version,
               original_currency, currency, conversion_status, payout, sale_amount, locked_cashback, user_id,
               terms_fee_percent, terms_fee_percent_is_null, terms_max_cap, terms_member_rate, terms_snapshot_at,
               created_at, created_at_kind, created_at_raw, updated_at,
               stored_absent_keys, stored_null_keys, extra
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8,
               $9, $10, $11, $12::numeric,
               $13::timestamptz, $14, $15::jsonb,
               $16, $17, $18::numeric, $19::timestamptz,
               $20, $21, $22, $23, $24,
               $25, $26, $27, $28::numeric, $29::numeric, $30::numeric, $31,
               $32::numeric, $33, $34::numeric, $35::numeric, $36::timestamptz,
               $37::timestamptz, $38, $39::jsonb, $40::timestamptz,
               $41::text[], $42::text[], $43::jsonb
             )`,
            [
              toHex(c._id),
              idKind,
              typeof c.conversion_id === 'number'
                ? c.conversion_id
                : nextSyntheticConvId--,
              (c.source as string | null | undefined) ?? null,
              sourceKind,
              (c.provider_account as string | null | undefined) ?? null,
              (c.provider_conversion_id as string | null | undefined) ?? null,
              offerId,
              catOfferId,
              (c.catalog_offer_source as string | null | undefined) ?? null,
              (c.attribution_source as string | null | undefined) ?? null,
              catalogMaxCap,
              dtIso,
              dtKind,
              dtRaw !== null ? JSON.stringify(dtRaw) : null,
              typeof c.upsize_window_matched === 'boolean'
                ? c.upsize_window_matched
                : null,
              'upsize_window_matched' in c && c.upsize_window_matched === null
                ? true
                : null,
              numOrRaw('upsize_max_cap_snapshot'),
              c.upsize_snapshot_at instanceof Date
                ? c.upsize_snapshot_at.toISOString()
                : null,
              (c.offer_name as string | null | undefined) ?? 'Synthetic Shop',
              typeof c.merchant_id === 'number' ? c.merchant_id : 0,
              typeof c.quest_synthetic_reward === 'boolean'
                ? c.quest_synthetic_reward
                : null,
              (c.catalog_currency as string | null | undefined) ?? null,
              typeof c.catalog_policy_version === 'number'
                ? c.catalog_policy_version
                : null,
              (c.original_currency as string | null | undefined) ?? null,
              (c.currency as string | null | undefined) ?? 'THB',
              (c.conversion_status as string | null | undefined) ?? 'pending',
              String(typeof c.payout === 'number' ? c.payout : 0),
              String(typeof c.sale_amount === 'number' ? c.sale_amount : 0),
              typeof c.locked_cashback === 'number'
                ? String(c.locked_cashback)
                : null,
              c.user_id ? toHex(c.user_id) : null,
              numOrRaw('terms_fee_percent'),
              'terms_fee_percent' in c && c.terms_fee_percent === null
                ? true
                : null,
              numOrRaw('terms_max_cap'),
              numOrRaw('terms_member_rate'),
              c.terms_snapshot_at instanceof Date
                ? c.terms_snapshot_at.toISOString()
                : null,
              createdAtIso,
              createdAtKind,
              createdAtRaw !== null ? JSON.stringify(createdAtRaw) : null,
              c.updatedAt instanceof Date ? c.updatedAt.toISOString() : null,
              absentKeys.length > 0 ? absentKeys : null,
              nullKeys.length > 0 ? nullKeys : null,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            ],
          );
        } catch (err) {
          if (
            err &&
            typeof err === 'object' &&
            (err as { code?: unknown }).code === '23505'
          ) {
            throw Object.assign(err, { code: 11000 });
          }
          throw err;
        }
      }

      for (const f of rows.feerates ?? []) {
        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(f)) {
          if (
            ![
              '_id',
              'system',
              'max_cap',
              'withdraw_regions',
              'global_max_cap_mode',
              'createdAt',
              'updatedAt',
            ].includes(k)
          ) {
            extra[k] = v;
          }
        }
        await pool.query(
          `INSERT INTO "${schema}".fee_rates (
             id, system, system_stored, system_kind,
             max_cap, max_cap_stored, max_cap_kind,
             extra
           ) VALUES ($1, $2::numeric, $3, $4, $5::numeric, $6, $7, $8::jsonb)`,
          [
            toHex(f._id),
            typeof f.system === 'number' ? String(f.system) : null,
            'system' in f,
            typeof f.system === 'number' ? 'number' : null,
            typeof f.max_cap === 'number' ? String(f.max_cap) : null,
            'max_cap' in f,
            typeof f.max_cap === 'number' ? 'number' : null,
            JSON.stringify(extra),
          ],
        );
      }

      for (const o of rows.offers ?? []) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        const raw: Record<string, unknown> = {};
        const extra: Record<string, unknown> = {};
        for (const f of [
          'offer_id',
          'source',
          'max_cap',
          'commission_store',
          'upsize_max_cap',
          'upsize_start_date',
          'upsize_end_date',
          'upsize_start_time',
          'upsize_end_time',
        ]) {
          if (!(f in o)) absentKeys.push(f);
          else if (o[f] === null) nullKeys.push(f);
        }
        let offerId = typeof o.offer_id === 'number' ? o.offer_id : null;
        if (
          o.offer_id !== undefined &&
          o.offer_id !== null &&
          typeof o.offer_id !== 'number'
        ) {
          offerId = Number(o.offer_id);
          extra.__offer_id_kind = typeof o.offer_id;
          raw.offer_id = o.offer_id;
        }
        const commissionStore =
          typeof o.commission_store === 'number'
            ? String(o.commission_store)
            : null;
        if (
          o.commission_store !== undefined &&
          o.commission_store !== null &&
          typeof o.commission_store !== 'number'
        ) {
          raw.commission_store = o.commission_store;
        }
        if (Object.keys(raw).length > 0) extra.__raw = raw;
        if (absentKeys.length > 0) extra.__absent_keys = absentKeys;

        await pool.query(
          `INSERT INTO "${schema}".offers (
             id, offer_id, offer_name, source, max_cap, commission_store,
             upsize_max_cap, upsize_start_date, upsize_end_date,
             upsize_start_time, upsize_end_time,
             stored_null_keys, extra
           ) VALUES (
             $1, $2, $3, $4, $5::numeric, $6::numeric,
             $7::numeric, $8, $9, $10, $11, $12::text[], $13::jsonb
           )`,
          [
            toHex(o._id),
            offerId,
            (o.offer_name as string | null | undefined) ?? 'Offer',
            (o.source as string | null | undefined) ?? null,
            typeof o.max_cap === 'number' ? String(o.max_cap) : null,
            commissionStore,
            typeof o.upsize_max_cap === 'number'
              ? String(o.upsize_max_cap)
              : null,
            (o.upsize_start_date as string | null | undefined) ?? null,
            (o.upsize_end_date as string | null | undefined) ?? null,
            (o.upsize_start_time as string | null | undefined) ?? null,
            (o.upsize_end_time as string | null | undefined) ?? null,
            nullKeys.length > 0 ? nullKeys : null,
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          ],
        );
      }
    },
    async storedConversions() {
      const res = await getPool().query<{
        id: string;
        id_kind: string | null;
        conversion_id: string;
        source: string | null;
        source_kind: string | null;
        provider_account: string | null;
        provider_conversion_id: string | null;
        offer_id: string;
        catalog_offer_id: string | null;
        catalog_offer_source: string | null;
        attribution_source: string | null;
        catalog_max_cap: string | null;
        datetime_conversion_utc: string;
        datetime_conversion_kind: string | null;
        datetime_conversion_raw: unknown;
        upsize_window_matched: boolean | null;
        upsize_window_matched_is_null: boolean | null;
        upsize_max_cap_snapshot: string | null;
        upsize_snapshot_at_utc: string | null;
        offer_name: string;
        quest_synthetic_reward: boolean | null;
        catalog_currency: string | null;
        catalog_policy_version: number | null;
        original_currency: string | null;
        currency: string;
        conversion_status: string;
        payout: string;
        sale_amount: string;
        locked_cashback: string | null;
        user_id: string | null;
        terms_fee_percent: string | null;
        terms_fee_percent_is_null: boolean | null;
        terms_max_cap: string | null;
        terms_member_rate: string | null;
        terms_snapshot_at_utc: string | null;
        created_at_utc: string | null;
        created_at_kind: string | null;
        created_at_raw: unknown;
        updated_at_utc: string | null;
        stored_absent_keys: string[] | null;
        stored_null_keys: string[] | null;
        extra: Record<string, unknown> | null;
      }>(
        `SELECT
           id, id_kind, conversion_id::text, source, source_kind,
           provider_account, provider_conversion_id, offer_id::text,
           catalog_offer_id::text, catalog_offer_source, attribution_source, catalog_max_cap::text,
           to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime_conversion_utc,
           datetime_conversion_kind, datetime_conversion_raw,
           upsize_window_matched, upsize_window_matched_is_null,
           upsize_max_cap_snapshot::text,
           to_char(upsize_snapshot_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS upsize_snapshot_at_utc,
           offer_name, quest_synthetic_reward, catalog_currency, catalog_policy_version,
           original_currency, currency, conversion_status, payout::text, sale_amount::text,
           locked_cashback::text, user_id,
           terms_fee_percent::text, terms_fee_percent_is_null,
           terms_max_cap::text, terms_member_rate::text,
           to_char(terms_snapshot_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS terms_snapshot_at_utc,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
           created_at_kind, created_at_raw,
           to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
           stored_absent_keys, stored_null_keys, extra
         FROM "${getSchema()}".conversions
         ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
      );
      return res.rows.map((r) => {
        const absent = new Set(r.stored_absent_keys ?? []);
        const nulls = new Set(r.stored_null_keys ?? []);
        const extra = r.extra ?? {};
        const raw =
          extra.__raw && typeof extra.__raw === 'object'
            ? (extra.__raw as Record<string, unknown>)
            : null;
        const out: Row = {
          _id: r.id_kind === 'text' ? r.id : new Types.ObjectId(r.id),
        };
        for (const [k, v] of Object.entries(extra)) {
          if (k === '__raw') continue;
          out[k] = v;
        }
        if (!absent.has('conversion_id')) {
          out.conversion_id = Number(r.conversion_id);
        }
        if (!absent.has('source')) {
          out.source = r.source_kind === 'null' ? null : r.source;
        }
        if (!absent.has('provider_account')) {
          out.provider_account = r.provider_account;
        }
        if (!absent.has('provider_conversion_id')) {
          out.provider_conversion_id = r.provider_conversion_id;
        }
        if (!absent.has('offer_id')) {
          out.offer_id =
            raw && 'offer_id' in raw ? raw.offer_id : Number(r.offer_id);
        }
        if (!absent.has('catalog_offer_id') && r.catalog_offer_id !== null) {
          out.catalog_offer_id = Number(r.catalog_offer_id);
        }
        if (
          !absent.has('catalog_offer_source') &&
          r.catalog_offer_source !== null
        ) {
          out.catalog_offer_source = r.catalog_offer_source;
        }
        if (
          !absent.has('attribution_source') &&
          r.attribution_source !== null
        ) {
          out.attribution_source = r.attribution_source;
        }
        if (!absent.has('catalog_max_cap')) {
          if (raw && 'catalog_max_cap' in raw) {
            out.catalog_max_cap = raw.catalog_max_cap;
          } else if (r.catalog_max_cap !== null) {
            out.catalog_max_cap = Number(r.catalog_max_cap);
          }
        }
        if (!absent.has('datetime_conversion')) {
          out.datetime_conversion =
            r.datetime_conversion_kind === 'raw' &&
            r.datetime_conversion_raw !== null
              ? r.datetime_conversion_raw
              : new Date(r.datetime_conversion_utc);
        }
        if (!absent.has('upsize_window_matched')) {
          out.upsize_window_matched = r.upsize_window_matched_is_null
            ? null
            : r.upsize_window_matched;
        }
        if (
          !absent.has('upsize_max_cap_snapshot') &&
          r.upsize_max_cap_snapshot !== null
        ) {
          out.upsize_max_cap_snapshot = Number(r.upsize_max_cap_snapshot);
        }
        if (
          !absent.has('upsize_snapshot_at') &&
          r.upsize_snapshot_at_utc !== null
        ) {
          out.upsize_snapshot_at = new Date(r.upsize_snapshot_at_utc);
        }
        if (!absent.has('offer_name')) out.offer_name = r.offer_name;
        if (
          !absent.has('quest_synthetic_reward') &&
          r.quest_synthetic_reward !== null
        ) {
          out.quest_synthetic_reward = r.quest_synthetic_reward;
        }
        if (!absent.has('catalog_currency') && r.catalog_currency !== null) {
          out.catalog_currency = r.catalog_currency;
        }
        if (
          !absent.has('catalog_policy_version') &&
          r.catalog_policy_version !== null
        ) {
          out.catalog_policy_version = Number(r.catalog_policy_version);
        }
        if (!absent.has('original_currency') && r.original_currency !== null) {
          out.original_currency = r.original_currency;
        }
        if (!absent.has('currency')) out.currency = r.currency;
        if (!absent.has('conversion_status')) {
          out.conversion_status = r.conversion_status;
        }
        if (!absent.has('payout')) out.payout = Number(r.payout);
        if (!absent.has('sale_amount')) out.sale_amount = Number(r.sale_amount);
        if (!absent.has('locked_cashback') && r.locked_cashback !== null) {
          out.locked_cashback = Number(r.locked_cashback);
        }
        if (!absent.has('user_id') && r.user_id !== null) {
          out.user_id = new Types.ObjectId(r.user_id);
        }
        if (!absent.has('terms_fee_percent')) {
          out.terms_fee_percent = r.terms_fee_percent_is_null
            ? null
            : r.terms_fee_percent !== null
              ? Number(r.terms_fee_percent)
              : null;
        }
        if (!absent.has('terms_max_cap') && r.terms_max_cap !== null) {
          out.terms_max_cap = Number(r.terms_max_cap);
        }
        if (!absent.has('terms_member_rate') && r.terms_member_rate !== null) {
          out.terms_member_rate = Number(r.terms_member_rate);
        }
        if (
          !absent.has('terms_snapshot_at') &&
          r.terms_snapshot_at_utc !== null
        ) {
          out.terms_snapshot_at = new Date(r.terms_snapshot_at_utc);
        }
        if (!absent.has('createdAt')) {
          if (r.created_at_kind === 'raw' && r.created_at_raw !== null) {
            out.createdAt = r.created_at_raw;
          } else if (r.created_at_utc !== null) {
            out.createdAt = new Date(r.created_at_utc);
          } else if (nulls.has('createdAt')) {
            out.createdAt = null;
          }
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
  for (const tbl of ['conversions', 'fee_rates', 'offers']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${tbl} AS
       SELECT * FROM "${schema}".${tbl} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresConversionTermsStoreAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('termstore');
    brokenSchema = await server.createSchema('termstorebroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeConversionTermsStorePortContract('PostgreSQL 19', () =>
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

    describeConversionTermsStorePortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(
        () => zonePool,
        () => schema,
        () => brokenSchema,
      ),
    );
  });
});
