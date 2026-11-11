import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Collection } from 'mongoose';
import mongoose, { Model, Types } from 'mongoose';

import type {
  AdminNotificationInboxResponse,
  AdminNotificationItem,
  AdminNotificationUnreadCountResponse,
} from '@gogocash/contracts';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  type AffiliateMintReservation,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { cutMoney2 } from 'src/withdraw/cut-money';
import {
  formatAdminNotificationKey,
  parseAdminNotificationKey,
} from './admin-notification-key';
import {
  ensureAdminNotificationReadIndex,
  isAdminNotificationReadDuplicateKey,
  upsertedCountFromBulkWriteError,
} from './admin-notification-read-index';
import { AdminNotificationRead } from './schemas/admin-notification-read.schema';
import {
  HQ_ACCESS,
  countrySetInClause,
  isEmptyCountryAssignment,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

/** Per-bucket read cap. Five buckets, so at most 250 documents are examined. */
const BUCKET_LIMIT = 50;

/**
 * Claim states still waiting on a person.
 *
 * `approved` and `rejected` are finished work; showing them is exactly the
 * staleness this derived inbox exists to make impossible.
 */
const OPEN_CLAIM_STATUSES = ['pending', 'under_review'] as const;

/**
 * Kinds only a super admin may see.
 *
 * Operator's setup, 2026-09-03: they handle payouts personally, so the
 * withdrawal queue does not appear for the Admin (approver) tier. Everything
 * else is shared work.
 *
 * Filtered SERVER-SIDE, not in the dropdown. A section hidden only in the UI
 * still travels over the wire, and the unread count would still include it —
 * so the badge would promise work the reader cannot find.
 */
/**
 * Sections the two approval tiers see and the lower tiers do not.
 *
 * Withdrawals only, and the line sits there because `approver` is the tier the
 * API gates withdrawal approval on (`roles.guard`: `approver` +
 * `withdraw:approve`). Editors and viewers cannot approve a payout, so the
 * queue is not theirs to carry.
 */
const APPROVAL_TIER_KINDS = new Set<string>(['withdrawal_pending']);

/**
 * Both spellings of both approval tiers; see `user-admin.schema.ts`. Console
 * invites write `super_admin`/`admin`, API-created accounts write
 * `superadmin`/`approver`, and matching only one vocabulary would hide the
 * queue from half the people entitled to it — with no error to show for it.
 *
 * `accountant` (#3113) is the role that approves withdrawals, so the queue is
 * theirs; it has one spelling.
 */
const APPROVAL_TIER_ROLE_SPELLINGS = new Set([
  'superadmin',
  'super_admin',
  'approver',
  'admin',
  'accountant',
]);

/**
 * Fails CLOSED. An absent or unrecognised role gets the restricted view, never
 * the wider one — failing open would leak the withdrawal queue to whoever
 * arrived with a claim we could not read.
 */
function seesApprovalTierKinds(actor?: { role?: string }): boolean {
  return APPROVAL_TIER_ROLE_SPELLINGS.has(String(actor?.role ?? ''));
}
const DEFAULT_LIMIT = 50;

interface WithdrawRow {
  _id: Types.ObjectId;
  user_id?: Types.ObjectId;
  amount_net?: number;
  currency?: string;
  method?: string;
  createdAt?: Date;
}

interface OfferRow {
  _id: Types.ObjectId;
  offer_name?: string;
  offer_name_display?: string;
  partner_display_name?: string;
  source?: string;
  createdAt?: Date;
}

interface StuckReservationRow {
  /** sha256 of the reservation identity — 64 hex, not an ObjectId. */
  _id: string;
  offer_id?: number;
  lease_expires_at?: Date;
}

interface OnHoldConversionRow {
  _id: Types.ObjectId;
  conversion_id?: number | string;
  offer_name?: string;
  datetime_conversion?: Date;
}

interface MissingOrderClaimRow {
  _id: Types.ObjectId;
  offer_name?: string;
  status?: string;
  createdAt?: Date;
}

/**
 * The admin notification inbox, DERIVED on read.
 *
 * Why derived rather than a stored event log with producers: the bell's job is
 * "what needs attention now". A stored log has to be resolved — every approve,
 * reject, and payout would need a matching write to retire its row, and missing
 * one shows the operator work that is already done. Deriving makes staleness
 * structurally impossible, adds ZERO writes to the money path, and cannot be left
 * half-populated by a failed sync. The cost is that it shows open work only, with
 * no history; `AdminActivityEvent` is the right home if history is ever wanted.
 *
 * Both buckets are capped and indexed (`{status, createdAt}` on each collection),
 * and member display names are fetched with a single `$in` — no N+1.
 */
@Injectable()
export class AdminNotificationService implements OnModuleInit {
  private readonly logger = new Logger(AdminNotificationService.name);

  constructor(
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(AdminNotificationRead.name)
    private readonly readModel: Model<AdminNotificationRead>,
    // Reservations have no registered Mongoose model of their own — the native
    // collection is reached through `deeplinkModel.db`, the same route
    // `InvolveService.mintReservationCollection()` and the stuck-reservation
    // sweep both use.
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(MissionOrder.name)
    private readonly missingOrderModel: Model<MissionOrder>,
  ) {}

  /**
   * Drop the legacy item-only unique index if it is still present. Without this,
   * a second admin's read-all races the first reader's row and returns HTTP 500
   * while the GET feed still looks fine — the exact production failure on
   * 2026-09-13.
   */
  async onModuleInit(): Promise<void> {
    try {
      const result = await ensureAdminNotificationReadIndex(
        this.readModel.collection,
      );
      if (result !== 'ready') {
        this.logger.log(`admin_notification_reads index ensure: ${result}`);
      }
    } catch (error) {
      // Boot must not die on an index race; markRead retries the ensure on E11000.
      this.logger.error(
        `admin_notification_reads index ensure failed: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  private reservations(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  /**
   * #1863: `adminId` is REQUIRED, not optional. Read state is per-admin, and an
   * optional parameter here would silently fall back to a team-wide answer at
   * any call site that forgot it — the exact bug this change removes.
   */
  async list(
    query: {
      filter?: 'unread' | 'all';
      limit?: number;
    },
    adminId: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: { role?: string },
  ): Promise<AdminNotificationInboxResponse> {
    const filter = query.filter ?? 'unread';
    const limit = query.limit ?? DEFAULT_LIMIT;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { items: [], unreadCount: 0, hasMore: false };
    }

    const withdrawFilter = mergeMarketScope(
      { status: 'pending' },
      access.countrySet,
    );
    const offerCountry = countrySetInClause(access.countrySet);
    const offerFilter: Record<string, unknown> = {
      status: 'pending_review',
    };
    if (offerCountry) {
      Object.assign(offerFilter, offerCountry);
    }

    // One failed bucket must not 500 the whole bell — withdrawals can still
    // render while stuck-reservations or claims are briefly unavailable.
    const [
      withdrawResult,
      offerResult,
      stuckResult,
      onHoldResult,
      claimResult,
    ] = await Promise.allSettled([
      this.withdrawModel
        .find(withdrawFilter)
        .select({
          _id: 1,
          user_id: 1,
          amount_net: 1,
          currency: 1,
          method: 1,
          createdAt: 1,
        })
        .sort({ createdAt: -1 })
        .limit(BUCKET_LIMIT)
        .lean() as unknown as Promise<WithdrawRow[]>,
      this.offerModel
        .find(offerFilter)
        .select({
          _id: 1,
          offer_name: 1,
          offer_name_display: 1,
          partner_display_name: 1,
          source: 1,
          createdAt: 1,
        })
        .sort({ createdAt: -1 })
        .limit(BUCKET_LIMIT)
        .lean() as unknown as Promise<OfferRow[]>,
      // A provider call that started and never reported back. The member is
      // locked out of that brand until a human clears the row.
      this.reservations()
        .find({ status: 'provider_started' })
        .project({ _id: 1, offer_id: 1, lease_expires_at: 1 })
        .sort({ lease_expires_at: 1 })
        .limit(BUCKET_LIMIT)
        .toArray() as unknown as Promise<StuckReservationRow[]>,
      // The same freeze reason the daily digest reports, and no other: the
      // other quarantine causes have different fixes and no Release button.
      this.conversionModel
        .find({
          conversion_status: 'quarantined',
          flag_reason: 'unmatched_attribution',
        })
        .select({
          _id: 1,
          conversion_id: 1,
          offer_name: 1,
          datetime_conversion: 1,
        })
        .sort({ datetime_conversion: -1 })
        .limit(BUCKET_LIMIT)
        .lean() as unknown as Promise<OnHoldConversionRow[]>,
      this.missingOrderModel
        .find({ status: mongoose.trusted({ $in: [...OPEN_CLAIM_STATUSES] }) })
        .select({ _id: 1, offer_name: 1, status: 1, createdAt: 1 })
        .sort({ createdAt: -1 })
        .limit(BUCKET_LIMIT)
        .lean() as unknown as Promise<MissingOrderClaimRow[]>,
    ]);

    const withdrawRows = settledRows(
      withdrawResult,
      'withdrawals',
      this.logger,
    );
    const offerRows = settledRows(offerResult, 'offers', this.logger);
    const stuckRows = settledRows(
      stuckResult,
      'stuck_reservations',
      this.logger,
    );
    const onHoldRows = settledRows(
      onHoldResult,
      'conversions_on_hold',
      this.logger,
    );
    const claimRows = settledRows(
      claimResult,
      'missing_order_claims',
      this.logger,
    );

    const usernameById = await this.resolveUsernames(withdrawRows);

    const items: AdminNotificationItem[] = [
      ...withdrawRows.map((row) => this.toWithdrawItem(row, usernameById)),
      ...offerRows.map((row) => this.toOfferItem(row)),
      ...stuckRows.map((row) => this.toStuckReservationItem(row)),
      ...onHoldRows.map((row) => this.toOnHoldConversionItem(row)),
      ...claimRows.map((row) => this.toMissingOrderClaimItem(row)),
      // One list across every kind, not blocks per kind: a member frozen for
      // three days outranks a brand added this morning.
    ]
      .filter(
        (item) =>
          !APPROVAL_TIER_KINDS.has(item.kind) || seesApprovalTierKinds(actor),
      )
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

    const readKeys = await this.readKeysAmong(
      items.map((item) => item.key),
      adminId,
    );
    const withRead = items.map((item) => ({
      ...item,
      read: readKeys.has(item.key),
    }));

    // `hasMore` reflects the WINDOW, not the filter: any bucket saturating
    // means the counts below are partial, and a badge that shows an exact number
    // it cannot know is the same category of lie as the copy this replaced.
    const hasMore =
      withdrawRows.length >= BUCKET_LIMIT ||
      offerRows.length >= BUCKET_LIMIT ||
      stuckRows.length >= BUCKET_LIMIT ||
      onHoldRows.length >= BUCKET_LIMIT ||
      claimRows.length >= BUCKET_LIMIT;
    const unreadCount = withRead.filter((item) => !item.read).length;
    const visible =
      filter === 'unread' ? withRead.filter((i) => !i.read) : withRead;

    return {
      items: visible.slice(0, limit),
      unreadCount,
      hasMore: hasMore || visible.length > limit,
    };
  }

  async unreadCount(
    adminId: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: { role?: string },
  ): Promise<AdminNotificationUnreadCountResponse> {
    const { unreadCount, hasMore } = await this.list(
      { filter: 'unread', limit: DEFAULT_LIMIT },
      adminId,
      access,
      actor,
    );
    return { unreadCount, hasMore };
  }

  /**
   * Mark the given keys read FOR THIS ADMIN ONLY (#1863). Idempotent and
   * concurrency-safe: the upsert races on the compound unique index
   * (item_key + read_by_admin_id), so the same admin double-clicking gets an
   * E11000 no-op rather than a duplicate row, while a different admin's row is
   * a separate document and is never touched.
   */
  async markRead(
    keys: readonly string[],
    adminId: string,
  ): Promise<{ marked: number }> {
    // Ignore anything unparsable rather than writing a row that matches no item.
    const valid = [
      ...new Set(keys.filter((key) => parseAdminNotificationKey(key) !== null)),
    ];
    if (valid.length === 0) return { marked: 0 };

    const now = new Date();
    const ops = valid.map((item_key) => ({
      updateOne: {
        filter: { item_key, read_by_admin_id: adminId },
        // $setOnInsert only: re-marking must not move this admin's read_at.
        update: mongoose.trusted({
          $setOnInsert: { item_key, read_by_admin_id: adminId, read_at: now },
        }),
        upsert: true,
      },
    }));

    try {
      const result = await this.readModel.bulkWrite(ops, { ordered: false });
      // Only genuine inserts count, so "marked" never overstates what changed.
      return { marked: result.upsertedCount ?? 0 };
    } catch (error) {
      if (!isAdminNotificationReadDuplicateKey(error)) throw error;

      // Same-admin race on the compound index is a no-op. Legacy
      // item_key-only uniqueness is NOT — drop it, then retry once so a second
      // admin can finally write their personal row.
      const already = upsertedCountFromBulkWriteError(error);
      try {
        await ensureAdminNotificationReadIndex(this.readModel.collection);
      } catch (ensureError) {
        this.logger.error(
          `admin_notification_reads index ensure after E11000 failed: ${
            ensureError instanceof Error ? ensureError.message : 'unknown error'
          }`,
        );
        return { marked: already };
      }

      try {
        const retry = await this.readModel.bulkWrite(ops, { ordered: false });
        return { marked: (retry.upsertedCount ?? 0) + already };
      } catch (retryError) {
        if (!isAdminNotificationReadDuplicateKey(retryError)) throw retryError;
        // Concurrent same-admin double-click after the index is correct.
        return {
          marked: already + upsertedCountFromBulkWriteError(retryError),
        };
      }
    }
  }

  /** Mark every item currently unread FOR THIS ADMIN read. */
  async markAllRead(
    adminId: string,
    access: AdminGeoAccess = HQ_ACCESS,
    // Same actor as `list`, so "read all" marks exactly what this reader can
    // SEE. Without it the call fails closed and a super admin's read-all would
    // silently skip the withdrawal queue.
    actor?: { role?: string },
  ): Promise<{ marked: number }> {
    // Deliberately the derived unread set rather than a timestamp watermark: a
    // watermark is one document cheaper but cannot support the per-row "Read"
    // chip or the All tab's read/unread split, both of which the UI renders.
    const { items } = await this.list(
      { filter: 'unread', limit: 200 },
      adminId,
      access,
      actor,
    );
    return this.markRead(
      items.map((item) => item.key),
      adminId,
    );
  }

  private async resolveUsernames(
    rows: readonly WithdrawRow[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        rows
          .map((row) => row.user_id)
          .filter((id): id is Types.ObjectId => Boolean(id))
          .map((id) => String(id)),
      ),
    ];
    if (ids.length === 0) return new Map();

    // One query for the whole page — never one per row.
    const users = (await this.userModel
      .find({
        _id: mongoose.trusted({ $in: ids.map((id) => new Types.ObjectId(id)) }),
      })
      .select({ _id: 1, username: 1 })
      .lean()) as unknown as { _id: Types.ObjectId; username?: string }[];

    return new Map(
      users.map((user) => [String(user._id), (user.username ?? '').trim()]),
    );
  }

  private toWithdrawItem(
    row: WithdrawRow,
    usernameById: Map<string, string>,
  ): AdminNotificationItem {
    const entityId = String(row._id);
    const amount = Number(row.amount_net ?? Number.NaN);
    const currency = (row.currency ?? '').trim();
    // #3106: cut to 2 decimals before formatting, never rounded.
    const formattedAmount = Number.isFinite(amount)
      ? `${cutMoney2(amount).toLocaleString('en-US', { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ''}`
      : 'Amount unavailable';

    return {
      key: formatAdminNotificationKey('withdrawal_pending', entityId),
      kind: 'withdrawal_pending',
      entityId,
      title: 'New withdrawal request',
      // "Unknown member" rather than an empty string: a blank row reads as a
      // rendering bug, and an operator needs to know the name is genuinely absent.
      primary: usernameById.get(String(row.user_id ?? '')) || 'Unknown member',
      secondary: formattedAmount,
      occurredAt: isoOf(row.createdAt),
      href: '/withdraw',
      read: false,
    };
  }

  private toOfferItem(row: OfferRow): AdminNotificationItem {
    const entityId = String(row._id);
    return {
      key: formatAdminNotificationKey('offer_pending_review', entityId),
      kind: 'offer_pending_review',
      entityId,
      title: 'New brand pending review',
      primary:
        (row.offer_name_display ?? '').trim() ||
        (row.offer_name ?? '').trim() ||
        (row.partner_display_name ?? '').trim() ||
        'Untitled offer',
      secondary: (row.source ?? '').trim() || 'unknown source',
      occurredAt: isoOf(row.createdAt),
      href: `/brands/pending/${entityId}`,
      read: false,
    };
  }

  /**
   * A provider call that started and never reported back.
   *
   * No member name: the reservation row carries a `user_id`, but this inbox is
   * read by every admin and the row's own identifier is enough to find it on
   * the Stuck Reservations screen. The brand is what makes it recognisable.
   */
  private toStuckReservationItem(
    row: StuckReservationRow,
  ): AdminNotificationItem {
    const entityId = String(row._id);
    return {
      key: formatAdminNotificationKey('affiliate_reservation_stuck', entityId),
      kind: 'affiliate_reservation_stuck',
      entityId,
      title: 'Member blocked from a brand',
      primary: row.offer_id ? `Brand #${row.offer_id}` : 'Unknown brand',
      secondary: 'Cannot earn cashback until cleared',
      // The lease expiry is when it became stuck, which is the wait the
      // operator is being asked to judge.
      occurredAt: isoOf(row.lease_expires_at),
      href: '/stuck-reservations',
      read: false,
    };
  }

  /** The shop is paying us; only the member's share is frozen. */
  private toOnHoldConversionItem(
    row: OnHoldConversionRow,
  ): AdminNotificationItem {
    const entityId = String(row._id);
    return {
      key: formatAdminNotificationKey('conversion_on_hold', entityId),
      kind: 'conversion_on_hold',
      entityId,
      title: 'Cashback on hold',
      primary: (row.offer_name ?? '').trim() || 'Unknown shop',
      secondary: row.conversion_id
        ? `Conversion ${row.conversion_id}`
        : 'Awaiting release',
      occurredAt: isoOf(row.datetime_conversion),
      href: '/conversion',
      read: false,
    };
  }

  /**
   * The only queue here a CUSTOMER raised themselves, and the only one whose
   * absence they can see: they asked where their cashback went.
   */
  private toMissingOrderClaimItem(
    row: MissingOrderClaimRow,
  ): AdminNotificationItem {
    const entityId = String(row._id);
    return {
      key: formatAdminNotificationKey('missing_order_claim', entityId),
      kind: 'missing_order_claim',
      entityId,
      title: 'Missing cashback claim',
      primary: (row.offer_name ?? '').trim() || 'Unknown shop',
      secondary:
        row.status === 'under_review' ? 'Under review' : 'Waiting for review',
      occurredAt: isoOf(row.createdAt),
      href: '/missing-orders',
      read: false,
    };
  }

  private async readKeysAmong(
    keys: readonly string[],
    adminId: string,
  ): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    // Scoped to the caller: this is the single query that decides read/unread
    // for the whole inbox, so leaving it team-wide would keep the old shared
    // behaviour no matter what the write path does.
    const rows = (await this.readModel
      .find({
        item_key: mongoose.trusted({ $in: [...keys] }),
        read_by_admin_id: adminId,
      })
      .select({ item_key: 1 })
      .lean()) as unknown as { item_key: string }[];
    return new Set(rows.map((row) => row.item_key));
  }
}

/** Epoch rather than an empty string, so sorting stays total on legacy rows. */
function isoOf(value: Date | undefined): string {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : new Date(0).toISOString();
}

function settledRows<T>(
  result: PromiseSettledResult<T[]>,
  bucket: string,
  logger: Logger,
): T[] {
  if (result.status === 'fulfilled') return result.value;
  logger.error(
    `admin notification bucket "${bucket}" failed: ${
      result.reason instanceof Error ? result.reason.message : 'unknown error'
    }`,
  );
  return [];
}
