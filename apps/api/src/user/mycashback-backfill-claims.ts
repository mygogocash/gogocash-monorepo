/**
 * Cross-user contest detection for the #810 MyCashback link backfill.
 *
 * `scripts/backfill-mycashback-links.ts` links a user to the single MyCashback
 * account its legacy phone/email heuristic resolves to. "Exactly one candidate"
 * is a PER-USER count, and per-user uniqueness is not ownership: two users whose
 * stored mobiles are the two Thai formats of the same number
 * (`+66812345678` and `0812345678`) each resolve to exactly one account — the
 * SAME one. Both look unambiguous in isolation.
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
 * The two Thai formats the legacy heuristic matched on: `mobile` exactly as
 * stored, plus its counterpart (`+66xxxxxxxxx` ⇄ `0xxxxxxxxx`). Both directions
 * are derived on purpose — a wider candidate set can only push a user into
 * `ambiguous` (skipped), never into a wrong auto-link.
 */
export function phoneVariants(mobile: string | undefined | null): string[] {
  const raw = typeof mobile === 'string' ? mobile.trim() : '';
  if (raw.length === 0) return [];
  const variants = new Set<string>([raw]);
  if (raw.startsWith('+66') && raw.length > 3) {
    variants.add(`0${raw.slice(3)}`);
  } else if (raw.startsWith('0') && raw.length > 1) {
    variants.add(`+66${raw.slice(1)}`);
  }
  return [...variants];
}
