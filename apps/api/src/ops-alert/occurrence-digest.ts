import { createHash } from 'node:crypto';

/**
 * Stable, order-independent digest of a set of ids — used as the
 * content-addressed `occurrenceId` (and the human-facing `reference`) for
 * batched ops alerts. Two sweeps that land on the exact same id set produce
 * the same digest regardless of the order Mongo returns them in, so a retry
 * after a crash cannot mint a second alert for a batch already announced.
 *
 * Was previously duplicated in `offer-pending-review-alert.service.ts` (32
 * hex chars) and `stuck-mint-reservation-alert.service.ts` (16 hex chars)
 * with no stated reason for the difference. Standardised on 32: both lengths
 * are collision-safe at these volumes (batches capped at 200 ids, a handful
 * of sweeps per day), but the digest also doubles as the human-facing
 * `reference` value an operator might grep against the ops-alert-delivery
 * ledger, and the fuller digest costs nothing extra there.
 */
export function digestOf(ids: readonly string[]): string {
  return createHash('sha256')
    .update([...ids].sort().join(','))
    .digest('hex')
    .slice(0, 32);
}
