/**
 * Cross-user contest detection for the #810 MyCashback link backfill.
 *
 * `scripts/backfill-mycashback-links.ts` links a user to the single MyCashback
 * account its legacy phone/email heuristic resolves to. "Exactly one candidate"
 * is a PER-USER count, and per-user uniqueness is not ownership: two users whose
 * stored mobiles are the two Thai formats of the same number (`+66812345678` and
 * `0812345678`) both produce `0812345678` as a lookup value, so an account stored
 * under that number is the single match for EACH of them. Both look unambiguous
 * in isolation.
 *
 * A MyCashback link is the only thing authorising a real-money deduction, so the
 * account has to be unique ACROSS users too. That cannot be known until every
 * user is classified, which is why the backfill is two-pass: pass 1 collects the
 * claims below without writing, this module partitions them, and pass 2 links
 * only the accounts exactly one user claimed.
 *
 * An account claimed by two or more users is CONTESTED. Every claimant is
 * withheld and reported — not one of them picked. See the script header for why
 * first-writer-wins was rejected.
 *
 * Claims carry only pre-masked contact details, so nothing here can leak a full
 * phone number or email into a log.
 */

/** How the legacy heuristic produced a claim — phone is tried before email. */
export type MyCashbackClaimMatchMode = 'phone' | 'email';

/**
 * One user's unambiguous (per-user) resolution from pass 1. `maskedMobile` and
 * `maskedEmail` are already reduced to their last 4 characters by `maskTail`;
 * this module never sees, and therefore cannot print, a full contact detail.
 */
export type MyCashbackClaim = {
  userId: string;
  mycashbackId: string;
  matchedBy: MyCashbackClaimMatchMode;
  maskedMobile: string;
  maskedEmail: string;
  buyerId: string;
  balanceSummary: string;
};

/** A MyCashback account two or more users resolved to. Nobody gets linked. */
export type ContestedMyCashbackAccount = {
  mycashbackId: string;
  buyerId: string;
  balanceSummary: string;
  /** Every claimant, sorted by user id so the review output is stable. */
  claimants: MyCashbackClaim[];
};

export type MyCashbackClaimPartition = {
  /** Claims whose account exactly one user resolved to — safe to link. */
  linkable: MyCashbackClaim[];
  /** Accounts two or more users resolved to — withheld from every claimant. */
  contested: ContestedMyCashbackAccount[];
  /** Users withheld because their account is contested. */
  contestedUserCount: number;
};

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Splits pass-1 claims into the ones safe to link and the contested accounts.
 *
 * Grouping is by DISTINCT user: a repeated `(user, account)` pair is one
 * claimant, not a contest, so a duplicated input can never withhold a link that
 * only one user actually claimed.
 *
 * Both outputs are sorted by id rather than left in scan order. Mongo cursor
 * order is not guaranteed, and an operator comparing two dry runs of the same
 * data needs to see the same review list both times.
 */
export function partitionMyCashbackClaims(
  claims: readonly MyCashbackClaim[],
): MyCashbackClaimPartition {
  const byAccount = new Map<string, MyCashbackClaim[]>();
  for (const claim of claims) {
    const claimants = byAccount.get(claim.mycashbackId);
    if (claimants === undefined) {
      byAccount.set(claim.mycashbackId, [claim]);
      continue;
    }
    if (claimants.some((other) => other.userId === claim.userId)) continue;
    claimants.push(claim);
  }

  const linkable: MyCashbackClaim[] = [];
  const contested: ContestedMyCashbackAccount[] = [];
  let contestedUserCount = 0;

  for (const [mycashbackId, claimants] of byAccount) {
    if (claimants.length === 1) {
      linkable.push(claimants[0]);
      continue;
    }
    const sorted = [...claimants].sort((left, right) =>
      compareIds(left.userId, right.userId),
    );
    contested.push({
      mycashbackId,
      buyerId: sorted[0].buyerId,
      balanceSummary: sorted[0].balanceSummary,
      claimants: sorted,
    });
    contestedUserCount += sorted.length;
  }

  linkable.sort((left, right) => compareIds(left.userId, right.userId));
  contested.sort((left, right) =>
    compareIds(left.mycashbackId, right.mycashbackId),
  );

  return { linkable, contested, contestedUserCount };
}

/**
 * Last 4 characters only — the backfill must never log a full phone number or
 * email address. Lives here so the masking is covered by the same suite as the
 * partition it feeds.
 */
export function maskTail(value: string | undefined | null): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw.length === 0) return '(none)';
  return `***${raw.slice(-4)}`;
}

