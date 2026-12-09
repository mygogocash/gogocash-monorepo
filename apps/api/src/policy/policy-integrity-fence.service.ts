import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { isPostgresTransactionToken } from 'src/data-access/postgres/transaction.postgres.adapter';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';

import { PolicyIntegrityFencePort } from './policy-integrity-fence.port';
import { PolicyFenceCallerSession } from './policy-integrity-fence.session';
import { policyTransactionsUnsupportedError } from './policy-transaction-capability';

export const CATEGORY_INTEGRITY_STATE_KEY = 'category-integrity';
export const CATEGORY_INTEGRITY_MIGRATION_VERSION = 2;
const READINESS_CACHE_MS = 10_000;

function isTransactionToken(
  scope: ClientSession | TransactionToken,
): scope is TransactionToken {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    (scope as TransactionToken).kind === 'transaction-token'
  );
}

function hasExactIndex(
  indexes: Array<Record<string, unknown>>,
  name: string,
  key: Record<string, number>,
  unique?: boolean,
  partialFilterExpression?: Record<string, unknown>,
) {
  const index = indexes.find((candidate) => candidate.name === name);
  if (!index || JSON.stringify(index.key) !== JSON.stringify(key)) return false;
  const actualPartial = index.partialFilterExpression;
  if (
    partialFilterExpression === undefined
      ? actualPartial !== undefined
      : JSON.stringify(actualPartial) !==
        JSON.stringify(partialFilterExpression)
  ) {
    return false;
  }
  return (
    unique === undefined ||
    index.unique === unique ||
    (unique === false && index.unique === undefined)
  );
}

export function policyIntegrityReadinessError(
  reason: string,
  missing: string[] = [],
) {
  return new ServiceUnavailableException({
    statusCode: 503,
    code: 'POLICY_CATEGORY_INTEGRITY_NOT_READY',
    message:
      'Policy category mutations are unavailable until the integrity migration is complete.',
    reason,
    ...(missing.length ? { missing } : {}),
  });
}

/**
 * Shared readiness check and transaction latch for every policy-integrity
 * mutation. Persistence lives on `PolicyIntegrityFencePort`. Callers that
 * still pass a `ClientSession` use `PolicyFenceCallerSession` until they
 * move (#6402, #6463, #6464, #6398). `mongoSessionOf` is that bridge for
 * `withIntegrityMutation`: the session stays inside the token's transaction.
 */
@Injectable()
export class PolicyIntegrityFenceService {
  private readinessCache:
    | { checkedAt: number; ready: true }
    | { checkedAt: number; ready: false; error: ServiceUnavailableException };

  constructor(
    private readonly fence: PolicyIntegrityFencePort,
    private readonly callerSessions: PolicyFenceCallerSession,
    private readonly transactions: TransactionPort,
  ) {}

