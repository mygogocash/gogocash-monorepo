import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';
import type { OfferSource } from 'src/offer/schemas/offer.schema';
import {
  isCashbackLockEnabled,
  lockedCashbackOf,
} from 'src/withdraw/cashback-lock';
import { isManualCatalogConversion } from 'src/withdraw/conversion-offer-identity.util';
import { isFeeExemptConversion } from 'src/withdraw/synthetic-payout-conversion';
import {
  resolveConversionUpsizeMaxCap,
  upsizeMaxCapEnforceFromEnv,
} from 'src/withdraw/upsize-max-cap';
import {
  cappedConversionNet,
  effectiveMaxCap,
  offCapOf,
  purchaseTermsNet,
  storedPurchaseTerms,
} from 'src/withdraw/withdraw-conversion-cap';

import { INVOLVE_SHOP_SOURCE } from '../involve-xtra/schemas/involve-shop.schema';
import { BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD } from './brand-mint-circuit';
import {
  assertObjectIdHex,
  DEEPLINK_SELECT_SQL,
  mapDeeplinkSqlRowToCachedDestination,
  parseIsoDateOrNull,
  utcCol,
  type DeeplinkSqlRow,
} from './involve-deeplink.postgres';
import {
  InvolveReadPort,
  type CachedDestinationRow,
  type DuplicateOfferIdRow,
  type ExactDestinationRead,
  type FeeMaxCapRow,
  type FeeRateRow,
  type LegacyGeneralDestinationRead,
  type LegacyMintOfferRow,
  type ManualOfferRow,
  type MemberConversionRead,
  type MemberConversionRow,
  type MintOfferRow,
  type OfferCategoryRow,
  type XtraOfferRow,
  type XtraShopRead,
  type XtraShopRow,
} from './involve-read.port';

const AFFILIATE_SOURCE = 'involve';

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

class PostgresOfferCashbackAllowedReads extends OfferCashbackAllowedPort {
  constructor(
    private readonly db: PgPoolExecutor,
    private readonly offersTable: PgRawSql,
  ) {
    super();
  }

  async existsFlaggedInvolveProgramme(offerId: number): Promise<boolean> {
    if (!Number.isSafeInteger(offerId)) return false;
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND (source = 'involve' OR source IS NULL)
              AND cashback_allowed = false
            LIMIT 1`,
    );
    return row !== null;
  }

  async distinctInvolveProviderOfferIds(
    offerId: number,
  ): Promise<readonly unknown[]> {
    if (!Number.isSafeInteger(offerId)) return [];
    const rows = await this.db.query<{
      provider_offer_id: string | number | null;
      provider_offer_id_kind: string | null;
      provider_offer_id_raw: unknown;
      stored_null_keys: string[] | null;
    }>(
      pgSql`SELECT provider_offer_id, provider_offer_id_kind, provider_offer_id_raw, stored_null_keys
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND (offer_id_kind IS NULL OR offer_id_kind = 'number')
              AND (source = 'involve' OR source IS NULL)
              AND (source_kind IS NULL OR source_kind = 'string')
              AND (
                provider_offer_id IS NOT NULL
                OR provider_offer_id_kind IS NOT NULL
                OR provider_offer_id_raw IS NOT NULL
                OR 'provider_offer_id' = ANY(COALESCE(stored_null_keys, ARRAY[]::text[]))
              )`,
    );
    const seen = new Map<string, unknown>();
    for (const row of rows) {
      const nullKeys = new Set(row.stored_null_keys ?? []);
      let value: unknown;
      if (
        nullKeys.has('provider_offer_id') ||
        row.provider_offer_id_kind === 'null'
      ) {
        value = null;
      } else if (row.provider_offer_id !== null) {
        value = Number(row.provider_offer_id);
      } else if (
        row.provider_offer_id_kind === 'string' &&
        typeof row.provider_offer_id_raw === 'string'
      ) {
        value = row.provider_offer_id_raw;
      } else if (
        row.provider_offer_id_raw !== null &&
        row.provider_offer_id_raw !== undefined
      ) {
        value = row.provider_offer_id_raw;
      } else {
        continue;
      }
      const key =
        value === null
          ? 'null:null'
          : `${typeof value}:${JSON.stringify(value)}`;
      if (!seen.has(key)) seen.set(key, value);
    }
    return [...seen.values()];
  }

  async existsInvolveProgrammeForbidden(programmeId: number): Promise<boolean> {
    if (!Number.isSafeInteger(programmeId)) return false;
    const idParam = String(programmeId);
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND cashback_allowed = false
              AND (offer_id = ${idParam}::bigint OR provider_offer_id = ${idParam}::bigint)
            LIMIT 1`,
    );
    return row !== null;
  }

  async existsProgrammeForbiddenForSource(
    source: OfferSource,
    offerId: number,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(offerId)) return false;
    const sourceFilter =
      source === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${source}`;
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND ${sourceFilter}
              AND cashback_allowed = false
            LIMIT 1`,
    );
    return row !== null;
  }
}

