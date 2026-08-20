import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type {
  AdminNotificationInboxResponse,
  AdminNotificationItem,
  AdminNotificationUnreadCountResponse,
} from '@gogocash/contracts';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  formatAdminNotificationKey,
  parseAdminNotificationKey,
} from './admin-notification-key';
import { AdminNotificationRead } from './schemas/admin-notification-read.schema';
import {
  HQ_ACCESS,
  countrySetInClause,
  isEmptyCountryAssignment,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

/** Per-bucket read cap. Two buckets, so at most 100 documents are examined. */
const BUCKET_LIMIT = 50;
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
  source?: string;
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
export class AdminNotificationService {
  constructor(
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(AdminNotificationRead.name)
    private readonly readModel: Model<AdminNotificationRead>,
  ) {}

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

    const [withdrawRows, offerRows] = await Promise.all([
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
          source: 1,
          createdAt: 1,
        })
        .sort({ createdAt: -1 })
        .limit(BUCKET_LIMIT)
        .lean() as unknown as Promise<OfferRow[]>,
    ]);

    const usernameById = await this.resolveUsernames(withdrawRows);

    const items: AdminNotificationItem[] = [
      ...withdrawRows.map((row) => this.toWithdrawItem(row, usernameById)),
      ...offerRows.map((row) => this.toOfferItem(row)),
    ].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

    const readKeys = await this.readKeysAmong(
      items.map((item) => item.key),
      adminId,
    );
    const withRead = items.map((item) => ({
      ...item,
      read: readKeys.has(item.key),
    }));

    // `hasMore` reflects the WINDOW, not the filter: either bucket saturating
    // means the counts below are partial, and a badge that shows an exact number
    // it cannot know is the same category of lie as the copy this replaced.
    const hasMore =
      withdrawRows.length >= BUCKET_LIMIT || offerRows.length >= BUCKET_LIMIT;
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
  ): Promise<AdminNotificationUnreadCountResponse> {
    const { unreadCount, hasMore } = await this.list(
      { filter: 'unread', limit: DEFAULT_LIMIT },
      adminId,
      access,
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
    const result = await this.readModel.bulkWrite(
      valid.map((item_key) => ({
        updateOne: {
          filter: { item_key, read_by_admin_id: adminId },
          // $setOnInsert only: re-marking must not move this admin's read_at.
          update: {
            $setOnInsert: { item_key, read_by_admin_id: adminId, read_at: now },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );

    // Only genuine inserts count, so "marked" never overstates what changed.
    return { marked: result.upsertedCount ?? 0 };
  }

  /** Mark every item currently unread FOR THIS ADMIN read. */
  async markAllRead(
    adminId: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ marked: number }> {
    // Deliberately the derived unread set rather than a timestamp watermark: a
    // watermark is one document cheaper but cannot support the per-row "Read"
    // chip or the All tab's read/unread split, both of which the UI renders.
    const { items } = await this.list(
      { filter: 'unread', limit: 200 },
      adminId,
      access,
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
      .find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } })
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
    const formattedAmount = Number.isFinite(amount)
      ? `${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ''}`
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
        'Untitled offer',
      secondary: (row.source ?? '').trim() || 'unknown source',
      occurredAt: isoOf(row.createdAt),
      href: `/brands/pending/${entityId}`,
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
      .find({ item_key: { $in: [...keys] }, read_by_admin_id: adminId })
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
