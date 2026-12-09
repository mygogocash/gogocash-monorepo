import {
  isValidObjectIdHex,
  normalizeObjectIdHex,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  FindCampaignPort,
  type FindCampaignBrandRow,
  type FindCampaignRow,
} from './find-campaign.port';
import { trackingLinkHostPattern } from './tracking-link-match';

const OFFERS_TABLE = 'offers';
const BRANDS_TABLE = 'brands';
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type PartnerOfferSqlRow = {
  id: string;
  offer_id: string | number | null;
  offer_name: string | null;
  partner_display_name: string | null;
  commissions: unknown;
  countries: string | null;
  tracking_days: string | number | null;
  confirm_days: string | number | null;
  validation_terms: string | number | null;
  payment_terms: string | number | null;
  partner_description: string | null;
  description: string | null;
  source: string | null;
  tracking_link: string | null;
  commission_tracking: string | null;
  max_cap: string | number | null;
  currency: string | null;
  categories: string | null;
  brand_id: string | null;
  offer_name_display: string | null;
  countries_iso: unknown;
  is_global: boolean | null;
  extra: unknown;
};

type ManualHolderSqlRow = {
  id: string;
  brand_id: string | null;
  offer_name: string | null;
  offer_name_display: string | null;
  countries: string | null;
  countries_iso: unknown;
  is_global: boolean | null;
  tracking_link: string | null;
  extra: unknown;
};

type BrandSqlRow = {
  id: string;
  brand_name: string | null;
  disabled: boolean | null;
  switched_off: unknown;
  extra: unknown;
};

function reviveDates(value: unknown): unknown {
  if (typeof value === 'string' && TIMESTAMP_PATTERN.test(value)) {
    return new Date(value);
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(reviveDates);
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, reviveDates(v)]),
  );
}

function extraOf(extra: unknown): Record<string, unknown> {
  return extra && typeof extra === 'object' && !Array.isArray(extra)
    ? (extra as Record<string, unknown>)
    : {};
}

function nullFieldsOf(extra: Record<string, unknown>): Set<string> {
  const raw = extra._pg_null_fields;
  return Array.isArray(raw)
    ? new Set(raw.filter((v): v is string => typeof v === 'string'))
    : new Set();
}

function assignOptional(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
  nullFields: Set<string>,
): void {
  if (value !== null && value !== undefined) {
    out[key] = value;
  } else if (nullFields.has(key)) {
    out[key] = null;
  }
}

function mapPartnerRow(row: PartnerOfferSqlRow): FindCampaignRow {
  const extra = extraOf(row.extra);
  const nullFields = nullFieldsOf(extra);
  const out: Record<string, unknown> = { _id: row.id };

  assignOptional(
    out,
    'offer_id',
    row.offer_id !== null ? Number(row.offer_id) : null,
    nullFields,
  );
  assignOptional(out, 'offer_name', row.offer_name, nullFields);
  assignOptional(
    out,
    'partner_display_name',
    row.partner_display_name,
    nullFields,
  );
  assignOptional(
    out,
    'commissions',
    row.commissions !== null ? reviveDates(row.commissions) : null,
    nullFields,
  );
  assignOptional(out, 'countries', row.countries, nullFields);
  assignOptional(
    out,
    'tracking_days',
    row.tracking_days !== null ? Number(row.tracking_days) : null,
    nullFields,
  );
  assignOptional(
    out,
    'confirm_days',
    row.confirm_days !== null ? Number(row.confirm_days) : null,
    nullFields,
  );
  assignOptional(
    out,
    'validation_terms',
    row.validation_terms !== null ? Number(row.validation_terms) : null,
    nullFields,
  );
  assignOptional(
    out,
    'payment_terms',
    row.payment_terms !== null ? Number(row.payment_terms) : null,
    nullFields,
  );
  assignOptional(
    out,
    'partner_description',
    row.partner_description,
    nullFields,
  );
  assignOptional(out, 'description', row.description, nullFields);
  if (extra._pg_source_is_null === true) {
    out.source = null;
  } else {
    assignOptional(out, 'source', row.source, nullFields);
  }
  assignOptional(out, 'tracking_link', row.tracking_link, nullFields);
  assignOptional(
    out,
    'commission_tracking',
    row.commission_tracking,
    nullFields,
  );
  assignOptional(
    out,
    'max_cap',
    row.max_cap !== null ? Number(row.max_cap) : null,
    nullFields,
  );
  assignOptional(out, 'currency', row.currency, nullFields);
  assignOptional(out, 'categories', row.categories, nullFields);
  assignOptional(out, 'brand_id', row.brand_id, nullFields);
  assignOptional(out, 'offer_name_display', row.offer_name_display, nullFields);
  assignOptional(
    out,
    'countries_iso',
    row.countries_iso !== null ? reviveDates(row.countries_iso) : null,
    nullFields,
  );
  assignOptional(out, 'is_global', row.is_global, nullFields);

  return out;
}

