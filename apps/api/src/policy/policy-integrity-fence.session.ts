import type { ClientSession } from 'mongoose';

import type { FenceEpochOutcome } from './policy-integrity-fence.port';

/**
 * Transitional bridge for a caller that still owns the MongoDB session
 * (category integrity, media write, the aggregate). The write joins that
 * session. It leaves when those callers take a `TransactionToken`
 * (#6402, #6463, #6464, #6398).
 */
export abstract class PolicyFenceCallerSession {
  abstract incrementWriteEpochInSession(
    session: ClientSession,
  ): Promise<FenceEpochOutcome>;
}
