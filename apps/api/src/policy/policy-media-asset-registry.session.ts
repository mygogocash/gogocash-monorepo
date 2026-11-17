import type { ClientSession } from 'mongoose';

import type {
  PolicyMediaDeleteClaimSpec,
  PolicyMediaRegistryIdentity,
} from './policy-media-asset-registry.port';
import type { PolicyMediaRegistryRow } from './policy-media-asset-registry.types';

/**
 * Transitional bridge for a caller that still owns the MongoDB session
 * (`admin`, brand grouping, `brand`, `offer`, and the policy writers that
 * have not moved). The write joins that session. It leaves when those
 * callers take a `TransactionToken` (#6402, #6463, #6464, #6398).
 *
 * `registerActiveInSession` answers `'duplicate'` when the url hash is
 * already taken. The service turns that into today's 409. It does not throw
 * `DuplicateKeyError`: that type has no store code, and this bridge must
 * not change the caller's answer. Every other method rethrows the store's
 * own error.
 */
export abstract class PolicyMediaRegistryCallerSession {
  abstract registerActiveInSession(
    identity: PolicyMediaRegistryIdentity,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null | 'duplicate'>;

  abstract touchActiveInSession(
    urlHash: string,
    url: string,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null>;

  abstract findForTouchInSession(
    urlHash: string,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null>;

  abstract findForDeleteInSession(
    urlHash: string,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null>;

  abstract countCategoriesInSession(
    url: string,
    session: ClientSession,
  ): Promise<number>;

  abstract countOffersInSession(
    url: string,
    session: ClientSession,
  ): Promise<number>;

  abstract countBrandsInSession(
    url: string,
    session: ClientSession,
  ): Promise<number>;

  abstract claimDeleteInSession(
    spec: PolicyMediaDeleteClaimSpec,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null>;

  abstract finalizeDeletedInSession(
    url: string,
    urlHash: string,
    deleteToken: string,
    deletedAt: Date,
    session: ClientSession | undefined,
  ): Promise<boolean>;

  abstract failDeleteInSession(
    url: string,
    urlHash: string,
    deleteToken: string,
    lastError: string,
    failedAt: Date,
    session: ClientSession | undefined,
  ): Promise<boolean>;
}