/**
 * The EXACT phone candidate set the legacy MONEY PATH matched on.
 *
 * Transcribed from the query #831 deleted from
 * `withdraw.service.ts#getMyCashbackBalance` — the one whose result was stamped
 * onto `withdraws.mycashback_id` and is what later deductions are scoped by:
 *
 * ```js
 * const mobileData = user?.mobile?.includes('+66')
 *   ? user?.mobile?.slice(3)
 *   : user?.mobile;
 * const mobile = '0' + mobileData;
 * if (user?.mobile) {
 *   ...find({ $or: [{ phoneNumber: user.mobile }, { phoneNumber: mobile }] })
 * }
 * ```
 *
 * So the set is `{ mobile as stored, '0' + mobile-with-a-'+66'-dropped }`.
 *
 * THREE DELIBERATE ODDITIES, kept because fidelity to what the money path
 * actually matched is the requirement — not a tidy phone normaliser:
 *
 *  1. `'0' + mobileData` is applied UNCONDITIONALLY, so a stored `0812345678`
 *     yielded `00812345678` — a number that cannot exist. Dropping it would be
 *     tidier and wrong: a stored `812345678` yielded the real `0812345678`, and
 *     that IS a lookup the money path performed. The two cases are the same
 *     line of legacy code; you cannot keep one and drop the other.
 *  2. `includes('+66')`, not `startsWith`, and then a positional `slice(3)`.
 *     A stored `0+66812345678` therefore yielded `06812345678`. Reproduced.
 *  3. No trimming, and the phone stage was gated on raw truthiness
 *     (`if (user?.mobile)`), so an all-whitespace mobile DID run the query
 *     (matching nothing) while an absent or empty one skipped it.
 *
 * There was never a `0…` → `+66…` derivation. Adding one is not a harmless
 * widening: `findLegacyCandidates` early-returns as soon as the phone stage
 * finds anything, so a newly reachable `+66…` row SUPPRESSES the email stage and
 * silently re-points the link at a different account than the money path used.
 */
export function legacyPhoneVariants(
  mobile: string | undefined | null,
): string[] {
  if (typeof mobile !== 'string' || mobile.length === 0) return [];
  const mobileData = mobile.includes('+66') ? mobile.slice(3) : mobile;
  // De-duplicated only where legacy's two `$or` clauses were already identical,
  // which Mongo treats as the single clause anyway — so this changes nothing.
  return [...new Set<string>([mobile, `0${mobileData}`])];
}

/**
 * The email value the legacy money path anchored its case-insensitive regex to,
 * or `null` when it never ran that stage.
 *
 * Legacy was `if (myCashbackDataList?.length < 1 && user?.email)` followed by
 * `{ $regex: '^' + escapeRegexLiteral(user.email) + '$', $options: 'i' }`:
 * raw truthiness, and the value used VERBATIM. Trimming here would invent a
 * match the money path never made — a stored `' a@b.com '` was searched with its
 * spaces and found nothing.
 */
export function legacyEmailQueryValue(
  email: string | undefined | null,
): string | null {
  if (typeof email !== 'string' || email.length === 0) return null;
  return email;
}

/** The two stage queries, injected so the ordering can be tested without Mongo. */
export type LegacyMyCashbackLookup<T> = {
  /** `usermycashbacks.phoneNumber` ∈ `variants`. */
  findByPhone(variants: string[]): Promise<T[]>;
  /** `usermycashbacks.email` anchored, case-insensitive, on `email` verbatim. */
  findByEmail(email: string): Promise<T[]>;
};

export type LegacyMyCashbackResolution<T> = {
  candidates: T[];
  matchedBy: 'phone' | 'email' | 'none';
};

/**
 * The legacy money-path resolution order: phone, then email ONLY if the phone
 * stage returned nothing.
 *
 * THE ORDER IS THE BEHAVIOUR, not an optimisation. The first non-empty stage
 * wins outright, so it is not true that "a wider candidate set can only push a
 * user into `ambiguous`" — that holds for the LAST stage only. Widening the
 * PHONE stage instead changes which stage wins: a user whose legacy candidate
 * was email-matched account E gets phone-matched account P ≠ E, and the link —
 * the one thing authorising a deduction — then names an account the user was
 * never drawing against. Their historical withdraw rows stay stamped `[E]`, so
 * `getMyCashbackBalance`, which scopes deduction to the linked ids, stops
 * subtracting them entirely.
 *
 * Lives here rather than in the script so the precedence is covered by tests.
 */
export async function resolveLegacyMyCashbackCandidates<T>(
  contact: { mobile?: string | null; email?: string | null },
  lookup: LegacyMyCashbackLookup<T>,
): Promise<LegacyMyCashbackResolution<T>> {
  const variants = legacyPhoneVariants(contact.mobile);
  if (variants.length > 0) {
    const byPhone = await lookup.findByPhone(variants);
    if (byPhone.length > 0) return { candidates: byPhone, matchedBy: 'phone' };
  }

  const email = legacyEmailQueryValue(contact.email);
  if (email !== null) {
    const byEmail = await lookup.findByEmail(email);
    if (byEmail.length > 0) return { candidates: byEmail, matchedBy: 'email' };
  }

  return { candidates: [], matchedBy: 'none' };
}
