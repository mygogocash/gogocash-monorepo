import { Types } from 'mongoose';

/**
 * #4066 (D20, decided 25 Oct 2026): one rule set for account deletion. The
 * member's own request (`UserService.requestAccountDeletion`) and the admin
 * "Delete personal data" action (`AdminMemberErasureService`) both start a
 * deletion through these, and the nightly purge
 * (`UserService.purgeDueAccountDeletions`) anonymizes the account once the
 * date has passed.
 */

/** 30-day grace window before the anonymizing purge (Play soft-delete). */
export const ACCOUNT_DELETION_GRACE_DAYS = 30;

const MS_DAY = 24 * 60 * 60 * 1000;

/**
 * Only an account with no deletion request moves, so a repeat request never
 * pushes the purge date out.
 */
export function accountDeletionRequestFilter(id: Types.ObjectId) {
  return { _id: id, deletion_requested_at: null };
}

/** The write that starts a deletion at `now`. */
export function accountDeletionRequestUpdate(now: Date) {
  return {
    deletion_requested_at: now,
    deletion_scheduled_for: new Date(
      now.getTime() + ACCOUNT_DELETION_GRACE_DAYS * MS_DAY,
    ),
  };
}
