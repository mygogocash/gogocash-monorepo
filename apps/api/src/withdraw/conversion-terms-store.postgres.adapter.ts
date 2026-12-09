import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  ConversionTermsStorePort,
  type FeeStructureRow,
  type MemberRateOfferRow,
  type StoredConversionAddress,
  type TermsStampRow,
  type TermsStampSnapshot,
  type UpsizeStampRow,
  type UpsizeStampSnapshot,
} from './conversion-terms-store.port';

type UpsizeSqlRow = {
  id: string;
  id_kind: string | null;
  offer_id: string | null;
  source: string | null;
  source_kind: string | null;
  catalog_offer_id: string | null;
  catalog_offer_source: string | null;
  attribution_source: string | null;
  catalog_max_cap: string | null;
  datetime_conversion_utc: string | null;
  datetime_conversion_kind: string | null;
  datetime_conversion_raw: unknown;
  upsize_window_matched: boolean | null;
  upsize_window_matched_is_null: boolean | null;
  upsize_max_cap_snapshot: string | null;
  upsize_snapshot_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type TermsSqlRow = UpsizeSqlRow & {
  created_at_utc: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  offer_name: string | null;
  quest_synthetic_reward: boolean | null;
  catalog_currency: string | null;
  catalog_policy_version: number | null;
  original_currency: string | null;
  currency: string | null;
  terms_fee_percent: string | null;
  terms_fee_percent_is_null: boolean | null;
  terms_max_cap: string | null;
  terms_member_rate: string | null;
  terms_snapshot_at_utc: string | null;
};

type FeeRateSqlRow = {
  id: string;
  system: string | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  max_cap: string | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
  withdraw_regions: unknown;
  global_max_cap_mode: string | null;
  extra: Record<string, unknown> | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
};

type OfferRateSqlRow = {
  id: string;
  offer_id: string | null;
  source: string | null;
  commission_store: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

function rawOverridesOf(
  extra: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  return extra?.__raw && typeof extra.__raw === 'object'
    ? (extra.__raw as Record<string, unknown>)
    : null;
}

function buildAddressWhere(address: StoredConversionAddress): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];
  for (const [key, val] of Object.entries(address)) {
    if (key === 'conversion_id') {
      if (typeof val === 'number') {
        clauses.push(
          pgSql`conversion_id = ${val} AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))`,
        );
      } else {
        clauses.push(pgSql`FALSE`);
      }
      continue;
    }
    if (key === 'source') {
      if (val === null) {
        clauses.push(pgSql`source IS NULL AND source_kind = 'null'`);
      } else if (typeof val === 'string') {
        clauses.push(pgSql`source = ${val}`);
      } else {
        clauses.push(pgSql`FALSE`);
      }
      continue;
    }
    if (key === 'provider_account') {
      if (val === null) {
        clauses.push(
          pgSql`provider_account IS NULL AND 'provider_account' = ANY(COALESCE(stored_null_keys, '{}'::text[]))`,
        );
      } else if (typeof val === 'string') {
        clauses.push(pgSql`provider_account = ${val}`);
      } else {
        clauses.push(pgSql`FALSE`);
      }
      continue;
    }
    if (key === 'provider_conversion_id') {
      if (val === null) {
        clauses.push(
          pgSql`provider_conversion_id IS NULL AND 'provider_conversion_id' = ANY(COALESCE(stored_null_keys, '{}'::text[]))`,
        );
      } else if (typeof val === 'string') {
        clauses.push(pgSql`provider_conversion_id = ${val}`);
      } else {
        clauses.push(pgSql`FALSE`);
      }
      continue;
    }
    if (key === 'offer_id') {
      if (typeof val === 'number') {
        clauses.push(
          pgSql`offer_id = ${val} AND NOT ('offer_id' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))`,
        );
      } else {
        clauses.push(pgSql`FALSE`);
      }
      continue;
    }
    clauses.push(pgSql`FALSE`);
  }
  return clauses.length > 0 ? pgJoin(clauses, ' AND ') : pgSql`TRUE`;
}

