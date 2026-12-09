import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  type InvolveDuplicateRead,
  type InvolveRow,
  rowsSplitFromDuplicateOf,
} from 'src/admin/brand-grouping/involve-duplicate';
import {
  buildOfferExtraUpdateExpr,
  extraObjectOf,
  OFFER_BOOL_FIELDS,
  OFFER_DATE_FIELDS,
  OFFER_JSONB_FIELDS,
  OFFER_NUMERIC_FIELDS,
  OFFER_STRING_FIELDS,
  pickOfferFields,
} from 'src/admin/admin-offer-postgres.helpers';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgDirectExecutorOf,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { Offer } from 'src/offer/schemas/offer.schema';

import {
  BRAND_FULL_SELECT_SQL,
  BRAND_OFFER_SELECT_SQL,
  BRAND_UTC_FMT,
  decodeBrandRow,
  decodeBrandRouteRow,
  decodeOfferRowForBrand,
  toObjectIdHex,
  type PgBrandFullRow,
  type PgBrandOfferSqlRow,
  type PgBrandRouteSqlRow,
} from './brand-postgres.helpers';
import {
  type BrandDefaultCountryRow,
  type BrandRouteKey,
  type BrandRouteModeRow,
  type BrandRouteSettings,
  BrandRoutesPort,
  type BulkImpactProgramRow,
  type BulkImportBrandRow,
  type EnabledRouteCountryRow,
  type ImpactLinkRef,
  type ImpactProgramRatesRef,
  type LiveBrandRow,
  type LiveProgramCountriesRow,
  type NewProgramRow,
  type ProgramClaim,
  type ProgramCountriesMirror,
  type ProgramGoLiveRow,
  type ProgramMemberRatesRow,
  type ProgramOfBrandRef,
  type ProgramRestore,
  type ProgramSourceRow,
  type ProgramTermsRow,
  type StoredBrandRouteRow,
  type StoredProgramRow,
  type WholeBrandRow,
} from './brand-routes.port';

export interface PostgresBrandRoutesAdapterOptions {
  readonly schema?: string;
}

const OFFER_VALIDATION_ENUMS: Readonly<Record<string, ReadonlySet<string>>> = {
  source: new Set(['involve', 'optimise', 'manual', 'accesstrade', 'impact']),
  sync_mode: new Set(['manual', 'managed']),
  status: new Set(['pending_review', 'approved', 'rejected']),
  partner_availability: new Set(['unknown', 'available', 'unavailable']),
  partner_last_sync_state: new Set(['never', 'succeeded', 'failed']),
  confirm_mode: new Set(['auto', 'manual']),
  flow_type: new Set(['three_step', 'two_step']),
  tracking_period_mode: new Set(['auto', 'manual']),
  tracking_mode: new Set(['auto', 'manual']),
  fee_mode: new Set(['auto', 'manual']),
  partner_hidden_by_type: new Set(['admin', 'system']),
  tracking_liveness_applied_by_type: new Set(['admin', 'system']),
  tracking_hop_class: new Set([
    'merchant',
    'paused_interstitial',
    'identity_remap',
    'unknown',
  ]),
};

function offerValidationError(message: string): Error {
  const err = new Error(`Offer validation failed: ${message}`);
  err.name = 'ValidationError';
  return err;
}

function validateOfferFields(
  fields: Record<string, unknown>,
  options: { readonly isCreate: boolean },
): void {
  if (options.isCreate) {
    const name = fields.offer_name;
    if (typeof name !== 'string' || name.length === 0) {
      throw offerValidationError('offer_name: Path `offer_name` is required.');
    }
    if (fields.offer_id === undefined) {
      throw offerValidationError('offer_id: Path `offer_id` is required.');
    }
    if (fields.merchant_id === undefined) {
      throw offerValidationError(
        'merchant_id: Path `merchant_id` is required.',
      );
    }
  }
  for (const [key, allowed] of Object.entries(OFFER_VALIDATION_ENUMS)) {
    const val = fields[key];
    if (val === undefined || val === null) continue;
    if (typeof val !== 'string' || !allowed.has(val)) {
      throw offerValidationError(
        `${key}: \`${String(val)}\` is not a valid enum value for path \`${key}\`.`,
      );
    }
  }
}

function coerceOfferJsonValue(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(coerceOfferJsonValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = coerceOfferJsonValue(v);
    }
    return out;
  }
  return value;
}

function encodePgDate(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw offerValidationError(`${field}: Cast to date failed.`);
  }
  return date.toISOString();
}

function encodePgNumber(value: unknown, field: string): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    throw offerValidationError(`${field}: Cast to Number failed.`);
  }
  return num;
}

function isBigintColumn(field: string): boolean {
  return (
    field === 'offer_id' ||
    field === 'merchant_id' ||
    field === 'provider_offer_id' ||
    field === 'provider_merchant_id' ||
    field === 'manual_policy_reserved_by_offer_id' ||
    field === 'tracking_hop_remap_previous_offer_id' ||
    field === 'tracking_hop_remap_next_offer_id' ||
    field === 'tracking_relink_from_offer_id' ||
    field === 'tracking_relink_to_offer_id'
  );
}

function isIntColumn(field: string): boolean {
  return (
    field === 'is_require_approval' ||
    field === 'extra_store_sort' ||
    field === 'tracking_hop_status' ||
    field === 'consecutive_mint_failures'
  );
}

