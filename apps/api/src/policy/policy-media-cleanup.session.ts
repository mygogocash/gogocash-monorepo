import type { ClientSession } from 'mongoose';

import type {
  PolicyMediaCleanupJournalEntry,
  PolicyMediaCleanupRow,
} from './policy-media-cleanup.port';

/**
 * Transitional bridge for a caller that still owns the MongoDB session:
 * `admin` (#6402), `offer` (#6463), category integrity, the aggregate, and
 * this service's own compensation (#6462 Part 5). The journal write joins
 * that session, so it commits and aborts with the caller. It leaves when
 * those callers take a `TransactionToken`.
 *
 * It rethrows the store's own error: those callers still read it.
 */
export abstract class PolicyMediaCleanupCallerSession {
  abstract journalOnceInSession(
    entry: PolicyMediaCleanupJournalEntry,
    session: ClientSession | undefined,
  ): Promise<PolicyMediaCleanupRow | null>;
}
