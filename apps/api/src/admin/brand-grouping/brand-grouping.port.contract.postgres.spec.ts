import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  PgSqlFragment,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { utcCol } from '../admin-b2-pg.helpers';
import {
  describeBrandGroupingPortContract,
  type BrandGroupingContractHarness,
  type GroupingStore,
} from './brand-grouping.port.contract';
import { PostgresBrandGroupingAdapter } from './brand-grouping.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brand-grouping postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;
type PgQueryable = { query: Pool['query'] };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

function normalizeJson(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (value instanceof Date) return value.toISOString();
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(normalizeJson);
  const out: Row = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = normalizeJson(v);
  }
  return out;
}

function reviveJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveJson);
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string' && ISO_DATE_RE.test(value)) {
      return new Date(value);
    }
    return value;
  }
  const out: Row = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = reviveJson(v);
  }
  return out;
}

function hexOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

const OFFER_KNOWN_KEYS = new Set([
  '_id',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'source',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
  'brand_id',
  'countries_iso',
  'countries',
  'commission_store',
  'max_cap',
  'currency',
  'cap_currency',
  'partner_hidden_at',
  'consecutive_mint_failures',
  'mint_circuit_last_failure_at',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'tracking_mode',
  'confirm_mode',
  'tracking_period_mode',
  'flow_type',
  'is_global',
  'categories',
  'offer_display_tags',
  'extra_store',
  'is_platform',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_all_product_types',
  'upsize_product_types',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
  'logo_asset',
  'banner_asset',
  'tracking_link',
  'createdAt',
  'updatedAt',
  '__v',
]);

const BRAND_KNOWN_KEYS = new Set([
  '_id',
  'brand_name',
  'brand_slug',
  'former_slugs',
  'default_country',
  'is_global',
  'countries',
  'logo',
  'logo_asset',
  'logo_circle',
  'logo_circle_asset',
  'banner',
  'banner_asset',
  'description',
  'categories',
  'shop_slug',
  'shop_status',
  'shop_visible',
  'fulfillment_owner',
  'support_email',
  'support_url',
  'return_policy',
  'shipping_policy',
  'disabled',
  'route_mode',
  'main_links',
  'program_orders',
  'switched_off',
  'createdAt',
  'updatedAt',
  '__v',
]);

function extractExtra(row: Row, known: Set<string>): Row | null {
  const extra: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (!known.has(k) && v !== undefined) {
      extra[k] = normalizeJson(v);
    }
  }
  return Object.keys(extra).length > 0 ? extra : null;
}

const TABLES = ['offers', 'brands', 'brand_groupings', 'brand_routes'] as const;

