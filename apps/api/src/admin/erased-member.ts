import { ConflictException } from '@nestjs/common';

/**
 * #4786: the refusal for an admin write on a member the nightly purge has
 * erased (`anonymized_at` is set). Same rule and words as the admin contact
 * edits (#4422, `assertMemberNotErased` in
 * src/withdraw/user-contact-otp.service.ts), which can switch to this helper
 * in a later change.
 *
 * A deletion still in its 30-day grace window is not refused: the member can
 * still cancel it. Call this after the route's market or HQ scope check, so an
 * admin outside the member's markets gets the scope refusal and learns nothing
 * of the deletion. Read `anonymized_at` by name: a hydrated Mongoose document
 * copies none of its schema paths when spread.
 */
const ERASED_MEMBER_MESSAGE =
  "This member's personal data was removed, so their profile and contacts can't be changed.";

export function assertMemberNotErased(member: {
  anonymized_at?: Date | null;
}): void {
  if (member.anonymized_at) {
    throw new ConflictException(ERASED_MEMBER_MESSAGE);
  }
}
