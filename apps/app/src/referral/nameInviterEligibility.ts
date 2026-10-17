/**
 * Whether "Did a friend invite you?" can still be answered, as far as the
 * member's own profile (GET /user/profile, the raw user doc) already says.
 *
 * Mirrors the account checks of the API's `decideNameInviter`
 * (apps/api/src/user/referral-name-inviter.ts): an account that already has
 * an inviter (`referred_by`), or whose 30 days from creation are over
 * (`REFERRAL_NAME_INVITER_WINDOW_DAYS`), is refused. Asking such a member only
 * leads to a refusal, so the Referral page does not offer the row.
 *
 * Anything the profile does not say (not loaded, no `createdAt`, an unreadable
 * date) keeps the question open: the API still decides on Confirm. That is the
 * opposite of the API's own rule for an unreadable date on purpose; the client
 * only hides what it knows is closed.
 */

/** Same number as the API's REFERRAL_NAME_INVITER_WINDOW_DAYS. */
const WINDOW_DAYS = 30;
const MS_DAY = 86_400_000;

export function canStillNameInviter(profile: unknown, now: Date): boolean {
  if (!profile || typeof profile !== "object") return true;
  const { referred_by: referredBy, createdAt } = profile as Record<
    string,
    unknown
  >;
  if (typeof referredBy === "string" && referredBy.trim()) return false;
  if (typeof createdAt !== "string") return true;
  const joined = Date.parse(createdAt);
  if (!Number.isFinite(joined)) return true;
  return now.getTime() - joined <= WINDOW_DAYS * MS_DAY;
}