type ConversionJoinRow = {
  id: string;
  conversion_id: string | number;
  adv_sub1: string | null;
  adv_sub2: string | null;
  adv_sub3: string | null;
  adv_sub4: string | null;
  adv_sub5: string | null;
  aff_sub1: string | null;
  aff_sub2: string | null;
  aff_sub3: string | null;
  aff_sub4: string | null;
  aff_sub5: string | null;
  affiliate_remarks: string | null;
  rejection_reason_type: string | null;
  base_payout: string | number | null;
  bonus_payout: string | number | null;
  conversion_status: string;
  currency: string;
  datetime_conversion: string | null;
  merchant_id: string | number;
  offer_id: string | number;
  offer_name: string;
  payout: string | number;
  sale_amount: string | number;
  add_point: boolean | null;
  source: string | null;
  catalog_offer_id: string | number | null;
  catalog_offer_source: string | null;
  catalog_max_cap: string | number | null;
  catalog_currency: string | null;
  catalog_policy_version: number | null;
  attribution_source: string | null;
  original_currency: string | null;
  quest_synthetic_reward: boolean | null;
  terms_fee_percent: string | number | null;
  terms_max_cap: string | number | null;
  locked_cashback: string | number | null;
  upsize_window_matched: boolean | null;
  upsize_max_cap_snapshot: string | number | null;
  created_at: string | null;
  flag_reason: string | null;
  hold_release: unknown;
  flagged: boolean | null;
  partner_reversal_open_at: string | null;
  raw: unknown;
  partner_status: string | null;
  partner_paid_at: string | null;
  partner_approved_at: string | null;
  extra: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  joined_offer_name: string | null;
  joined_offer_name_display: string | null;
  joined_offer_max_cap: string | number | null;
  upsize_max_cap: string | number | null;
  upsize_start_date: string | null;
  upsize_end_date: string | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
};

/**
 * `InvolveReadPort` on PostgreSQL via direct `pg` (`pg-sql.ts`, #6465 Parts 4, 5a, 5b).
 * Preserves Mongoose/aggregation semantics including explicit-`null` vs absent-key
 * discrimination (`source_kind`, `destination_url_kind`, `stored_null_keys`),
 * `payoutNew` / `catalog_policy_resolved` calculation, and `OfferCashbackAllowedPort`.
 */
export class PostgresInvolveReadAdapter extends InvolveReadPort {
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly involveShopsTable: PgRawSql;
  private readonly deeplinksTable: PgRawSql;
  private readonly cashbackAllowedReads: OfferCashbackAllowedPort;

