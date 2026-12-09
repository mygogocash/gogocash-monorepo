import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Collection } from 'mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  type AffiliateMintReservation,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import {
  type AdminNotificationReadIndexResult,
  ensureAdminNotificationReadIndex,
} from './admin-notification-read-index';
import { PostgresAdminNotificationAdapter } from './admin-notification.postgres.adapter';
import {
  AdminNotificationPort,
  type MarkReadResult,
  type MemberNameRow,
  type OnHoldConversionRow,
  type OpenMissingOrderClaimRow,
  type PendingReviewOfferRow,
  type PendingWithdrawalRow,
  type StuckReservationRow,
} from './admin-notification.port';
import { AdminNotificationRead } from './schemas/admin-notification-read.schema';
import {
  countrySetInClause,
  mergeMarketScope,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';

/**
 * Claim states still waiting on a person.
 *
 * `approved` and `rejected` are finished work; showing them is exactly the
 * staleness this derived inbox exists to make impossible.
 */
const OPEN_CLAIM_STATUSES = ['pending', 'under_review'] as const;

type StoredRow = Record<string, unknown>;

/** The listed fields a row has. A field it lacks stays absent, and one stored as null stays null. */
function present(row: StoredRow, fields: readonly string[]): StoredRow {
  const copy: StoredRow = {};
  for (const field of fields) {
    if (field in row) copy[field] = row[field];
  }
  return copy;
}

/** A row's id as text, then its listed fields as stored. */
function withTextId(row: StoredRow, fields: readonly string[]): StoredRow {
  return { _id: String(row._id), ...present(row, fields) };
}

/** Mongo / Mongoose duplicate-key (E11000), including nested BulkWriteError. */
export function isAdminNotificationReadDuplicateKey(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ((error as { code?: unknown }).code === 11000) return true;
  const writeErrors = (error as { writeErrors?: unknown }).writeErrors;
  if (!Array.isArray(writeErrors)) return false;
  return writeErrors.some(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { code?: unknown }).code === 11000,
  );
}

/** Upserts that landed before a BulkWriteError aborted the caller's await. */
export function upsertedCountFromBulkWriteError(error: unknown): number {
  if (typeof error !== 'object' || error === null) return 0;
  const result = (error as { result?: { upsertedCount?: unknown } }).result;
  const count = result?.upsertedCount;
  return typeof count === 'number' && Number.isFinite(count) ? count : 0;
}

/**
 * `AdminNotificationPort` on MongoDB (#6402 Part 9). Each method sends the
 * query `AdminNotificationService` sent before the move, call for call: the
 * same filter, projection, sort, limit and lean read, and the same raw
 * reservation collection, reached through the Deeplink model's connection
 * (reservations have no Mongoose model of their own; `InvolveService` and the
 * stuck-reservation sweep reach them the same way).
 *
 * The five bucket reads are plain functions that build their query at once
 * and return its promise, as the service's `Promise.allSettled` array did, so
 * a query that cannot even be built still fails the whole list instead of
 * one bucket. Only ids leave as text; the withdrawal read still projects
 * `method`, which the bell never reads, so the command stays as it was.
 *
 * `markRead` keeps the repair the service ran on E11000: a legacy
 * item-only unique index refuses a second admin's mark, so the adapter drops
 * it (`ensureAdminNotificationReadIndex`) and writes once more; a duplicate on
 * that second write is a same-admin race and adds nothing. Nothing here logs:
 * a failed repair goes back to the service as `index_repair_failed`.
 */
@Injectable()
export class MongoAdminNotificationAdapter extends AdminNotificationPort {
  constructor(
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(AdminNotificationRead.name)
    private readonly readModel: Model<AdminNotificationRead>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(MissionOrder.name)
    private readonly missingOrderModel: Model<MissionOrder>,
  ) {
    super();
  }

  /**
   * Drop the legacy item-only unique index if it is still present. Without
   * this, a second admin's read-all races the first reader's row and returns
   * HTTP 500 while the GET feed still looks fine: the exact production
   * failure on 2026-09-13.
   */
  async ensureReadIndex(): Promise<AdminNotificationReadIndexResult> {
    return ensureAdminNotificationReadIndex(this.readModel.collection);
  }

