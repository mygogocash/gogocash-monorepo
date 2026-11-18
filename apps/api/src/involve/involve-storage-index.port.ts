/**
 * Storage readiness for the Involve module (#6465 Part 3). The index routines
 * of `InvolveService` move here: five that make an index exist and one that
 * checks one.
 *
 * Each method sends the commands the service sent before the move and
 * returns only what the service decides on. A store failure throws the
 * store's own error, unchanged. The service still catches it and logs the
 * same line it logged before. Nothing here logs, retries, waits or
 * remembers: the service keeps the latch that joins concurrent calls, the
 * "ready" flag, and the poll that waits for another replica's create.
 *
 * `MongoInvolveStorageIndexAdapter` is the MongoDB side. Every adapter runs
 * `involve-storage-index.port.contract.ts`.
 */

/** What `ensureMintReservationRetentionIndex` reports once the new index is in place. */
export type MintReservationRetentionReady = {
  /**
   * How many of the two earlier retention indexes the store refused to
   * remove, for a reason other than "it is not there". An earlier index that
   * was already gone is not counted. The new index exists when this is not
   * zero, so retention is never lost. The caller logs one warning for each.
   */
  failedLegacyDrops: number;
};

/**
 * What `ensureDestinationIdentityIndex` did. `'duplicates'`: a hashed
 * identity is held by more than one row, so the unique index was not
 * attempted. `'ready'`: the unique index exists.
 */
export type DestinationIdentityIndexOutcome = 'ready' | 'duplicates';

export abstract class InvolveStorageIndexPort {
  /**
   * Makes the unique index on a manual offer's provider identity exist:
   * `{ source, provider_offer_id, provider_merchant_id }`, limited to rows
   * whose `source` is `manual` and whose two provider ids are numbers. Rows
   * outside that predicate may repeat an identity. Safe to call again.
   * Throws the store's error when it refuses the index: two manual rows
   * already share an identity, or an index of that name has other options.
   */
  abstract ensureManualProviderIdentityIndex(): Promise<void>;

  /**
   * Makes the retention index on manual activation receipts exist: a TTL
   * index on `expires_at` that expires a row at that time
   * (`expireAfterSeconds: 0`), limited to rows whose `source` is
   * `shop_detail_manual`, so no other activation event is ever deleted.
   * Writes no row. Safe to call again. Throws the store's error when it
   * refuses the index, for example when an index of that name expires rows
   * at another time.
   */
  abstract ensureManualActivationRetentionIndex(): Promise<void>;

  /**
   * Makes the retention index on mint reservations exist, then removes the
   * two earlier versions of it. The new index is a TTL index on
   * `expires_at` (`expireAfterSeconds: 0`) limited to the settled statuses
   * `reserved`, `committed`, `pre_mint_failed` and `provider_rejected`.
   *
   * The new index is created and confirmed first. The earlier versions are
   * removed afterwards, in the order `_v2` then `_v1`, and only then: if the
   * create fails, nothing is removed, so a failed create can never leave the
   * collection without retention. An earlier version that is already gone is
   * not an error. One the store refuses to remove is counted in
   * `failedLegacyDrops` and the next one is still tried. Safe to call again.
   * Throws the store's error when the new index cannot be created.
   */
  abstract ensureMintReservationRetentionIndex(): Promise<MintReservationRetentionReady>;

  /**
   * Makes the compound index exist that the stuck-reservation sweep and the
   * admin list read: `{ status, lease_expires_at, ops_alerted_at }`, in that
   * order, neither unique nor partial. Safe to call again. Throws the
   * store's error when it refuses the index, for example when an index of
   * that name has another key.
   */
  abstract ensureStuckReservationSweepIndex(): Promise<void>;

  /**
   * Makes the unique destination-identity index exist on the deeplink
   * cache: `{ source, user_id, offer_id, merchant_id, destination_hash }`,
   * limited to rows whose `source` and `destination_hash` are both strings.
   *
   * It looks for a duplicate first. A row counts only when both `source` and
   * `destination_hash` are strings, and two rows are duplicates when all
   * five identity fields are equal. When one pair is found it answers
   * `'duplicates'` and attempts no index. Otherwise it creates the index
   * and answers `'ready'`. Writes no row. Safe to call again. Throws the
   * store's error when the duplicate check or the create is refused, for
   * example when an index of that name has other options.
   */
  abstract ensureDestinationIdentityIndex(): Promise<DestinationIdentityIndexOutcome>;

  /**
   * Whether the unique destination-identity index is there and safe to
   * trust. True only when an index of that exact name exists, is unique, has
   * exactly the five identity keys in that order, and either covers every
   * row or is limited to exactly the string type of `source` and
   * `destination_hash`. A stricter index, with no partial limit, counts. A
   * missing index, or one that differs in the name, the uniqueness, the
   * keys, their order or the limit, answers false. Throws the store's error
   * when it cannot list its indexes: the caller treats that as false.
   */
  abstract hasDestinationIdentityIndex(): Promise<boolean>;
}