  constructor(pool: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(pool);
    this.offersTable = pgTable('offers', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.involveShopsTable = pgTable('involve_shops', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.cashbackAllowedReads = new PostgresOfferCashbackAllowedReads(
      this.db,
      this.offersTable,
    );
  }

  async listOfferCategories(): Promise<OfferCategoryRow[]> {
    const rows = await this.db.query<{ categories: string | null }>(
      pgSql`SELECT categories FROM ${this.offersTable}`,
    );
    return rows.map((row) =>
      row.categories === null ? {} : { categories: row.categories },
    );
  }

  async findDuplicateOfferIds(): Promise<DuplicateOfferIdRow[]> {
    const rows = await this.db.query<{
      offer_id: string | number | null;
      count: number | string;
    }>(
      pgSql`SELECT offer_id, COUNT(*)::int AS count
            FROM ${this.offersTable}
            GROUP BY offer_id
            HAVING COUNT(*) > 1
            ORDER BY count DESC`,
    );
    return rows.map((row) => ({
      _id: row.offer_id === null ? null : Number(row.offer_id),
      count: Number(row.count),
    }));
  }

  async findFeeRate(): Promise<FeeRateRow | null> {
    const row = await this.db.queryOne<{
      system: string | number | null;
      max_cap: string | number | null;
    }>(pgSql`SELECT system, max_cap FROM ${this.feeRatesTable} LIMIT 1`);
    if (!row) return null;
    const out: Record<string, unknown> = {};
    if (row.system !== null) out.system = Number(row.system);
    if (row.max_cap !== null) out.max_cap = Number(row.max_cap);
    return out as FeeRateRow;
  }

  async listMemberConversions(
    memberId: string,
    read: MemberConversionRead,
  ): Promise<MemberConversionRow[]> {
    const memberHex = assertObjectIdHex(memberId, 'memberId');
    const memberTag = `user_id:${memberHex}`;
    const dtCol = pgRaw(utcCol('datetime_conversion', 'datetime_conversion'));
    const createdCol = pgRaw(utcCol('created_at', 'created_at'));
    const revOpenCol = pgRaw(
      utcCol('partner_reversal_open_at', 'partner_reversal_open_at'),
    );
    const paidAtCol = pgRaw(utcCol('partner_paid_at', 'partner_paid_at'));
    const approvedAtCol = pgRaw(
      utcCol('partner_approved_at', 'partner_approved_at'),
    );

    const rows = await this.db.query<ConversionJoinRow>(
      pgSql`SELECT
              c.id,
              c.conversion_id,
              c.adv_sub1, c.adv_sub2, c.adv_sub3, c.adv_sub4, c.adv_sub5,
              c.aff_sub1, c.aff_sub2, c.aff_sub3, c.aff_sub4, c.aff_sub5,
              c.affiliate_remarks,
              c.rejection_reason_type,
              c.base_payout,
              c.bonus_payout,
              c.conversion_status,
              c.currency,
              ${dtCol},
              c.merchant_id,
              c.offer_id,
              c.offer_name,
              c.payout,
              c.sale_amount,
              c.add_point,
              c.source,
              c.catalog_offer_id,
              c.catalog_offer_source,
              c.catalog_max_cap,
              c.catalog_currency,
              c.catalog_policy_version,
              c.attribution_source,
              c.original_currency,
              c.quest_synthetic_reward,
              c.terms_fee_percent,
              c.terms_max_cap,
              c.locked_cashback,
              c.upsize_window_matched,
              c.upsize_max_cap_snapshot,
              ${createdCol},
              c.flag_reason,
              c.hold_release,
              c.flagged,
              ${revOpenCol},
              c.raw,
              c.partner_status,
              ${paidAtCol},
              ${approvedAtCol},
              c.extra,
              c.stored_absent_keys,
              c.stored_null_keys,
              off.offer_name AS joined_offer_name,
              off.offer_name_display AS joined_offer_name_display,
              off.max_cap AS joined_offer_max_cap,
              off.upsize_max_cap,
              off.upsize_start_date,
              off.upsize_end_date,
              off.upsize_start_time,
              off.upsize_end_time
            FROM ${this.conversionsTable} c
            LEFT JOIN LATERAL (
              SELECT o.offer_name, o.offer_name_display, o.max_cap,
                     o.upsize_max_cap, o.upsize_start_date, o.upsize_end_date,
                     o.upsize_start_time, o.upsize_end_time
              FROM ${this.offersTable} o
              WHERE COALESCE(o.source, 'involve') = COALESCE(c.catalog_offer_source, c.source, 'involve')
                AND o.offer_id = COALESCE(c.catalog_offer_id, c.offer_id)
              LIMIT 1
            ) off ON TRUE
            WHERE (c.user_id = ${memberHex} OR c.aff_sub1 = ${memberTag})
            ORDER BY c.datetime_conversion DESC`,
    );

    const lockOn = isCashbackLockEnabled();
    const upsizeEnforceFrom = upsizeMaxCapEnforceFromEnv();

    return rows.map((row) =>
      this.mapMemberConversionRow(row, read, lockOn, upsizeEnforceFrom),
    );
  }

  private mapMemberConversionRow(
    row: ConversionJoinRow,
    read: MemberConversionRead,
    lockOn: boolean,
    upsizeEnforceFrom: Date | null,
  ): MemberConversionRow {
    const absentKeys = new Set(row.stored_absent_keys ?? []);
    const nullKeys = new Set(row.stored_null_keys ?? []);
    const extraObj = asRecord(row.extra);
    const rawObj = asRecord(row.raw);

    const rawStatusStored = absentKeys.has('conversion_status')
      ? undefined
      : row.conversion_status;
    const lowered = String(rawStatusStored ?? '')
      .trim()
      .toLowerCase();
    const canonicalStatus = lowered === 'paid' ? 'approved' : lowered;

    const datetimeConversion = parseIsoDateOrNull(row.datetime_conversion);
    const createdAt = parseIsoDateOrNull(row.created_at);
    const payout = Number(row.payout);
    const catalogMaxCap = toFiniteNumber(row.catalog_max_cap);
    const termsFeePercent = toFiniteNumber(row.terms_fee_percent);
    const termsMaxCap = toFiniteNumber(row.terms_max_cap);
    const lockedCashback = toFiniteNumber(row.locked_cashback);
    const upsizeMaxCapSnapshot = toFiniteNumber(row.upsize_max_cap_snapshot);
    const joinedOfferMaxCap = toFiniteNumber(row.joined_offer_max_cap);
    const joinedUpsizeMaxCap = toFiniteNumber(row.upsize_max_cap);

    const isManual = isManualCatalogConversion({
      catalog_offer_source: row.catalog_offer_source ?? undefined,
      attribution_source: row.attribution_source ?? undefined,
    });

    const catalogPolicyResolved = isManual
      ? typeof catalogMaxCap === 'number' &&
        catalogMaxCap >= 0 &&
        typeof row.catalog_policy_version === 'number' &&
        row.catalog_policy_version > 0 &&
        row.catalog_currency ===
          String(row.original_currency ?? row.currency ?? 'THB').toUpperCase()
      : true;

    let payoutNew: number | null;
    if (
      isFeeExemptConversion({
        offer_name: row.offer_name,
        quest_synthetic_reward: row.quest_synthetic_reward,
      })
    ) {
      payoutNew = payout;
    } else if (
      lockOn &&
      lockedCashbackOf({ locked_cashback: lockedCashback }) !== null
    ) {
      payoutNew = lockedCashback as number;
    } else {
      const terms = storedPurchaseTerms(
        { terms_fee_percent: termsFeePercent, terms_max_cap: termsMaxCap },
        read.feeMaxCap,
      );
      if (terms !== null) {
        payoutNew = purchaseTermsNet(payout, terms);
      } else if (isManual) {
        const manualCap =
          typeof catalogMaxCap === 'number'
            ? catalogMaxCap > 0
              ? catalogMaxCap
              : offCapOf(read.feeMaxCap)
            : null;
        if (manualCap === null) {
          const capTime = datetimeConversion ?? createdAt ?? new Date();
          payoutNew =
            capTime.getTime() < read.maxCapEnforceFrom.getTime()
              ? payout - (payout * read.feeSystemPercent) / 100
              : null;
        } else {
          const eff = effectiveMaxCap({
            datetimeConversion,
            firstStoredAt: createdAt,
            cutoff: read.maxCapEnforceFrom,
            offerMaxCap: manualCap,
            feeMaxCap: read.feeMaxCap,
          });
          payoutNew = cappedConversionNet(payout, read.feeSystemPercent, eff);
        }
      } else {
        const upsizeCap = resolveConversionUpsizeMaxCap({
          conversion: {
            datetime_conversion: datetimeConversion,
            upsize_window_matched: row.upsize_window_matched ?? undefined,
            upsize_max_cap_snapshot: upsizeMaxCapSnapshot,
          },
          offer: {
            upsize_max_cap: joinedUpsizeMaxCap,
            upsize_start_date: row.upsize_start_date ?? undefined,
            upsize_end_date: row.upsize_end_date ?? undefined,
            upsize_start_time: row.upsize_start_time ?? undefined,
            upsize_end_time: row.upsize_end_time ?? undefined,
          },
          enforceFrom: upsizeEnforceFrom,
        });
        const eff = effectiveMaxCap({
          datetimeConversion,
          firstStoredAt: createdAt,
          cutoff: read.maxCapEnforceFrom,
          offerMaxCap: upsizeCap ?? joinedOfferMaxCap,
          feeMaxCap: read.feeMaxCap,
        });
        payoutNew = cappedConversionNet(payout, read.feeSystemPercent, eff);
      }
    }

    const memberHold: Record<string, unknown> = {
      flag_reason: row.flag_reason ?? undefined,
      release_refused_reason: rawObj?.release_refused_reason,
      hold_release: row.hold_release ?? undefined,
      flagged: row.flagged ?? undefined,
      partner_reversal_open_at:
        parseIsoDateOrNull(row.partner_reversal_open_at) ?? undefined,
    };

    const out: Record<string, unknown> = { _id: row.id };
    const setIfStored = (key: string, val: unknown) => {
      if (val !== null && val !== undefined && !absentKeys.has(key)) {
        out[key] = val;
      } else if (nullKeys.has(key)) {
        out[key] = null;
      }
    };

    setIfStored('conversion_id', Number(row.conversion_id));
    setIfStored('adv_sub1', row.adv_sub1);
    setIfStored('adv_sub2', row.adv_sub2);
    setIfStored('adv_sub3', row.adv_sub3);
    setIfStored('adv_sub4', row.adv_sub4);
    setIfStored('adv_sub5', row.adv_sub5);
    setIfStored('aff_sub1', row.aff_sub1);
    setIfStored('aff_sub2', row.aff_sub2);
    setIfStored('aff_sub3', row.aff_sub3);
    setIfStored('aff_sub4', row.aff_sub4);
    setIfStored('aff_sub5', row.aff_sub5);
    setIfStored('affiliate_remarks', row.affiliate_remarks);
    setIfStored('rejection_reason_type', row.rejection_reason_type);
    setIfStored('base_payout', toFiniteNumber(row.base_payout));
    setIfStored('bonus_payout', toFiniteNumber(row.bonus_payout));
    out.conversion_status = canonicalStatus;
    if (!absentKeys.has('currency')) out.currency = row.currency;
    if (datetimeConversion !== null && !absentKeys.has('datetime_conversion')) {
      out.datetime_conversion = datetimeConversion;
    }
    setIfStored('merchant_id', Number(row.merchant_id));
    setIfStored('offer_id', Number(row.offer_id));
    if (!absentKeys.has('offer_name')) out.offer_name = row.offer_name;
    out.offer_name_display =
      row.joined_offer_name_display ?? row.joined_offer_name ?? null;
    if (!absentKeys.has('payout')) out.payout = payout;
    if (!absentKeys.has('sale_amount'))
      out.sale_amount = Number(row.sale_amount);

    if (row.add_point !== null) {
      out.add_point = row.add_point;
    } else if (extraObj && 'add_point' in extraObj) {
      out.add_point = extraObj.add_point;
    } else if (nullKeys.has('add_point')) {
      out.add_point = null;
    }

    out.payoutNew = payoutNew;
    out.catalog_policy_resolved = catalogPolicyResolved;
    out.member_hold = memberHold;

    if (read.paidOnlyFacts) {
      out.member_paid_only = {
        conversion_status: rawStatusStored,
        source: row.source ?? undefined,
        offer_name: row.offer_name,
        quest_synthetic_reward: row.quest_synthetic_reward ?? undefined,
        datetime_conversion: datetimeConversion ?? undefined,
        partner_status: row.partner_status ?? undefined,
        partner_paid_at: parseIsoDateOrNull(row.partner_paid_at) ?? undefined,
        partner_approved_at:
          parseIsoDateOrNull(row.partner_approved_at) ?? undefined,
        partner_reversal_open_at:
          parseIsoDateOrNull(row.partner_reversal_open_at) ?? undefined,
      };
    }

    return out as MemberConversionRow;
  }

  async findLegacyMintOffer(
    offerId: number,
    merchantId: number,
  ): Promise<LegacyMintOfferRow | null> {
    const row = await this.db.queryOne<{
      offer_id: string | number | null;
      merchant_id: string | number | null;
      preview_url: string | null;
      tracking_link: string | null;
      merchant_domains: string[] | null;
      stored_null_keys: string[] | null;
    }>(
      pgSql`SELECT offer_id, merchant_id, preview_url, tracking_link,
                   merchant_domains, stored_null_keys
            FROM ${this.offersTable}
            WHERE (
                    source = ${AFFILIATE_SOURCE}
                    OR (
                      source IS NULL
                      AND source_kind IS DISTINCT FROM 'null'
                      AND NOT ('source' = ANY(COALESCE(stored_null_keys, ARRAY[]::text[])))
                    )
                  )
              AND offer_id = ${String(offerId)}::bigint
              AND merchant_id = ${String(merchantId)}::bigint
              AND disabled IS NOT TRUE
              AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
              AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
              AND (cashback_allowed IS NULL OR cashback_allowed <> false)
            LIMIT 1`,
    );
    if (!row) return null;
    return this.pickOfferColumns<LegacyMintOfferRow>(
      row,
      row.stored_null_keys,
      [
        ['offer_id', 'number'],
        ['merchant_id', 'number'],
        ['preview_url', 'raw'],
        ['tracking_link', 'raw'],
        ['merchant_domains', 'raw'],
      ],
    );
  }

  async findXtraOffer(offerId: number): Promise<XtraOfferRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      merchant_id: string | number | null;
      offer_name: string | null;
      offer_name_display: string | null;
      stored_null_keys: string[] | null;
    }>(
      pgSql`SELECT id, merchant_id, offer_name, offer_name_display, stored_null_keys
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND source = ${AFFILIATE_SOURCE}
              AND disabled IS NOT TRUE
              AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
              AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
              AND (cashback_allowed IS NULL OR cashback_allowed <> false)
            LIMIT 1`,
    );
    if (!row) return null;
    return {
      _id: row.id,
      ...this.pickOfferColumns<Omit<XtraOfferRow, '_id'>>(
        row,
        row.stored_null_keys,
        [
          ['merchant_id', 'number'],
          ['offer_name', 'raw'],
          ['offer_name_display', 'raw'],
        ],
      ),
    };
  }