function dbColForOfferField(field: string): string {
  if (field === 'createdAt') return 'created_at';
  if (field === 'updatedAt') return 'updated_at';
  return field;
}

function buildOfferFieldUpdate(
  set: Record<string, unknown>,
  unset: readonly string[],
  nowIso: string,
): {
  readonly assignments: PgSqlFragment[];
  readonly clearNullKeys: string[];
  readonly addNullKeys: string[];
} {
  const assignments: PgSqlFragment[] = [
    pgSql`updated_at = ${nowIso}::timestamptz`,
  ];
  const nullAdded: string[] = [];
  const nullRemoved: string[] = [];
  const rawRemoveKeys: string[] = [];
  let setSourceNull = false;
  let clearSourceNull = false;
  const extraSetPairs: Record<string, unknown> = {};
  const extraUnsetKeys: string[] = [];

  for (const field of unset) {
    if (field === 'updatedAt' || field === '_id') continue;
    nullRemoved.push(field);
    rawRemoveKeys.push(field);
    if (field === 'source') {
      clearSourceNull = true;
      assignments.push(pgSql`source = NULL`);
    } else if (field === 'brand_id') {
      assignments.push(pgSql`brand_id = NULL`, pgSql`brand_id_kind = NULL`);
    } else if (field === 'disabled') {
      assignments.push(pgSql`disabled = NULL`, pgSql`disabled_text = NULL`);
    } else if (
      OFFER_NUMERIC_FIELDS.has(field) ||
      OFFER_BOOL_FIELDS.has(field) ||
      OFFER_DATE_FIELDS.has(field) ||
      OFFER_JSONB_FIELDS.has(field) ||
      OFFER_STRING_FIELDS.has(field) ||
      field === 'merchant_domains'
    ) {
      const col = pgRaw(`"${dbColForOfferField(field)}"`);
      assignments.push(pgSql`${col} = NULL`);
      if (field === 'countries') {
        assignments.push(pgSql`countries_kind = 'absent'`);
      }
      if (field === 'offer_id') {
        assignments.push(
          pgSql`offer_id_kind = NULL`,
          pgSql`offer_id_raw = NULL`,
        );
      }
      if (field === 'max_cap') {
        assignments.push(pgSql`max_cap_kind = NULL`, pgSql`max_cap_raw = NULL`);
      }
      if (field === 'commission_store') {
        assignments.push(
          pgSql`commission_store_kind = NULL`,
          pgSql`commission_store_raw = NULL`,
        );
      }
      if (field === 'upsize_max_cap') {
        assignments.push(
          pgSql`upsize_max_cap_kind = NULL`,
          pgSql`upsize_max_cap_raw = NULL`,
        );
      }
    } else {
      extraUnsetKeys.push(field);
    }
  }

  for (const [field, value] of Object.entries(set)) {
    if (value === undefined || field === '_id' || field === 'updatedAt') {
      continue;
    }
    rawRemoveKeys.push(field);

    if (field === 'source') {
      if (value === null) {
        setSourceNull = true;
        nullAdded.push('source');
        assignments.push(pgSql`source = NULL`, pgSql`source_kind = 'null'`);
      } else {
        clearSourceNull = true;
        nullRemoved.push('source');
        assignments.push(
          pgSql`source = ${String(value)}`,
          pgSql`source_kind = 'string'`,
        );
      }
      continue;
    }

    if (field === 'brand_id') {
      if (value === null) {
        nullAdded.push('brand_id');
        assignments.push(
          pgSql`brand_id = NULL`,
          pgSql`brand_id_kind = NULL`,
          pgSql`brand_id_raw = NULL`,
        );
      } else {
        nullRemoved.push('brand_id');
        const hex = toObjectIdHex(value, 'brand_id');
        assignments.push(
          pgSql`brand_id = ${hex}`,
          pgSql`brand_id_kind = 'objectid'`,
          pgSql`brand_id_raw = NULL`,
        );
      }
      continue;
    }

    if (field === 'disabled') {
      assignments.push(pgSql`disabled_text = NULL`);
      if (value === null) {
        nullAdded.push('disabled');
        assignments.push(pgSql`disabled = NULL`);
      } else {
        nullRemoved.push('disabled');
        assignments.push(pgSql`disabled = ${Boolean(value)}`);
      }
      continue;
    }

    if (field === 'merchant_domains') {
      if (value === null) {
        nullAdded.push('merchant_domains');
        assignments.push(pgSql`merchant_domains = NULL`);
      } else {
        nullRemoved.push('merchant_domains');
        const domains = Array.isArray(value)
          ? value.map(String)
          : [String(value)];
        assignments.push(pgSql`merchant_domains = ${domains}::text[]`);
      }
      continue;
    }

    if (OFFER_NUMERIC_FIELDS.has(field)) {
      if (value === null) {
        nullAdded.push(field);
        const col = pgRaw(`"${field}"`);
        assignments.push(pgSql`${col} = NULL`);
      } else {
        nullRemoved.push(field);
        const num = encodePgNumber(value, field);
        const col = pgRaw(`"${field}"`);
        if (isBigintColumn(field)) {
          assignments.push(pgSql`${col} = ${String(Math.trunc(num))}::bigint`);
          if (field === 'offer_id') {
            assignments.push(
              pgSql`offer_id_kind = 'number'`,
              pgSql`offer_id_raw = NULL`,
            );
          }
        } else if (isIntColumn(field)) {
          assignments.push(pgSql`${col} = ${Math.trunc(num)}::integer`);
        } else {
          assignments.push(pgSql`${col} = ${String(num)}::numeric`);
        }
      }
      if (field === 'max_cap') {
        assignments.push(pgSql`max_cap_kind = NULL`, pgSql`max_cap_raw = NULL`);
      }
      if (field === 'commission_store') {
        assignments.push(
          pgSql`commission_store_kind = NULL`,
          pgSql`commission_store_raw = NULL`,
        );
      }
      if (field === 'upsize_max_cap') {
        assignments.push(
          pgSql`upsize_max_cap_kind = NULL`,
          pgSql`upsize_max_cap_raw = NULL`,
        );
      }
      continue;
    }

    if (OFFER_BOOL_FIELDS.has(field)) {
      const col = pgRaw(`"${field}"`);
      if (value === null) {
        nullAdded.push(field);
        assignments.push(pgSql`${col} = NULL`);
      } else {
        nullRemoved.push(field);
        assignments.push(pgSql`${col} = ${Boolean(value)}`);
      }
      continue;
    }

    if (OFFER_DATE_FIELDS.has(field)) {
      const col = pgRaw(`"${dbColForOfferField(field)}"`);
      if (value === null) {
        nullAdded.push(field);
        assignments.push(pgSql`${col} = NULL`);
      } else {
        nullRemoved.push(field);
        assignments.push(
          pgSql`${col} = ${encodePgDate(value, field)}::timestamptz`,
        );
      }
      continue;
    }

    if (OFFER_JSONB_FIELDS.has(field)) {
      const col = pgRaw(`"${field}"`);
      if (value === null) {
        nullAdded.push(field);
        assignments.push(pgSql`${col} = NULL`);
      } else {
        nullRemoved.push(field);
        assignments.push(
          pgSql`${col} = ${JSON.stringify(coerceOfferJsonValue(value))}::jsonb`,
        );
      }
      continue;
    }

    if (OFFER_STRING_FIELDS.has(field)) {
      const col = pgRaw(`"${field}"`);
      if (value === null) {
        nullAdded.push(field);
        assignments.push(pgSql`${col} = NULL`);
        if (field === 'countries') {
          assignments.push(pgSql`countries_kind = 'null'`);
        }
      } else {
        nullRemoved.push(field);
        assignments.push(pgSql`${col} = ${String(value)}`);
        if (field === 'countries') {
          assignments.push(pgSql`countries_kind = 'string'`);
        }
      }
      continue;
    }

    extraSetPairs[field] = coerceOfferJsonValue(value);
  }

  let extraExpr = buildOfferExtraUpdateExpr({
    nullAdded,
    nullRemoved,
    setSourceNull,
    clearSourceNull,
    rawRemoveKeys,
  });
  for (const key of extraUnsetKeys) {
    extraExpr = pgSql`NULLIF((COALESCE(${extraExpr}, '{}'::jsonb) - ${key}), '{}'::jsonb)`;
  }
  if (Object.keys(extraSetPairs).length > 0) {
    extraExpr = pgSql`(COALESCE(${extraExpr}, '{}'::jsonb) || ${JSON.stringify(extraSetPairs)}::jsonb)`;
  }
  assignments.push(pgSql`extra = ${extraExpr}`);

  return { assignments, clearNullKeys: nullRemoved, addNullKeys: nullAdded };
}

