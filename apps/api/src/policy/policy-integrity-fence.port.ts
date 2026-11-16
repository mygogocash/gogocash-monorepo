import type { TransactionToken } from 'src/data-access/transaction.port';

import type { PolicyTransactionCapability } from './policy-transaction-capability';

/**
 * The policy integrity fence's port (#6462 Part 2).
 *
 * `PolicyIntegrityFenceService` reads topology, the durable marker and the
 * nine index inventories through it, and increments `write_epoch` through it.
 * `MongoPolicyIntegrityFenceAdapter` is the MongoDB side. A caller-owned
 * MongoDB session stays on `PolicyFenceCallerSession`, not here.
 *
 * Answers are named. A missing marker is `'absent'`, never an empty document.
 * A store failure throws; it is not reported as `'absent'` or as an empty
 * inventory. The capability probe is the exception already in
 * `inspectPolicyTransactionCapability`: a failed hello comes back
 * `supported: false`, and the service turns that into the 503 it throws today.
 *
 * Index inventories are the nine `collection.indexes()` results, in this
 * order: categories, offers, sources, the integrity state, policies,
 * lifecycle commands, media write commands, media cleanup, the asset registry.
 * `incrementWriteEpoch` runs only inside `TransactionPort.run`. It updates the
 * ready v2 marker and nothing else. No upsert. A missing marker is `'absent'`
 * and writes nothing.
 */

export type FenceMarkerPresence = 'present' | 'absent';

export type FenceEpochOutcome = 'incremented' | 'absent';

export type PolicyIndexInventory = Array<Record<string, unknown>>;

export abstract class PolicyIntegrityFencePort {
  abstract transactionCapability(): Promise<PolicyTransactionCapability>;

  abstract readyMarker(): Promise<FenceMarkerPresence>;

  abstract indexInventories(): Promise<PolicyIndexInventory[]>;

  abstract incrementWriteEpoch(
    tx: TransactionToken,
  ): Promise<FenceEpochOutcome>;
}
