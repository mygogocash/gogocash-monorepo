import { Injectable } from '@nestjs/common';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from 'src/admin/summary/admin-v2-summary';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { countryIsoInTokens } from 'src/utils/country';

import {
  OfferCatalogueReadPort,
  type MemberLinkRow,
  type MemberLinksPage,
  type OfferCatalogueRow,
  type OfferCategoryRef,
} from './offer-catalogue-read.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const PUBLIC_LIST_COLUMNS = pgRaw(
  `id, offer_id, merchant_id, source, offer_name, offer_name_display,
   lookup_value, categories, countries, countries_kind, countries_raw,
   is_global, is_platform, offer_display_tags, commission_store, product_type,
   logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile,
   logo_asset, banner_asset, extra_store, disabled, status, brand_id,
   upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
   upsize_special_commission, upsize_max_cap, upsize_all_product_types,
   upsize_product_types`,
);

const EXTRA_POINT_LIST_COLUMNS = pgRaw(
  `id, offer_id, merchant_id, source, offer_name, offer_name_display,
   lookup_value, categories, countries, countries_kind, countries_raw,
   is_global, is_platform, offer_display_tags, commission_store, product_type,
   logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile,
   logo_asset, banner_asset, extra_store, disabled, status, brand_id,
   upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
   upsize_special_commission, upsize_max_cap, upsize_all_product_types,
   upsize_product_types, extra_point`,
);

