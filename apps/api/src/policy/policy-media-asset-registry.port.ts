import type { TransactionToken } from 'src/data-access/transaction.port';

import type { PolicyMediaRegistryRow } from './policy-media-asset-registry.types';

/**
 * The policy media asset registry's port (#6462 Part 3).
 *
 * `PolicyMediaAssetRegistryService` registers, attaches, claims and finishes
 * a command-owned media URL through it. `MongoPolicyMediaAssetRegistryAdapter`
 * is the MongoDB side. A caller that still owns a MongoDB session uses
 * `PolicyMediaRegistryCallerSession`, not this port.
 *
 * Writes that only run inside a transaction take `tx: TransactionToken`.
 * `finalizeDeleted` and `failDelete` also run with no transaction, so they
 * take `tx: TransactionToken | null` (`null` is the write outside one).
 *
 * A duplicate url hash inside a transaction throws `DuplicateKeyError` and
 * poisons `tx`. It is not a named result. Any other store failure throws.
 * Rows are plain objects. A missing row is `null`, never an empty document
 * stood in for a failure.
 */

export type PolicyMediaRegistryIdentity = {
  url_hash: string;
  url: string;
  provider: 'r2';
  ownership: 'command-owned';
  owner_key: string;
  owner_attempt_token: string;
  bucket: string;
  object_key: string;
  content_sha256: string;
  original_name: string;
  content_type?: string;
};

/** The compare-and-swap that moves an unreferenced row to `deleting`. */
export type PolicyMediaDeleteClaimSpec = {
  id: unknown;
  urlHash: string;
  url: string;
  revision: number;
  now: Date;
  deleteToken: string;
  deleteLeaseExpiresAt: Date;
};

export abstract class PolicyMediaAssetRegistryPort {
  /** Upsert the active fence. `null` when the write matches nothing. */
  abstract registerActive(
    identity: PolicyMediaRegistryIdentity,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null>;

  /** Bump the active row. `null` when no active row has this exact url. */
  abstract touchActive(
    urlHash: string,
    url: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null>;

  abstract findForTouch(
    urlHash: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null>;

  abstract findForDelete(
    urlHash: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null>;

  abstract countCategories(url: string, tx: TransactionToken): Promise<number>;

  abstract countOffers(url: string, tx: TransactionToken): Promise<number>;

  abstract countBrands(url: string, tx: TransactionToken): Promise<number>;

  /** `null` when the revision fence lost the race. */
  abstract claimDelete(
    spec: PolicyMediaDeleteClaimSpec,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null>;

  abstract finalizeDeleted(
    url: string,
    urlHash: string,
    deleteToken: string,
    deletedAt: Date,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  abstract failDelete(
    url: string,
    urlHash: string,
    deleteToken: string,
    lastError: string,
    failedAt: Date,
    tx: TransactionToken | null,
  ): Promise<boolean>;
}
