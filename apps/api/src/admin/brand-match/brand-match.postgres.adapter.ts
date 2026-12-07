import { BadRequestException, Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { resolvePgExecutor } from 'src/admin/admin-b2-pg.helpers';
import {
  requireFiniteNumber,
  requireTrimmedString,
} from 'src/common/mongo-query';
import {
  pgSql,
  pgTable,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';

import {
  BRAND_MATCH_CLOSE_NAME_READ_LIMIT,
  BRAND_MATCH_SAME_NAME_READ_LIMIT,
  BrandMatchPort,
  type BrandMatchBrandRow,
  type BrandMatchCampaignRow,
  type BrandMatchProgrammeRow,
} from './brand-match.port';
import { brandNameReadPatterns } from './brand-match.rule';

export interface PostgresBrandMatchOptions {
  readonly schema?: string;
}

type RawOfferCampaignRow = {
  id: string;
  source: string | null;
  source_kind: string | null;
  offer_id: string | number | null;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
  brand_id: string | null;
  brand_id_kind: string | null;
  brand_id_raw: unknown;
  offer_name: string | null;
  partner_display_name: string | null;
  countries: string | null;
  countries_kind: string | null;
  countries_raw: unknown;
  countries_iso: unknown;
  is_global: boolean | null;
  merchant_domains: string[] | null;
  preview_url: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type RawBrandRow = {
  id: string;
  brand_name: string | null;
  logo: string | null;
  logo_raw: unknown;
  is_global: boolean | null;
  default_country: string | null;
  disabled: boolean | null;
  switched_off: unknown;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

const HEX_24 = /^[0-9a-f]{24}$/i;

function absentSet(extra: Record<string, unknown> | null): Set<string> {
  const raw = extra?.__absent_keys;
  return new Set(
    Array.isArray(raw)
      ? raw.filter((v): v is string => typeof v === 'string')
      : [],
  );
}

function assignProjected(
  out: Record<string, unknown>,
  key: string,
  val: unknown,
  nullKeys: Set<string>,
  absentKeys: Set<string>,
): void {
  if (absentKeys.has(key)) return;
  if (val === null || val === undefined) {
    if (nullKeys.has(key)) out[key] = null;
    return;
  }
  out[key] = val;
}

function mapCampaignRow(row: RawOfferCampaignRow): BrandMatchCampaignRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const absentKeys = absentSet(row.extra);
  const out: BrandMatchCampaignRow = { _id: row.id.toLowerCase() };

  assignProjected(
    out,
    'source',
    row.source_kind === 'null' ? null : row.source,
    nullKeys,
    absentKeys,
  );
  assignProjected(
    out,
    'offer_id',
    row.offer_id_kind === 'string'
      ? row.offer_id_raw
      : row.offer_id === null
        ? null
        : Number(row.offer_id),
    nullKeys,
    absentKeys,
  );
  assignProjected(
    out,
    'brand_id',
    row.brand_id_kind === 'string' ? row.brand_id_raw : row.brand_id,
    nullKeys,
    absentKeys,
  );
  assignProjected(out, 'offer_name', row.offer_name, nullKeys, absentKeys);
  assignProjected(
    out,
    'partner_display_name',
    row.partner_display_name,
    nullKeys,
    absentKeys,
  );
  assignProjected(
    out,
    'countries',
    row.countries_kind === 'other' || row.countries_kind === 'array'
      ? row.countries_raw
      : row.countries,
    nullKeys,
    absentKeys,
  );
  assignProjected(
    out,
    'countries_iso',
    row.countries_iso,
    nullKeys,
    absentKeys,
  );
  assignProjected(out, 'is_global', row.is_global, nullKeys, absentKeys);
  assignProjected(
    out,
    'merchant_domains',
    row.merchant_domains,
    nullKeys,
    absentKeys,
  );
  assignProjected(out, 'preview_url', row.preview_url, nullKeys, absentKeys);
  return out;
}

function mapProgrammeRow(row: RawOfferCampaignRow): BrandMatchProgrammeRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const absentKeys = absentSet(row.extra);
  const out: BrandMatchProgrammeRow = { _id: row.id.toLowerCase() };

  assignProjected(
    out,
    'brand_id',
    row.brand_id_kind === 'string' ? row.brand_id_raw : row.brand_id,
    nullKeys,
    absentKeys,
  );
  assignProjected(
    out,
    'source',
    row.source_kind === 'null' ? null : row.source,
    nullKeys,
    absentKeys,
  );
  assignProjected(
    out,
    'countries',
    row.countries_kind === 'other' || row.countries_kind === 'array'
      ? row.countries_raw
      : row.countries,
    nullKeys,
    absentKeys,
  );
  assignProjected(
    out,
    'countries_iso',
    row.countries_iso,
    nullKeys,
    absentKeys,
  );
  assignProjected(out, 'is_global', row.is_global, nullKeys, absentKeys);
  assignProjected(
    out,
    'merchant_domains',
    row.merchant_domains,
    nullKeys,
    absentKeys,
  );
  assignProjected(out, 'preview_url', row.preview_url, nullKeys, absentKeys);
  return out;
}

function mapSwitchedOff(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.at === 'string') {
    const parsed = new Date(obj.at);
    if (!Number.isNaN(parsed.getTime())) {
      return { ...obj, at: parsed };
    }
  }
  return raw;
}

function mapBrandRow(row: RawBrandRow): BrandMatchBrandRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const absentKeys = absentSet(row.extra);
  const out: Record<string, unknown> = { _id: row.id.toLowerCase() };

  assignProjected(out, 'brand_name', row.brand_name, nullKeys, absentKeys);
  assignProjected(
    out,
    'logo',
    row.logo_raw !== null && row.logo_raw !== undefined
      ? row.logo_raw
      : row.logo,
    nullKeys,
    absentKeys,
  );
  assignProjected(out, 'is_global', row.is_global, nullKeys, absentKeys);
  assignProjected(
    out,
    'default_country',
    row.default_country,
    nullKeys,
    absentKeys,
  );
  assignProjected(out, 'disabled', row.disabled, nullKeys, absentKeys);
  assignProjected(
    out,
    'switched_off',
    mapSwitchedOff(row.switched_off),
    nullKeys,
    absentKeys,
  );
  return out as BrandMatchBrandRow;
}