const QUEST_COLUMNS = pgRaw(
  `id, revision_of, revision_number, revision_source_campaign_revision,
   revision_source_config_revision, revision_reason, revision_created_by,
   revision_request_key, revision_payload_hash, publication_status,
   ${utcCol('published_at')}, published_by, publish_request_key,
   publish_payload_hash, blocked_decisions, campaign_revision, config_revision,
   reward_model, quest_type, description_en, description_th,
   hidden_backup_offer_ids, timezone, audience_kind, audience_tier_ids,
   reward_caps_max_awards_per_user, reward_caps_max_referrals_per_user,
   ${utcCol('task_v2_state_frozen_at')}, task_v2_state_frozen_revision,
   task_v2_state_frozen_reason, legacy_payout_reconciliation_status,
   legacy_payout_reconciliation_version, ${utcCol('legacy_payout_reconciled_at')},
   legacy_payout_config_checksum, legacy_payout_resolution_command_key,
   legacy_payout_resolution_plan_checksum, ${utcCol('legacy_payout_resolution_started_at')},
   ${utcCol('legacy_special_point_completed_at')}, legacy_special_point_completed_at_is_null,
   ${utcCol('legacy_rank_payout_completed_at')}, media_command_key,
   media_attempt_token, qa_marker, name, title,
   ${utcCol('start_date')}, start_date_kind, start_date_raw,
   ${utcCol('end_date')}, end_date_kind, end_date_raw,
   status, reward_status, reward_distribution_mode, reward_distribution_delay_days,
   ${utcCol('reward_distribution_scheduled_at')}, facebook_post, facebook_page, line,
   banner_en, banner_th, sub_banner_en, sub_banner_th, sub_banner_right_en,
   sub_banner_right_th, card_banner_en, card_banner_th, banner_assets,
   tasks, rewards, provisional_scoring_policy, provisional_scoring_state,
   provisional_scoring_projection_version,
   ${utcCol('provisional_scoring_window_start_at')},
   ${utcCol('provisional_scoring_window_end_exclusive_at')},
   provisional_scoring_window_end_exclusive_at_is_null,
   ${utcCol('provisional_scoring_arrival_grace_end_at')},
   ${utcCol('provisional_scoring_frozen_at')},
   provisional_scoring_frozen_at_is_null,
   provisional_scoring_economics_epoch, extra,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const DEEPLINK_COLUMNS = pgRaw(
  `id, offer_id, offer_id_text, offer_id_kind, merchant_id,
   user_id, user_id_kind, deeplink,
   click_date, click_date_kind, click_date_scalar,
   source, source_kind, source_number,
   destination_url, destination_url_kind,
   destination_hash, destination_hash_kind, destination_hash_number,
   share, extra, version,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const OFFER_NUMERIC_KEYS = new Set([
  'offer_id',
  'merchant_id',
  'commission_store',
  'extra_point',
  'upsize_special_commission',
  'upsize_max_cap',
]);

const QUEST_DATE_KEYS = new Set([
  'published_at',
  'task_v2_state_frozen_at',
  'legacy_payout_reconciled_at',
  'legacy_payout_resolution_started_at',
  'legacy_special_point_completed_at',
  'legacy_rank_payout_completed_at',
  'start_date',
  'end_date',
  'reward_distribution_scheduled_at',
  'provisional_scoring_window_start_at',
  'provisional_scoring_window_end_exclusive_at',
  'provisional_scoring_arrival_grace_end_at',
  'provisional_scoring_frozen_at',
]);

function activeOfferPredicate(): PgSqlFragment {
  return pgSql`disabled IS NOT TRUE
    AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
    AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
    AND cashback_allowed IS NOT FALSE`;
}

function countriesIsoAnyPredicate(tokens: readonly string[]): PgSqlFragment {
  return pgSql`(countries_iso IS NOT NULL
    AND jsonb_typeof(countries_iso) = 'array'
    AND jsonb_exists_any(countries_iso, ${[...tokens]}::text[]))`;
}

function decodeOfferRow(raw: Record<string, unknown>): OfferCatalogueRow {
  const row: Record<string, unknown> = { _id: raw.id };
  const hasCountriesRaw =
    raw.countries_kind === 'array' || raw.countries_kind === 'json';

  for (const [key, value] of Object.entries(raw)) {
    if (key === 'id' || key === 'countries_kind' || key === 'countries_raw') {
      continue;
    }
    if (key === 'countries') {
      if (
        hasCountriesRaw &&
        raw.countries_raw !== null &&
        raw.countries_raw !== undefined
      ) {
        row.countries = raw.countries_raw;
      } else if (value !== null && value !== undefined) {
        row.countries = value;
      }
      continue;
    }
    if (value === null || value === undefined) continue;
    if (OFFER_NUMERIC_KEYS.has(key)) {
      row[key] = typeof value === 'number' ? value : Number(value);
      continue;
    }
    row[key] = value;
  }
  return row;
}

function decodeQuestRow(raw: Record<string, unknown>): OfferCatalogueRow {
  const row: Record<string, unknown> = { _id: raw.id };
  for (const [key, value] of Object.entries(raw)) {
    if (
      key === 'id' ||
      key === 'start_date_kind' ||
      key === 'start_date_raw' ||
      key === 'end_date_kind' ||
      key === 'end_date_raw' ||
      key === 'legacy_special_point_completed_at_is_null' ||
      key === 'provisional_scoring_window_end_exclusive_at_is_null' ||
      key === 'provisional_scoring_frozen_at_is_null'
    ) {
      continue;
    }
    if (key === 'extra') {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        Object.assign(row, value as Record<string, unknown>);
      }
      continue;
    }
    if (key === 'created_at' || key === 'updated_at') {
      if (value !== null && value !== undefined) {
        row[key === 'created_at' ? 'createdAt' : 'updatedAt'] = new Date(
          String(value),
        );
      }
      continue;
    }
    if (QUEST_DATE_KEYS.has(key)) {
      if (value !== null && value !== undefined) {
        row[key] = new Date(String(value));
      } else if (
        (key === 'start_date' && raw.start_date_kind === 'null') ||
        (key === 'end_date' && raw.end_date_kind === 'null')
      ) {
        row[key] = null;
      } else if (
        key === 'start_date' &&
        raw.start_date_raw !== null &&
        raw.start_date_raw !== undefined
      ) {
        row.start_date = raw.start_date_raw;
      } else if (
        key === 'end_date' &&
        raw.end_date_raw !== null &&
        raw.end_date_raw !== undefined
      ) {
        row.end_date = raw.end_date_raw;
      }
      continue;
    }
    if (value === null || value === undefined) continue;
    row[key] = value;
  }
  return row;
}

