import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type { ShopMarketplace } from 'src/admin/shop-links/shop-link.rules';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  ShopLinksMemberPort,
  type ShopLinksProgrammeRow,
  type ShopLinksShopRow,
} from './shop-links-member.port';

const MEMBER_SHOP_LINKS_LIMIT = 50;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

export interface PostgresShopLinksMemberAdapterOptions {
  readonly schema?: string;
}

type PgProgrammeRow = {
  id: string;
  source: string | null;
  offer_id: string | number | bigint | null;
  merchant_id: string | number | bigint | null;
  offer_name: string | null;
  offer_name_display: string | null;
  countries: string | null;
  countries_iso: unknown;
  is_global: boolean | null;
  merchant_domains: string[] | null;
  disabled: boolean | null;
  status: string | null;
  partner_availability: string | null;
  cashback_allowed: boolean | null;
  stored_null_keys: string[] | null;
};

type PgShopLinkRow = {
  id: string;
  shop_name: string | null;
  marketplace: string | null;
  country: string | null;
  shop_url: string | null;
  logo_url: string | null;
  extra: Record<string, unknown> | null;
};

function toNumberId(value: string | number | bigint): number {
  return typeof value === 'number' ? value : Number(value);
}

function mapProgrammeRow(row: PgProgrammeRow): ShopLinksProgrammeRow {
  const storedNulls = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  const assign = (field: string, value: unknown) => {
    if (value !== null && value !== undefined) {
      out[field] = value;
    } else if (storedNulls.has(field)) {
      out[field] = null;
    }
  };

  assign('source', row.source);
  assign('offer_id', row.offer_id === null ? null : toNumberId(row.offer_id));
  assign(
    'merchant_id',
    row.merchant_id === null ? null : toNumberId(row.merchant_id),
  );
  assign('offer_name', row.offer_name);
  assign('offer_name_display', row.offer_name_display);
  assign('countries', row.countries);
  assign('countries_iso', row.countries_iso);
  assign('is_global', row.is_global);
  assign('merchant_domains', row.merchant_domains);
  assign('disabled', row.disabled);
  assign('status', row.status);
  assign('partner_availability', row.partner_availability);
  assign('cashback_allowed', row.cashback_allowed);

  return out as ShopLinksProgrammeRow;
}

function mapShopRow(row: PgShopLinkRow): ShopLinksShopRow {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.shop_name !== null) out.shop_name = row.shop_name;
  if (row.marketplace !== null) {
    out.marketplace = row.marketplace as ShopMarketplace;
  }
  if (row.country !== null) out.country = row.country;
  if (row.shop_url !== null) out.shop_url = row.shop_url;
  if (row.logo_url !== null) {
    out.logo_url = row.logo_url;
  } else if (
    row.extra &&
    typeof row.extra === 'object' &&
    row.extra.__logo_url_null === true
  ) {
    out.logo_url = null;
  }
  return out as ShopLinksShopRow;
}

function encodeOfferIdMatch(offerId: unknown): {
  readonly value: string;
  readonly kind: 'objectid' | 'string';
} | null {
  if (offerId instanceof Types.ObjectId) {
    return { value: offerId.toHexString().toLowerCase(), kind: 'objectid' };
  }
  if (typeof offerId === 'string') {
    return { value: offerId, kind: 'string' };
  }
  if (
    typeof offerId === 'object' &&
    offerId !== null &&
    'toHexString' in offerId &&
    typeof (offerId as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const hex = (offerId as { toHexString: () => unknown }).toHexString();
    if (typeof hex === 'string' && OBJECT_ID_HEX.test(hex)) {
      return { value: hex.toLowerCase(), kind: 'objectid' };
    }
  }
  return null;
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link ShopLinksMemberPort} backed by
 * `offers` (`0033_offers.sql`, `0043`, `0055`, `0056`) and `shop_links`
 * (`0053_admin_session_invite_credit_merge_sub_shoplink_tables.sql`).
 */
@Injectable()
export class PostgresShopLinksMemberAdapter extends ShopLinksMemberPort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;
  private readonly shopLinksTable: PgRawSql;

  constructor(
    @Optional()
    @Inject(POSTGRES_POOL)
    pool: PgConnection | Pool,
    options: PostgresShopLinksMemberAdapterOptions = {},
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.offersTable = pgTable('offers', options.schema);
    this.shopLinksTable = pgTable('shop_links', options.schema);
  }

  async findLiveProgramme(query: {
    source: string;
    offer_id: number;
    merchant_id: number;
  }): Promise<ShopLinksProgrammeRow | null> {
    const sourcePredicate =
      query.source === 'involve'
        ? pgSql`(
            o.source = 'involve'
            OR (
              o.source IS NULL
              AND (o.source_kind IS NULL OR o.source_kind = 'absent')
            )
          )`
        : pgSql`o.source = ${query.source}`;

    const offerIdMatch = Number.isSafeInteger(query.offer_id)
      ? pgSql`o.offer_id = ${String(query.offer_id)}::bigint`
      : pgSql`FALSE`;
    const merchantIdMatch = Number.isSafeInteger(query.merchant_id)
      ? pgSql`o.merchant_id = ${String(query.merchant_id)}::bigint`
      : pgSql`FALSE`;

    const row = await this.db.queryOne<PgProgrammeRow>(pgSql`
      SELECT
        o.id,
        o.source,
        o.offer_id,
        o.merchant_id,
        o.offer_name,
        o.offer_name_display,
        o.countries,
        o.countries_iso,
        o.is_global,
        o.merchant_domains,
        o.disabled,
        o.status,
        o.partner_availability,
        o.cashback_allowed,
        o.stored_null_keys
      FROM ${this.offersTable} AS o
      WHERE ${sourcePredicate}
        AND ${offerIdMatch}
        AND ${merchantIdMatch}
        AND o.disabled IS DISTINCT FROM TRUE
        AND (o.status IS NULL OR o.status NOT IN ('pending_review', 'rejected'))
        AND (o.partner_availability IS NULL OR o.partner_availability <> 'unavailable')
        AND o.cashback_allowed IS DISTINCT FROM FALSE
      ORDER BY o.seq ASC NULLS LAST, o.id ASC
      LIMIT 1
    `);

    return row ? mapProgrammeRow(row) : null;
  }

  async findEnabledShops(offerId: unknown): Promise<ShopLinksShopRow[]> {
    const encoded = encodeOfferIdMatch(offerId);
    const idPredicate = encoded
      ? encoded.kind === 'objectid'
        ? pgSql`s.offer_id = ${encoded.value} AND (s.offer_id_kind IS NULL OR s.offer_id_kind = 'objectid')`
        : pgSql`s.offer_id = ${encoded.value} AND (s.offer_id_kind IS NULL OR s.offer_id_kind = 'string')`
      : pgSql`FALSE`;

    const rows = await this.db.query<PgShopLinkRow>(pgSql`
      SELECT
        s.id,
        s.shop_name,
        s.marketplace,
        s.country,
        s.shop_url,
        s.logo_url,
        s.extra
      FROM ${this.shopLinksTable} AS s
      WHERE ${idPredicate}
        AND s.enabled IS TRUE
      ORDER BY s.shop_name COLLATE "C" ASC, s.id COLLATE "C" ASC
      LIMIT ${MEMBER_SHOP_LINKS_LIMIT}
    `);

    return rows.map(mapShopRow);
  }
}
