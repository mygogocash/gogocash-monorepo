/**
 * May an operator link THIS user to THIS MyCashback account?
 *
 * #1468 — the residual #810 left behind cannot be resolved by machine. Measured
 * on production: of 774 scanned users, 407 are linked and working, 345 have no
 * candidate at all, and the remaining 20 are stranded holding 16,843.59 THB.
 * Every one of them lands in an operator-only bucket — the three deterministic
 * rules in `mycashback-link-gaps.ts` (exclusive-bundle, contested-settled-owner,
 * contested-phone-over-email) resolve exactly ZERO of them.
 *
 * The reported case is the shape of the whole problem: two GoGoCash accounts,
 * one recycled Thai mobile, both claiming one account holding 220.87 THB, and no
 * settled withdrawal to break the tie. A matcher would pick whichever row it read
 * first — a coin flip on someone's money, which is what #810 removed.
 *
 * So the missing piece is not smarter inference. It is a WRITE PATH for a human
 * decision: the admin withdraw modal already tells the operator to "link it to a
 * user before releasing a payout", and nothing in the monorepo can do that.
 *
 * This module owns the refusals. It never picks a winner — the operator names
 * both sides explicitly and this decides whether that pairing is permissible.
 *
 * Pure: no Mongo, no I/O. The runner supplies the observations.
 */

export type MyCashbackAdjudicationInput = {
  /** The user the operator has decided owns the account. */
  userId: string;
  /** The `UserMyCashback` account being assigned. */
  accountId: string;
  /** Does the user already hold any link? Adjudication is for unlinked users. */
  userHasExistingLinks: boolean;
  /** User currently holding a link to this account, if any. */
  accountOwnerUserId: string | null;
  /**
   * Users named by SETTLED withdrawals stamped with this account. On-disk proof
   * that money already moved for them against this balance.
   */
  settledOwnerUserIds: readonly string[];
  /** Other users the legacy heuristic also matched to this account. */
  otherClaimantUserIds: readonly string[];
};

export type MyCashbackAdjudicationRefusal =
  | 'user_already_linked'
  | 'account_already_owned'
  | 'settled_history_names_another_user';

export type MyCashbackAdjudicationVerdict =
  | { ok: true; warnings: string[] }
  | { ok: false; refusal: MyCashbackAdjudicationRefusal; message: string };

/**
 * Refusals are hard. Warnings are things the operator must have SEEN — the point
 * of a human decision is that a person weighed them, so they are surfaced rather
 * than silently tolerated.
 */
export function adjudicateMyCashbackLink(
  input: MyCashbackAdjudicationInput,
): MyCashbackAdjudicationVerdict {
  // The unique partial index would reject this anyway, but a named refusal beats
  // an E11000 the operator has to decode.
  if (input.accountOwnerUserId && input.accountOwnerUserId !== input.userId) {
    return {
      ok: false,
      refusal: 'account_already_owned',
      message: `MyCashback account ${input.accountId} is already linked to user ${input.accountOwnerUserId}. Release that link first if this is a correction.`,
    };
  }

  if (input.userHasExistingLinks) {
    return {
      ok: false,
      refusal: 'user_already_linked',
      message: `User ${input.userId} already holds a MyCashback link. Adjudication assigns an account to an UNLINKED user; releasing and re-linking is a separate, deliberate operation.`,
    };
  }

  // The one piece of evidence stronger than any operator judgement: money has
  // already settled to somebody else against this balance. Refuse rather than
  // warn — overriding it would let a second person draw the same funds.
  const settledOthers = input.settledOwnerUserIds.filter(
    (id) => id !== input.userId,
  );
  if (settledOthers.length > 0) {
    return {
      ok: false,
      refusal: 'settled_history_names_another_user',
      message: `Settled withdrawals against account ${input.accountId} name ${settledOthers.join(', ')}, not ${input.userId}. That is on-disk proof of who already drew this balance; it cannot be overridden here.`,
    };
  }

  const warnings: string[] = [];

  const contested = input.otherClaimantUserIds.filter(
    (id) => id !== input.userId,
  );
  if (contested.length > 0) {
    warnings.push(
      `CONTESTED: ${contested.length} other user(s) also match this account (${contested.join(', ')}). Linking it here means deciding they do NOT own it. Record what verified the choice.`,
    );
  }

  if (input.settledOwnerUserIds.includes(input.userId)) {
    warnings.push(
      `SUPPORTED: settled withdrawal history already names ${input.userId} against this account.`,
    );
  }

  return { ok: true, warnings };
}