function decodeDeeplinkRow(raw: Record<string, unknown>): MemberLinkRow {
  const row: Record<string, unknown> = { _id: raw.id };
  if (raw.user_id_kind === 'null') row.user_id = null;
  else if (raw.user_id !== null && raw.user_id !== undefined) {
    row.user_id = raw.user_id;
  }

  if (raw.offer_id_kind === 'null') row.offer_id = null;
  else if (raw.offer_id !== null && raw.offer_id !== undefined) {
    row.offer_id = Number(raw.offer_id);
  } else if (raw.offer_id_text !== null && raw.offer_id_text !== undefined) {
    row.offer_id = raw.offer_id_text;
  }

  if (raw.merchant_id !== null && raw.merchant_id !== undefined) {
    row.merchant_id = Number(raw.merchant_id);
  }
  if (raw.deeplink !== null && raw.deeplink !== undefined) {
    row.deeplink = raw.deeplink;
  }

  if (raw.click_date_kind === 'array' && Array.isArray(raw.click_date)) {
    row.click_date = raw.click_date.map((d) => new Date(String(d)));
  } else if (raw.click_date_kind === 'null') {
    row.click_date = null;
  } else if (raw.click_date_kind === 'date' && raw.click_date_scalar !== null) {
    row.click_date = new Date(String(raw.click_date_scalar));
  } else if (raw.click_date_kind === 'text' && raw.click_date_scalar !== null) {
    row.click_date = raw.click_date_scalar;
  }

  if (raw.source_kind === 'null') row.source = null;
  else if (raw.source_kind === 'number' && raw.source_number !== null) {
    row.source = Number(raw.source_number);
  } else if (raw.source !== null && raw.source !== undefined) {
    row.source = raw.source;
  }

  if (raw.destination_url_kind === 'null') row.destination_url = null;
  else if (raw.destination_url !== null && raw.destination_url !== undefined) {
    row.destination_url = raw.destination_url;
  }

  if (raw.destination_hash_kind === 'null') row.destination_hash = null;
  else if (
    raw.destination_hash_kind === 'number' &&
    raw.destination_hash_number !== null
  ) {
    row.destination_hash = Number(raw.destination_hash_number);
  } else if (
    raw.destination_hash !== null &&
    raw.destination_hash !== undefined
  ) {
    row.destination_hash = raw.destination_hash;
  }

  if (raw.share !== null && raw.share !== undefined) row.share = raw.share;
  if (
    raw.extra !== null &&
    typeof raw.extra === 'object' &&
    !Array.isArray(raw.extra)
  ) {
    Object.assign(row, raw.extra as Record<string, unknown>);
  }
  if (raw.created_at !== null && raw.created_at !== undefined) {
    row.createdAt = new Date(String(raw.created_at));
  }
  if (raw.updated_at !== null && raw.updated_at !== undefined) {
    row.updatedAt = new Date(String(raw.updated_at));
  }
  if (raw.version !== null && raw.version !== undefined) {
    row.__v = Number(raw.version);
  }
  return row as MemberLinkRow;
}

/**
 * `OfferCatalogueReadPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `offers` (`0033`), `quests` (`0030`), and `deeplinks` (`0027`)
 * plus `0055`/`0056` markers.
 */
@Injectable()
export class PostgresOfferCatalogueReadAdapter extends OfferCatalogueReadPort {
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly questsTable: PgRawSql;
  private readonly deeplinksTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.offersTable = pgTable('offers', schema);
    this.questsTable = pgTable('quests', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
  }