  async assertReady(force = false): Promise<void> {
    const now = Date.now();
    if (
      !force &&
      this.readinessCache &&
      now - this.readinessCache.checkedAt < READINESS_CACHE_MS
    ) {
      if (this.readinessCache.ready) return;
      if ('error' in this.readinessCache) throw this.readinessCache.error;
    }

    const capability = await this.fence.transactionCapability();
    if (!capability.supported) {
      // Topology/txn failures use POLICY_TRANSACTIONS_UNSUPPORTED, not the
      // integrity-migration code, so ops chase the RS/Atlas runbook (#407).
      const error = new ServiceUnavailableException(
        policyTransactionsUnsupportedError(capability),
      );
      this.readinessCache = { checkedAt: now, ready: false, error };
      throw error;
    }
    const marker = await this.fence.readyMarker();
    if (marker !== 'present') {
      const error = policyIntegrityReadinessError(
        'Durable migration marker is absent or stale',
      );
      this.readinessCache = { checkedAt: now, ready: false, error };
      throw error;
    }

    let inventories: Array<Array<Record<string, unknown>>>;
    try {
      inventories = await this.fence.indexInventories();
    } catch {
      const error = policyIntegrityReadinessError(
        'Required index inventory failed',
      );
      this.readinessCache = { checkedAt: now, ready: false, error };
      throw error;
    }
    const [
      categoryIndexes,
      offerIndexes,
      sourceIndexes,
      stateIndexes,
      policyIndexes,
      commandIndexes,
      writeCommandIndexes,
      cleanupIndexes,
      registryIndexes,
    ] = inventories;
    const missing: string[] = [];
    if (
      !hasExactIndex(
        categoryIndexes,
        'policy_category_name_normalized_v2',
        { name_normalized: 1 },
        true,
        { name_normalized: { $type: 'string' } },
      )
    )
      missing.push('categories.policy_category_name_normalized_v2');
    if (
      !hasExactIndex(
        offerIndexes,
        'policy_category_id_1',
        { policy_category_id: 1 },
        false,
      )
    )
      missing.push('offers.policy_category_id_1');
    if (
      !hasExactIndex(
        offerIndexes,
        'categories_normalized_1',
        { categories_normalized: 1 },
        false,
      )
    )
      missing.push('offers.categories_normalized_1');
    if (
      !hasExactIndex(
        sourceIndexes,
        'policy_category_source_identity_v2',
        { source: 1, source_key: 1 },
        true,
      )
    )
      missing.push(
        'policy_category_sources.policy_category_source_identity_v2',
      );
    if (
      !hasExactIndex(
        sourceIndexes,
        'policy_category_source_category_id_v2',
        { category_id: 1 },
        false,
      )
    )
      missing.push(
        'policy_category_sources.policy_category_source_category_id_v2',
      );
    if (
      sourceIndexes.some(
        (index) =>
          index.unique === true &&
          JSON.stringify(index.key) === JSON.stringify({ category_id: 1 }),
      )
    )
      missing.push('drop-obsolete-unique-source-category-id');
    if (
      !hasExactIndex(
        stateIndexes,
        'policy_integrity_state_key_v2',
        { key: 1 },
        true,
      )
    )
      missing.push('policy_integrity_states.policy_integrity_state_key_v2');
    if (
      !hasExactIndex(policyIndexes, 'category_id_1', { category_id: 1 }, true)
    )
      missing.push('policies.category_id_1');
    if (
      !hasExactIndex(commandIndexes, 'request_key_1', { request_key: 1 }, true)
    )
      missing.push('policy_lifecycle_commands.request_key_1');
    if (
      !hasExactIndex(
        writeCommandIndexes,
        'request_key_1',
        { request_key: 1 },
        true,
      )
    )
      missing.push('policy_media_write_commands.request_key_1');
    if (
      !hasExactIndex(
        writeCommandIndexes,
        'planned_asset_owner_1_attempt_1_object_1',
        {
          'planned_assets.asset.owner_key': 1,
          'planned_assets.asset.owner_attempt_token': 1,
          'planned_assets.asset.object_key': 1,
        },
        false,
        { 'planned_assets.asset.object_key': { $type: 'string' } },
      )
    )
      missing.push(
        'policy_media_write_commands.planned_asset_owner_1_attempt_1_object_1',
      );
    if (
      !hasExactIndex(
        cleanupIndexes,
        'request_key_1_payload_hash_1_attempt_token_1_reason_1_asset.object_key_1',
        {
          request_key: 1,
          payload_hash: 1,
          attempt_token: 1,
          reason: 1,
          'asset.object_key': 1,
        },
        true,
        { 'asset.object_key': { $type: 'string' } },
      )
    )
      missing.push('policy_media_cleanup.owner_asset_unique');
    if (
      !hasExactIndex(
        registryIndexes,
        'policy_media_asset_registry_url_hash_v1',
        { url_hash: 1 },
        true,
      )
    )
      missing.push(
        'policy_media_asset_registry.policy_media_asset_registry_url_hash_v1',
      );
    if (
      !hasExactIndex(
        registryIndexes,
        'policy_media_asset_registry_state_lease_v1',
        { state: 1, delete_lease_expires_at: 1 },
        false,
      )
    )
      missing.push(
        'policy_media_asset_registry.policy_media_asset_registry_state_lease_v1',
      );
    if (missing.length) {
      const error = policyIntegrityReadinessError(
        'Required exact indexes are incomplete',
        missing,
      );
      this.readinessCache = { checkedAt: now, ready: false, error };
      throw error;
    }
    this.readinessCache = { checkedAt: now, ready: true };
  }

  async fenceReady(session: ClientSession): Promise<void>;
  async fenceReady(tx: TransactionToken): Promise<void>;
  async fenceReady(scope: ClientSession | TransactionToken): Promise<void> {
    const outcome = isTransactionToken(scope)
      ? await this.fence.incrementWriteEpoch(scope)
      : await this.callerSessions.incrementWriteEpochInSession(scope);
    if (outcome !== 'incremented') {
      throw policyIntegrityReadinessError(
        'Migration marker changed during the mutation',
      );
    }
  }

  /**
   * One transaction for a caller that already speaks the token. `fn` follows
   * the transaction port's rules: it may run more than once, and it does not
   * catch a database error.
   */
  async withIntegrityMutationWithTx<T>(
    fn: (tx: TransactionToken) => Promise<T>,
  ): Promise<T> {
    await this.assertReady();
    return this.transactions.run(async (tx) => {
      await this.fenceReady(tx);
      return fn(tx);
    });
  }

  /**
   * The session bridge. Unmoved callers still receive the `ClientSession`
   * of this transaction (`mongoSessionOf`). The epoch write uses the token.
   *
   * Those callers still read the store's duplicate code. `TransactionPort.run`
   * wraps a raw duplicate in `DuplicateKeyError`, which has no code. When
   * that wrapper's cause is the error this writer threw, the writer's own
   * error is what leaves. `withIntegrityMutationWithTx` keeps the port's error.
   */
  async withIntegrityMutation<T>(
    writer: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    let writerError: unknown;
    try {
      return await this.withIntegrityMutationWithTx(async (tx) => {
        try {
          const scope = isPostgresTransactionToken(tx)
            ? (tx as unknown as ClientSession)
            : mongoSessionOf(tx);
          return await writer(scope);
        } catch (error) {
          writerError = error;
          throw error;
        }
      });
    } catch (error) {
      if (
        error instanceof DuplicateKeyError &&
        writerError !== undefined &&
        error.cause === writerError
      ) {
        throw writerError;
      }
      throw error;
    }
  }
}