  private reservations(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  pendingWithdrawals(
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<PendingWithdrawalRow[]> {
    return this.withdrawModel
      .find(mergeMarketScope({ status: 'pending' }, countrySet))
      .select({
        _id: 1,
        user_id: 1,
        amount_net: 1,
        currency: 1,
        method: 1,
        createdAt: 1,
      })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .then((rows) =>
        (rows as unknown as StoredRow[]).map(
          (row) =>
            ({
              ...withTextId(row, []),
              // A member id the withdrawal does not hold (missing, null or
              // empty) stays absent, as the service never looked it up.
              ...(row.user_id ? { user_id: String(row.user_id) } : {}),
              ...present(row, ['amount_net', 'currency', 'createdAt']),
            }) as PendingWithdrawalRow,
        ),
      );
  }

  pendingReviewOffers(
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<PendingReviewOfferRow[]> {
    const offerCountry = countrySetInClause(countrySet);
    const offerFilter: Record<string, unknown> = {
      status: 'pending_review',
    };
    if (offerCountry) {
      Object.assign(offerFilter, offerCountry);
    }
    return this.offerModel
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
      .limit(limit)
      .lean()
      .then((rows) =>
        (rows as unknown as StoredRow[]).map(
          (row) =>
            withTextId(row, [
              'offer_name',
              'offer_name_display',
              'partner_display_name',
              'source',
              'createdAt',
            ]) as PendingReviewOfferRow,
        ),
      );
  }

  /**
   * A provider call that started and never reported back. The member is
   * locked out of that brand until a human clears the row.
   */
  stuckReservations(limit: number): Promise<StuckReservationRow[]> {
    return this.reservations()
      .find({ status: 'provider_started' })
      .project({ _id: 1, offer_id: 1, lease_expires_at: 1 })
      .sort({ lease_expires_at: 1 })
      .limit(limit)
      .toArray()
      .then((rows) =>
        (rows as unknown as StoredRow[]).map(
          (row) =>
            withTextId(row, [
              'offer_id',
              'lease_expires_at',
            ]) as StuckReservationRow,
        ),
      );
  }

  /**
   * The same freeze reason the daily digest reports, and no other: the other
   * quarantine causes have different fixes and no Release button.
   */
  onHoldConversions(limit: number): Promise<OnHoldConversionRow[]> {
    return this.conversionModel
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
      .limit(limit)
      .lean()
      .then((rows) =>
        (rows as unknown as StoredRow[]).map(
          (row) =>
            withTextId(row, [
              'conversion_id',
              'offer_name',
              'datetime_conversion',
            ]) as OnHoldConversionRow,
        ),
      );
  }

  openMissingOrderClaims(limit: number): Promise<OpenMissingOrderClaimRow[]> {
    return this.missingOrderModel
      .find({ status: { $in: [...OPEN_CLAIM_STATUSES] } })
      .select({ _id: 1, offer_name: 1, status: 1, createdAt: 1 })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .then((rows) =>
        (rows as unknown as StoredRow[]).map(
          (row) =>
            withTextId(row, [
              'offer_name',
              'status',
              'createdAt',
            ]) as OpenMissingOrderClaimRow,
        ),
      );
  }

  async memberNames(memberIds: readonly string[]): Promise<MemberNameRow[]> {
    const users = (await this.userModel
      .find({ _id: { $in: memberIds.map((id) => new Types.ObjectId(id)) } })
      .select({ _id: 1, username: 1 })
      .lean()) as unknown as StoredRow[];
    return users.map((user) => withTextId(user, ['username']) as MemberNameRow);
  }

  async readItemKeys(
    itemKeys: readonly string[],
    adminId: string,
  ): Promise<string[]> {
    const rows = (await this.readModel
      .find({ item_key: { $in: [...itemKeys] }, read_by_admin_id: adminId })
      .select({ item_key: 1 })
      .lean()) as unknown as { item_key: string }[];
    return rows.map((row) => row.item_key);
  }

  /**
   * Idempotent and concurrency-safe: the upsert races on the compound unique
   * index (item_key + read_by_admin_id), so the same admin double-clicking
   * gets an E11000 no-op rather than a duplicate row, while a different
   * admin's row is a separate document and is never touched.
   */
  async markRead(
    itemKeys: readonly string[],
    adminId: string,
    readAt: Date,
  ): Promise<MarkReadResult> {
    const ops = itemKeys.map((item_key) => ({
      updateOne: {
        filter: { item_key, read_by_admin_id: adminId },
        // $setOnInsert only: re-marking must not move this admin's read_at.
        update: {
          $setOnInsert: {
            item_key,
            read_by_admin_id: adminId,
            read_at: readAt,
          },
        },
        upsert: true,
      },
    }));

    try {
      const result = await this.readModel.bulkWrite(ops, { ordered: false });
      // Only genuine inserts count, so "marked" never overstates what changed.
      return { outcome: 'marked', inserted: result.upsertedCount ?? 0 };
    } catch (error) {
      if (!isAdminNotificationReadDuplicateKey(error)) throw error;

      // Same-admin race on the compound index is a no-op. Legacy
      // item_key-only uniqueness is NOT: drop it, then retry once so a second
      // admin can finally write their personal row.
      const already = upsertedCountFromBulkWriteError(error);
      try {
        await ensureAdminNotificationReadIndex(this.readModel.collection);
      } catch (ensureError) {
        return {
          outcome: 'index_repair_failed',
          inserted: already,
          failure: ensureError,
        };
      }

      try {
        const retry = await this.readModel.bulkWrite(ops, { ordered: false });
        return {
          outcome: 'marked',
          inserted: (retry.upsertedCount ?? 0) + already,
        };
      } catch (retryError) {
        if (!isAdminNotificationReadDuplicateKey(retryError)) throw retryError;
        // Concurrent same-admin double-click after the index is correct.
        return {
          outcome: 'marked',
          inserted: already + upsertedCountFromBulkWriteError(retryError),
        };
      }
    }
  }
}

/** The admin/notifications port, switching on `DATA_STORE`, for a module's providers. */
export const ADMIN_NOTIFICATION_PORT_PROVIDER: Provider = {
  provide: AdminNotificationPort,
  useFactory: (
    pool: Pool | null | undefined,
    withdrawModel: Model<Withdraw> | undefined,
    offerModel: Model<Offer> | undefined,
    userModel: Model<User> | undefined,
    readModel: Model<AdminNotificationRead> | undefined,
    deeplinkModel: Model<Deeplink> | undefined,
    conversionModel: Model<Conversion> | undefined,
    missingOrderModel: Model<MissionOrder> | undefined,
  ): AdminNotificationPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminNotificationAdapter(pool);
    }
    if (
      !withdrawModel ||
      !offerModel ||
      !userModel ||
      !readModel ||
      !deeplinkModel ||
      !conversionModel ||
      !missingOrderModel
    ) {
      throw new Error(
        'AdminNotification Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminNotificationAdapter(
      withdrawModel,
      offerModel,
      userModel,
      readModel,
      deeplinkModel,
      conversionModel,
      missingOrderModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(AdminNotificationRead.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
  ],
};
