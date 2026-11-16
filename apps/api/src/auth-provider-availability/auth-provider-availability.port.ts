import type { AuthPlatform, AuthProviderId } from '@gogocash/contracts';

import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The auth-provider-availability port of the data-access layer (Neon move,
 * S1.6, #6396 Part 5). `AuthProviderAvailabilityService` reads and writes the
 * matrix only through it. `MongoAuthProviderAvailabilityAdapter` is the
 * MongoDB side, and every adapter runs the shared contract in
 * `auth-provider-availability.port.contract.ts`.
 *
 * One row is one cell: a platform, a provider, and an optional market. An
 * absent market is the base matrix. Rows come back as stored, including a
 * platform or provider this build does not know. The service drops those.
 *
 * `writeCells` runs only inside a transaction (`TransactionPort.run`). The
 * cells of one call commit together. A duplicate key aborts that transaction.
 */
export type AvailabilityStoredRow = {
  platform?: unknown;
  provider?: unknown;
  market?: unknown;
  enabled?: unknown;
};

/** One cell the admin named. The service has already dropped unknown keys. */
export type AvailabilityCell = {
  platform: AuthPlatform;
  provider: AuthProviderId;
  enabled: boolean;
};

/** An index the collection reports. `key` is the store's own key document. */
export type AvailabilityIndexSpec = {
  name?: string;
  key?: Record<string, unknown>;
};

export abstract class AuthProviderAvailabilityPort {
  /**
   * Every stored row, lean, with no filter, sort, projection or time limit.
   * Order is the store's natural order. Throws when the store fails. Never
   * answers an empty list for a failure.
   */
  abstract readRows(): Promise<AvailabilityStoredRow[]>;

  /**
   * Inside `tx`: ordered upsert of each cell, one `updated_at` for the batch.
   * The filter is `{ platform, provider, market: marketCode ?? null }`. The
   * `$set` includes `market` only when `marketCode` is set. An empty list
   * writes nothing and resolves. A duplicate key throws `DuplicateKeyError`
   * and ends `tx` with nothing committed. Any other store failure throws too.
   */
  abstract writeCells(
    cells: readonly AvailabilityCell[],
    marketCode: string | undefined,
    actorId: string,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * The collection's indexes, each as `{ name, key }`. Throws when the store
   * fails. Never answers an empty list for a failure.
   */
  abstract listIndexes(): Promise<AvailabilityIndexSpec[]>;
}