function buildStoredNullKeysUpdateSql(
  clearNullKeys: readonly string[],
  addNullKeys: readonly string[],
): PgSqlFragment {
  const clearArr = [...clearNullKeys];
  const addArr = [...addNullKeys];
  return pgSql`stored_null_keys = NULLIF(
    ARRAY(
      SELECT DISTINCT elem
      FROM (
        SELECT unnest(COALESCE(stored_null_keys, '{}')) AS elem
        EXCEPT
        SELECT unnest(${clearArr}::text[]) AS elem
        UNION ALL
        SELECT unnest(${addArr}::text[]) AS elem
      ) s
      WHERE elem IS NOT NULL
    ),
    '{}'
  )`;
}

function involveRowsParts(rows: readonly InvolveRow[]): {
  readonly offerIds: number[];
  readonly excludeIds: string[];
} | null {
  const offerIds: number[] = [];
  const excludeIds: string[] = [];
  for (const row of rows) {
    const isInvolve =
      row.source === 'involve' ||
      row.source === null ||
      row.source === undefined;
    if (isInvolve) {
      const n = Number(row.offer_id);
      if (Number.isSafeInteger(n) && n > 0 && !offerIds.includes(n)) {
        offerIds.push(n);
      }
    }
    try {
      excludeIds.push(toObjectIdHex(row._id, '_id'));
    } catch {
      // ignore non-ObjectId entries
    }
  }
  if (offerIds.length === 0) return null;
  return { offerIds, excludeIds };
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link BrandRoutesPort} backed by
 * `brand_routes` (`0032`), `brands` (`0032`, `0043`, `0055`, `0056`), and
 * `offers` (`0033`, `0043`, `0055`, `0056`).
 */
@Injectable()
export class PostgresBrandRoutesAdapter extends BrandRoutesPort {
  private readonly db: PgQueryExecutor;
  private readonly brandRoutesTable: PgRawSql;
  private readonly brandsTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(
    @Optional()
    @Inject(POSTGRES_POOL)
    pool: PgConnection | Pool,
    options: PostgresBrandRoutesAdapterOptions = {},
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.brandRoutesTable = pgTable('brand_routes', options.schema);
    this.brandsTable = pgTable('brands', options.schema);
    this.offersTable = pgTable('offers', options.schema);
  }