function mapManualRow(row: ManualHolderSqlRow): FindCampaignRow {
  const extra = extraOf(row.extra);
  const nullFields = nullFieldsOf(extra);
  const out: Record<string, unknown> = { _id: row.id };

  assignOptional(out, 'brand_id', row.brand_id, nullFields);
  assignOptional(out, 'offer_name', row.offer_name, nullFields);
  assignOptional(out, 'offer_name_display', row.offer_name_display, nullFields);
  assignOptional(out, 'countries', row.countries, nullFields);
  assignOptional(
    out,
    'countries_iso',
    row.countries_iso !== null ? reviveDates(row.countries_iso) : null,
    nullFields,
  );
  assignOptional(out, 'is_global', row.is_global, nullFields);
  assignOptional(out, 'tracking_link', row.tracking_link, nullFields);

  return out;
}

/**
 * Direct-pg PostgreSQL adapter for {@link FindCampaignPort}
 * backed by `offers` (`0033` + `0043`) and `brands` (`0032` + `0043`).
 */
export class PostgresFindCampaignAdapter extends FindCampaignPort {
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly brandsTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.offersTable = pgTable(OFFERS_TABLE, schema);
    this.brandsTable = pgTable(BRANDS_TABLE, schema);
  }

  async findPartnerRows(partner: string): Promise<FindCampaignRow[]> {
    const sourceWhere =
      partner === 'involve'
        ? pgSql`(o.source = 'involve' OR o.source IS NULL)`
        : pgSql`o.source = ${partner}`;

    const rows = await this.db.query<PartnerOfferSqlRow>(
      pgSql`SELECT o.id, o.offer_id, o.offer_name, o.partner_display_name,
                   o.commissions, o.countries, o.tracking_days, o.confirm_days,
                   o.validation_terms, o.payment_terms, o.partner_description,
                   o.description, o.source, o.tracking_link,
                   o.commission_tracking, o.max_cap, o.currency, o.categories,
                   o.brand_id, o.offer_name_display, o.countries_iso,
                   o.is_global, o.extra
            FROM ${this.offersTable} o
            WHERE ${sourceWhere}
              AND o.tracking_link IS NOT NULL
              AND o.tracking_link <> ''`,
    );
    return rows.map(mapPartnerRow);
  }

  async findManualHolders(pasted: string): Promise<FindCampaignRow[]> {
    const onHost = trackingLinkHostPattern(pasted);
    if (!onHost) return [];

    const rows = await this.db.query<ManualHolderSqlRow>(
      pgSql`SELECT o.id, o.brand_id, o.offer_name, o.offer_name_display,
                   o.countries, o.countries_iso, o.is_global,
                   o.tracking_link, o.extra
            FROM ${this.offersTable} o
            WHERE o.source = 'manual'
              AND o.brand_id IS NOT NULL
              AND o.tracking_link IS NOT NULL`,
    );
    return rows
      .filter(
        (row) =>
          typeof row.tracking_link === 'string' &&
          onHost.test(row.tracking_link),
      )
      .map(mapManualRow);
  }

  async findBrand(brandId: unknown): Promise<FindCampaignBrandRow | null> {
    if (typeof brandId !== 'string' || !isValidObjectIdHex(brandId)) {
      throw new Error(`Invalid brand id: ${String(brandId)}`);
    }
    const normalized = normalizeObjectIdHex(brandId);
    const row = await this.db.queryOne<BrandSqlRow>(
      pgSql`SELECT id, brand_name, disabled, switched_off, extra
            FROM ${this.brandsTable}
            WHERE id = ${normalized}
              AND COALESCE(extra->>'_pg_id_kind', 'objectid') = 'objectid'
            LIMIT 1`,
    );
    if (!row) return null;

    const extra = extraOf(row.extra);
    const nullFields = nullFieldsOf(extra);
    const out: Record<string, unknown> = { _id: row.id };
    assignOptional(out, 'brand_name', row.brand_name, nullFields);
    assignOptional(out, 'disabled', row.disabled, nullFields);
    assignOptional(
      out,
      'switched_off',
      row.switched_off !== null ? reviveDates(row.switched_off) : null,
      nullFields,
    );
    return out as FindCampaignBrandRow;
  }
}
