import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import {
  PolicyMediaAssetRegistryPort,
  type PolicyMediaDeleteClaimSpec,
  type PolicyMediaRegistryIdentity,
} from './policy-media-asset-registry.port';
import { PolicyMediaRegistryCallerSession } from './policy-media-asset-registry.session';
import type {
  PolicyMediaAttachResult,
  PolicyMediaDeleteClaimResult,
  PolicyMediaReferenceCounts,
  PolicyMediaRegistryRow,
} from './policy-media-asset-registry.types';

export type {
  PolicyMediaAttachResult,
  PolicyMediaDeleteClaimResult,
  PolicyMediaRegistryRow,
} from './policy-media-asset-registry.types';

const DELETE_LEASE_MS = 60_000;
const MAX_LAST_ERROR_LENGTH = 1_000;

type VerifiedCommandOwnedAsset = CommandOwnedStoredMediaAsset & {
  sha256: string;
  original_name: string;
};

type RegistryRead = {
  register(
    identity: PolicyMediaRegistryIdentity,
  ): Promise<PolicyMediaRegistryRow | null | 'duplicate'>;
  touchActive(
    urlHash: string,
    url: string,
  ): Promise<PolicyMediaRegistryRow | null>;
  findForTouch(urlHash: string): Promise<PolicyMediaRegistryRow | null>;
  findForDelete(urlHash: string): Promise<PolicyMediaRegistryRow | null>;
  countCategories(url: string): Promise<number>;
  countOffers(url: string): Promise<number>;
  countBrands(url: string): Promise<number>;
  claimDelete(
    spec: PolicyMediaDeleteClaimSpec,
  ): Promise<PolicyMediaRegistryRow | null>;
  finalize(
    url: string,
    urlHash: string,
    deleteToken: string,
    deletedAt: Date,
  ): Promise<boolean>;
  fail(
    url: string,
    urlHash: string,
    deleteToken: string,
    lastError: string,
    failedAt: Date,
  ): Promise<boolean>;
};

export function normalizePolicyMediaUrl(value: unknown): string {
  if (typeof value !== 'string') {
    throw new BadRequestException('A policy media URL is required.');
  }
  const normalized = value.trim();
  if (!normalized) {
    throw new BadRequestException('A policy media URL is required.');
  }
  return normalized;
}

export function policyMediaUrlHash(value: unknown): string {
  return createHash('sha256')
    .update(normalizePolicyMediaUrl(value))
    .digest('hex');
}

function verifiedCommandOwnedAsset(
  value: CommandOwnedStoredMediaAsset,
): VerifiedCommandOwnedAsset {
  if (
    !value ||
    value.provider !== 'r2' ||
    value.ownership !== 'command-owned' ||
    typeof value.owner_key !== 'string' ||
    !value.owner_key ||
    typeof value.owner_attempt_token !== 'string' ||
    !value.owner_attempt_token ||
    typeof value.bucket !== 'string' ||
    !value.bucket ||
    typeof value.object_key !== 'string' ||
    !value.object_key ||
    typeof value.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.sha256) ||
    typeof value.original_name !== 'string' ||
    !value.original_name
  ) {
    throw new BadRequestException(
      'Policy media registry requires a verified command-owned R2 asset.',
    );
  }
  normalizePolicyMediaUrl(value.url);
  return value as VerifiedCommandOwnedAsset;
}

function registryConflict(message: string): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'POLICY_MEDIA_ASSET_REGISTRY_CONFLICT',
    message,
  });
}

function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    MAX_LAST_ERROR_LENGTH,
  );
}

function isTransactionToken(
  scope: ClientSession | TransactionToken | null | undefined,
): scope is TransactionToken {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    (scope as TransactionToken).kind === 'transaction-token'
  );
}

function identityOf(
  asset: VerifiedCommandOwnedAsset,
  url: string,
): PolicyMediaRegistryIdentity {
  return {
    url_hash: policyMediaUrlHash(url),
    url,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: asset.owner_key,
    owner_attempt_token: asset.owner_attempt_token,
    bucket: asset.bucket,
    object_key: asset.object_key,
    content_sha256: asset.sha256,
    original_name: asset.original_name,
    ...(asset.content_type ? { content_type: asset.content_type } : {}),
  };
}

/**
 * A session caller still receives the store error its write threw. When a
 * duplicate wrapper carries that error as `cause`, the cause is the error
 * that leaves. `DuplicateKeyError` stays on the token methods.
 */
function rethrowCallerStoreError(error: unknown): never {
  if (error instanceof DuplicateKeyError && error.cause !== undefined) {
    throw error.cause;
  }
  throw error;
}

