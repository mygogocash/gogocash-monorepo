import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireObjectId,
  requireOneOf,
} from 'src/common/mongo-query';
import { GOGOPASS_BILLING_EVENT_TYPES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import { gogopassWaiverMinorUnits } from 'src/customer-billing/gogopass-billing-ledger.money';
import { GOGOPASS_ENTITLEMENT_FRESHNESS_MS } from 'src/customer-billing/revenuecat-benefit-eligibility';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { RevenueCatWebhookInbox } from 'src/customer-billing/schemas/revenuecat-webhook-inbox.schema';
import { User } from 'src/user/schemas/user.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';

import {
  ADMIN_GOGOPASS_DEFAULT_LIMIT,
  ADMIN_GOGOPASS_INBOX_FAILURE_KINDS,
  ADMIN_GOGOPASS_INBOX_STUCK_AFTER_MS,
  ADMIN_GOGOPASS_MAX_LIMIT,
  ADMIN_GOGOPASS_MAX_PAGE,
  ADMIN_GOGOPASS_MAX_SEARCH_LENGTH,
  ADMIN_GOGOPASS_MEMBER_STATUSES,
  ADMIN_GOGOPASS_QUERY_MAX_TIME_MS,
  type AdminGoGoPassInboxFailureKind,
  type AdminGoGoPassInboxFailureRow,
  type AdminGoGoPassLedgerRow,
  type AdminGoGoPassMemberRow,
  type AdminGoGoPassPage,
  type AdminGoGoPassRedemptionRow,
  type AdminGoGoPassSummary,
} from './admin-gogopass.contract';

/**
 * Read-only queries behind the GoGoPass admin console (brief slice C1).
 *
 * Nothing here writes. Every list is paged, capped at
 * ADMIN_GOGOPASS_MAX_LIMIT rows and bounded by maxTimeMS, and every row is
 * projected through an allowlist so a receipt, a RevenueCat app user id, a
 * management URL, a snapshot hash, a webhook body hash or a lease id can
 * never reach the browser.
 */

type Row = Record<string, unknown>;

/** The one Model method `count` needs, so every console model fits. */
type CountableModel = {
  countDocuments(filter: Row): {
    maxTimeMS(ms: number): { exec(): Promise<number> };
  };
};

type PageQuery = { page?: number | string; limit?: number | string };

export type AdminGoGoPassMemberQuery = PageQuery & {
  search?: string;
  status?: string;
  store?: string;
};

export type AdminGoGoPassLedgerQuery = PageQuery & {
  eventType?: string;
  store?: string;
  userId?: string;
};

export type AdminGoGoPassInboxQuery = PageQuery & {
  kind?: AdminGoGoPassInboxFailureKind | string;
};

export type AdminGoGoPassRedemptionQuery = PageQuery & { userId?: string };

/** Accounts a text search may expand to; beyond this, narrow the search. */
const SEARCH_ACCOUNT_LIMIT = 200;

/** RevenueCat store keys are short lower-case identifiers (app_store, play_store, stripe). */
const STORE_KEY = /^[a-z0-9_]{1,32}$/;
const OBJECT_ID_HEX = /^[a-f0-9]{24}$/i;
const PERIOD_TYPES = new Set(['trial', 'intro', 'normal']);

const LEDGER_HIDDEN_FIELDS = '-app_user_id';
const INBOX_HIDDEN_FIELDS = '-body_sha256 -processing_lease_id';

function boundedInteger(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(parsed)));
}

function pageOf(query: PageQuery): {
  page: number;
  limit: number;
  skip: number;
} {
  const page = boundedInteger(query.page, 1, ADMIN_GOGOPASS_MAX_PAGE);
  const limit = boundedInteger(
    query.limit,
    ADMIN_GOGOPASS_DEFAULT_LIMIT,
    ADMIN_GOGOPASS_MAX_LIMIT,
  );
  return { page, limit, skip: (page - 1) * limit };
}

