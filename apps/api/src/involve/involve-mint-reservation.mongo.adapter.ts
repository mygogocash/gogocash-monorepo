import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Collection, type Model, Types } from 'mongoose';

import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';

import {
  InvolveMintReservationPort,
  MINT_RESERVATION_LEASE_MS,
  MINT_RESERVATION_REJECTION_COOLDOWN_MS,
  type MintReservationAcquired,
  type MintReservationHolder,
  type MintReservationIdentity,
  type MintReservationRejection,
  type MintReservationRow,
} from './involve-mint-reservation.port';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  AFFILIATE_MINT_RESERVATION_RETENTION_MS,
  type AffiliateMintReservation,
} from './schemas/affiliate-mint-reservation.schema';
import { Deeplink } from './schemas/deeplink.schema';

/**
 * MongoDB's duplicate-key refusal, as `InvolveService` tests the first take
 * (`isDuplicateKeyError`, `involve.service.ts:442`): code 11000 on the error
 * itself, and nothing else. The older 11001 and a duplicate inside
 * `writeErrors` were never read as a duplicate there, so they are not here.
 */
function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/** The only member id the port takes: 24 hex digits. */
const MEMBER_ID = /^[0-9a-f]{24}$/i;

/**
 * The member's id as the store keeps it, an ObjectId, or a refusal before
 * any command is sent. Text in capitals names the same member. Anything
 * that is not 24 hex digits is refused here, `undefined` included, which
 * `new Types.ObjectId()` would otherwise take as "mint a random id".
 */
function storedMemberId(userId: string): Types.ObjectId {
  if (typeof userId !== 'string' || !MEMBER_ID.test(userId)) {
    throw new Error('A mint reservation member id must be 24 hex digits.');
  }
  return new Types.ObjectId(userId);
}

const after = (now: Date, ms: number): Date => new Date(now.getTime() + ms);

/**
 * A stored reservation as the port answers it: a new plain object with
 * every field the row holds, as stored, except that the member's id (an
 * ObjectId in the store) crosses as its 24 lower-case hex digits. A stored
 * null stays null and a missing field stays missing, never the text
 * `'null'`. A member's id stored as anything but an ObjectId (lower-case
 * hex text, say) crosses as null: main's identity check calls
 * `ObjectId.equals` on it and throws, so the row never matches there, and a
 * port that answered the text would let the service accept it. Dates are
 * copied, so no answer shares one with the store or the caller.
 */
function portRow(stored: object): MintReservationRow {
  const row: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stored)) {
    if (key === 'user_id' && value !== null && value !== undefined) {
      row[key] = value instanceof Types.ObjectId ? value.toHexString() : null;
    } else {
      row[key] = value instanceof Date ? new Date(value.getTime()) : value;
    }
  }
  return row as MintReservationRow;
}

/**
 * `InvolveMintReservationPort` on MongoDB (#6465 Part 7b). Each method sends
 * the one command `InvolveService` sends today on
 * `affiliate_mint_reservations` (`involve.service.ts:1708-2249` and
 * `:2663`), with the same filter in the same key order, the same update and
 * the same options, through the raw driver as the service does: no Mongoose
 * cast, default or timestamp applies. The collection is reached the way the
 * service reaches it, through the links' connection
 * (`deeplinkModel.db.collection(...)`), by one private method.
 *
 * What changes at the port: the clock comes in as `now`, and every time is
 * `now` plus or minus the same span the service adds (the lease and the
 * rejection cooldown, exported by the port; the retention; the stuck
 * grace). The member's id comes in as hex and goes to the store as an
 * ObjectId, as the service sent it. `markReservationCommitted` writes one
 * `now` where the service read the clock three times.
 *
 * - `acquire`: `insertOne` (`:1708`). Code 11000 answers `'duplicate'`;
 *   the winner is not read here (the caller reads it with `findById`).
 * - `findById`: `findOne({ _id })` (`:1716` and `:2663`).
 * - The four reclaims: `findOneAndUpdate` with `returnDocument: 'after'`
 *   (`:1733`, `:1763`, `:1949`, `:2000`).
 * - `markPreMintFailed`, `markProviderStarted`, `markProviderRejected`:
 *   `updateOne`, answering whether one row matched (`:1797`, `:1826`,
 *   `:1917`).
 * - `persistProviderResult`: `findOneAndUpdate` with `returnDocument:
 *   'after'` (`:2046`), one attempt; the retries stay in the service.
 * - `findDurableResult`: `findOne` (`:2123`).
 * - `markReservationCommitted`, `reconcileProviderSucceededFromCache`:
 *   `updateOne` (`:2202`, `:2249`).
 *
 * A store failure is rethrown unchanged; the one error read here is the
 * duplicate key of `acquire`. Nothing here logs, retries, opens a
 * transaction, or checks a row's identity: the service keeps all of that.
 */