  async findActiveXtraShop(read: XtraShopRead): Promise<XtraShopRow | null> {
    const offerHex = assertObjectIdHex(read.offerId, 'read.offerId');
    const nowIso = read.now.toISOString();
    const row = await this.db.queryOne<{
      tracking_link: string | null;
      shop_name: string | null;
    }>(
      pgSql`SELECT tracking_link, shop_name
            FROM ${this.involveShopsTable}
            WHERE source = ${INVOLVE_SHOP_SOURCE}
              AND shop_id = ${String(read.shopId)}
              AND shop_id_kind = 'number'
              AND offer_id = ${offerHex}
              AND active = true
              AND (period_end IS NULL OR period_end >= ${nowIso}::timestamptz)
            LIMIT 1`,
    );
    if (!row) return null;
    const out: XtraShopRow = {};
    if (row.tracking_link !== null) out.trackingLink = row.tracking_link;
    if (row.shop_name !== null) out.shopName = row.shop_name;
    return out;
  }

  async findManualOffer(offerId: number): Promise<ManualOfferRow | null> {
    const updatedCol = pgRaw(utcCol('updated_at', 'updated_at'));
    const row = await this.db.queryOne<{
      merchant_id: string | number | null;
      tracking_link: string | null;
      provider_offer_id: string | number | null;
      provider_merchant_id: string | number | null;
      tracking_period_mode: string | null;
      tracking_days: string | number | null;
      confirm_days: string | number | null;
      validation_terms: string | number | null;
      flow_type: string | null;
      max_cap: string | number | null;
      currency: string | null;
      updated_at: string | null;
      stored_null_keys: string[] | null;
    }>(
      pgSql`SELECT merchant_id, tracking_link, provider_offer_id, provider_merchant_id,
                   tracking_period_mode, tracking_days, confirm_days, validation_terms,
                   flow_type, max_cap, currency, ${updatedCol}, stored_null_keys
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND source = 'manual'
              AND status = 'approved'
              AND disabled IS NOT TRUE
              AND (cashback_allowed IS NULL OR cashback_allowed <> false)
            LIMIT 1`,
    );
    if (!row) return null;
    return this.pickOfferColumns<ManualOfferRow>(row, row.stored_null_keys, [
      ['merchant_id', 'number'],
      ['tracking_link', 'raw'],
      ['provider_offer_id', 'number'],
      ['provider_merchant_id', 'number'],
      ['tracking_period_mode', 'raw'],
      ['tracking_days', 'number'],
      ['confirm_days', 'number'],
      ['validation_terms', 'number'],
      ['flow_type', 'raw'],
      ['max_cap', 'number'],
      ['currency', 'raw'],
      ['updated_at', 'date', 'updatedAt'],
    ]);
  }