function pageResult<T>(
  data: T[],
  total: number,
  page: number,
  limit: number,
): AdminGoGoPassPage<T> {
  return { data, page, limit, total, totalPages: Math.ceil(total / limit) };
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function storeFilter(value: unknown): string | undefined {
  const store = optionalText(value, 'store');
  if (store === undefined) return undefined;
  if (!STORE_KEY.test(store)) {
    throw new BadRequestException('The store you provided is not valid.');
  }
  return store;
}

function idString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string')
    return OBJECT_ID_HEX.test(value) ? value : null;
  if (typeof value === 'object' && '_id' in value) {
    const nested = (value as { _id: unknown })._id;
    return nested === value ? null : idString(nested);
  }
  return null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function iso(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const date = value instanceof Date ? value : new Date(value as string);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function environment(value: unknown): 'production' | 'sandbox' | null {
  return value === 'production' || value === 'sandbox' ? value : null;
}

function safeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : null;
}

function isVerificationStale(row: Row, now: Date): boolean {
  if (row.status !== 'active') return false;
  const verifiedAt = iso(row.last_verified_at);
  if (!verifiedAt) return true;
  return (
    new Date(verifiedAt).getTime() <
    now.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS
  );
}

export function toMemberRow(row: Row, now: Date): AdminGoGoPassMemberRow {
  const user =
    row.user_id &&
    typeof row.user_id === 'object' &&
    !(row.user_id instanceof Types.ObjectId)
      ? (row.user_id as Row)
      : null;
  const periodType = text(row.provider_period_type);
  return {
    membershipId: idString(row._id) ?? '',
    userId: idString(row.user_id),
    email: user ? text(user.email) : null,
    username: user ? text(user.username) : null,
    status: text(row.status) ?? 'unknown',
    providerStatus: text(row.provider_status),
    store: text(row.provider_store),
    productId: text(row.provider_product_id),
    environment: environment(row.provider_environment),
    periodType: periodType && PERIOD_TYPES.has(periodType) ? periodType : null,
    willRenew: typeof row.will_renew === 'boolean' ? row.will_renew : null,
    startDate: iso(row.start_date),
    endDate: iso(row.end_date),
    originalPurchaseAt: iso(row.original_purchase_at),
    lastVerifiedAt: iso(row.last_verified_at),
    benefitsTerminatedAt: iso(row.benefits_terminated_at),
    verificationStale: isVerificationStale(row, now),
  };
}

export function toLedgerRow(row: Row): AdminGoGoPassLedgerRow {
  return {
    id: idString(row._id) ?? '',
    eventType: text(row.event_type) ?? 'unknown',
    providerEventType: text(row.provider_event_type) ?? 'unknown',
    store: text(row.store) ?? 'unknown',
    storeTransactionId: text(row.store_transaction_id) ?? '',
    originalTransactionId: text(row.original_transaction_id),
    productId: text(row.product_id),
    newProductId: text(row.new_product_id),
    periodType: text(row.period_type),
    environment: environment(row.environment),
    priceMinor: safeInteger(row.price_minor),
    currency: text(row.currency),
    reason: text(row.reason),
    purchasedAt: iso(row.purchased_at),
    expiresAt: iso(row.expires_at),
    observedAt: iso(row.observed_at),
    receivedAt: iso(row.received_at),
    userId: idString(row.user_id),
  };
}

/**
 * Only failed, unmatched and stuck rows are ever selected (inboxFailureFilter),
 * so a received or processing row reaching here is a stuck one.
 */
function inboxKind(row: Row): AdminGoGoPassInboxFailureKind {
  if (row.status === 'failed') return 'failed';
  if (row.status === 'unmatched') return 'unmatched';
  return 'stuck';
}

export function toInboxFailureRow(row: Row): AdminGoGoPassInboxFailureRow {
  return {
    id: idString(row._id) ?? '',
    eventId: text(row.event_id) ?? '',
    eventType: text(row.event_type) ?? 'unknown',
    kind: inboxKind(row),
    inboxStatus: text(row.status) ?? 'unknown',
    failureCode: text(row.failure_code),
    receivedAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    processingStartedAt: iso(row.processing_started_at),
    processingExpiresAt: iso(row.processing_expires_at),
  };
}

function storedSatang(row: Row) {
  const base = safeInteger(row.base_fee_minor);
  const discount = safeInteger(row.discount_minor);
  const final = safeInteger(row.final_fee_minor);
  if (base === null || discount === null || final === null) return null;
  if (base < 0 || discount < 0 || final < 0) return null;
  if (discount + final !== base) return null;
  return { base, discount, final };
}

export function toRedemptionRow(row: Row): AdminGoGoPassRedemptionRow {
  const stored = storedSatang(row);
  const derived = stored
    ? null
    : gogopassWaiverMinorUnits({
        baseFee: typeof row.base_fee === 'number' ? row.base_fee : Number.NaN,
        discount:
          typeof row.discount_amount === 'number'
            ? row.discount_amount
            : Number.NaN,
        finalFee:
          typeof row.final_fee === 'number' ? row.final_fee : Number.NaN,
      });
  const money = stored
    ? {
        baseFeeMinor: stored.base,
        discountMinor: stored.discount,
        finalFeeMinor: stored.final,
        satangSource: 'stored' as const,
      }
    : derived
      ? {
          baseFeeMinor: derived.base_fee_minor,
          discountMinor: derived.discount_minor,
          finalFeeMinor: derived.final_fee_minor,
          satangSource: 'derived' as const,
        }
      : {
          baseFeeMinor: null,
          discountMinor: null,
          finalFeeMinor: null,
          satangSource: 'unavailable' as const,
        };
  return {
    id: idString(row._id) ?? '',
    userId: idString(row.user_id),
    membershipId: idString(row.membership_id),
    withdrawId: idString(row.withdraw_id),
    benefitKey: text(row.benefit_key) ?? 'unknown',
    slot: safeInteger(row.slot),
    periodStart: iso(row.period_start),
    periodEnd: iso(row.period_end),
    ...money,
    policyVersion: text(row.policy_version),
    createdAt: iso(row.createdAt),
  };
}

/**
 * Active RevenueCat memberships the 24h benefit freshness rule no longer
 * trusts. Same predicate as the reconciliation job's member-not-paid phase,
 * so the console and the alert count the same rows.
 */
export function staleVerificationFilter(now: Date): Row {
  return {
    source: 'revenuecat',
    status: 'active',
    provider_app_user_id: { $type: 'string', $ne: '' },
    $or: [
      { last_verified_at: { $exists: false } },
      { last_verified_at: null },
      {
        last_verified_at: {
          $lt: new Date(now.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS),
        },
      },
    ],
  };
}

function stuckInboxClauses(now: Date): Row[] {
  return [
    { status: 'processing', processing_expires_at: { $lte: now } },
    {
      status: 'received',
      createdAt: {
        $lte: new Date(now.getTime() - ADMIN_GOGOPASS_INBOX_STUCK_AFTER_MS),
      },
    },
  ];
}

export function inboxFailureFilter(
  kind: AdminGoGoPassInboxFailureKind | undefined,
  now: Date,
): Row {
  switch (kind) {
    case 'failed':
      return { status: 'failed' };
    case 'unmatched':
      return { status: 'unmatched' };
    case 'stuck':
      return { $or: stuckInboxClauses(now) };
    default:
      return {
        $or: [
          { status: 'failed' },
          { status: 'unmatched' },
          ...stuckInboxClauses(now),
        ],
      };
  }
}

@Injectable()
export class AdminGoGoPassService {
  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly ledgerModel: Model<GoGoPassBillingEvent>,
    @InjectModel(RevenueCatWebhookInbox.name)
    private readonly inboxModel: Model<RevenueCatWebhookInbox>,
    @InjectModel(GoGoPassBenefitRedemption.name)
    private readonly redemptionModel: Model<GoGoPassBenefitRedemption>,
  ) {}

  async listMembers(
    query: AdminGoGoPassMemberQuery,
    now = new Date(),
  ): Promise<AdminGoGoPassPage<AdminGoGoPassMemberRow>> {
    const { page, limit, skip } = pageOf(query);
    const filter: Row = { source: 'revenuecat' };
    const status = optionalText(query.status, 'status');
    if (status) {
      filter.status = requireOneOf(
        status,
        ADMIN_GOGOPASS_MEMBER_STATUSES,
        'status',
      );
    }
    const store = storeFilter(query.store);
    if (store) filter.provider_store = store;

    const search = optionalText(query.search, 'search');
    if (search) {
      if (search.length > ADMIN_GOGOPASS_MAX_SEARCH_LENGTH) {
        throw new BadRequestException('The search you provided is too long.');
      }
      if (OBJECT_ID_HEX.test(search)) {
        filter.user_id = new Types.ObjectId(search);
      } else {
        const regex = mongoCaseInsensitiveRegex(search);
        const accounts = (await this.userModel
          .find(mongoFilter({ $or: [{ email: regex }, { username: regex }] }))
          .select('_id')
          .limit(SEARCH_ACCOUNT_LIMIT)
          .maxTimeMS(ADMIN_GOGOPASS_QUERY_MAX_TIME_MS)
          .lean()
          .exec()) as unknown as Row[];
        const ids = accounts
          .map((account) => idString(account._id))
          .filter((id): id is string => Boolean(id))
          .map((id) => new Types.ObjectId(id));
        if (ids.length === 0) return pageResult([], 0, page, limit);
        filter.user_id = { $in: ids };
      }
    }

    return this.pagedMembers(filter, { _id: -1 }, { page, limit, skip }, now);
  }

  async listStaleVerification(
    query: PageQuery,
    now = new Date(),
  ): Promise<AdminGoGoPassPage<AdminGoGoPassMemberRow>> {
    return this.pagedMembers(
      staleVerificationFilter(now),
      { last_verified_at: 1, _id: 1 },
      pageOf(query),
      now,
    );
  }

  async listLedger(
    query: AdminGoGoPassLedgerQuery,
  ): Promise<AdminGoGoPassPage<AdminGoGoPassLedgerRow>> {
    const { page, limit, skip } = pageOf(query);
    const filter: Row = {};
    const eventType = optionalText(query.eventType, 'event type');
    if (eventType) {
      filter.event_type = requireOneOf(
        eventType,
        GOGOPASS_BILLING_EVENT_TYPES,
        'event type',
      );
    }
    const store = storeFilter(query.store);
    if (store) filter.store = store;
    const userId = optionalText(query.userId, 'user id');
    if (userId) filter.user_id = requireObjectId(userId, 'user id');

    const [rows, total] = await Promise.all([
      this.ledgerModel
        .find(mongoFilter(filter))
        .select(LEDGER_HIDDEN_FIELDS)
        .sort({ _id: -1 })
        .skip(skip)
        .limit(limit)
        .maxTimeMS(ADMIN_GOGOPASS_QUERY_MAX_TIME_MS)
        .lean()
        .exec(),
      this.count(this.ledgerModel, filter),
    ]);
    return pageResult(
      (rows as unknown as Row[]).map(toLedgerRow),
      total,
      page,
      limit,
    );
  }

  async listInboxFailures(
    query: AdminGoGoPassInboxQuery,
    now = new Date(),
  ): Promise<AdminGoGoPassPage<AdminGoGoPassInboxFailureRow>> {
    const { page, limit, skip } = pageOf(query);
    const kindText = optionalText(query.kind, 'failure kind');
    const kind = kindText
      ? requireOneOf(
          kindText,
          ADMIN_GOGOPASS_INBOX_FAILURE_KINDS,
          'failure kind',
        )
      : undefined;
    const filter = inboxFailureFilter(kind, now);
    const [rows, total] = await Promise.all([
      this.inboxModel
        .find(mongoFilter(filter))
        .select(INBOX_HIDDEN_FIELDS)
        .sort({ updatedAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .maxTimeMS(ADMIN_GOGOPASS_QUERY_MAX_TIME_MS)
        .lean()
        .exec(),
      this.count(this.inboxModel, filter),
    ]);
    return pageResult(
      (rows as unknown as Row[]).map(toInboxFailureRow),
      total,
      page,
      limit,
    );
  }

  async listRedemptions(
    query: AdminGoGoPassRedemptionQuery,
  ): Promise<AdminGoGoPassPage<AdminGoGoPassRedemptionRow>> {
    const { page, limit, skip } = pageOf(query);
    const filter: Row = {};
    const userId = optionalText(query.userId, 'user id');
    if (userId) filter.user_id = requireObjectId(userId, 'user id');
    const [rows, total] = await Promise.all([
      this.redemptionModel
        .find(mongoFilter(filter))
        .sort({ _id: -1 })
        .skip(skip)
        .limit(limit)
        .maxTimeMS(ADMIN_GOGOPASS_QUERY_MAX_TIME_MS)
        .lean()
        .exec(),
      this.count(this.redemptionModel, filter),
    ]);
    return pageResult(
      (rows as unknown as Row[]).map(toRedemptionRow),
      total,
      page,
      limit,
    );
  }

  /** Counts only: no personal data, so the summary needs no read audit. */
  async getSummary(now = new Date()): Promise<AdminGoGoPassSummary> {
    const [active, cancelled, expired, stale, failed, unmatched, stuck] =
      await Promise.all([
        this.count(this.membershipModel, {
          source: 'revenuecat',
          status: 'active',
        }),
        this.count(this.membershipModel, {
          source: 'revenuecat',
          status: 'cancelled',
        }),
        this.count(this.membershipModel, {
          source: 'revenuecat',
          status: 'expired',
        }),
        this.count(this.membershipModel, staleVerificationFilter(now)),
        this.count(this.inboxModel, inboxFailureFilter('failed', now)),
        this.count(this.inboxModel, inboxFailureFilter('unmatched', now)),
        this.count(this.inboxModel, inboxFailureFilter('stuck', now)),
      ]);
    return {
      members: { active, cancelled, expired },
      staleVerification: stale,
      inboxFailures: { failed, unmatched, stuck },
      generatedAt: now.toISOString(),
    };
  }

  private async pagedMembers(
    filter: Row,
    sort: Record<string, 1 | -1>,
    { page, limit, skip }: { page: number; limit: number; skip: number },
    now: Date,
  ): Promise<AdminGoGoPassPage<AdminGoGoPassMemberRow>> {
    const [rows, total] = await Promise.all([
      this.membershipModel
        .find(mongoFilter(filter))
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .populate('user_id', 'email username')
        .maxTimeMS(ADMIN_GOGOPASS_QUERY_MAX_TIME_MS)
        .lean()
        .exec(),
      this.count(this.membershipModel, filter),
    ]);
    return pageResult(
      (rows as unknown as Row[]).map((row) => toMemberRow(row, now)),
      total,
      page,
      limit,
    );
  }

  private async count(model: CountableModel, filter: Row): Promise<number> {
    return model
      .countDocuments(mongoFilter(filter))
      .maxTimeMS(ADMIN_GOGOPASS_QUERY_MAX_TIME_MS)
      .exec();
  }
}