/**
 * Direct-`pg` implementation of {@link BrandMatchPort} over `offers` and `brands`.
 */
@Injectable()
export class PostgresBrandMatchAdapter extends BrandMatchPort {
  private readonly offersTable;
  private readonly brandsTable;

  constructor(
    private readonly connection: PgConnection,
    options: PostgresBrandMatchOptions = {},
  ) {
    super();
    this.offersTable = pgTable('offers', options.schema);
    this.brandsTable = pgTable('brands', options.schema);
  }

  async findCampaignRows(
    partner: string,
    campaignId: number,
  ): Promise<BrandMatchCampaignRow[]> {
    const safePartner = requireTrimmedString(partner, 100, 'partner');
    const safeCampaignId = requireFiniteNumber(campaignId, 'campaign id');
    const exec = resolvePgExecutor(this.connection);
    const sourceFilter =
      safePartner === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${safePartner}`;
    const rows = await exec.query<RawOfferCampaignRow>(pgSql`
      SELECT
        id, source, source_kind, offer_id::text AS offer_id, offer_id_kind, offer_id_raw,
        brand_id, brand_id_kind, brand_id_raw, offer_name, partner_display_name,
        countries, countries_kind, countries_raw, countries_iso, is_global,
        merchant_domains, preview_url, stored_null_keys, extra
      FROM ${this.offersTable}
      WHERE ${sourceFilter}
        AND offer_id = ${safeCampaignId}
        AND (offer_id_kind IS NULL OR offer_id_kind = 'number')
      LIMIT 2
    `);
    return rows.map(mapCampaignRow);
  }

  async findBrandsByName(key: string): Promise<BrandMatchBrandRow[][]> {
    if (typeof key !== 'string') {
      throw new BadRequestException(
        'The brand name key you provided is not valid.',
      );
    }
    const patterns = brandNameReadPatterns(key);
    if (!patterns) return [];
    const exec = resolvePgExecutor(this.connection);
    const rows = await exec.query<RawBrandRow>(pgSql`
      SELECT
        id, brand_name, logo, logo_raw, is_global, default_country,
        disabled, switched_off, stored_null_keys, extra
      FROM ${this.brandsTable}
      WHERE (
        disabled = false
        OR (disabled = true AND jsonb_typeof(switched_off) = 'object')
      )
      ORDER BY brand_name COLLATE "C" ASC NULLS FIRST, id COLLATE "C" ASC
    `);
    const sameRegex = new RegExp(patterns.same, 'iu');
    const closeRegex = new RegExp(patterns.close, 'iu');
    const sameMatched: BrandMatchBrandRow[] = [];
    const closeMatched: BrandMatchBrandRow[] = [];
    for (const row of rows) {
      if (typeof row.brand_name !== 'string') continue;
      if (
        sameMatched.length < BRAND_MATCH_SAME_NAME_READ_LIMIT &&
        sameRegex.test(row.brand_name)
      ) {
        sameMatched.push(mapBrandRow(row));
      }
      if (
        closeMatched.length < BRAND_MATCH_CLOSE_NAME_READ_LIMIT &&
        closeRegex.test(row.brand_name)
      ) {
        closeMatched.push(mapBrandRow(row));
      }
      if (
        sameMatched.length >= BRAND_MATCH_SAME_NAME_READ_LIMIT &&
        closeMatched.length >= BRAND_MATCH_CLOSE_NAME_READ_LIMIT
      ) {
        break;
      }
    }
    return [sameMatched, closeMatched];
  }

  async findProgrammesOfBrands(
    brandIds: readonly unknown[],
  ): Promise<BrandMatchProgrammeRow[]> {
    if (!Array.isArray(brandIds)) {
      throw new BadRequestException(
        'The brand ids you provided are not valid.',
      );
    }
    const hexes: string[] = [];
    for (const id of brandIds) {
      if (id instanceof Types.ObjectId) {
        hexes.push(id.toHexString().toLowerCase());
      } else if (typeof id === 'string') {
        if (HEX_24.test(id)) hexes.push(id.toLowerCase());
      } else {
        throw new BadRequestException(
          'The brand id you provided is not valid.',
        );
      }
    }
    if (hexes.length === 0) return [];
    const exec = resolvePgExecutor(this.connection);
    const rows = await exec.query<RawOfferCampaignRow>(pgSql`
      SELECT
        id, brand_id, brand_id_kind, brand_id_raw, source, source_kind,
        countries, countries_kind, countries_raw, countries_iso, is_global,
        merchant_domains, preview_url, stored_null_keys, extra
      FROM ${this.offersTable}
      WHERE brand_id = ANY(${hexes}::text[])
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map(mapProgrammeRow);
  }
}
