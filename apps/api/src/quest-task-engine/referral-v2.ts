/**
 * #2586 — the referral earning rules the owner approved on 2026-09-29, behind
 * `REFERRAL_V2_ENABLED`.
 *
 * What changes for a friend under these rules (the inviter earns quest points,
 * the friend earns nothing new, and the 15% cash bonus is untouched):
 *
 *  - The join half pays only once the friend has a VERIFIED phone. A friend who
 *    joins without one pays nothing yet; verifying later queues the existing
 *    phone-verified rescue row, which then pays.
 *  - Both halves answer to the quest that was live on the day the friend
 *    JOINED — the rescue row included, although it is dated when the phone was
 *    verified. The friend must join inside the quest window, and the purchase
 *    must fall inside the friend's own stamped window (unchanged).
 *  - Each half pays once per friend, across every quest. The joined half was
 *    already fenced that way; the purchased half now is too.
 *
 * What stays as it was: the two halves, the per-inviter cap
 * (`max_referrals_per_user`, #2819), the ledger keys, and reversal — a reversed
 * purchase takes back that half's points and the friend keeps their cap slot.
 * Re-earn (founder decision 2026-10-03): a later approved purchase inside the
 * friend's window pays the purchased half again under the next award epoch,
 * never more than one active half per friend (pinned in the rule 4 specs).
 *
 * Friends who joined BEFORE the flag was first switched on stay on the old
 * rules (owner decision 5): nothing already paid moves, and nothing in flight
 * is re-judged. The boundary is a start line drawn once, the first time a
 * process sees the flag on, and never moved afterwards.
 */

/**
 * The kill switch. OPT-IN: only the literal string `true` enables the rules.
 * Unset, `TRUE`, ` true` and `1` all leave today's behaviour in place, so a
 * typo can never quietly change who earns what.
 */
export function isReferralV2Enabled(
  raw: string | undefined = process.env.REFERRAL_V2_ENABLED,
): boolean {
  return raw === 'true';
}

/**
 * Whether the approved rules apply to one friend.
 *
 * All three must hold: the switch is on, the start line has been drawn, and
 * the friend joined at or after it. Every uncertainty — no line yet, no
 * readable join date — answers false, which is the old rules: the behaviour
 * the friend was invited under.
 */
export function referralV2AppliesToFriend(input: {
  enabled: boolean;
  startedAt: Date | null | undefined;
  friendJoinedAt: Date | null | undefined;
}): boolean {
  if (!input.enabled) return false;
  const line = input.startedAt;
  const joined = input.friendJoinedAt;
  if (!line || Number.isNaN(line.getTime())) return false;
  if (!joined || Number.isNaN(joined.getTime())) return false;
  return joined.getTime() >= line.getTime();
}

/**
 * Rule 7 — a verified phone before the join half pays. `verified_phone_e164`
 * is written only by `claimVerifiedPhone` / phone sign-up after Firebase has
 * proved the number, so its presence is the proof; `mobile` alone is not.
 */
export function friendHasVerifiedPhone(
  friend: { verified_phone_e164?: unknown } | null | undefined,
): boolean {
  const phone = friend?.verified_phone_e164;
  return typeof phone === 'string' && phone.trim() !== '';
}

/**
 * Supplies the start line to the quest engine. Composed at the module so the
 * engine keeps no dependency on the programme service; absent, the engine has
 * no line and every friend stays on the old rules.
 */
export const REFERRAL_V2_START_LINE_PROVIDER = Symbol(
  'REFERRAL_V2_START_LINE_PROVIDER',
);

export type ReferralV2StartLineProvider = () => Promise<Date | null>;
