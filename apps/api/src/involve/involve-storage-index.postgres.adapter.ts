import {
  InvolveStorageIndexPort,
  type DestinationIdentityIndexOutcome,
  type MintReservationRetentionReady,
} from './involve-storage-index.port';

/**
 * `InvolveStorageIndexPort` on PostgreSQL (#6440): schema migrations declare
 * all partial unique and TTL-equivalent indexes, so startup ensure checks are
 * no-ops without touching MongoDB.
 */
export class PostgresInvolveStorageIndexAdapter extends InvolveStorageIndexPort {
  async ensureManualProviderIdentityIndex(): Promise<void> {}

  async ensureManualActivationRetentionIndex(): Promise<void> {}

  async ensureMintReservationRetentionIndex(): Promise<MintReservationRetentionReady> {
    return { failedLegacyDrops: 0 };
  }

  async ensureStuckReservationSweepIndex(): Promise<void> {}

  async ensureDestinationIdentityIndex(): Promise<DestinationIdentityIndexOutcome> {
    return 'ready';
  }

  async hasDestinationIdentityIndex(): Promise<boolean> {
    return true;
  }
}