function assignUpsizeIdentityFields(
  row: UpsizeSqlRow,
  out: Record<string, unknown>,
  includeUpsizeSnapshotAt: boolean,
): void {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const raw = rawOverridesOf(row.extra);

  out._id = row.id_kind === 'text' ? row.id : new Types.ObjectId(row.id);

  if (!absent.has('offer_id')) {
    if (raw && 'offer_id' in raw) out.offer_id = raw.offer_id;
    else if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
    else if (nulls.has('offer_id')) out.offer_id = null;
  }
  if (!absent.has('source')) {
    if (row.source_kind === 'null') out.source = null;
    else if (row.source !== null) out.source = row.source;
  }
  if (!absent.has('catalog_offer_id')) {
    if (raw && 'catalog_offer_id' in raw) {
      out.catalog_offer_id = raw.catalog_offer_id;
    } else if (row.catalog_offer_id !== null) {
      out.catalog_offer_id = Number(row.catalog_offer_id);
    } else if (nulls.has('catalog_offer_id')) {
      out.catalog_offer_id = null;
    }
  }
  if (!absent.has('catalog_offer_source')) {
    if (row.catalog_offer_source !== null) {
      out.catalog_offer_source = row.catalog_offer_source;
    } else if (nulls.has('catalog_offer_source')) {
      out.catalog_offer_source = null;
    }
  }
  if (!absent.has('attribution_source')) {
    if (row.attribution_source !== null) {
      out.attribution_source = row.attribution_source;
    } else if (nulls.has('attribution_source')) {
      out.attribution_source = null;
    }
  }
  if (!absent.has('catalog_max_cap')) {
    if (raw && 'catalog_max_cap' in raw) {
      out.catalog_max_cap = raw.catalog_max_cap;
    } else if (row.catalog_max_cap !== null) {
      out.catalog_max_cap = Number(row.catalog_max_cap);
    } else if (nulls.has('catalog_max_cap')) {
      out.catalog_max_cap = null;
    }
  }
  if (!absent.has('datetime_conversion')) {
    if (
      row.datetime_conversion_kind === 'raw' &&
      row.datetime_conversion_raw !== null
    ) {
      out.datetime_conversion = row.datetime_conversion_raw;
    } else if (row.datetime_conversion_utc !== null) {
      out.datetime_conversion = new Date(row.datetime_conversion_utc);
    } else if (nulls.has('datetime_conversion')) {
      out.datetime_conversion = null;
    }
  }
  if (!absent.has('upsize_window_matched')) {
    if (row.upsize_window_matched_is_null) {
      out.upsize_window_matched = null;
    } else if (row.upsize_window_matched !== null) {
      out.upsize_window_matched = row.upsize_window_matched;
    }
  }
  if (!absent.has('upsize_max_cap_snapshot')) {
    if (raw && 'upsize_max_cap_snapshot' in raw) {
      out.upsize_max_cap_snapshot = raw.upsize_max_cap_snapshot;
    } else if (row.upsize_max_cap_snapshot !== null) {
      out.upsize_max_cap_snapshot = Number(row.upsize_max_cap_snapshot);
    } else if (nulls.has('upsize_max_cap_snapshot')) {
      out.upsize_max_cap_snapshot = null;
    }
  }
  if (includeUpsizeSnapshotAt && !absent.has('upsize_snapshot_at')) {
    if (row.upsize_snapshot_at_utc !== null) {
      out.upsize_snapshot_at = new Date(row.upsize_snapshot_at_utc);
    } else if (nulls.has('upsize_snapshot_at')) {
      out.upsize_snapshot_at = null;
    }
  }
}

function mapUpsizeRow(row: UpsizeSqlRow): UpsizeStampRow {
  const out: Record<string, unknown> = {};
  assignUpsizeIdentityFields(row, out, true);
  return out as UpsizeStampRow;
}

