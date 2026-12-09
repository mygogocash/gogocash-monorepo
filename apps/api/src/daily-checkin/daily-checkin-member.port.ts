import type { Types } from 'mongoose';

/**
 * The one member read the Daily Rewards claim and status make (#6403 Part 8r):
 * whether the member a session names still exists. The member rows belong to
 * the user module; under the founder's rule of 18 Nov 2026 (#6402 question 2,
 * option A) the check-in module reads them through its own port and adapter.
 *
 * - The answer is about the stored member document only. A member that is
 *   disabled, anonymized or scheduled for deletion still exists; only a
 *   member whose document is gone does not.
 * - No method takes a session, takes a lock or writes. The read runs before
 *   the claim's transaction opens, as it did before the move.
 * - A store failure throws. It never answers `false`, so a down database is
 *   never read as "no such member".
 */
export abstract class DailyCheckinMemberPort {
  /** Whether a member document with this `_id` is stored. */
  abstract memberExists(userId: Types.ObjectId): Promise<boolean>;
}
