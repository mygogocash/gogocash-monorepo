import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import { User } from 'src/user/schemas/user.schema';
import {
  gogopassBillingMemberReadFilter,
  type GoGoPassBillingEventType,
  type GoGoPassBillingPeriodType,
} from './gogopass-billing-ledger.contract';
import { isGoGoPassBillingLedgerEnabled } from './gogopass-billing-ledger.service';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';

/** Rows on one admin page by default, and the most one page may hold. */
export const GOGOPASS_BILLING_PAGE_DEFAULT = 20;
export const GOGOPASS_BILLING_PAGE_MAX = 100;
/**
 * Highest page number the member-billing reader serves. The admin query DTO
 * must use this same bound so ValidationPipe and the reader cannot drift.
 */
export const GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE = 1_000;

/**
 * The only ledger fields a member read loads. Never the RevenueCat event id,
 * the store transaction ids, the raw provider event type, the member link or
 * the RevenueCat app user id.
 */
const MEMBER_READ_FIELDS =
  '_id event_type observed_at product_id new_product_id period_type store environment price_minor currency reason is_family_share purchased_at expires_at';

/**
 * One billing event on the admin member page (#4069). Every key is always
 * present; null means the row has no such value.
 */
export type GoGoPassBillingMemberRow = {
  /** The ledger row id, for list keys only. */
  id: string;
  event_type: GoGoPassBillingEventType;
  /** When the store event happened, ISO 8601 UTC. */
  occurred_at: string;
  product_id: string | null;
  /** The plan switched to, on a product_change event. */
  new_product_id: string | null;
  period_type: GoGoPassBillingPeriodType | null;
  /** app_store, play_store, stripe, promotional and so on; unknown when not reported. */
  store: string;
  environment: 'production' | 'sandbox' | null;
  /**
   * Signed integer minor units of `currency`, as stored: a charge positive,
   * a refund negative, 0 for an event that moves no money, null when the
   * amount could not be read exactly. Never converted to major units.
   */
  price_minor: number | null;
  currency: string | null;
  /** RevenueCat's lower-cased cancel or expiration reason. */
  reason: string | null;
  is_family_share: boolean | null;
  purchased_at: string | null;
  expires_at: string | null;
};

export type GoGoPassBillingMemberPage = {
  /** Newest first. */
  data: GoGoPassBillingMemberRow[];
  meta: { total: number; page: number; limit: number; totalPages: number };
  /**
   * `used` when the member's rows hold a non-sandbox event in a trial
   * period, with the earliest such time. `unknown` otherwise, never "not
   * used": the ledger records events only from the day it was switched on,
   * and the store decides trial eligibility per store account.
   */
  trial: { status: 'used' | 'unknown'; first_event_at: string | null };
  /** False while GOGOPASS_BILLING_LEDGER_ENABLED is not exactly 1. */
  recording: boolean;
};

type LedgerRow = Record<string, unknown>;

function isoOrNull(value: unknown): string | null {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** Drops undefined keys so an absent optional field is absent in the export. */
function defined(record: LedgerRow): LedgerRow {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  );
}

function toMemberRow(row: LedgerRow): GoGoPassBillingMemberRow | null {
  const occurredAt = isoOrNull(row.observed_at);
  if (!occurredAt) return null;
  return {
    id: String(row._id),
    event_type: row.event_type as GoGoPassBillingEventType,
    occurred_at: occurredAt,
    product_id: stringOrNull(row.product_id),
    new_product_id: stringOrNull(row.new_product_id),
    period_type: stringOrNull(
      row.period_type,
    ) as GoGoPassBillingPeriodType | null,
    store: stringOrNull(row.store) ?? 'unknown',
    environment:
      row.environment === 'production'
        ? 'production'
        : row.environment === 'sandbox'
          ? 'sandbox'
          : null,
    price_minor: Number.isSafeInteger(row.price_minor)
      ? (row.price_minor as number)
      : null,
    currency: stringOrNull(row.currency),
    reason: stringOrNull(row.reason),
    is_family_share:
      typeof row.is_family_share === 'boolean' ? row.is_family_share : null,
    purchased_at: isoOrNull(row.purchased_at),
    expires_at: isoOrNull(row.expires_at),
  };
}

/** The PDPA export shape: the member's own billing facts, no internal ids. */
function toExportRow(row: LedgerRow): LedgerRow {
  return defined({
    eventType: row.event_type,
    occurredAt: row.observed_at,
    productId: row.product_id,
    newProductId: row.new_product_id,
    periodType: row.period_type,
    store: row.store,
    environment: row.environment,
    priceMinor: row.price_minor,
    currency: row.currency,
    reason: row.reason,
    isFamilyShare: row.is_family_share,
    purchasedAt: row.purchased_at,
    expiresAt: row.expires_at,
  });
}

