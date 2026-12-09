import type { Types } from 'mongoose';

import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type { AttributionRepairStore } from './referral-attribution-repair';

/**
 * Storage boundary for the inviter attribution repair service (#2608).
 * Keeps Mongoose models, sessions, and retry logic out of
 * `ReferralAttributionRepairService`.
 */
export abstract class ReferralAttributionRepairPort {
  /** Reads the friend's record (or null) for scope & existence checks. */
  abstract findFriendById(
    friendId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null>;

  /** Resolves an invite code to its owner's ObjectId, or null. */
  abstract resolveReferralCodeOwner(
    code: string,
  ): Promise<Types.ObjectId | null>;

  /** Looks up inviter usernames within the caller's country scope. */
  abstract readInviterUsernames(
    ids: readonly string[],
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Map<string, string>>;

  /** Returns the repair domain's transaction & store operations. */
  abstract store(): AttributionRepairStore;
}
