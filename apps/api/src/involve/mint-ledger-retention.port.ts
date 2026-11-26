import type { Types } from 'mongoose';

/**
 * The mint-ledger retention sweep's store reads and writes (#3109), as a port
 * of the data-access layer (#6398 Part 3). `MintLedgerRetentionService`
 * decides which rows to keep longer; the adapter sends the queries it sent
 * before the move. `User`, `Offer` and `Conversion` belong to other modules
 * and are injected only here. `MongoMintLedgerRetentionAdapter` is the MongoDB
 * side. Every adapter runs `mint-ledger-retention.port.contract.ts`.
 */

/** A committed reservation row due to expire within the retention window. */
export type MintLedgerDueRow = {
  _id: string;
  user_id: Types.ObjectId;
  offer_id: number;
  created_at: unknown;
  expires_at: unknown;
};

/** A member row as the live-member filter reads it. */
export type MintLedgerLiveMemberRow = {
  _id: unknown;
};

/** An offer card for Involve relink ids. */
export type MintLedgerOfferCardRow = {
  offer_id?: unknown;
  merchant_id?: unknown;
  provider_offer_id?: unknown;
  provider_merchant_id?: unknown;
};

/** A conversion row the sweep matches for retention. */
export type MintLedgerOrderRow = {
  user_id?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  conversion_status?: unknown;
  datetime_conversion?: unknown;
  lifecycle_occurred_at?: unknown;
  updatedAt?: unknown;
};

/** A committed ledger row on a provider id, for direct-first. */
export type MintLedgerOwnMintRow = {
  user_id?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  created_at?: unknown;
};

export abstract class MintLedgerRetentionPort {
  /**
   * Committed rows whose `expires_at` is after `now` and on or before
   * `windowEnd`, earliest deadline first, at most `limit` rows (the service
   * reads `limit + 1` to detect truncation).
   */
  abstract findDueReservations(input: {
    now: Date;
    windowEnd: Date;
    limit: number;
  }): Promise<MintLedgerDueRow[]>;

  /** Members who are not erased and not waiting for deletion. */
  abstract findLiveMembers(
    memberIds: readonly Types.ObjectId[],
  ): Promise<MintLedgerLiveMemberRow[]>;

  /**
   * Involve catalogue cards for the offer ids: `source` is `involve` or null.
   */
  abstract findInvolveOfferCards(
    offerIds: readonly number[],
  ): Promise<MintLedgerOfferCardRow[]>;

  /**
   * Member orders on the programme ids, excluding other networks, placed on or
   * after `earliestMadeAt`, newest first, at most `orderLimit` rows.
   */
  abstract findOrdersForRetention(input: {
    memberIds: readonly Types.ObjectId[];
    offerIds: readonly number[];
    excludedSources: readonly string[];
    earliestMadeAt: Date;
    orderLimit: number;
  }): Promise<MintLedgerOrderRow[]>;

  /**
   * Committed rows on relinked provider offer ids for the members, for
   * direct-first.
   */
  abstract findOwnCommittedMints(input: {
    memberIds: readonly Types.ObjectId[];
    offerIds: readonly number[];
  }): Promise<MintLedgerOwnMintRow[]>;

  /**
   * Raises `expires_at` with `$max` when the row is still committed and not
   * past its deadline at write time.
   */
  abstract extendReservationExpiry(
    reservationId: string,
    expiresAt: Date,
  ): Promise<void>;
}