  async findFeeMaxCap(): Promise<FeeMaxCapRow | null> {
    const row = await this.db.queryOne<{ max_cap: string | number | null }>(
      pgSql`SELECT max_cap FROM ${this.feeRatesTable} LIMIT 1`,
    );
    if (!row) return null;
    return row.max_cap === null ? {} : { max_cap: Number(row.max_cap) };
  }

  async findMintOffer(offerId: number): Promise<MintOfferRow | null> {
    const lastFailCol = pgRaw(
      utcCol('mint_circuit_last_failure_at', 'mint_circuit_last_failure_at'),
    );
    const row = await this.db.queryOne<{
      id: string;
      offer_id: string | number | null;
      merchant_id: string | number | null;
      offer_name: string | null;
      preview_url: string | null;
      tracking_link: string | null;
      provider_offer_id: string | number | null;
      provider_merchant_id: string | number | null;
      consecutive_mint_failures: number | null;
      mint_circuit_last_failure_at: string | null;
      stored_null_keys: string[] | null;
    }>(
      pgSql`SELECT id, offer_id, merchant_id, offer_name, preview_url, tracking_link,
                   provider_offer_id, provider_merchant_id, consecutive_mint_failures,
                   ${lastFailCol}, stored_null_keys
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND (source = ${AFFILIATE_SOURCE} OR source IS NULL)
              AND disabled IS NOT TRUE
              AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
              AND (cashback_allowed IS NULL OR cashback_allowed <> false)
              AND (
                    (partner_availability IS NULL OR partner_availability <> 'unavailable')
                    OR (
                      partner_hidden_reason = 'mint_failures'
                      AND consecutive_mint_failures >= ${BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD}
                    )
                  )
            LIMIT 1`,
    );
    if (!row) return null;
    return {
      _id: row.id,
      ...this.pickOfferColumns<Omit<MintOfferRow, '_id'>>(
        row,
        row.stored_null_keys,
        [
          ['offer_id', 'number'],
          ['merchant_id', 'number'],
          ['offer_name', 'raw'],
          ['preview_url', 'raw'],
          ['tracking_link', 'raw'],
          ['provider_offer_id', 'number'],
          ['provider_merchant_id', 'number'],
          ['consecutive_mint_failures', 'number'],
          ['mint_circuit_last_failure_at', 'date'],
        ],
      ),
    };
  }