  private execFor(tx: TransactionToken | null): PgQueryExecutor {
    return tx ? pgDirectExecutorOf(tx) : this.db;
  }

  async isProgramOfBrand(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<boolean> {
    const bHex = toObjectIdHex(brandId, 'brandId');
    const pHex = toObjectIdHex(programId, 'programId');
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.offersTable}
      WHERE id = ${pHex}
        AND brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      LIMIT 1
    `);
    return Boolean(row);
  }

  async upsertRoute(
    key: BrandRouteKey,
    settings: BrandRouteSettings,
    tx: TransactionToken | null,
  ): Promise<StoredBrandRouteRow | null> {
    const exec = this.execFor(tx);
    const id = new Types.ObjectId().toHexString();
    const bHex = toObjectIdHex(key.brandId, 'brandId');
    const pHex = toObjectIdHex(key.programId, 'programId');
    const nowIso = new Date().toISOString();

    const row = await exec.queryOne<PgBrandRouteSqlRow>(pgSql`
      INSERT INTO ${this.brandRoutesTable} (
        id,
        brand_id,
        integration_id,
        country,
        priority,
        enabled,
        created_at,
        updated_at
      )
      VALUES (
        ${id},
        ${bHex},
        ${pHex},
        ${key.country},
        ${settings.priority}::double precision,
        ${settings.enabled},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (brand_id, country, integration_id)
      DO UPDATE SET
        priority = EXCLUDED.priority,
        enabled = EXCLUDED.enabled,
        updated_at = EXCLUDED.updated_at
      RETURNING
        id,
        brand_id,
        integration_id,
        country,
        priority,
        enabled,
        to_char(created_at AT TIME ZONE 'UTC', '${pgRaw(BRAND_UTC_FMT)}') AS created_at_iso,
        to_char(updated_at AT TIME ZONE 'UTC', '${pgRaw(BRAND_UTC_FMT)}') AS updated_at_iso
    `);
    if (!row) return null;
    return {
      ...decodeBrandRouteRow(row),
      __v: 0,
    } as unknown as StoredBrandRouteRow;
  }

  async setRoutePriorityMode(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = this.execFor(tx);
    const bHex = toObjectIdHex(brandId, 'brandId');
    const nowIso = new Date().toISOString();
    await exec.execute(pgSql`
      UPDATE ${this.brandsTable}
      SET
        route_mode = 'route-priority',
        updated_at = ${nowIso}::timestamptz,
        stored_null_keys = NULLIF(
          array_remove(COALESCE(stored_null_keys, '{}'), 'route_mode'),
          '{}'
        )
      WHERE id = ${bHex}
    `);
  }

  async findRouteModeOfBrand(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<BrandRouteModeRow | null> {
    const exec = this.execFor(tx);
    const bHex = toObjectIdHex(brandId, 'brandId');
    const row = await exec.queryOne<{
      id: string;
      route_mode: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT id, route_mode, stored_null_keys
      FROM ${this.brandsTable}
      WHERE id = ${bHex}
      LIMIT 1
    `);
    if (!row) return null;
    const out: BrandRouteModeRow = { _id: new Types.ObjectId(row.id) };
    if (row.route_mode !== null) {
      out.route_mode = row.route_mode as BrandRouteModeRow['route_mode'];
    } else if (new Set(row.stored_null_keys ?? []).has('route_mode')) {
      (out as Record<string, unknown>).route_mode = null;
    }
    return out;
  }