  async findExtraStoreOffers(): Promise<OfferCatalogueRow[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${PUBLIC_LIST_COLUMNS}
            FROM ${this.offersTable}
            WHERE ${activeOfferPredicate()}
              AND extra_store IS TRUE
            ORDER BY extra_store_sort ASC NULLS FIRST`,
    );
    return rows.map(decodeOfferRow);
  }

  async findClaimBrandOffers(
    country: string | undefined,
  ): Promise<OfferCatalogueRow[]> {
    const tokens = countryIsoInTokens(country);
    const whereClause = tokens
      ? pgSql`(is_global IS TRUE OR ${countriesIsoAnyPredicate(tokens)})`
      : pgSql`TRUE`;
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT id, offer_name_display, offer_name, disabled, status, brand_id
            FROM ${this.offersTable}
            WHERE ${whereClause}
            ORDER BY offer_name_display COLLATE "C" ASC NULLS FIRST,
                     offer_name COLLATE "C" ASC NULLS FIRST`,
    );
    return rows.map(decodeOfferRow);
  }

  async findLiveOffersByIds(
    ids: readonly string[],
  ): Promise<OfferCatalogueRow[]> {
    if (ids.length === 0) return [];
    const hexIds = ids.map((id) => {
      if (!OBJECT_ID_HEX.test(id)) {
        throw new Error(`Invalid offer id: ${id}`);
      }
      return id.toLowerCase();
    });
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${PUBLIC_LIST_COLUMNS}
            FROM ${this.offersTable}
            WHERE id = ANY(${hexIds}::text[])
              AND ${activeOfferPredicate()}`,
    );
    return rows.map(decodeOfferRow);
  }

  async findLegacyExtraPointOffers(): Promise<OfferCatalogueRow[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${EXTRA_POINT_LIST_COLUMNS}
            FROM ${this.offersTable}
            WHERE extra_point > 1
              AND ${activeOfferPredicate()}
            ORDER BY extra_point DESC, offer_name COLLATE "C" ASC NULLS FIRST`,
    );
    return rows.map(decodeOfferRow);
  }

  async countLiveBrandsInCategory(categoryName: string): Promise<number> {
    const lower = categoryName.toLowerCase();
    const row = await this.db.runWithStatementTimeout(
      `${ADMIN_V2_SUMMARY_MAX_TIME_MS}ms`,
      (tx: PgQueryExecutor) =>
        tx.queryOne<{ total: number | string }>(
          pgSql`SELECT count(*)::int AS total
                FROM ${this.offersTable}
                WHERE ${activeOfferPredicate()}
                  AND (
                    strpos(lower(coalesce(categories, '')), ${lower}) > 0
                    OR (
                      offer_display_tags IS NOT NULL
                      AND jsonb_typeof(offer_display_tags) = 'object'
                      AND jsonb_typeof(offer_display_tags -> 'brand_category_enabled') = 'boolean'
                      AND (offer_display_tags ->> 'brand_category_enabled') = 'true'
                      AND strpos(lower(coalesce(offer_display_tags ->> 'brand_category_label', '')), ${lower}) > 0
                    )
                  )`,
        ),
    );
    return Number(row?.total ?? 0);
  }

  async countTermsBrandsOfCategory(
    category: OfferCategoryRef,
  ): Promise<number> {
    const trimmedLower = category.name.trim().toLowerCase();
    const row = await this.db.runWithStatementTimeout(
      `${ADMIN_V2_SUMMARY_MAX_TIME_MS}ms`,
      (tx: PgQueryExecutor) =>
        tx.queryOne<{ total: number | string }>(
          pgSql`SELECT count(*)::int AS total
                FROM ${this.offersTable}
                WHERE ${activeOfferPredicate()}
                  AND (
                    policy_category_id = ${category.id}
                    OR (
                      (policy_category_id IS NULL OR policy_category_id = '')
                      AND (
                        (
                          offer_display_tags IS NOT NULL
                          AND jsonb_typeof(offer_display_tags) = 'object'
                          AND jsonb_typeof(offer_display_tags -> 'brand_category_label') = 'string'
                          AND lower(btrim(offer_display_tags ->> 'brand_category_label', E' \\t\\r\\n\\v\\f')) = ${trimmedLower}
                        )
                        OR (
                          (
                            offer_display_tags IS NULL
                            OR jsonb_typeof(offer_display_tags) <> 'object'
                            OR jsonb_typeof(offer_display_tags -> 'brand_category_label') <> 'string'
                            OR btrim(offer_display_tags ->> 'brand_category_label', E' \\t\\r\\n\\v\\f') = ''
                          )
                          AND categories IS NOT NULL
                          AND lower(btrim(categories, E' \\t\\r\\n\\v\\f')) = ${trimmedLower}
                        )
                      )
                    )
                  )`,
        ),
    );
    return Number(row?.total ?? 0);
  }

  async findNamesByProviderOfferIds(
    offerIds: readonly number[],
  ): Promise<OfferCatalogueRow[]> {
    if (offerIds.length === 0) return [];
    const numericIds = offerIds
      .filter((id) => Number.isSafeInteger(id))
      .map((id) => String(id));
    if (numericIds.length === 0) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT id, offer_id, offer_name, source
            FROM ${this.offersTable}
            WHERE offer_id = ANY(${numericIds}::bigint[])`,
    );
    return rows.map(decodeOfferRow);
  }

  async findCurrentGgqQuest(now: Date): Promise<OfferCatalogueRow | null> {
    const nowIso = now.toISOString();
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT ${QUEST_COLUMNS}
            FROM ${this.questsTable}
            WHERE (quest_type = 'ggq' OR quest_type IS NULL)
              AND (publication_status IS NULL OR publication_status <> 'draft')
              AND (status IS NULL OR status <> 'close')
              AND (start_date IS NULL OR start_date <= ${nowIso}::timestamptz)
              AND (end_date IS NULL OR end_date >= ${nowIso}::timestamptz)
            ORDER BY start_date DESC NULLS LAST, id COLLATE "C" DESC
            LIMIT 1`,
    );
    return row ? decodeQuestRow(row) : null;
  }

  async findMemberLinks(
    memberId: string,
    page: MemberLinksPage,
  ): Promise<MemberLinkRow[]> {
    if (!OBJECT_ID_HEX.test(memberId)) {
      throw new Error(`Invalid memberId: ${memberId}`);
    }
    const safeSkip = Math.max(0, Math.trunc(page.skip));
    const safeLimit = Math.max(0, Math.trunc(page.limit));
    if (safeLimit === 0) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${DEEPLINK_COLUMNS}
            FROM ${this.deeplinksTable}
            WHERE user_id = ${memberId.toLowerCase()}
            ORDER BY id COLLATE "C" DESC
            OFFSET ${safeSkip}
            LIMIT ${safeLimit}`,
    );
    return rows.map(decodeDeeplinkRow);
  }
}
