import { ConflictException } from '@nestjs/common';

/**
 * #4422, #4786: the refusal of an admin write on a member that the nightly
 * purge has erased (`anonymized_at` is set, `UserService
 * .purgeDueAccountDeletions`). After erasure no new personal or account data
 * attaches to the row (PDPA erasure, #4066).
 *
 * The writes that refuse: the three admin contact edits
 * (`UserContactOtpService`: send a code, check it, save), the credit-score
 * override (`CreditScoresService.override`), the MyCashback ownership
 * decision (`assertMyCashbackLinkSubject`: the admin preview and Link, and
 * scripts/adjudicate-mycashback-link.ts) and the MyCashback backfill's
 * compare-and-set (scripts/backfill-mycashback-links.ts).
 *
 * This check does not refuse a deletion still in its 30-day grace window: the
 * member can still cancel it, and the purge resets what the contact edits and
 * the score override set. A MyCashback link is money, so the ownership
 * decision refuses that member too, as the admin MyCashback claim does
 * (`mycashback-link-subject.ts`, review round 1 of #4786). Each write
 * calls {@link assertMemberNotErased} after its market or head-office check,
 * so an admin outside the member's markets gets that refusal and learns
 * nothing of the deletion. A write whose filter can carry a condition adds
 * {@link NOT_ERASED}, so a purge that commits after the read leaves it
 * unmatched, and answers {@link erasedMemberRefusal} for that miss.
 */
export const ERASED_MEMBER_MESSAGE =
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