  async listLiveProgramCountries(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<LiveProgramCountriesRow[]> {
    const exec = this.execFor(tx);
    const bHex = toObjectIdHex(brandId, 'brandId');
    const rows = await exec.query<{
      id: string;
      countries: string | null;
      countries_kind: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT id, countries, countries_kind, stored_null_keys
      FROM ${this.offersTable}
      WHERE brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND disabled IS FALSE
        AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
        AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
    `);
    return rows.map((row) => {
      const out: LiveProgramCountriesRow = { _id: new Types.ObjectId(row.id) };
      if (row.countries !== null && row.countries_kind !== 'absent') {
        out.countries = row.countries;
      } else if (new Set(row.stored_null_keys ?? []).has('countries')) {
        (out as Record<string, unknown>).countries = null;
      }
      return out;
    });
  }

  async addRouteIfMissing(
    key: BrandRouteKey,
    settings: BrandRouteSettings,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = this.execFor(tx);
    const id = new Types.ObjectId().toHexString();
    const bHex = toObjectIdHex(key.brandId, 'brandId');
    const pHex = toObjectIdHex(key.programId, 'programId');
    const nowIso = new Date().toISOString();
    await exec.execute(pgSql`
      INSERT INTO ${this.brandRoutesTable} (
        id,
        brand_id,
        integration_id,
        country,
        priority,
        enabled,
        created_at,
        updated_at
      )
      VALUES (
        ${id},
        ${bHex},
        ${pHex},
        ${key.country},
        ${settings.priority}::double precision,
        ${settings.enabled},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (brand_id, country, integration_id)
      DO UPDATE SET
        updated_at = EXCLUDED.updated_at
    `);
  }

  async listEnabledRouteCountries(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<EnabledRouteCountryRow[]> {
    const exec = this.execFor(tx);
    const bHex = toObjectIdHex(brandId, 'brandId');
    const pHex = toObjectIdHex(programId, 'programId');
    const rows = await exec.query<{ id: string; country: string }>(pgSql`
      SELECT id, country
      FROM ${this.brandRoutesTable}
      WHERE brand_id = ${bHex}
        AND integration_id = ${pHex}
        AND enabled IS TRUE
    `);
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      country: row.country,
    }));
  }

  async mirrorProgramCountries(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
    mirror: ProgramCountriesMirror,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = this.execFor(tx);
    const bHex = toObjectIdHex(brandId, 'brandId');
    const pHex = toObjectIdHex(programId, 'programId');
    const nowIso = new Date().toISOString();
    const extraExpr = buildOfferExtraUpdateExpr({
      nullAdded: [],
      nullRemoved: ['countries', 'countries_iso'],
      rawRemoveKeys: ['countries', 'countries_iso'],
    });
    await exec.execute(pgSql`
      UPDATE ${this.offersTable}
      SET
        countries = ${mirror.countries},
        countries_kind = 'string',
        countries_iso = ${JSON.stringify(mirror.countries_iso)}::jsonb,
        updated_at = ${nowIso}::timestamptz,
        ${buildStoredNullKeysUpdateSql(['countries', 'countries_iso'], [])},
        extra = ${extraExpr}
      WHERE id = ${pHex}
        AND brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
    `);
  }

  async findLiveBrand(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<LiveBrandRow | null> {
    const exec = this.execFor(tx);
    const bHex = toObjectIdHex(brandId, 'brandId');
    const row = await exec.queryOne<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE id = ${bHex}
        AND disabled IS FALSE
      LIMIT 1
    `);
    return row ? (decodeBrandRow(row) as unknown as LiveBrandRow) : null;
  }

  async createProgram(
    program: NewProgramRow,
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow> {
    const raw = program as unknown as Record<string, unknown>;
    validateOfferFields(raw, { isCreate: true });
    const exec = this.execFor(tx);
    const nowIso = new Date().toISOString();
    const idHex =
      raw._id !== undefined
        ? toObjectIdHex(raw._id, '_id')
        : new Types.ObjectId().toHexString();

    const defaultsMerged: Record<string, unknown> = {
      is_require_approval: 0,
      tracking_period_mode: 'auto',
      flow_type: 'three_step',
      marketplace_store_offer: false,
      competitor_rates: [],
      extra_point: 1,
      upsize_start_date: null,
      upsize_end_date: null,
      upsize_start_time: null,
      upsize_end_time: null,
      upsize_special_commission: null,
      upsize_max_cap: null,
      source: 'involve',
      partner_availability: 'unknown',
      partner_last_sync_state: 'never',
      affiliate_network_id: null,
      deeplink_store_id: null,
      status: 'approved',
      is_global: false,
      is_platform: false,
      merchant_domains: [],
      countries_iso: [],
      commissions: [],
      special_commissions: [],
      product_type: [],
      upsize_product_types: [],
      ...raw,
    };

    const { assignments, clearNullKeys, addNullKeys } = buildOfferFieldUpdate(
      defaultsMerged,
      [],
      nowIso,
    );

    const colNames: PgSqlFragment[] = [
      pgSql`${pgRaw('id')}`,
      pgSql`${pgRaw('created_at')}`,
      pgSql`${pgRaw('updated_at')}`,
      pgSql`${pgRaw('version')}`,
    ];
    const colVals: PgSqlFragment[] = [
      pgSql`${idHex}`,
      pgSql`${nowIso}::timestamptz`,
      pgSql`${nowIso}::timestamptz`,
      pgSql`0::integer`,
    ];

    const pushCol = (name: string, val: PgSqlFragment) => {
      colNames.push(pgSql`${pgRaw(name)}`);
      colVals.push(val);
    };

    const nullSet = new Set(addNullKeys);
    if (nullSet.size > 0) {
      pushCol('stored_null_keys', pgSql`${[...nullSet]}::text[]`);
    }

    const extraObj: Record<string, unknown> = {};
    if (nullSet.size > 0) extraObj._pg_null_fields = [...nullSet];
    if (defaultsMerged.source === null) extraObj._pg_source_is_null = true;

    for (const [field, value] of Object.entries(defaultsMerged)) {
      if (
        value === undefined ||
        field === '_id' ||
        field === '__v' ||
        field === 'createdAt' ||
        field === 'updatedAt'
      ) {
        continue;
      }
      if (value === null) continue;
      if (field === 'source') {
        pushCol('source', pgSql`${String(value)}`);
        pushCol('source_kind', pgSql`'string'`);
      } else if (field === 'brand_id') {
        pushCol('brand_id', pgSql`${toObjectIdHex(value, 'brand_id')}`);
        pushCol('brand_id_kind', pgSql`'objectid'`);
      } else if (field === 'merchant_domains') {
        pushCol(
          'merchant_domains',
          pgSql`${(Array.isArray(value) ? value : [value]).map(String)}::text[]`,
        );
      } else if (OFFER_NUMERIC_FIELDS.has(field)) {
        const num = encodePgNumber(value, field);
        if (isBigintColumn(field)) {
          pushCol(`"${field}"`, pgSql`${String(Math.trunc(num))}::bigint`);
          if (field === 'offer_id') {
            pushCol('offer_id_kind', pgSql`'number'`);
          }
        } else if (isIntColumn(field)) {
          pushCol(`"${field}"`, pgSql`${Math.trunc(num)}::integer`);
        } else {
          pushCol(`"${field}"`, pgSql`${String(num)}::numeric`);
        }
      } else if (OFFER_BOOL_FIELDS.has(field)) {
        pushCol(`"${field}"`, pgSql`${Boolean(value)}`);
      } else if (OFFER_DATE_FIELDS.has(field)) {
        pushCol(
          `"${dbColForOfferField(field)}"`,
          pgSql`${encodePgDate(value, field)}::timestamptz`,
        );
      } else if (OFFER_JSONB_FIELDS.has(field)) {
        pushCol(
          `"${field}"`,
          pgSql`${JSON.stringify(coerceOfferJsonValue(value))}::jsonb`,
        );
      } else if (OFFER_STRING_FIELDS.has(field)) {
        pushCol(`"${field}"`, pgSql`${String(value)}`);
        if (field === 'countries') {
          pushCol('countries_kind', pgSql`'string'`);
        }
      } else {
        extraObj[field] = coerceOfferJsonValue(value);
      }
    }

    if (Object.keys(extraObj).length > 0) {
      colNames.push(pgSql`${pgRaw('extra')}`);
      colVals.push(pgSql`${JSON.stringify(extraObj)}::jsonb`);
    }

    // `assignments`, `clearNullKeys` unused here since it's a fresh INSERT.
    void assignments;
    void clearNullKeys;

    const inserted = await exec.queryOne<PgBrandOfferSqlRow>(pgSql`
      INSERT INTO ${this.offersTable} (${pgJoin(colNames, ', ')})
      VALUES (${pgJoin(colVals, ', ')})
      RETURNING ${BRAND_OFFER_SELECT_SQL}
    `);
    return decodeOfferRowForBrand(inserted!, {
      hydrate: true,
    }) as unknown as StoredProgramRow;
  }

  async findProgramOfSource(
    programId: Types.ObjectId,
    source: Offer['source'],
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow | null> {
    const exec = this.execFor(tx);
    const pHex = toObjectIdHex(programId, 'programId');
    const row = await exec.queryOne<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE id = ${pHex}
        AND source = ${String(source)}
      LIMIT 1
    `);
    return row
      ? (decodeOfferRowForBrand(row) as unknown as StoredProgramRow)
      : null;
  }

  async claimProgram(
    claim: ProgramClaim,
    set: Record<string, unknown>,
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow | null> {
    validateOfferFields(set, { isCreate: false });
    const exec = this.execFor(tx);
    const pHex = toObjectIdHex(claim.programId, 'programId');
    const bHex = toObjectIdHex(claim.brandId, 'brandId');
    const nowIso = new Date().toISOString();
    const { assignments, clearNullKeys, addNullKeys } = buildOfferFieldUpdate(
      set,
      [],
      nowIso,
    );
    const cashbackClause = claim.onlyWithoutCashbackAnswer
      ? pgSql`AND cashback_allowed IS NULL`
      : pgSql``;

    const updated = await exec.queryOne<PgBrandOfferSqlRow>(pgSql`
      UPDATE ${this.offersTable}
      SET
        ${pgJoin(assignments, ', ')},
        ${buildStoredNullKeysUpdateSql(clearNullKeys, addNullKeys)}
      WHERE id = ${pHex}
        AND source = ${String(claim.source)}
        AND (sync_mode IS NULL OR sync_mode <> 'manual')
        AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
        AND (
          brand_id IS NULL
          OR (brand_id = ${bHex} AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid'))
        )
        ${cashbackClause}
      RETURNING ${BRAND_OFFER_SELECT_SQL}
    `);
    return updated
      ? (decodeOfferRowForBrand(updated, {
          hydrate: true,
        }) as unknown as StoredProgramRow)
      : null;
  }

  async restoreClaimedProgram(
    programId: Types.ObjectId,
    brandId: Types.ObjectId,
    claimedUpdatedAt: unknown,
    restore: ProgramRestore,
  ): Promise<boolean> {
    validateOfferFields(restore.set, { isCreate: false });
    const pHex = toObjectIdHex(programId, 'programId');
    const bHex = toObjectIdHex(brandId, 'brandId');
    const claimedIso = encodePgDate(claimedUpdatedAt, 'updatedAt');
    const nowIso = new Date().toISOString();
    const { assignments, clearNullKeys, addNullKeys } = buildOfferFieldUpdate(
      restore.set,
      restore.unset,
      nowIso,
    );

    const count = await this.db.execute(pgSql`
      UPDATE ${this.offersTable}
      SET
        ${pgJoin(assignments, ', ')},
        ${buildStoredNullKeysUpdateSql(clearNullKeys, addNullKeys)}
      WHERE id = ${pHex}
        AND brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND status = 'approved'
        AND disabled IS FALSE
        AND updated_at = ${claimedIso}::timestamptz
    `);
    return count === 1;
  }

  async programsSplitFromInvolveDuplicate(
    rows: readonly InvolveRow[],
    brandId: Types.ObjectId,
  ): Promise<Set<string>> {
    const parts = involveRowsParts(rows);
    if (!parts) return new Set();
    const excludeClause =
      parts.excludeIds.length > 0
        ? pgSql`AND NOT (id = ANY(${parts.excludeIds}::text[]))`
        : pgSql``;
    const dupRows = await this.db.query<{
      offer_id: string | number | null;
      brand_id: string | null;
    }>(pgSql`
      SELECT offer_id, brand_id
      FROM ${this.offersTable}
      WHERE (source = 'involve' OR source IS NULL)
        AND offer_id = ANY(${parts.offerIds.map(String)}::bigint[])
        ${excludeClause}
    `);
    const formatted: InvolveDuplicateRead[] = dupRows.map((d) => ({
      offer_id: d.offer_id === null ? undefined : Number(d.offer_id),
      brand_id: d.brand_id,
    }));
    return rowsSplitFromDuplicateOf(rows, formatted, brandId);
  }

  async holdInvolveDuplicates(
    rows: readonly InvolveRow[],
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const parts = involveRowsParts(rows);
    if (!parts) return true;
    const exec = this.execFor(tx);
    const bHex = toObjectIdHex(brandId, 'brandId');
    const excludeClause =
      parts.excludeIds.length > 0
        ? pgSql`AND NOT (id = ANY(${parts.excludeIds}::text[]))`
        : pgSql``;

    const dupIds = await exec.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.offersTable}
      WHERE (source = 'involve' OR source IS NULL)
        AND offer_id = ANY(${parts.offerIds.map(String)}::bigint[])
        ${excludeClause}
    `);
    const nowIso = new Date().toISOString();
    for (const dup of dupIds) {
      const updated = await exec.execute(pgSql`
        UPDATE ${this.offersTable}
        SET updated_at = ${nowIso}::timestamptz
        WHERE id = ${dup.id}
          AND (
            brand_id IS NULL
            OR (brand_id = ${bHex} AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid'))
          )
      `);
      if (updated !== 1) return false;
    }
    return true;
  }

  async findProgramGoLiveState(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<ProgramGoLiveRow | null> {
    const bHex = toObjectIdHex(brandId, 'brandId');
    const pHex = toObjectIdHex(programId, 'programId');
    const row = await this.db.queryOne<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE id = ${pHex}
        AND brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      LIMIT 1
    `);
    if (!row) return null;
    return pickOfferFields(decodeOfferRowForBrand(row), [
      'status',
      'disabled',
      'cashback_allowed',
      'commission_store',
      'product_type',
      'partner_availability',
      'source',
      'tracking_link',
    ]) as ProgramGoLiveRow;
  }

  async findProgramMemberRates(
    ref: ProgramOfBrandRef,
  ): Promise<ProgramMemberRatesRow | null> {
    const bHex = toObjectIdHex(ref.brandId, 'brandId');
    const pHex = toObjectIdHex(ref.programId, 'programId');
    const sourceClause =
      ref.source !== undefined
        ? pgSql`AND source = ${String(ref.source)}`
        : pgSql``;
    const row = await this.db.queryOne<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE id = ${pHex}
        AND brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        ${sourceClause}
      LIMIT 1
    `);
    if (!row) return null;
    return pickOfferFields(decodeOfferRowForBrand(row), [
      'source',
      'offer_id',
      'commission_store',
      'commissions',
      'product_type',
      'upsize_special_commission',
      'upsize_product_types',
    ]) as ProgramMemberRatesRow;
  }

  async findImpactProgramForLink(
    brandId: Types.ObjectId,
    link: ImpactLinkRef,
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow | null> {
    const exec = this.execFor(tx);
    const bHex = toObjectIdHex(brandId, 'brandId');
    const campaignText = String(link.campaignId);
    const campaignBigint = Number.isSafeInteger(link.campaignId)
      ? pgSql`(offer_id = ${String(link.campaignId)}::bigint AND (offer_id_kind IS NULL OR offer_id_kind = 'number'))`
      : pgSql`FALSE`;

    const row = await exec.queryOne<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND source = 'impact'
        AND (
          tracking_link = ${link.trackingLink}
          OR (
            provider_external_id = ${campaignText}
            AND NOT (
              COALESCE(extra->'_pg_raw_overrides', '{}'::jsonb) ? 'provider_external_id'
            )
          )
          OR ${campaignBigint}
        )
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    return row
      ? (decodeOfferRowForBrand(row, {
          hydrate: true,
        }) as unknown as StoredProgramRow)
      : null;
  }

  async listLiveBrandsNamed(
    names: readonly string[],
  ): Promise<BulkImportBrandRow[]> {
    if (names.length === 0) return [];
    const nameList = [...names];
    const rows = await this.db.query<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE disabled IS FALSE
        AND brand_name = ANY(${nameList}::text[])
    `);
    return rows.map(
      (row) =>
        decodeBrandRow(row, [
          'brand_name',
          'default_country',
          'shop_slug',
          'shop_visible',
        ]) as BulkImportBrandRow,
    );
  }

  async listImpactProgramsOfBrands(
    brandIds: readonly Types.ObjectId[],
  ): Promise<BulkImpactProgramRow[]> {
    if (brandIds.length === 0) return [];
    const bHexes = brandIds.map((id) => toObjectIdHex(id, 'brandIds'));
    const rows = await this.db.query<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE brand_id = ANY(${bHexes}::text[])
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND source = 'impact'
    `);
    return rows.map(
      (row) =>
        pickOfferFields(decodeOfferRowForBrand(row), [
          'brand_id',
          'tracking_link',
          'provider_external_id',
          'offer_id',
          'fee_mode',
        ]) as BulkImpactProgramRow,
    );
  }

  async findBrandDefaultCountry(
    brandId: Types.ObjectId,
  ): Promise<BrandDefaultCountryRow | null> {
    const bHex = toObjectIdHex(brandId, 'brandId');
    const row = await this.db.queryOne<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE id = ${bHex}
      LIMIT 1
    `);
    return row
      ? (decodeBrandRow(row, ['default_country']) as BrandDefaultCountryRow)
      : null;
  }

  async isShopSlugHeldByAnother(
    slug: string,
    brandId: Types.ObjectId,
  ): Promise<boolean> {
    const bHex = toObjectIdHex(brandId, 'brandId');
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE shop_slug = ${slug}
        AND id <> ${bHex}
      LIMIT 1
    `);
    return Boolean(row);
  }

  async setImpactProgramRates(
    ref: ImpactProgramRatesRef,
    set: Record<string, unknown>,
  ): Promise<StoredProgramRow | null> {
    validateOfferFields(set, { isCreate: false });
    const pHex = toObjectIdHex(ref.programId, 'programId');
    const bHex = toObjectIdHex(ref.brandId, 'brandId');
    const nowIso = new Date().toISOString();
    const { assignments, clearNullKeys, addNullKeys } = buildOfferFieldUpdate(
      set,
      [],
      nowIso,
    );
    const feeModeClause =
      ref.feeMode === 'not-manual'
        ? pgSql`AND (fee_mode IS NULL OR fee_mode <> 'manual')`
        : ref.feeMode === 'manual'
          ? pgSql`AND fee_mode = 'manual'`
          : pgSql``;

    const row = await this.db.queryOne<PgBrandOfferSqlRow>(pgSql`
      WITH target AS (
        SELECT ${BRAND_OFFER_SELECT_SQL}
        FROM ${this.offersTable}
        WHERE id = ${pHex}
          AND brand_id = ${bHex}
          AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
          AND source = 'impact'
          ${feeModeClause}
        FOR UPDATE
      ),
      updated AS (
        UPDATE ${this.offersTable} AS o
        SET
          ${pgJoin(assignments, ', ')},
          ${buildStoredNullKeysUpdateSql(clearNullKeys, addNullKeys)}
        FROM (SELECT id AS _target_id FROM target) AS t
        WHERE o.id = t._target_id
      )
      SELECT * FROM target
    `);
    return row
      ? (decodeOfferRowForBrand(row) as unknown as StoredProgramRow)
      : null;
  }

  async findWholeBrand(brandId: Types.ObjectId): Promise<WholeBrandRow | null> {
    const bHex = toObjectIdHex(brandId, 'brandId');
    const row = await this.db.queryOne<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE id = ${bHex}
      LIMIT 1
    `);
    return row ? (decodeBrandRow(row) as unknown as WholeBrandRow) : null;
  }

  async findProgramSource(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<ProgramSourceRow | null> {
    const bHex = toObjectIdHex(brandId, 'brandId');
    const pHex = toObjectIdHex(programId, 'programId');
    const row = await this.db.queryOne<{
      id: string;
      source: string | null;
      extra: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT id, source, extra, stored_null_keys
      FROM ${this.offersTable}
      WHERE id = ${pHex}
        AND brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      LIMIT 1
    `);
    if (!row) return null;
    const out: ProgramSourceRow = { _id: new Types.ObjectId(row.id) };
    const extraObj = extraObjectOf(row.extra);
    if (extraObj._pg_source_is_null === true) {
      out.source = null;
    } else if (row.source !== null) {
      out.source = row.source;
    } else if (new Set(row.stored_null_keys ?? []).has('source')) {
      out.source = null;
    }
    return out;
  }

  async findProgramTerms(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<ProgramTermsRow | null> {
    const bHex = toObjectIdHex(brandId, 'brandId');
    const pHex = toObjectIdHex(programId, 'programId');
    const row = await this.db.queryOne<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE id = ${pHex}
        AND brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      LIMIT 1
    `);
    if (!row) return null;
    return pickOfferFields(decodeOfferRowForBrand(row), [
      'source',
      'offer_id',
      'max_cap',
      'commission_store',
      'currency',
      'cap_currency',
      'upsize_max_cap',
    ]) as ProgramTermsRow;
  }

  async setProgramOfBrand(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
    set: Record<string, unknown>,
  ): Promise<StoredProgramRow | null> {
    validateOfferFields(set, { isCreate: false });
    const bHex = toObjectIdHex(brandId, 'brandId');
    const pHex = toObjectIdHex(programId, 'programId');
    const nowIso = new Date().toISOString();
    const { assignments, clearNullKeys, addNullKeys } = buildOfferFieldUpdate(
      set,
      [],
      nowIso,
    );

    const updated = await this.db.queryOne<PgBrandOfferSqlRow>(pgSql`
      UPDATE ${this.offersTable}
      SET
        ${pgJoin(assignments, ', ')},
        ${buildStoredNullKeysUpdateSql(clearNullKeys, addNullKeys)}
      WHERE id = ${pHex}
        AND brand_id = ${bHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      RETURNING ${BRAND_OFFER_SELECT_SQL}
    `);
    return updated
      ? (decodeOfferRowForBrand(updated, {
          hydrate: true,
        }) as unknown as StoredProgramRow)
      : null;
  }
}