function mapTermsRow(row: TermsSqlRow): TermsStampRow {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const raw = rawOverridesOf(row.extra);
  const out: Record<string, unknown> = {};

  assignUpsizeIdentityFields(row, out, false);

  if (!absent.has('createdAt')) {
    if (row.created_at_kind === 'raw' && row.created_at_raw !== null) {
      out.createdAt = row.created_at_raw;
    } else if (row.created_at_utc !== null) {
      out.createdAt = new Date(row.created_at_utc);
    } else if (nulls.has('createdAt')) {
      out.createdAt = null;
    }
  }
  if (!absent.has('offer_name')) {
    if (raw && 'offer_name' in raw) out.offer_name = raw.offer_name;
    else if (row.offer_name !== null) out.offer_name = row.offer_name;
    else if (nulls.has('offer_name')) out.offer_name = null;
  }
  if (!absent.has('quest_synthetic_reward')) {
    if (row.quest_synthetic_reward !== null) {
      out.quest_synthetic_reward = row.quest_synthetic_reward;
    } else if (nulls.has('quest_synthetic_reward')) {
      out.quest_synthetic_reward = null;
    }
  }
  if (!absent.has('catalog_currency')) {
    if (row.catalog_currency !== null) {
      out.catalog_currency = row.catalog_currency;
    } else if (nulls.has('catalog_currency')) {
      out.catalog_currency = null;
    }
  }
  if (!absent.has('catalog_policy_version')) {
    if (row.catalog_policy_version !== null) {
      out.catalog_policy_version = Number(row.catalog_policy_version);
    } else if (nulls.has('catalog_policy_version')) {
      out.catalog_policy_version = null;
    }
  }
  if (!absent.has('original_currency')) {
    if (row.original_currency !== null) {
      out.original_currency = row.original_currency;
    } else if (nulls.has('original_currency')) {
      out.original_currency = null;
    }
  }
  if (!absent.has('currency')) {
    if (raw && 'currency' in raw) out.currency = raw.currency;
    else if (row.currency !== null) out.currency = row.currency;
    else if (nulls.has('currency')) out.currency = null;
  }
  if (!absent.has('terms_fee_percent')) {
    if (row.terms_fee_percent_is_null) {
      out.terms_fee_percent = null;
    } else if (raw && 'terms_fee_percent' in raw) {
      out.terms_fee_percent = raw.terms_fee_percent;
    } else if (row.terms_fee_percent !== null) {
      out.terms_fee_percent = Number(row.terms_fee_percent);
    }
  }
  if (!absent.has('terms_max_cap')) {
    if (raw && 'terms_max_cap' in raw) {
      out.terms_max_cap = raw.terms_max_cap;
    } else if (row.terms_max_cap !== null) {
      out.terms_max_cap = Number(row.terms_max_cap);
    } else if (nulls.has('terms_max_cap')) {
      out.terms_max_cap = null;
    }
  }
  if (!absent.has('terms_member_rate')) {
    if (raw && 'terms_member_rate' in raw) {
      out.terms_member_rate = raw.terms_member_rate;
    } else if (row.terms_member_rate !== null) {
      out.terms_member_rate = Number(row.terms_member_rate);
    } else if (nulls.has('terms_member_rate')) {
      out.terms_member_rate = null;
    }
  }
  if (!absent.has('terms_snapshot_at')) {
    if (row.terms_snapshot_at_utc !== null) {
      out.terms_snapshot_at = new Date(row.terms_snapshot_at_utc);
    } else if (nulls.has('terms_snapshot_at')) {
      out.terms_snapshot_at = null;
    }
  }

  return out as TermsStampRow;
}

function mapFeeRateRow(row: FeeRateSqlRow): FeeStructureRow {
  const extra = row.extra ?? {};
  const raw = rawOverridesOf(extra);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw' || k === '__absent_keys') continue;
    out[k] = v;
  }

  if (row.system_stored) {
    if (row.system_kind === 'null') out.system = null;
    else if (row.system_kind === 'text' && row.system_raw !== null) {
      out.system = row.system_raw;
    } else if (row.system !== null) {
      out.system = Number(row.system);
    }
  }
  if (row.max_cap_stored) {
    if (row.max_cap_kind === 'null') out.max_cap = null;
    else if (row.max_cap_kind === 'text' && row.max_cap_raw !== null) {
      out.max_cap = row.max_cap_raw;
    } else if (row.max_cap !== null) {
      out.max_cap = Number(row.max_cap);
    }
  }
  if (row.withdraw_regions !== null)
    out.withdraw_regions = row.withdraw_regions;
  if (
    row.global_max_cap_mode !== null &&
    !(raw && 'global_max_cap_mode' in raw)
  ) {
    out.global_max_cap_mode = row.global_max_cap_mode;
  }
  if (row.created_at_utc !== null) out.createdAt = new Date(row.created_at_utc);
  if (row.updated_at_utc !== null) out.updatedAt = new Date(row.updated_at_utc);

  return out;
}

/**
 * `ConversionTermsStorePort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `conversions` (`0006`/`0055`/`0059`), `fee_rates` (`0034`), and
 * `offers` (`0033`/`0056`).
 */
