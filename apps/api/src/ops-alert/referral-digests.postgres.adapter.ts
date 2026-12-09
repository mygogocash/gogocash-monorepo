import { Injectable } from '@nestjs/common';
import { type Pool } from 'pg';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from '../data-access/postgres/pg-sql';
import {
  REFERRAL_BONUS_DEFAULT_PERCENT,
  referralBonusSourcePayoutKey,
} from 'src/point/referral-bonus';
import {
  conversionOfferJoin,
  isManualCatalogConversion,
  type OfferCapFields,
  type OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { UPSIZE_MAX_CAP_FIELDS } from 'src/withdraw/upsize-max-cap';

import {
  ReferralDigestsPort,
  type FeeSettings,
  type FriendOrder,
  type FriendOrders,
  type MarkedPurchase,
  type WaitingReferralBonus,
} from './referral-digests.port';

type WaitingBonusRow = {
  referral_bonus_payout_key: string | null;
  referral_bonus_source_conversion_id: string | number | null;
  referral_bonus_source_conversion_id_kind: string | null;
  referral_bonus_source_conversion_id_raw: unknown;
};

type FriendOrderRow = {
  conversion_id: string | number;
  legacy_point_payout_key: string | null;
  source: string | null;
  source_kind: string | null;
};

type FeeRateRow = {
  system: string | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  max_cap: string | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
};

type ReferralPercentRow = {
  referral_bonus_percent: string | null;
  referral_bonus_percent_kind: string | null;
};

type MarkedPurchaseRow = {
  referral_bonus_dispatch_status: string | null;
  referral_bonus_dispatch_status_kind: string | null;
  referral_bonus_dispatch_status_raw: unknown;
  referral_bonus_dispatch_outcome: string | null;
  referral_bonus_dispatch_next_attempt_at: Date | null;
  referral_bonus_dispatch_percent: string | null;
  conversion_status: string | null;
  payout: string | null;
  datetime_conversion: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
  updated_at_kind: string | null;
  updated_at_raw: unknown;
  offer_id: string | number | null;
  source: string | null;
  catalog_offer_id: string | null;
  catalog_offer_source: string | null;
  attribution_source: string | null;
  catalog_max_cap: string | null;
  upsize_window_matched: boolean | null;
  upsize_window_matched_is_null: boolean | null;
  upsize_max_cap_snapshot: string | null;
  terms_fee_percent: string | null;
  terms_fee_percent_is_null: boolean | null;
  terms_max_cap: string | null;
  locked_cashback: string | null;
  locked_cashback_kind: string | null;
  locked_cashback_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: unknown;
};

type OfferCapRow = {
  offer_id: string | number | null;
  source: string | null;
  max_cap: string | null;
  max_cap_kind: string | null;
  max_cap_raw: unknown;
  upsize_max_cap: string | null;
  upsize_max_cap_is_null: boolean | null;
  upsize_max_cap_kind: string | null;
  upsize_max_cap_raw: unknown;
  upsize_start_date: Date | null;
  upsize_end_date: Date | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
  stored_null_keys: string[] | null;
};

function offerJoinKey(source: unknown, offerId: unknown): string | null {
  if (typeof offerId !== 'number' || !Number.isFinite(offerId)) return null;
  return `${String(source)}\u0000${offerId}`;
}

function decodeFeeNumberField(
  value: string | null,
  stored: boolean | null,
  kind: string | null,
  raw: string | null,
): { present: boolean; value: unknown } {
  if (stored === true) {
    if (kind === 'text') return { present: true, value: raw };
    if (kind === 'null') return { present: true, value: null };
    if (value !== null) return { present: true, value: Number(value) };
    return { present: true, value: null };
  }
  if (value !== null) {
    return { present: true, value: Number(value) };
  }
  return { present: false, value: undefined };
}

@Injectable()
export class PostgresReferralDigestsAdapter extends ReferralDigestsPort {
  private readonly conversionsTable;
  private readonly feeRatesTable;
  private readonly offersTable;

  constructor(
    private readonly pool: Pool,
    schema?: string,
  ) {
    super();
    this.conversionsTable = pgTable('conversions', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async waitingBonuses(cutoff: Date): Promise<WaitingReferralBonus[]> {
    const exec = toPgPoolExecutor(this.pool);
    const rows = await exec.query<WaitingBonusRow>(pgSql`
      SELECT
        referral_bonus_payout_key,
        referral_bonus_source_conversion_id,
        referral_bonus_source_conversion_id_kind,
        referral_bonus_source_conversion_id_raw
      FROM ${this.conversionsTable}
      WHERE offer_name = ${REFERRAL_BONUS_OFFER_NAME}
        AND conversion_status = 'pending'
        AND referral_bonus_payout_key IS NOT NULL
        AND COALESCE(referral_bonus_payout_key_kind, 'string') = 'string'
        AND datetime_conversion < ${cutoff}
      ORDER BY datetime_conversion ASC, id ASC
    `);

    return rows.map((row) => {
      const out: Record<string, unknown> = {};
      if (row.referral_bonus_payout_key !== null) {
        out.referral_bonus_payout_key = row.referral_bonus_payout_key;
      }
      if (
        row.referral_bonus_source_conversion_id_kind !== null &&
        row.referral_bonus_source_conversion_id_kind !== undefined
      ) {
        if (row.referral_bonus_source_conversion_id_kind === 'null') {
          out.referral_bonus_source_conversion_id = null;
        } else {
          out.referral_bonus_source_conversion_id =
            row.referral_bonus_source_conversion_id_raw;
        }
      } else if (row.referral_bonus_source_conversion_id !== null) {
        out.referral_bonus_source_conversion_id = Number(
          row.referral_bonus_source_conversion_id,
        );
      }
      return out as unknown as WaitingReferralBonus;
    });
  }

  async friendOrders(
    bonuses: readonly WaitingReferralBonus[],
  ): Promise<FriendOrders> {
    const orders: FriendOrders = new Map();
    const named = bonuses
      .map((bonus) => {
        const payoutKey = referralBonusSourcePayoutKey(
          String(bonus.referral_bonus_payout_key ?? ''),
        );
        const conversionId = bonus.referral_bonus_source_conversion_id;
        if (payoutKey === null || typeof conversionId !== 'number') return null;
        return { conversionId, payoutKey };
      })
      .filter(
        (item): item is { conversionId: number; payoutKey: string } =>
          item !== null,
      );

    if (named.length === 0) return orders;

    const conversionIds = [...new Set(named.map((n) => n.conversionId))];
    const payoutKeys = [...new Set(named.map((n) => n.payoutKey))];

    const exec = toPgPoolExecutor(this.pool);
    const rows = await exec.query<FriendOrderRow>(pgSql`
      SELECT conversion_id, legacy_point_payout_key, source, source_kind
      FROM ${this.conversionsTable}
      WHERE conversion_id = ANY(${conversionIds}::bigint[])
        AND legacy_point_payout_key = ANY(${payoutKeys}::text[])
    `);

    for (const row of rows) {
      if (row.legacy_point_payout_key === null) continue;
      const pairKey = JSON.stringify([
        Number(row.conversion_id),
        row.legacy_point_payout_key,
      ]);
      const order: FriendOrder = {};
      if (row.source_kind === 'null') {
        order.source = null;
      } else if (row.source !== null) {
        order.source = row.source;
      }
      const list = orders.get(pairKey);
      if (list) {
        list.push(order);
      } else {
        orders.set(pairKey, [order]);
      }
    }
    return orders;
  }

  async feeSettings(): Promise<FeeSettings | null> {
    const exec = toPgPoolExecutor(this.pool);
    const row = await exec.queryOne<FeeRateRow>(pgSql`
      SELECT
        system::text AS system,
        system_stored,
        system_kind,
        system_raw,
        max_cap::text AS max_cap,
        max_cap_stored,
        max_cap_kind,
        max_cap_raw
      FROM ${this.feeRatesTable}
      ORDER BY row_id ASC
      LIMIT 1
    `);

    if (!row) return null;

    const out: Record<string, unknown> = {};
    const systemDecoded = decodeFeeNumberField(
      row.system,
      row.system_stored,
      row.system_kind,
      row.system_raw,
    );
    if (systemDecoded.present) {
      out.system = systemDecoded.value;
    }
    const maxCapDecoded = decodeFeeNumberField(
      row.max_cap,
      row.max_cap_stored,
      row.max_cap_kind,
      row.max_cap_raw,
    );
    if (maxCapDecoded.present) {
      out.max_cap = maxCapDecoded.value;
    }
    return out as FeeSettings;
  }

  async referralBonusPercent(): Promise<number> {
    const exec = toPgPoolExecutor(this.pool);
    const row = await exec.queryOne<ReferralPercentRow>(pgSql`
      SELECT
        referral_bonus_percent::text AS referral_bonus_percent,
        referral_bonus_percent_kind
      FROM ${this.feeRatesTable}
      ORDER BY row_id ASC
      LIMIT 1
    `);

    if (
      !row ||
      row.referral_bonus_percent_kind === 'text' ||
      row.referral_bonus_percent_kind === 'null' ||
      row.referral_bonus_percent === null
    ) {
      return REFERRAL_BONUS_DEFAULT_PERCENT;
    }
    const num = Number(row.referral_bonus_percent);
    return Number.isFinite(num) ? num : REFERRAL_BONUS_DEFAULT_PERCENT;
  }

  async markedPurchases(): Promise<MarkedPurchase[]> {
    const exec = toPgPoolExecutor(this.pool);
    const rows = await exec.query<MarkedPurchaseRow>(pgSql`
      SELECT
        referral_bonus_dispatch_status,
        referral_bonus_dispatch_status_kind,
        referral_bonus_dispatch_status_raw,
        referral_bonus_dispatch_outcome,
        referral_bonus_dispatch_next_attempt_at,
        referral_bonus_dispatch_percent::text AS referral_bonus_dispatch_percent,
        conversion_status,
        payout::text AS payout,
        datetime_conversion,
        created_at,
        updated_at,
        updated_at_kind,
        updated_at_raw,
        offer_id,
        source,
        catalog_offer_id,
        catalog_offer_source,
        attribution_source,
        catalog_max_cap::text AS catalog_max_cap,
        upsize_window_matched,
        upsize_window_matched_is_null,
        upsize_max_cap_snapshot::text AS upsize_max_cap_snapshot,
        terms_fee_percent::text AS terms_fee_percent,
        terms_fee_percent_is_null,
        terms_max_cap::text AS terms_max_cap,
        locked_cashback::text AS locked_cashback,
        locked_cashback_kind,
        locked_cashback_raw,
        stored_absent_keys,
        stored_null_keys,
        extra
      FROM ${this.conversionsTable}
      WHERE referral_bonus_dispatch_status IS NOT NULL
         OR referral_bonus_dispatch_status_kind IS NOT NULL
    `);

    return rows.map((row) => {
      const extraObj =
        row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)
          ? (row.extra as Record<string, unknown>)
          : {};
      const absentKeys = new Set<string>([
        ...(Array.isArray(row.stored_absent_keys)
          ? row.stored_absent_keys
          : []),
        ...(Array.isArray(extraObj.absent_keys)
          ? (extraObj.absent_keys as string[])
          : []),
      ]);
      const nullKeys = new Set<string>(
        Array.isArray(row.stored_null_keys) ? row.stored_null_keys : [],
      );
      const out: Record<string, unknown> = {};
      if (
        nullKeys.has('referral_bonus_dispatch_status') ||
        row.referral_bonus_dispatch_status_kind === 'null'
      ) {
        out.referral_bonus_dispatch_status = null;
      } else if (row.referral_bonus_dispatch_status_kind === 'raw') {
        out.referral_bonus_dispatch_status =
          row.referral_bonus_dispatch_status_raw;
      } else if (
        row.referral_bonus_dispatch_status !== null &&
        !absentKeys.has('referral_bonus_dispatch_status')
      ) {
        out.referral_bonus_dispatch_status = row.referral_bonus_dispatch_status;
      }

      if (nullKeys.has('referral_bonus_dispatch_outcome')) {
        out.referral_bonus_dispatch_outcome = null;
      } else if (
        row.referral_bonus_dispatch_outcome !== null &&
        !absentKeys.has('referral_bonus_dispatch_outcome')
      ) {
        out.referral_bonus_dispatch_outcome =
          row.referral_bonus_dispatch_outcome;
      }
      if (nullKeys.has('referral_bonus_dispatch_next_attempt_at')) {
        out.referral_bonus_dispatch_next_attempt_at = null;
      } else if (
        row.referral_bonus_dispatch_next_attempt_at !== null &&
        !absentKeys.has('referral_bonus_dispatch_next_attempt_at')
      ) {
        out.referral_bonus_dispatch_next_attempt_at =
          row.referral_bonus_dispatch_next_attempt_at;
      }
      if (nullKeys.has('referral_bonus_dispatch_percent')) {
        out.referral_bonus_dispatch_percent = null;
      } else if (
        row.referral_bonus_dispatch_percent !== null &&
        !absentKeys.has('referral_bonus_dispatch_percent')
      ) {
        out.referral_bonus_dispatch_percent = Number(
          row.referral_bonus_dispatch_percent,
        );
      }
      if (nullKeys.has('conversion_status')) {
        out.conversion_status = null;
      } else if (
        row.conversion_status !== null &&
        !absentKeys.has('conversion_status')
      ) {
        out.conversion_status = row.conversion_status;
      }
      if (nullKeys.has('payout')) {
        out.payout = null;
      } else if (row.payout !== null && !absentKeys.has('payout')) {
        out.payout = Number(row.payout);
      }
      if (nullKeys.has('datetime_conversion')) {
        out.datetime_conversion = null;
      } else if (
        row.datetime_conversion !== null &&
        !absentKeys.has('datetime_conversion')
      ) {
        out.datetime_conversion = row.datetime_conversion;
      }
      if (nullKeys.has('createdAt') || nullKeys.has('created_at')) {
        out.createdAt = null;
      } else if (row.created_at !== null && !absentKeys.has('createdAt')) {
        out.createdAt = row.created_at;
      }
      if (
        row.updated_at_kind === 'null' ||
        nullKeys.has('updatedAt') ||
        nullKeys.has('updated_at')
      ) {
        out.updatedAt = null;
      } else if (row.updated_at_kind === 'raw') {
        out.updatedAt = row.updated_at_raw;
      } else if (row.updated_at !== null && !absentKeys.has('updatedAt')) {
        out.updatedAt = row.updated_at;
      }

      if (nullKeys.has('offer_id')) {
        out.offer_id = null;
      } else if (row.offer_id !== null && !absentKeys.has('offer_id')) {
        out.offer_id = Number(row.offer_id);
      }
      if (nullKeys.has('source')) {
        out.source = null;
      } else if (row.source !== null && !absentKeys.has('source')) {
        out.source = row.source;
      }
      if (nullKeys.has('catalog_offer_id')) {
        out.catalog_offer_id = null;
      } else if (
        row.catalog_offer_id !== null &&
        !absentKeys.has('catalog_offer_id')
      ) {
        out.catalog_offer_id = Number(row.catalog_offer_id);
      }
      if (nullKeys.has('catalog_offer_source')) {
        out.catalog_offer_source = null;
      } else if (
        row.catalog_offer_source !== null &&
        !absentKeys.has('catalog_offer_source')
      ) {
        out.catalog_offer_source = row.catalog_offer_source;
      }
      if (nullKeys.has('attribution_source')) {
        out.attribution_source = null;
      } else if (
        row.attribution_source !== null &&
        !absentKeys.has('attribution_source')
      ) {
        out.attribution_source = row.attribution_source;
      }
      if (nullKeys.has('catalog_max_cap')) {
        out.catalog_max_cap = null;
      } else if (
        row.catalog_max_cap !== null &&
        !absentKeys.has('catalog_max_cap')
      ) {
        out.catalog_max_cap = Number(row.catalog_max_cap);
      }
      if (
        row.upsize_window_matched_is_null === true ||
        nullKeys.has('upsize_window_matched')
      ) {
        out.upsize_window_matched = null;
      } else if (
        row.upsize_window_matched !== null &&
        !absentKeys.has('upsize_window_matched')
      ) {
        out.upsize_window_matched = row.upsize_window_matched;
      }
      if (nullKeys.has('upsize_max_cap_snapshot')) {
        out.upsize_max_cap_snapshot = null;
      } else if (
        row.upsize_max_cap_snapshot !== null &&
        !absentKeys.has('upsize_max_cap_snapshot')
      ) {
        out.upsize_max_cap_snapshot = Number(row.upsize_max_cap_snapshot);
      }
      if (
        row.terms_fee_percent_is_null === true ||
        nullKeys.has('terms_fee_percent')
      ) {
        out.terms_fee_percent = null;
      } else if (
        row.terms_fee_percent !== null &&
        !absentKeys.has('terms_fee_percent')
      ) {
        out.terms_fee_percent = Number(row.terms_fee_percent);
      }
      if (nullKeys.has('terms_max_cap')) {
        out.terms_max_cap = null;
      } else if (
        row.terms_max_cap !== null &&
        !absentKeys.has('terms_max_cap')
      ) {
        out.terms_max_cap = Number(row.terms_max_cap);
      }
      if (
        row.locked_cashback_kind === 'null' ||
        nullKeys.has('locked_cashback')
      ) {
        out.locked_cashback = null;
      } else if (row.locked_cashback_kind === 'raw') {
        out.locked_cashback = row.locked_cashback_raw;
      } else if (
        row.locked_cashback !== null &&
        !absentKeys.has('locked_cashback')
      ) {
        out.locked_cashback = Number(row.locked_cashback);
      }

      return out as unknown as MarkedPurchase;
    });
  }

  async countFinishedPurchases(since: Date): Promise<number> {
    const exec = toPgPoolExecutor(this.pool);
    const row = await exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.conversionsTable}
      WHERE legacy_point_reconciliation_status = 'completed'
        AND updated_at >= ${since}
        AND COALESCE(updated_at_kind, 'date') = 'date'
    `);
    return row?.count ?? 0;
  }

  async offerMaxCaps(
    purchases: readonly MarkedPurchase[],
  ): Promise<OfferMaxCapIndex> {
    const offerIds = new Set<number>();
    for (const purchase of purchases) {
      if (isManualCatalogConversion(purchase)) continue;
      const join = conversionOfferJoin(purchase);
      if (join) offerIds.add(join.offerId);
    }
    const index = new Map<string, OfferCapFields>();
    if (offerIds.size === 0) return index;

    const exec = toPgPoolExecutor(this.pool);
    const rows = await exec.query<OfferCapRow>(pgSql`
      SELECT
        offer_id,
        source,
        max_cap::text AS max_cap,
        max_cap_kind,
        max_cap_raw,
        upsize_max_cap::text AS upsize_max_cap,
        upsize_max_cap_is_null,
        upsize_max_cap_kind,
        upsize_max_cap_raw,
        upsize_start_date,
        upsize_end_date,
        upsize_start_time,
        upsize_end_time,
        stored_null_keys
      FROM ${this.offersTable}
      WHERE offer_id = ANY(${[...offerIds]}::bigint[])
      ORDER BY ctid ASC
    `);

    for (const offer of rows) {
      const offerNullKeys = new Set<string>(
        Array.isArray(offer.stored_null_keys) ? offer.stored_null_keys : [],
      );
      const numericOfferId =
        !offerNullKeys.has('offer_id') && offer.offer_id !== null
          ? Number(offer.offer_id)
          : undefined;
      const offerSource = offerNullKeys.has('source') ? null : offer.source;
      const key = offerJoinKey(offerSource ?? 'involve', numericOfferId);
      if (key !== null && !index.has(key)) {
        let maxCap: unknown = undefined;
        if (offer.max_cap_kind === 'null' || offerNullKeys.has('max_cap')) {
          maxCap = null;
        } else if (offer.max_cap_kind === 'raw') {
          maxCap = offer.max_cap_raw;
        } else if (offer.max_cap !== null) {
          maxCap = Number(offer.max_cap);
        }

        const fields: OfferCapFields = {
          max_cap: maxCap as OfferCapFields['max_cap'],
        };
        if (
          offer.upsize_max_cap_is_null === true ||
          offer.upsize_max_cap_kind === 'null' ||
          offerNullKeys.has('upsize_max_cap')
        ) {
          fields.upsize_max_cap = null;
        } else if (offer.upsize_max_cap_kind === 'raw') {
          fields.upsize_max_cap =
            offer.upsize_max_cap_raw as OfferCapFields['upsize_max_cap'];
        } else if (offer.upsize_max_cap !== null) {
          fields.upsize_max_cap = Number(offer.upsize_max_cap);
        }
        if (offer.upsize_start_date !== null) {
          fields.upsize_start_date = offer.upsize_start_date;
        }
        if (offer.upsize_end_date !== null) {
          fields.upsize_end_date = offer.upsize_end_date;
        }
        if (offer.upsize_start_time !== null) {
          fields.upsize_start_time = offer.upsize_start_time;
        }
        if (offer.upsize_end_time !== null) {
          fields.upsize_end_time = offer.upsize_end_time;
        }
        for (const field of UPSIZE_MAX_CAP_FIELDS) {
          if (!(field in fields)) {
            fields[field] = undefined;
          }
        }
        index.set(key, fields);
      }
    }
    return index;
  }
}
