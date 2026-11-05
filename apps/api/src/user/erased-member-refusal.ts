import { ConflictException } from '@nestjs/common';

/**
 * #4422, #4786: the refusal of an admin write on a member that the nightly
 * purge has erased (`anonymized_at` is set, `UserService
 * .purgeDueAccountDeletions`). After erasure no new personal or account data
 * attaches to the row (PDPA erasure, #4066).
 *
 * The writes that refuse: the three admin contact edits
 * (`UserContactOtpService`: send a code, check it, save), the credit-score
 * override (`CreditScoresService.override`) and the MyCashback ownership
 * decision (`AdminMoneyOperationsService`, its preview and its apply).
 *
 * A deletion still in its 30-day grace window is not refused: the member can
 * still cancel it, and the purge resets what these writes set. Each write
 * calls {@link assertMemberNotErased} after its market or head-office check,
 * so an admin outside the member's markets gets that refusal and learns
 * nothing of the deletion. A write whose filter can carry a condition adds
 * {@link NOT_ERASED}, so a purge that commits after the read leaves it
 * unmatched, and answers {@link erasedMemberRefusal} for that miss.
 */
const ERASED_MEMBER_MESSAGE =
  "This member's personal data was removed, so their profile and contacts can't be changed.";

/** A write filter's extra condition: not erased (`anonymized_at` absent or null). */
export const NOT_ERASED = { anonymized_at: null } as const;

/** 409, with no code: the admin shows the message as written. */
export function erasedMemberRefusal(): ConflictException {
  return new ConflictException(ERASED_MEMBER_MESSAGE);
}

/**
 * Throws {@link erasedMemberRefusal} for an erased member. Reads
 * `anonymized_at` by name, so a lean row and a hydrated Mongoose document
 * (which copies none of its schema paths when spread) answer the same.
 */
export function assertMemberNotErased(member: {
  anonymized_at?: unknown;
}): void {
  if (member.anonymized_at) {
    throw erasedMemberRefusal();
  }
}