/**
 * Lifecycle fence for a verified command-owned media URL. Persistence lives
 * on `PolicyMediaAssetRegistryPort`. Callers that still pass a `ClientSession`
 * use `PolicyMediaRegistryCallerSession` until they move.
 */
@Injectable()
export class PolicyMediaAssetRegistryService {
  constructor(
    private readonly registry: PolicyMediaAssetRegistryPort,
    private readonly callerSessions: PolicyMediaRegistryCallerSession,
  ) {}

  async registerCommandOwned(
    value: CommandOwnedStoredMediaAsset,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow> {
    return this.registerOwned(this.tokenRead(tx), value);
  }

  async registerCommandOwnedInSession(
    value: CommandOwnedStoredMediaAsset,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow> {
    try {
      return await this.registerOwned(this.sessionRead(session), value);
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (error instanceof DuplicateKeyError) {
        throw registryConflict(
          'The media URL is already registered with another identity or lifecycle state.',
        );
      }
      throw error;
    }
  }

  async touchAttach(
    value: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaAttachResult> {
    return this.touchOwned(this.tokenRead(tx), value);
  }

  async touchAttachInSession(
    value: string,
    session: ClientSession,
  ): Promise<PolicyMediaAttachResult> {
    try {
      return await this.touchOwned(this.sessionRead(session), value);
    } catch (error) {
      rethrowCallerStoreError(error);
    }
  }

  async beginDelete(
    value: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaDeleteClaimResult> {
    return this.deleteOwned(this.tokenRead(tx), value);
  }

  async beginDeleteInSession(
    value: string,
    session: ClientSession,
  ): Promise<PolicyMediaDeleteClaimResult> {
    try {
      return await this.deleteOwned(this.sessionRead(session), value);
    } catch (error) {
      rethrowCallerStoreError(error);
    }
  }

  async finalizeDeleted(
    value: string,
    deleteToken: string,
    session?: ClientSession,
  ): Promise<boolean>;
  async finalizeDeleted(
    value: string,
    deleteToken: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;
  async finalizeDeleted(
    value: string,
    deleteToken: string,
    scope?: ClientSession | TransactionToken | null,
  ): Promise<boolean> {
    const run = () => this.finishOwned(this.readFor(scope), value, deleteToken);
    if (isTransactionToken(scope) || scope === null || scope === undefined) {
      return run();
    }
    try {
      return await run();
    } catch (error) {
      rethrowCallerStoreError(error);
    }
  }

  async failDelete(
    value: string,
    deleteToken: string,
    error: unknown,
    session?: ClientSession,
  ): Promise<boolean>;
  async failDelete(
    value: string,
    deleteToken: string,
    error: unknown,
    tx: TransactionToken | null,
  ): Promise<boolean>;
  async failDelete(
    value: string,
    deleteToken: string,
    error: unknown,
    scope?: ClientSession | TransactionToken | null,
  ): Promise<boolean> {
    const run = () =>
      this.failOwned(this.readFor(scope), value, deleteToken, error);
    if (isTransactionToken(scope) || scope === null || scope === undefined) {
      return run();
    }
    try {
      return await run();
    } catch (caught) {
      rethrowCallerStoreError(caught);
    }
  }

  private readFor(
    scope: ClientSession | TransactionToken | null | undefined,
  ): RegistryRead {
    if (isTransactionToken(scope)) return this.tokenRead(scope);
    return this.sessionRead(scope ?? undefined);
  }

  private tokenRead(tx: TransactionToken): RegistryRead {
    const port = this.registry;
    return {
      register: (identity) => port.registerActive(identity, tx),
      touchActive: (urlHash, url) => port.touchActive(urlHash, url, tx),
      findForTouch: (urlHash) => port.findForTouch(urlHash, tx),
      findForDelete: (urlHash) => port.findForDelete(urlHash, tx),
      countCategories: (url) => port.countCategories(url, tx),
      countOffers: (url) => port.countOffers(url, tx),
      countBrands: (url) => port.countBrands(url, tx),
      claimDelete: (spec) => port.claimDelete(spec, tx),
      finalize: (url, urlHash, deleteToken, deletedAt) =>
        port.finalizeDeleted(url, urlHash, deleteToken, deletedAt, tx),
      fail: (url, urlHash, deleteToken, lastError, failedAt) =>
        port.failDelete(url, urlHash, deleteToken, lastError, failedAt, tx),
    };
  }

  private sessionRead(session: ClientSession | undefined): RegistryRead {
    const bridge = this.callerSessions;
    const bound = session as ClientSession;
    return {
      register: (identity) => bridge.registerActiveInSession(identity, bound),
      touchActive: (urlHash, url) =>
        bridge.touchActiveInSession(urlHash, url, bound),
      findForTouch: (urlHash) => bridge.findForTouchInSession(urlHash, bound),
      findForDelete: (urlHash) => bridge.findForDeleteInSession(urlHash, bound),
      countCategories: (url) => bridge.countCategoriesInSession(url, bound),
      countOffers: (url) => bridge.countOffersInSession(url, bound),
      countBrands: (url) => bridge.countBrandsInSession(url, bound),
      claimDelete: (spec) => bridge.claimDeleteInSession(spec, bound),
      finalize: (url, urlHash, deleteToken, deletedAt) =>
        bridge.finalizeDeletedInSession(
          url,
          urlHash,
          deleteToken,
          deletedAt,
          session,
        ),
      fail: (url, urlHash, deleteToken, lastError, failedAt) =>
        bridge.failDeleteInSession(
          url,
          urlHash,
          deleteToken,
          lastError,
          failedAt,
          session,
        ),
    };
  }

  private async registerOwned(
    read: RegistryRead,
    value: CommandOwnedStoredMediaAsset,
  ): Promise<PolicyMediaRegistryRow> {
    const asset = verifiedCommandOwnedAsset(value);
    const url = normalizePolicyMediaUrl(asset.url);
    const registered = await read.register(identityOf(asset, url));
    if (registered === 'duplicate') {
      throw registryConflict(
        'The media URL is already registered with another identity or lifecycle state.',
      );
    }
    if (!registered) {
      throw registryConflict('The media registry fence could not be touched.');
    }
    return registered;
  }

  private async touchOwned(
    read: RegistryRead,
    value: string,
  ): Promise<PolicyMediaAttachResult> {
    const url = normalizePolicyMediaUrl(value);
    const urlHash = policyMediaUrlHash(url);
    const active = await read.touchActive(urlHash, url);
    if (active) return { tracked: true, registry: active };

    const current = await read.findForTouch(urlHash);
    if (!current) return { tracked: false };
    if (current.url !== url) {
      throw registryConflict('A policy media URL hash collision was detected.');
    }
    throw registryConflict(
      `The policy media URL cannot be attached while it is ${current.state}.`,
    );
  }

  private async deleteOwned(
    read: RegistryRead,
    value: string,
  ): Promise<PolicyMediaDeleteClaimResult> {
    const url = normalizePolicyMediaUrl(value);
    const urlHash = policyMediaUrlHash(url);
    const current = await read.findForDelete(urlHash);
    if (!current) return { claimed: false, reason: 'untracked' };
    if (current.url !== url) {
      throw registryConflict('A policy media URL hash collision was detected.');
    }

    // Keep these sequential: MongoDB does not support parallel operations on
    // one transaction session. The registry CAS below creates the shared write
    // conflict that serializes these reads with every tracked attachment.
    const categories = await read.countCategories(url);
    const offers = await read.countOffers(url);
    const brands = await read.countBrands(url);
    const references: PolicyMediaReferenceCounts = {
      categories,
      offers,
      brands,
      total: categories + offers + brands,
    };
    if (references.total > 0) {
      return { claimed: false, reason: 'referenced', references };
    }

    const now = new Date();
    const lease = current.delete_lease_expires_at
      ? new Date(current.delete_lease_expires_at)
      : undefined;
    const activeDeletingLease =
      current.state === 'deleting' &&
      Boolean(current.delete_token) &&
      lease instanceof Date &&
      Number.isFinite(lease.getTime()) &&
      lease > now;
    if (current.state === 'deleted' || activeDeletingLease) {
      return { claimed: false, reason: 'busy', references };
    }

    const deleteToken = randomUUID();
    const deleteLeaseExpiresAt = new Date(now.getTime() + DELETE_LEASE_MS);
    const claimed = await read.claimDelete({
      id: current._id,
      urlHash,
      url,
      revision: current.revision,
      now,
      deleteToken,
      deleteLeaseExpiresAt,
    });
    if (!claimed) {
      return { claimed: false, reason: 'busy', references };
    }
    return {
      claimed: true,
      delete_token: deleteToken,
      registry: claimed,
      references,
    };
  }

  private finishOwned(
    read: RegistryRead,
    value: string,
    deleteToken: string,
  ): Promise<boolean> {
    const url = normalizePolicyMediaUrl(value);
    return read.finalize(url, policyMediaUrlHash(url), deleteToken, new Date());
  }

  private failOwned(
    read: RegistryRead,
    value: string,
    deleteToken: string,
    error: unknown,
  ): Promise<boolean> {
    const url = normalizePolicyMediaUrl(value);
    return read.fail(
      url,
      policyMediaUrlHash(url),
      deleteToken,
      errorMessage(error),
      new Date(),
    );
  }
}