@Injectable()
export class PostgresConversionTermsStoreAdapter extends ConversionTermsStorePort {
  private readonly db: PgQueryExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;

  constructor(
    connection: PgConnection,
    private readonly hasFeeRate = true,
    schema?: string,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.conversionsTable = pgTable('conversions', schema);
    this.offersTable = pgTable('offers', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
  }

  async readUpsizeRow(
    address: StoredConversionAddress,
  ): Promise<UpsizeStampRow | null> {
    const where = buildAddressWhere(address);
    const row = await this.db.queryOne<UpsizeSqlRow>(
      pgSql`SELECT
              id,
              id_kind,
              offer_id::text,
              source,
              source_kind,
              catalog_offer_id::text,
              catalog_offer_source,
              attribution_source,
              catalog_max_cap::text,
              to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime_conversion_utc,
              datetime_conversion_kind,
              datetime_conversion_raw,
              upsize_window_matched,
              upsize_window_matched_is_null,
              upsize_max_cap_snapshot::text,
              to_char(upsize_snapshot_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS upsize_snapshot_at_utc,
              stored_absent_keys,
              stored_null_keys,
              extra
            FROM ${this.conversionsTable}
            WHERE ${where}
            LIMIT 1`,
    );
    return row ? mapUpsizeRow(row) : null;
  }

  async stampUpsizeOnce(
    id: unknown,
    snapshot: UpsizeStampSnapshot,
  ): Promise<boolean> {
    if (!(id instanceof Types.ObjectId)) return false;
    const nowIso = new Date().toISOString();
    const maxCapText =
      snapshot.upsize_max_cap_snapshot !== undefined
        ? String(snapshot.upsize_max_cap_snapshot)
        : null;
    const removedKeys =
      snapshot.upsize_max_cap_snapshot !== undefined
        ? [
            'upsize_window_matched',
            'upsize_max_cap_snapshot',
            'upsize_snapshot_at',
          ]
        : ['upsize_window_matched', 'upsize_snapshot_at'];

    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.conversionsTable}
            SET upsize_window_matched = ${snapshot.upsize_window_matched},
                upsize_window_matched_is_null = FALSE,
                upsize_max_cap_snapshot = COALESCE(${maxCapText}::numeric, upsize_max_cap_snapshot),
                upsize_snapshot_at = ${snapshot.upsize_snapshot_at.toISOString()}::timestamptz,
                updated_at = ${nowIso}::timestamptz,
                stored_absent_keys = NULLIF(
                  ARRAY(
                    SELECT elem
                    FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS elem
                    WHERE elem <> ALL(${removedKeys}::text[])
                  ),
                  '{}'::text[]
                ),
                stored_null_keys = NULLIF(
                  ARRAY(
                    SELECT elem
                    FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS elem
                    WHERE elem <> ALL(${removedKeys}::text[])
                  ),
                  '{}'::text[]
                )
            WHERE id = ${id.toHexString()}
              AND COALESCE(id_kind, 'objectid') = 'objectid'
              AND upsize_window_matched IS NULL
              AND COALESCE(upsize_window_matched_is_null, FALSE) = FALSE
            RETURNING id`,
    );
    return row !== null;
  }

  async readTermsRow(
    address: StoredConversionAddress,
  ): Promise<TermsStampRow | null> {
    const where = buildAddressWhere(address);
    const row = await this.db.queryOne<TermsSqlRow>(
      pgSql`SELECT
              id,
              id_kind,
              offer_id::text,
              source,
              source_kind,
              catalog_offer_id::text,
              catalog_offer_source,
              attribution_source,
              catalog_max_cap::text,
              to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime_conversion_utc,
              datetime_conversion_kind,
              datetime_conversion_raw,
              upsize_window_matched,
              upsize_window_matched_is_null,
              upsize_max_cap_snapshot::text,
              to_char(upsize_snapshot_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS upsize_snapshot_at_utc,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              created_at_kind,
              created_at_raw,
              offer_name,
              quest_synthetic_reward,
              catalog_currency,
              catalog_policy_version,
              original_currency,
              currency,
              terms_fee_percent::text,
              terms_fee_percent_is_null,
              terms_max_cap::text,
              terms_member_rate::text,
              to_char(terms_snapshot_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS terms_snapshot_at_utc,
              stored_absent_keys,
              stored_null_keys,
              extra
            FROM ${this.conversionsTable}
            WHERE ${where}
            LIMIT 1`,
    );
    return row ? mapTermsRow(row) : null;
  }

  async feeStructure(): Promise<FeeStructureRow | null | undefined> {
    if (!this.hasFeeRate) return undefined;
    const row = await this.db.queryOne<FeeRateSqlRow>(
      pgSql`SELECT
              id,
              system::text,
              system_stored,
              system_kind,
              system_raw,
              max_cap::text,
              max_cap_stored,
              max_cap_kind,
              max_cap_raw,
              withdraw_regions,
              global_max_cap_mode,
              extra,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc
            FROM ${this.feeRatesTable}
            LIMIT 1`,
    );
    return row ? mapFeeRateRow(row) : null;
  }

  async memberRateRows(offerId: number): Promise<MemberRateOfferRow[]> {
    const rows = await this.db.query<OfferRateSqlRow>(
      pgSql`SELECT
              id,
              offer_id::text,
              source,
              commission_store::text,
              stored_null_keys,
              extra
            FROM ${this.offersTable}
            WHERE offer_id = ${offerId}
              AND (extra IS NULL OR extra->>'__offer_id_kind' IS NULL)
              AND (extra IS NULL OR NOT COALESCE((extra->'__absent_keys') ? 'offer_id', FALSE))`,
    );
    return rows.map((row) => {
      const extra = row.extra ?? {};
      const nulls = new Set(row.stored_null_keys ?? []);
      const absent = new Set(
        Array.isArray(extra.__absent_keys)
          ? extra.__absent_keys.map(String)
          : [],
      );
      const raw = rawOverridesOf(extra);

      const out: MemberRateOfferRow = {
        _id: new Types.ObjectId(row.id),
      };
      if (!absent.has('offer_id') && row.offer_id !== null) {
        out.offer_id = Number(row.offer_id);
      }
      if (!absent.has('source')) {
        if (row.source !== null) out.source = row.source;
        else if (nulls.has('source')) out.source = null;
      }
      if (!absent.has('commission_store')) {
        if (raw && 'commission_store' in raw) {
          out.commission_store = raw.commission_store;
        } else if (row.commission_store !== null) {
          out.commission_store = Number(row.commission_store);
        } else if (nulls.has('commission_store')) {
          out.commission_store = null;
        }
      }
      return out;
    });
  }

  async stampTermsOnce(
    id: unknown,
    snapshot: TermsStampSnapshot,
  ): Promise<boolean> {
    if (!(id instanceof Types.ObjectId)) return false;
    const nowIso = new Date().toISOString();
    const maxCapText =
      snapshot.terms_max_cap !== undefined
        ? String(snapshot.terms_max_cap)
        : null;
    const memberRateText =
      snapshot.terms_member_rate !== undefined
        ? String(snapshot.terms_member_rate)
        : null;
    const removedKeys = [
      'terms_fee_percent',
      'terms_snapshot_at',
      ...(snapshot.terms_max_cap !== undefined ? ['terms_max_cap'] : []),
      ...(snapshot.terms_member_rate !== undefined
        ? ['terms_member_rate']
        : []),
    ];

    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.conversionsTable}
            SET terms_fee_percent = ${String(snapshot.terms_fee_percent)}::numeric,
                terms_fee_percent_is_null = FALSE,
                terms_max_cap = COALESCE(${maxCapText}::numeric, terms_max_cap),
                terms_member_rate = COALESCE(${memberRateText}::numeric, terms_member_rate),
                terms_snapshot_at = ${snapshot.terms_snapshot_at.toISOString()}::timestamptz,
                updated_at = ${nowIso}::timestamptz,
                stored_absent_keys = NULLIF(
                  ARRAY(
                    SELECT elem
                    FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS elem
                    WHERE elem <> ALL(${removedKeys}::text[])
                  ),
                  '{}'::text[]
                ),
                stored_null_keys = NULLIF(
                  ARRAY(
                    SELECT elem
                    FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS elem
                    WHERE elem <> ALL(${removedKeys}::text[])
                  ),
                  '{}'::text[]
                )
            WHERE id = ${id.toHexString()}
              AND COALESCE(id_kind, 'objectid') = 'objectid'
              AND terms_fee_percent IS NULL
              AND COALESCE(terms_fee_percent_is_null, FALSE) = FALSE
            RETURNING id`,
    );
    return row !== null;
  }
}
