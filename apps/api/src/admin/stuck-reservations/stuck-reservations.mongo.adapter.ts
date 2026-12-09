import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Collection, Model } from 'mongoose';
import type { Pool } from 'pg';

import { currentWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  type AffiliateMintReservation,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';

import {
  StuckReservationsPort,
  type CachedDeeplinkIdentity,
  type CachedDeeplinkRow,
  type StuckReservationAdoption,
  type StuckReservationRecord,
} from './stuck-reservations.port';
import { PostgresStuckReservationsAdapter } from './stuck-reservations.postgres.adapter';

/**
 * `StuckReservationsPort` on MongoDB (#6402 Part 32). The reservations have
 * no model: they are the raw `affiliate_mint_reservations` collection of the
 * Deeplink model's connection, and the cached links are that model's raw
 * collection, both reached exactly as `StuckReservationAdminService` reached
 * them before the move (`model.db.collection(name)` and `model.collection`),
 * so the recorded suite's seams stay where they were. Each method sends the
 * call the service sent, call for call:
 * - the stuck list is `find({ status: 'provider_started', lease_expires_at:
 *   { $lte: cutoff } })` with no options, run by `toArray()`;
 * - the cached-link read is `find({ source, user_id, offer_id, merchant_id,
 *   destination_hash }, { session })` then `limit(2)` and `toArray()`, its
 *   `session` `undefined` without a token, as the service's optional
 *   parameter was;
 * - the clear's first read is `findOne({ _id })` with no options;
 * - the adoption's read is `findOne({ _id, status, lease_expires_at: { $lte }
 *   }, { session })`, and its write `updateOne` on the identity, the lease
 *   bound, the provider answer code as read and no tracked link, with `$set`
 *   of the status, the link and the time twice and `$unset` of
 *   `ops_alerted_at`;
 * - the clear's read and write in its run are `findOne` and `updateOne` on the
 *   full identity fence of the row read first (its lease time included),
 *   with `$set` of `provider_rejected` and the time and `$unset` of
 *   `ops_alerted_at`.
 * A row read before the write decides the provider answer code's clause: the
 * same value when the row held the field (a stored null included), `$exists:
 * false` when it did not.
 *
 * Rows leave as the driver read them: plain objects, ids and times in their
 * stored types. No call is caught: a store error reaches the service as the
 * driver threw it.
 */
@Injectable()
export class MongoStuckReservationsAdapter extends StuckReservationsPort {
  constructor(
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
  ) {
    super();
  }

  private reservations(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  private providerStatusFence(row: StuckReservationRecord) {
    return Object.prototype.hasOwnProperty.call(row, 'provider_status_code')
      ? { provider_status_code: row.provider_status_code }
      : { provider_status_code: { $exists: false } };
  }

  /** The identity fence of the clear: the row exactly as `seen`. */
  private unchangedFilter(id: string, seen: StuckReservationRecord) {
    return {
      _id: id,
      status: 'provider_started' as const,
      source: seen.source,
      user_id: seen.user_id,
      offer_id: seen.offer_id,
      merchant_id: seen.merchant_id,
      destination_hash: seen.destination_hash,
      destination_url: seen.destination_url,
      lease_expires_at: seen.lease_expires_at,
      ...this.providerStatusFence(seen),
      tracked_deeplink: { $exists: false },
    };
  }

  async listStartedLeasedBy(cutoff: Date): Promise<StuckReservationRecord[]> {
    return (await this.reservations()
      .find({ status: 'provider_started', lease_expires_at: { $lte: cutoff } })
      .toArray()) as StuckReservationRecord[];
  }

  async findCachedDeeplinks(
    identity: CachedDeeplinkIdentity,
    tx?: TransactionToken,
  ): Promise<CachedDeeplinkRow[]> {
    const session = tx ? mongoSessionOf(tx) : undefined;
    return (await this.deeplinkModel.collection
      .find(
        {
          source: identity.source,
          user_id: identity.user_id,
          offer_id: identity.offer_id,
          merchant_id: identity.merchant_id,
          destination_hash: identity.destination_hash,
        },
        { session },
      )
      .limit(2)
      .toArray()) as CachedDeeplinkRow[];
  }

  async findReservation(id: string): Promise<StuckReservationRecord | null> {
    return (await this.reservations().findOne({
      _id: id,
    })) as StuckReservationRecord | null;
  }

  async findAdoptable(
    id: string,
    cutoff: Date,
    tx: TransactionToken,
  ): Promise<StuckReservationRecord | null> {
    return (await this.reservations().findOne(
      {
        _id: id,
        status: 'provider_started',
        lease_expires_at: { $lte: cutoff },
      },
      { session: mongoSessionOf(tx) },
    )) as StuckReservationRecord | null;
  }

  async findUnchanged(
    id: string,
    seen: StuckReservationRecord,
    tx: TransactionToken,
  ): Promise<StuckReservationRecord | null> {
    return (await this.reservations().findOne(this.unchangedFilter(id, seen), {
      session: mongoSessionOf(tx),
    })) as StuckReservationRecord | null;
  }

  async adoptTrackedDeeplink(
    adoption: StuckReservationAdoption,
    tx: TransactionToken,
  ): Promise<'adopted' | 'not_adopted'> {
    const { id, seen, cutoff, trackedDeeplink, at } = adoption;
    const result = await this.reservations().updateOne(
      {
        _id: id,
        status: 'provider_started',
        source: seen.source,
        user_id: seen.user_id,
        offer_id: seen.offer_id,
        merchant_id: seen.merchant_id,
        destination_hash: seen.destination_hash,
        destination_url: seen.destination_url,
        lease_expires_at: { $lte: cutoff },
        ...this.providerStatusFence(seen),
        tracked_deeplink: { $exists: false },
      },
      {
        $set: {
          status: 'provider_succeeded',
          tracked_deeplink: trackedDeeplink,
          provider_succeeded_at: at,
          updated_at: at,
        },
        $unset: { ops_alerted_at: '' },
      },
      { session: mongoSessionOf(tx) },
    );
    return result.matchedCount === 1 && result.modifiedCount === 1
      ? 'adopted'
      : 'not_adopted';
  }

  async releaseAsRejected(
    id: string,
    seen: StuckReservationRecord,
    at: Date,
    tx: TransactionToken,
  ): Promise<'released' | 'fence_lost'> {
    const result = await this.reservations().updateOne(
      this.unchangedFilter(id, seen),
      {
        $set: { status: 'provider_rejected', updated_at: at },
        // Nothing else in the codebase ever unsets this once the sweep
        // stamps it (stuck-mint-reservation-alert.service.ts), and the
        // reservation `_id` is deterministic per
        // (source, user, offer, merchant, destination_hash) — so without
        // this, a member who gets stuck again on the SAME document is
        // permanently invisible to the alert after the first clear.
        // `reclaimProviderRejectedReservation` (involve.service.ts) does
        // not need the same unset: a retry that thaws `provider_started`
        // (#2161) or reclaims `provider_rejected` already drops
        // `ops_alerted_at` on the reservation write. This clear is the
        // operator path that also reaches `provider_rejected`.
        $unset: { ops_alerted_at: '' },
      },
      { session: mongoSessionOf(tx) },
    );
    return result.matchedCount === 1 && result.modifiedCount === 1
      ? 'released'
      : 'fence_lost';
  }

  async assertWriteFence(tx: TransactionToken): Promise<void> {
    await currentWriteFence()?.assertInSession(mongoSessionOf(tx));
  }
}

export const STUCK_RESERVATIONS_PORT_PROVIDER: FactoryProvider<StuckReservationsPort> =
  {
    provide: StuckReservationsPort,
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(Deeplink.name), optional: true },
    ],
    useFactory: (
      pool: Pool | null | undefined,
      deeplinkModel: Model<Deeplink> | undefined,
    ): StuckReservationsPort => {
      if (resolveDataStoreConfig(process.env).store === 'postgres') {
        if (!pool) {
          throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        }
        return new PostgresStuckReservationsAdapter(pool);
      }
      if (!deeplinkModel) {
        throw new Error(
          'Deeplink model is missing for MongoDB stuck-reservations port.',
        );
      }
      return new MongoStuckReservationsAdapter(deeplinkModel);
    },
  };