@Injectable()
export class MongoInvolveMintReservationAdapter extends InvolveMintReservationPort {
  constructor(
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
  ) {
    super();
  }

  async acquire(
    id: string,
    identity: MintReservationIdentity,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationAcquired> {
    const reservation: AffiliateMintReservation = {
      _id: id,
      source: identity.source,
      user_id: storedMemberId(identity.userId),
      offer_id: identity.offerId,
      merchant_id: identity.merchantId,
      destination_hash: identity.destinationHash,
      destination_url: identity.destinationUrl,
      status: 'reserved',
      owner_token: holder.ownerToken,
      attempt_token: holder.attemptToken,
      lease_expires_at: after(now, MINT_RESERVATION_LEASE_MS),
      expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
      created_at: now,
      updated_at: now,
    };
    try {
      await this.mintReservationCollection().insertOne(reservation);
    } catch (error) {
      if (isDuplicateKeyError(error)) return { outcome: 'duplicate' };
      throw error;
    }
    return { outcome: 'inserted', row: portRow(reservation) };
  }

  async findById(id: string): Promise<MintReservationRow | null> {
    const found = await this.mintReservationCollection().findOne({ _id: id });
    return found ? portRow(found) : null;
  }

  async reclaimExpiredUnstarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const reclaimed = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: id,
        status: 'reserved',
        lease_expires_at: { $lte: now },
        provider_started_at: { $exists: false },
      },
      {
        $set: {
          owner_token: holder.ownerToken,
          attempt_token: holder.attemptToken,
          lease_expires_at: after(now, MINT_RESERVATION_LEASE_MS),
          expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
          updated_at: now,
        },
      },
      { returnDocument: 'after' },
    );
    return reclaimed ? portRow(reclaimed) : null;
  }

  async reclaimPreMintFailed(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const reclaimed = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: id,
        status: 'pre_mint_failed',
        provider_started_at: { $exists: false },
      },
      {
        $set: {
          status: 'reserved',
          owner_token: holder.ownerToken,
          attempt_token: holder.attemptToken,
          lease_expires_at: after(now, MINT_RESERVATION_LEASE_MS),
          expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
          updated_at: now,
        },
        $unset: {
          pre_mint_failed_at: '',
          failure_code: '',
        },
      },
      { returnDocument: 'after' },
    );
    return reclaimed ? portRow(reclaimed) : null;
  }

  async reclaimProviderRejected(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const reclaimed = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: id,
        status: 'provider_rejected',
        lease_expires_at: { $lte: now },
      },
      {
        $set: {
          status: 'reserved',
          owner_token: holder.ownerToken,
          attempt_token: holder.attemptToken,
          lease_expires_at: after(now, MINT_RESERVATION_LEASE_MS),
          expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
          updated_at: now,
        },
        $unset: {
          provider_started_at: '',
          provider_rejected_at: '',
          provider_status_code: '',
          failure_code: '',
        },
      },
      { returnDocument: 'after' },
    );
    return reclaimed ? portRow(reclaimed) : null;
  }

  async reclaimExpiredUncertainProviderStarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const stuckCutoff = after(now, -STUCK_RESERVATION_GRACE_MS);
    const reclaimed = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: id,
        status: 'provider_started',
        lease_expires_at: { $lte: stuckCutoff },
        tracked_deeplink: { $exists: false },
        provider_status_code: { $exists: false },
      },
      {
        $set: {
          status: 'reserved',
          owner_token: holder.ownerToken,
          attempt_token: holder.attemptToken,
          lease_expires_at: after(now, MINT_RESERVATION_LEASE_MS),
          expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
          updated_at: now,
        },
        $unset: {
          provider_started_at: '',
          ops_alerted_at: '',
        },
      },
      { returnDocument: 'after' },
    );
    return reclaimed ? portRow(reclaimed) : null;
  }

  async markPreMintFailed(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<boolean> {
    const result = await this.mintReservationCollection().updateOne(
      {
        _id: id,
        status: 'reserved',
        owner_token: holder.ownerToken,
        attempt_token: holder.attemptToken,
        provider_started_at: { $exists: false },
      },
      {
        $set: {
          status: 'pre_mint_failed',
          pre_mint_failed_at: now,
          failure_code: 'upstream_auth_failed',
          expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
          updated_at: now,
        },
      },
    );
    return result.matchedCount === 1;
  }

  async markProviderStarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<boolean> {
    const result = await this.mintReservationCollection().updateOne(
      {
        _id: id,
        status: 'reserved',
        owner_token: holder.ownerToken,
        attempt_token: holder.attemptToken,
        lease_expires_at: { $gt: now },
        provider_started_at: { $exists: false },
      },
      {
        $set: {
          status: 'provider_started',
          provider_started_at: now,
          lease_expires_at: after(now, MINT_RESERVATION_LEASE_MS),
          updated_at: now,
        },
        $unset: { expires_at: '' },
      },
    );
    return result.matchedCount === 1;
  }

  async markProviderRejected(
    id: string,
    holder: MintReservationHolder,
    rejection: MintReservationRejection,
    now: Date,
  ): Promise<boolean> {
    const result = await this.mintReservationCollection().updateOne(
      {
        _id: id,
        status: 'provider_started',
        owner_token: holder.ownerToken,
        attempt_token: holder.attemptToken,
      },
      {
        $set: {
          status: 'provider_rejected',
          provider_rejected_at: now,
          provider_status_code: rejection.statusCode,
          failure_code: rejection.failureCode,
          lease_expires_at: after(now, MINT_RESERVATION_REJECTION_COOLDOWN_MS),
          expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
          updated_at: now,
        },
      },
    );
    return result.matchedCount === 1;
  }

  async persistProviderResult(
    id: string,
    holder: MintReservationHolder,
    trackedDeeplink: string,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const stored = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: id,
        status: 'provider_started',
        owner_token: holder.ownerToken,
        attempt_token: holder.attemptToken,
        lease_expires_at: { $gt: now },
      },
      {
        $set: {
          status: 'provider_succeeded',
          tracked_deeplink: trackedDeeplink,
          provider_succeeded_at: now,
          updated_at: now,
        },
        $unset: { expires_at: '' },
      },
      { returnDocument: 'after' },
    );
    return stored ? portRow(stored) : null;
  }

  async findDurableResult(
    id: string,
    trackedDeeplink: string,
    fence: MintReservationHolder | null,
  ): Promise<MintReservationRow | null> {
    const found = await this.mintReservationCollection().findOne({
      _id: id,
      status: { $in: ['provider_succeeded', 'committed'] },
      tracked_deeplink: trackedDeeplink,
      ...(fence
        ? {
            owner_token: fence.ownerToken,
            attempt_token: fence.attemptToken,
          }
        : {}),
    });
    return found ? portRow(found) : null;
  }

  async markReservationCommitted(
    id: string,
    trackedDeeplink: string,
    now: Date,
  ): Promise<boolean> {
    const result = await this.mintReservationCollection().updateOne(
      {
        _id: id,
        status: { $in: ['provider_succeeded', 'committed'] },
        tracked_deeplink: trackedDeeplink,
      },
      {
        $set: {
          status: 'committed',
          committed_at: now,
          updated_at: now,
          expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
        },
      },
    );
    return result.matchedCount === 1;
  }

  async reconcileProviderSucceededFromCache(
    id: string,
    identity: MintReservationIdentity,
    trackedDeeplink: string,
    now: Date,
  ): Promise<void> {
    const memberId = storedMemberId(identity.userId);
    await this.mintReservationCollection().updateOne(
      {
        _id: id,
        status: 'provider_succeeded',
        source: identity.source,
        user_id: memberId,
        offer_id: identity.offerId,
        merchant_id: identity.merchantId,
        destination_hash: identity.destinationHash,
        destination_url: identity.destinationUrl,
        tracked_deeplink: trackedDeeplink,
      },
      {
        $set: {
          status: 'committed',
          committed_at: now,
          updated_at: now,
          expires_at: after(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
        },
      },
    );
  }

  /** The reservations, through the links' connection, as the service reaches them. */
  private mintReservationCollection(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }
}

/** The mint reservation port, on MongoDB, for `InvolveModule`'s providers. */
export const INVOLVE_MINT_RESERVATION_PORT_PROVIDER: Provider = {
  provide: InvolveMintReservationPort,
  useClass: MongoInvolveMintReservationAdapter,
};