describePostgres('BrandGroupingPort on PostgreSQL', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('brandgrouping');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    brokenSchema = await server.createSchema('brandgroupingbroken');
    for (const table of TABLES) {
      await pool.query(`
        CREATE VIEW "${brokenSchema}".${table} AS
        SELECT * FROM "${schema}".${table} WHERE (1 / 0) = 1 OFFSET 0
      `);
    }
  }, 60_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (server) await server.stop();
  });

  async function insertRows(
    exec: PgQueryable,
    kind: GroupingStore,
    rows: Row[],
  ): Promise<void> {
    for (const row of rows) {
      switch (kind) {
        case 'offers': {
          const extra = extractExtra(row, OFFER_KNOWN_KEYS);
          await exec.query(
            `INSERT INTO "${schema}".offers (
              id, offer_id, offer_name, offer_name_display, source, disabled,
              status, partner_availability, cashback_allowed, brand_id,
              countries_iso, countries, commission_store, max_cap, currency,
              cap_currency, partner_hidden_at, consecutive_mint_failures,
              mint_circuit_last_failure_at, validation_terms, payment_terms,
              tracking_days, confirm_days, tracking_mode, confirm_mode,
              tracking_period_mode, flow_type, is_global, categories,
              offer_display_tags, extra_store, is_platform, upsize_start_date,
              upsize_end_date, upsize_start_time, upsize_end_time,
              upsize_special_commission, upsize_max_cap,
              upsize_all_product_types, upsize_product_types, logo,
              logo_desktop, logo_mobile, logo_circle, banner, banner_mobile,
              logo_asset, banner_asset, tracking_link, extra, created_at,
              updated_at
            ) VALUES (
              $1, $2::bigint, $3, $4, $5, $6,
              $7, $8, $9, $10,
              $11::jsonb, $12, $13, $14, $15,
              $16, $17::timestamptz, $18,
              $19::timestamptz, $20, $21,
              $22, $23, $24, $25,
              $26, $27, $28, $29,
              $30::jsonb, $31, $32, $33,
              $34, $35, $36,
              $37, $38,
              $39, $40::jsonb, $41,
              $42, $43, $44, $45, $46,
              $47::jsonb, $48::jsonb, $49, $50::jsonb, $51::timestamptz,
              $52::timestamptz
            )`,
            [
              hexOf(row._id),
              row.offer_id !== undefined && row.offer_id !== null
                ? String(row.offer_id)
                : null,
              (row.offer_name as string | null | undefined) ?? null,
              (row.offer_name_display as string | null | undefined) ?? null,
              (row.source as string | null | undefined) ?? null,
              (row.disabled as boolean | null | undefined) ?? null,
              (row.status as string | null | undefined) ?? null,
              (row.partner_availability as string | null | undefined) ?? null,
              (row.cashback_allowed as boolean | null | undefined) ?? null,
              hexOf(row.brand_id),
              row.countries_iso !== undefined && row.countries_iso !== null
                ? JSON.stringify(row.countries_iso)
                : null,
              (row.countries as string | null | undefined) ?? null,
              row.commission_store !== undefined &&
              row.commission_store !== null
                ? String(row.commission_store)
                : null,
              row.max_cap !== undefined && row.max_cap !== null
                ? String(row.max_cap)
                : null,
              (row.currency as string | null | undefined) ?? null,
              (row.cap_currency as string | null | undefined) ?? null,
              isoOrNull(row.partner_hidden_at),
              (row.consecutive_mint_failures as number | null | undefined) ??
                null,
              isoOrNull(row.mint_circuit_last_failure_at),
              row.validation_terms !== undefined &&
              row.validation_terms !== null
                ? String(row.validation_terms)
                : null,
              row.payment_terms !== undefined && row.payment_terms !== null
                ? String(row.payment_terms)
                : null,
              row.tracking_days !== undefined && row.tracking_days !== null
                ? String(row.tracking_days)
                : null,
              row.confirm_days !== undefined && row.confirm_days !== null
                ? String(row.confirm_days)
                : null,
              (row.tracking_mode as string | null | undefined) ?? null,
              (row.confirm_mode as string | null | undefined) ?? null,
              (row.tracking_period_mode as string | null | undefined) ?? null,
              (row.flow_type as string | null | undefined) ?? null,
              (row.is_global as boolean | null | undefined) ?? null,
              (row.categories as string | null | undefined) ?? null,
              row.offer_display_tags !== undefined &&
              row.offer_display_tags !== null
                ? JSON.stringify(row.offer_display_tags)
                : null,
              (row.extra_store as boolean | null | undefined) ?? null,
              (row.is_platform as boolean | null | undefined) ?? null,
              (row.upsize_start_date as string | null | undefined) ?? null,
              (row.upsize_end_date as string | null | undefined) ?? null,
              (row.upsize_start_time as string | null | undefined) ?? null,
              (row.upsize_end_time as string | null | undefined) ?? null,
              row.upsize_special_commission !== undefined &&
              row.upsize_special_commission !== null
                ? String(row.upsize_special_commission)
                : null,
              row.upsize_max_cap !== undefined && row.upsize_max_cap !== null
                ? String(row.upsize_max_cap)
                : null,
              (row.upsize_all_product_types as boolean | null | undefined) ??
                null,
              row.upsize_product_types !== undefined &&
              row.upsize_product_types !== null
                ? JSON.stringify(row.upsize_product_types)
                : null,
              (row.logo as string | null | undefined) ?? null,
              (row.logo_desktop as string | null | undefined) ?? null,
              (row.logo_mobile as string | null | undefined) ?? null,
              (row.logo_circle as string | null | undefined) ?? null,
              (row.banner as string | null | undefined) ?? null,
              (row.banner_mobile as string | null | undefined) ?? null,
              row.logo_asset !== undefined && row.logo_asset !== null
                ? JSON.stringify(normalizeJson(row.logo_asset))
                : null,
              row.banner_asset !== undefined && row.banner_asset !== null
                ? JSON.stringify(normalizeJson(row.banner_asset))
                : null,
              (row.tracking_link as string | null | undefined) ?? null,
              extra ? JSON.stringify(extra) : null,
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          break;
        }
        case 'brands': {
          const extra = extractExtra(row, BRAND_KNOWN_KEYS);
          await exec.query(
            `INSERT INTO "${schema}".brands (
              id, brand_name, brand_slug, former_slugs, default_country,
              is_global, countries, logo, logo_asset, logo_circle,
              logo_circle_asset, banner, banner_asset, description, categories,
              shop_slug, shop_status, shop_visible, fulfillment_owner,
              support_email, support_url, return_policy, shipping_policy,
              disabled, route_mode, main_links, program_orders, switched_off,
              extra, created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4::text[], $5,
              $6, $7::text[], $8, $9::jsonb, $10,
              $11::jsonb, $12, $13::jsonb, $14, $15::text[],
              $16, $17, $18, $19,
              $20, $21, $22, $23,
              $24, $25, $26::jsonb, $27::jsonb, $28::jsonb,
              $29::jsonb, $30::timestamptz, $31::timestamptz
            )`,
            [
              hexOf(row._id),
              (row.brand_name as string | null | undefined) ?? null,
              (row.brand_slug as string | null | undefined) ?? null,
              Array.isArray(row.former_slugs) ? row.former_slugs : null,
              (row.default_country as string | null | undefined) ?? null,
              (row.is_global as boolean | null | undefined) ?? null,
              Array.isArray(row.countries) ? row.countries : null,
              (row.logo as string | null | undefined) ?? null,
              row.logo_asset !== undefined && row.logo_asset !== null
                ? JSON.stringify(normalizeJson(row.logo_asset))
                : null,
              (row.logo_circle as string | null | undefined) ?? null,
              row.logo_circle_asset !== undefined &&
              row.logo_circle_asset !== null
                ? JSON.stringify(normalizeJson(row.logo_circle_asset))
                : null,
              (row.banner as string | null | undefined) ?? null,
              row.banner_asset !== undefined && row.banner_asset !== null
                ? JSON.stringify(normalizeJson(row.banner_asset))
                : null,
              (row.description as string | null | undefined) ?? null,
              Array.isArray(row.categories) ? row.categories : null,
              (row.shop_slug as string | null | undefined) ?? null,
              (row.shop_status as string | null | undefined) ?? null,
              (row.shop_visible as boolean | null | undefined) ?? null,
              (row.fulfillment_owner as string | null | undefined) ?? null,
              (row.support_email as string | null | undefined) ?? null,
              (row.support_url as string | null | undefined) ?? null,
              (row.return_policy as string | null | undefined) ?? null,
              (row.shipping_policy as string | null | undefined) ?? null,
              (row.disabled as boolean | null | undefined) ?? null,
              (row.route_mode as string | null | undefined) ?? null,
              row.main_links !== undefined && row.main_links !== null
                ? JSON.stringify(normalizeJson(row.main_links))
                : null,
              row.program_orders !== undefined && row.program_orders !== null
                ? JSON.stringify(normalizeJson(row.program_orders))
                : null,
              row.switched_off !== undefined && row.switched_off !== null
                ? JSON.stringify(normalizeJson(row.switched_off))
                : null,
              extra ? JSON.stringify(extra) : null,
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          break;
        }
        case 'groupings': {
          await exec.query(
            `INSERT INTO "${schema}".brand_groupings (
              id, request_id, payload_hash, country, brand_id, brand_created,
              links, brand_before, brand_after, status, applied_by, applied_at,
              undone_by, undone_at, undo_result, created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              $7::jsonb, $8::jsonb, $9::jsonb, $10, $11::jsonb, $12::timestamptz,
              $13::jsonb, $14::timestamptz, $15::jsonb, $16::timestamptz, $17::timestamptz
            )`,
            [
              hexOf(row._id),
              String(row.request_id),
              String(row.payload_hash),
              String(row.country),
              hexOf(row.brand_id),
              Boolean(row.brand_created),
              JSON.stringify(normalizeJson(row.links)),
              row.brand_before !== undefined && row.brand_before !== null
                ? JSON.stringify(normalizeJson(row.brand_before))
                : null,
              JSON.stringify(normalizeJson(row.brand_after)),
              String(row.status),
              JSON.stringify(normalizeJson(row.applied_by)),
              isoOrNull(row.applied_at),
              row.undone_by !== undefined && row.undone_by !== null
                ? JSON.stringify(normalizeJson(row.undone_by))
                : null,
              isoOrNull(row.undone_at),
              row.undo_result !== undefined && row.undo_result !== null
                ? JSON.stringify(normalizeJson(row.undo_result))
                : null,
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          break;
        }
        case 'routes': {
          await exec.query(
            `INSERT INTO "${schema}".brand_routes (
              id, brand_id, integration_id, country, priority, enabled,
              created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz
            )`,
            [
              hexOf(row._id),
              hexOf(row.brand_id),
              hexOf(row.integration_id),
              String(row.country),
              (row.priority as number | null | undefined) ?? null,
              (row.enabled as boolean | null | undefined) ?? null,
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          break;
        }
      }
    }
  }

  function makeHarness(): BrandGroupingContractHarness {
    return {
      port: () => new PostgresBrandGroupingAdapter(pool, schema),
      transactions: () => new DirectPgTransactionAdapter(pool),
      reset: async () => {
        await pool.query(
          `TRUNCATE ${TABLES.map((t) => `"${schema}".${t}`).join(', ')} CASCADE`,
        );
      },
      store: async (kind: GroupingStore, ...rows: Row[]) => {
        await insertRows(pool, kind, rows);
      },
      storeIn: async (
        tx: TransactionToken,
        kind: GroupingStore,
        ...rows: Row[]
      ) => {
        const exec = pgDirectExecutorOf(tx);
        await insertRows(
          {
            query: async (text: string, values?: unknown[]) => {
              const parts = text.split(/\$\d+/);
              const frag = new PgSqlFragment(parts, values ?? []);
              const rowsRes = await exec.query(frag);
              return { rows: rowsRes, rowCount: rowsRes.length } as never;
            },
          } as PgQueryable,
          kind,
          rows,
        );
      },
      stored: async (kind: GroupingStore) => {
        switch (kind) {
          case 'offers': {
            const res = await pool.query<Record<string, unknown>>(
              `SELECT *, ${utcCol('partner_hidden_at').sqlText},
                      ${utcCol('mint_circuit_last_failure_at').sqlText},
                      ${utcCol('created_at').sqlText},
                      ${utcCol('updated_at').sqlText}
               FROM "${schema}".offers
               ORDER BY seq ASC`,
            );
            return res.rows.map((r) => {
              const out: Row = { _id: r.id };
              const skip = new Set([
                'id',
                'seq',
                'extra',
                'created_at',
                'updated_at',
              ]);
              for (const [k, v] of Object.entries(r)) {
                if (skip.has(k) || v === null || v === undefined) continue;
                if (
                  k === 'offer_id' ||
                  k === 'commission_store' ||
                  k === 'max_cap' ||
                  k === 'validation_terms' ||
                  k === 'payment_terms' ||
                  k === 'tracking_days' ||
                  k === 'confirm_days' ||
                  k === 'upsize_special_commission' ||
                  k === 'upsize_max_cap'
                ) {
                  out[k] = Number(v);
                } else if (
                  k === 'partner_hidden_at' ||
                  k === 'mint_circuit_last_failure_at'
                ) {
                  out[k] = new Date(String(v));
                } else if (k === 'logo_asset' || k === 'banner_asset') {
                  out[k] = reviveJson(v);
                } else {
                  out[k] = v;
                }
              }
              if (r.extra) Object.assign(out, reviveJson(r.extra));
              if (r.created_at) out.createdAt = new Date(String(r.created_at));
              if (r.updated_at) out.updatedAt = new Date(String(r.updated_at));
              return out;
            });
          }
          case 'brands': {
            const res = await pool.query<Record<string, unknown>>(
              `SELECT *, ${utcCol('created_at').sqlText},
                      ${utcCol('updated_at').sqlText}
               FROM "${schema}".brands
               ORDER BY ctid`,
            );
            return res.rows.map((r) => {
              const out: Row = { _id: r.id };
              // seq is the insertion order the store keeps (0055), not a
              // field of the brand, as on offers above.
              const skip = new Set([
                'id',
                'seq',
                'extra',
                'created_at',
                'updated_at',
              ]);
              for (const [k, v] of Object.entries(r)) {
                if (skip.has(k) || v === null || v === undefined) continue;
                if (
                  k === 'logo_asset' ||
                  k === 'logo_circle_asset' ||
                  k === 'banner_asset' ||
                  k === 'main_links' ||
                  k === 'program_orders' ||
                  k === 'switched_off'
                ) {
                  out[k] = reviveJson(v);
                } else {
                  out[k] = v;
                }
              }
              if (r.extra) Object.assign(out, reviveJson(r.extra));
              if (r.created_at) out.createdAt = new Date(String(r.created_at));
              if (r.updated_at) out.updatedAt = new Date(String(r.updated_at));
              return out;
            });
          }
          case 'groupings': {
            const res = await pool.query<Record<string, unknown>>(
              `SELECT *, ${utcCol('applied_at').sqlText},
                      ${utcCol('undone_at').sqlText},
                      ${utcCol('created_at').sqlText},
                      ${utcCol('updated_at').sqlText}
               FROM "${schema}".brand_groupings
               ORDER BY ctid`,
            );
            return res.rows.map((r) => {
              const out: Row = {
                _id: r.id,
                request_id: r.request_id,
                payload_hash: r.payload_hash,
                country: r.country,
                brand_id: r.brand_id,
                brand_created: r.brand_created,
                links: r.links,
                brand_before:
                  r.brand_before === null ? null : reviveJson(r.brand_before),
                brand_after: reviveJson(r.brand_after),
                status: r.status,
                applied_by: r.applied_by,
                applied_at: new Date(String(r.applied_at)),
              };
              if (r.undone_by !== null) out.undone_by = r.undone_by;
              if (r.undone_at !== null) {
                out.undone_at = new Date(String(r.undone_at));
              }
              if (r.undo_result !== null) out.undo_result = r.undo_result;
              if (r.created_at) out.createdAt = new Date(String(r.created_at));
              if (r.updated_at) out.updatedAt = new Date(String(r.updated_at));
              return out;
            });
          }
          case 'routes': {
            const res = await pool.query<Record<string, unknown>>(
              `SELECT *, ${utcCol('created_at').sqlText},
                      ${utcCol('updated_at').sqlText}
               FROM "${schema}".brand_routes
               ORDER BY ctid`,
            );
            return res.rows.map((r) => ({
              _id: r.id,
              brand_id: r.brand_id,
              integration_id: r.integration_id,
              country: r.country,
              ...(r.priority !== null ? { priority: r.priority } : {}),
              ...(r.enabled !== null ? { enabled: r.enabled } : {}),
              ...(r.created_at
                ? { createdAt: new Date(String(r.created_at)) }
                : {}),
              ...(r.updated_at
                ? { updatedAt: new Date(String(r.updated_at)) }
                : {}),
            }));
          }
        }
      },
      brokenPort: () => new PostgresBrandGroupingAdapter(pool, brokenSchema),
      portRefusingOfferWrites: () =>
        new PostgresBrandGroupingAdapter(pool, schema, (exec) => ({
          query: (stmt) => {
            if (
              /\b(?:INSERT|UPDATE|DELETE)\b[\s\S]*"offers"/i.test(
                stmt.compile().text,
              )
            ) {
              return Promise.reject(new Error('the offer write was refused'));
            }
            return exec.query(stmt);
          },
          queryOne: (stmt) => {
            if (
              /\b(?:INSERT|UPDATE|DELETE)\b[\s\S]*"offers"/i.test(
                stmt.compile().text,
              )
            ) {
              return Promise.reject(new Error('the offer write was refused'));
            }
            return exec.queryOne(stmt);
          },
          execute: (stmt) => {
            if (
              /\b(?:INSERT|UPDATE|DELETE)\b[\s\S]*"offers"/i.test(
                stmt.compile().text,
              )
            ) {
              return Promise.reject(new Error('the offer write was refused'));
            }
            return exec.execute(stmt);
          },
        })),
      omitVersion: true,
      omitNullUndoneFields: true,
      supportsBsonTypedOfferId: false,
      supportsExplicitNullAssets: false,
    };
  }

  describeBrandGroupingPortContract('postgres', makeHarness);

  describeZones('timezone parity (America/New_York)', () => {
    const prevTz = process.env.TZ;

    afterEach(() => {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    });

    it('preserves UTC applied_at and undone_at under America/New_York', async () => {
      await pool.query(
        `TRUNCATE ${TABLES.map((t) => `"${schema}".${t}`).join(', ')} CASCADE`,
      );
      process.env.TZ = 'America/New_York';
      const adapter = new PostgresBrandGroupingAdapter(pool, schema);
      const appliedAt = new Date('2026-11-15T23:45:00.000Z');
      const undoneAt = new Date('2026-11-16T02:15:00.000Z');
      const gId = await adapter.createGrouping(
        {
          request_id: 'tz-req-1',
          payload_hash: 'tz-hash-1',
          country: 'TH',
          brand_id: '6437b2000000000000000001',
          brand_created: true,
          links: [],
          brand_before: null,
          brand_after: { brand_name: 'TZ', brand_slug: 'tz' },
          status: 'applied',
          applied_by: { id: 'a1', label: 'a@example.invalid' },
          applied_at: appliedAt,
        },
        null,
      );
      const undone = await adapter.markUndone(
        gId,
        { id: 'a2', label: 'b@example.invalid' },
        undoneAt,
        {
          reverted: [],
          skipped: [],
          brand_removed: false,
          media_restored: false,
          notes: [],
        },
        null,
      );
      expect(undone?.applied_at.toISOString()).toBe(appliedAt.toISOString());
      expect(undone?.undone_at?.toISOString()).toBe(undoneAt.toISOString());
    });
  });

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(
      () => new PostgresBrandGroupingAdapter(connection, 'a"; DROP'),
    ).toThrow(/schema name/);
  });
});