/**
 * The GoGoPass billing rows of one member (#4069), for the admin member page
 * and the member's PDPA export. Same pattern as TrackingTapMemberDataService.
 *
 * Every read applies the three member read rules:
 * - it selects with gogopassBillingMemberRowsFilter, the erasure's own filter;
 * - it drops a row whose member link names another account
 *   (gogopassBillingMemberReadFilter);
 * - it returns nothing for an unknown or anonymized account, so a row that a
 *   webhook linked after the erasure's unlink (a cancel racing the purge) is
 *   never shown.
 * Fields are allowlisted and amounts stay integer minor units as stored. The
 * reads need no switch of their own: they show only rows that exist, so a
 * ledger that is off, not migrated or empty reads as no rows.
 */
@Injectable()
export class GoGoPassBillingMemberDataService {
  constructor(
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly ledgerModel: Model<GoGoPassBillingEvent>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {}

  /** One admin page, newest first, plus trial use. A null `userId` is no member. */
  async pageForMember(
    userId: Types.ObjectId | null,
    page?: number,
    limit?: number,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<GoGoPassBillingMemberPage> {
    const pageNumber = Math.min(
      GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE,
      Math.max(1, Math.trunc(Number(page)) || 1),
    );
    const pageSize = Math.min(
      GOGOPASS_BILLING_PAGE_MAX,
      Math.max(1, Math.trunc(Number(limit)) || GOGOPASS_BILLING_PAGE_DEFAULT),
    );
    const empty: GoGoPassBillingMemberPage = {
      data: [],
      meta: { total: 0, page: pageNumber, limit: pageSize, totalPages: 0 },
      trial: { status: 'unknown', first_event_at: null },
      recording: isGoGoPassBillingLedgerEnabled(env),
    };
    const filter = userId ? await this.memberFilter(userId) : null;
    if (!filter) return empty;
    const [rows, total, firstTrial] = await Promise.all([
      this.ledgerModel
        .find(filter)
        .select(MEMBER_READ_FIELDS)
        .sort({ observed_at: -1, _id: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .lean()
        .exec(),
      this.ledgerModel.countDocuments(filter).exec(),
      this.ledgerModel
        .findOne({
          $and: [
            filter,
            { period_type: 'trial' },
            { environment: mongoose.trusted({ $ne: 'sandbox' }) },
          ],
        })
        .select('observed_at')
        .sort({ observed_at: 1, _id: 1 })
        .lean()
        .exec(),
    ]);
    const firstTrialAt = isoOrNull(
      (firstTrial as unknown as LedgerRow | null)?.observed_at,
    );
    return {
      ...empty,
      data: (rows as unknown as LedgerRow[]).flatMap((row) => {
        const memberRow = toMemberRow(row);
        return memberRow ? [memberRow] : [];
      }),
      meta: { ...empty.meta, total, totalPages: Math.ceil(total / pageSize) },
      trial: firstTrialAt
        ? { status: 'used', first_event_at: firstTrialAt }
        : empty.trial,
    };
  }

  /** PDPA export (s.30): every row of the member, oldest first. */
  async gatherForUser(
    userId: string,
  ): Promise<{ goGoPassBilling: Record<string, unknown>[] }> {
    if (!Types.ObjectId.isValid(userId)) return { goGoPassBilling: [] };
    const filter = await this.memberFilter(new Types.ObjectId(userId));
    if (!filter) return { goGoPassBilling: [] };
    const rows = await this.ledgerModel
      .find(filter)
      .select(MEMBER_READ_FIELDS)
      .sort({ observed_at: 1, _id: 1 })
      .lean()
      .exec();
    return {
      goGoPassBilling: (rows as unknown as LedgerRow[]).map(toExportRow),
    };
  }

  /** The member read rules; null when the account is unknown or anonymized. */
  private async memberFilter(userId: Types.ObjectId) {
    const account = (await this.userModel
      .findById(userId)
      .select('_id revenuecat_app_user_id anonymized_at')
      .lean()
      .exec()) as {
      anonymized_at?: unknown;
      revenuecat_app_user_id?: unknown;
    } | null;
    if (!account || account.anonymized_at) return null;
    return gogopassBillingMemberReadFilter(
      userId,
      account.revenuecat_app_user_id,
    );
  }
}