  async involveOfferRowExists(offerId: number): Promise<boolean> {
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND (source = ${AFFILIATE_SOURCE} OR source IS NULL)
            LIMIT 1`,
    );
    return row !== null;
  }

  async findExactDestination(
    read: ExactDestinationRead,
  ): Promise<CachedDestinationRow | null> {
    const memberHex = assertObjectIdHex(read.userId, 'read.userId');
    const deeplinkSelect = pgRaw(DEEPLINK_SELECT_SQL);
    const row = await this.db.queryOne<DeeplinkSqlRow>(
      pgSql`SELECT ${deeplinkSelect}
            FROM ${this.deeplinksTable}
            WHERE source = ${read.source}
              AND user_id = ${memberHex}
              AND offer_id = ${String(read.offerId)}::bigint
              AND merchant_id = ${String(read.merchantId)}::bigint
              AND destination_hash = ${read.destinationHash}
            LIMIT 1`,
    );
    return row ? mapDeeplinkSqlRowToCachedDestination(row) : null;
  }

  async findLegacyGeneralDestination(
    read: LegacyGeneralDestinationRead,
  ): Promise<CachedDestinationRow | null> {
    const memberHex = assertObjectIdHex(read.userId, 'read.userId');
    const deeplinkSelect = pgRaw(DEEPLINK_SELECT_SQL);
    const row = await this.db.queryOne<DeeplinkSqlRow>(
      pgSql`SELECT ${deeplinkSelect}
            FROM ${this.deeplinksTable}
            WHERE user_id = ${memberHex}
              AND offer_id = ${String(read.offerId)}::bigint
              AND merchant_id = ${String(read.merchantId)}::bigint
              AND destination_hash IS NULL
              AND destination_hash_kind IS NULL
              AND (
                    source = ${AFFILIATE_SOURCE}
                    OR (source IS NULL AND source_kind IS NULL)
                  )
              AND (
                    destination_url = ''
                    OR (destination_url IS NULL AND destination_url_kind IS NULL)
                  )
            LIMIT 1`,
    );
    return row ? mapDeeplinkSqlRowToCachedDestination(row) : null;
  }

  offerCashbackAllowedReads(): OfferCashbackAllowedPort {
    return this.cashbackAllowedReads;
  }

  private pickOfferColumns<T extends Record<string, unknown>>(
    row: Record<string, unknown>,
    storedNullKeys: string[] | null,
    specs: ReadonlyArray<
      readonly [dbKey: string, kind: 'raw' | 'number' | 'date', outKey?: string]
    >,
  ): T {
    const nullKeys = new Set(storedNullKeys ?? []);
    const out: Record<string, unknown> = {};
    for (const [dbKey, kind, outKey = dbKey] of specs) {
      const value = row[dbKey];
      if (value !== null && value !== undefined) {
        if (kind === 'number') out[outKey] = Number(value);
        else if (kind === 'date') {
          const parsed = parseIsoDateOrNull(value);
          if (parsed !== null) out[outKey] = parsed;
        } else {
          out[outKey] = value;
        }
      } else if (nullKeys.has(outKey) || nullKeys.has(dbKey)) {
        out[outKey] = null;
      }
    }
    return out as T;
  }
}
