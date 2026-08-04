/**
 * Safe MyCashback link gap resolver for #1120.
 *
 * The #810 backfill (`backfill-mycashback-links.ts`) only links users whose
 * legacy heuristic resolves to exactly ONE uncontested account. Everyone else
 * stays unlinked and therefore sees 0 MyCashback — fail-closed by design.
 *
 * Production still has a funded residual: users withheld as ambiguous (2+
 * candidates) or contested (2+ claimants on one account). Some of those gaps
 * have a deterministic, money-safe answer:
 *
 *   exclusive-bundle
 *     Unlinked user with 2+ candidates, and NO other scanned user resolves to
 *     any of them. Legacy aggregated every match for one person (#831 measured
 *     multi-id stamps that reconciled to single owners). Linking the whole
 *     exclusive set restores what the money path already aggregated.
 *
 *   contested-settled-owner
 *     Exactly two claimants on one account, and settled withdraw history names
 *     exactly one of them. That is on-disk evidence of who already drew against
 *     the balance — stronger than either contact heuristic.
 *
 *   contested-phone-over-email
 *     Exactly two claimants, one matched by phone and one by email. Phone was
 *     the legacy money-path's first stage; email was fallback only. Prefer the
 *     phone claimant when history is silent.
 *
 * Everything else stays skipped: both-phone, both-email, contested-many, and
 * ambiguous-shared (a multi-candidate set that overlaps another user). Those
 * still need an operator.
 *
 * Pure decision module — no Mongo, no I/O. The runner feeds scans + settled
 * ownership + existing link owners, then compare-and-sets empty link sets.
 */

import type { MyCashbackClaimMatchMode } from './mycashback-backfill-claims';

/** One MyCashback account a user's legacy heuristic resolved to. */
export type GapCandidate = {
  mycashbackId: string;
  buyerId: string;
  balanceSummary: string;
};

/**
 * One user's pass-1 scan. Contact fields are already `maskTail`-reduced so this
 * module cannot leak a full phone or email into a decision or log payload.
 */
export type GapUserScan = {
  userId: string;
  matchedBy: MyCashbackClaimMatchMode | 'none';
  maskedMobile: string;
  maskedEmail: string;
  /** True when `mycashback_linked_ids` is already non-empty — never overwrite. */
  alreadyLinked: boolean;
  candidates: GapCandidate[];
};

/**
 * Settled-withdraw ownership for contested-settled-owner.
 *
 * Keyed account → user ids with settled rows stamped with that account. Built
 * from `indexSettledMyCashbackWithdraws(...).usersByAccount` by the runner.
 */
export type GapSettledOwnerIndex = {
  usersByAccount: ReadonlyMap<string, ReadonlySet<string>>;
};

export type GapLinkKind =
  'exclusive-bundle' | 'contested-settled-owner' | 'contested-phone-over-email';

/** A safe link the runner may compare-and-set onto an empty link set. */
export type GapLinkDecision = {
  kind: GapLinkKind;
  userId: string;
  mycashbackIds: string[];
  matchedBy: MyCashbackClaimMatchMode;
  maskedMobile: string;
  maskedEmail: string;
};

export type GapSkipKind =
  'both-phone' | 'both-email' | 'contested-many' | 'ambiguous-shared';

/** A gap the resolver refuses to auto-link — operator review required. */
export type GapSkip = {
  kind: GapSkipKind;
  userId: string;
  mycashbackIds: string[];
  matchedBy: MyCashbackClaimMatchMode | 'none';
  maskedMobile: string;
  maskedEmail: string;
  /** Other claimant user ids when the skip is contest-shaped, sorted. */
  otherUserIds: string[];
};

export type GapResolution = {
  links: GapLinkDecision[];
  skips: GapSkip[];
};

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sortedUnique(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort(compareIds);
}

/**
 * Sum THB entries on a MyCashback `balance[]`. Missing/empty currency counts as
 * THB (legacy rows often omit it). Non-THB currencies are ignored.
 */
export function sumMyCashbackThb(
  balance:
    | ReadonlyArray<{ amount?: number; currency?: string } | null | undefined>
    | null
    | undefined,
): number {
  if (!Array.isArray(balance)) return 0;
  let total = 0;
  for (const entry of balance) {
    if (!entry || typeof entry !== 'object') continue;
    const currency =
      typeof entry.currency === 'string'
        ? entry.currency.trim().toUpperCase()
        : '';
    if (currency.length > 0 && currency !== 'THB') continue;
    const amount = Number(entry.amount ?? 0);
    if (!Number.isFinite(amount)) continue;
    total += amount;
  }
  return total;
}

/** Per-bucket funded totals for a dry-run report. */
export type GapFundingBucket = {
  users: number;
  accounts: number;
  thb: number;
};

export type GapFundingSummary = {
  links: Record<GapLinkKind, GapFundingBucket>;
  skips: Record<GapSkipKind, GapFundingBucket>;
  /** THB across every bucket, each account counted once. */
  totalThb: number;
};

/**
 * How much money is sitting behind each gap kind.
 *
 * The dry-run summary reports COUNTS only, so "47 users need review" carries no
 * sense of whether that is 47 baht or 47,000 — and that is the number the
 * decision to reopen linking actually turns on.
 *
 * Accounts are deduped WITHIN each bucket and again across the whole summary.
 * A contested gap is by definition 2+ claimants on ONE account, so summing per
 * claimant would report the same money two or three times and overstate the
 * residual exactly where the contest is worst.
 *
 * Pure: the runner supplies `thbByAccount`, built with `sumMyCashbackThb`.
 */
export function summarizeGapFunding(
  resolution: GapResolution,
  thbByAccount: ReadonlyMap<string, number>,
): GapFundingSummary {
  const links: Record<GapLinkKind, GapFundingBucket> = {
    'exclusive-bundle': zeroFundingBucket(),
    'contested-settled-owner': zeroFundingBucket(),
    'contested-phone-over-email': zeroFundingBucket(),
  };
  const skips: Record<GapSkipKind, GapFundingBucket> = {
    'both-phone': zeroFundingBucket(),
    'both-email': zeroFundingBucket(),
    'contested-many': zeroFundingBucket(),
    'ambiguous-shared': zeroFundingBucket(),
  };

  const seenEverywhere = new Set<string>();
  const seenPerBucket = new Map<string, Set<string>>();
  let totalThb = 0;

  const absorb = (
    bucketKey: string,
    bucket: GapFundingBucket,
    mycashbackIds: readonly string[],
  ): void => {
    bucket.users += 1;
    let seen = seenPerBucket.get(bucketKey);
    if (!seen) {
      seen = new Set<string>();
      seenPerBucket.set(bucketKey, seen);
    }
    for (const id of mycashbackIds) {
      const thb = thbByAccount.get(id) ?? 0;
      if (!seen.has(id)) {
        seen.add(id);
        bucket.accounts += 1;
        bucket.thb += thb;
      }
      if (!seenEverywhere.has(id)) {
        seenEverywhere.add(id);
        totalThb += thb;
      }
    }
  };

  for (const link of resolution.links) {
    absorb(`link:${link.kind}`, links[link.kind], link.mycashbackIds);
  }
  for (const skip of resolution.skips) {
    absorb(`skip:${skip.kind}`, skips[skip.kind], skip.mycashbackIds);
  }

  return { links, skips, totalThb };
}

function zeroFundingBucket(): GapFundingBucket {
  return { users: 0, accounts: 0, thb: 0 };
}

function accountAlreadyOwned(
  mycashbackId: string,
  userId: string,
  linkedAccountOwners: ReadonlyMap<string, string>,
): boolean {
  const owner = linkedAccountOwners.get(mycashbackId);
  return owner !== undefined && owner !== userId;
}

/**
 * Partition funded MyCashback link gaps into safe auto-links and skips.
 *
 * `linkedAccountOwners` maps mycashbackId → userId for accounts that already
 * have a persisted link. Those accounts are never re-attributed.
 *
 * Outputs are sorted by user id (then account id) so two dry runs of the same
 * input produce the same review list.
 */
export function resolveMyCashbackLinkGaps(
  scans: readonly GapUserScan[],
  settled: GapSettledOwnerIndex,
  linkedAccountOwners: ReadonlyMap<string, string>,
): GapResolution {
  const links: GapLinkDecision[] = [];
  const skips: GapSkip[] = [];

  // account → distinct user scans that resolve to it (linked or not). Linked
  // users still count as claimants so an exclusive-bundle cannot steal an
  // account another user already "owns" via the heuristic after linking.
  const claimantsByAccount = new Map<string, GapUserScan[]>();
  for (const scan of scans) {
    const seen = new Set<string>();
    for (const candidate of scan.candidates) {
      if (seen.has(candidate.mycashbackId)) continue;
      seen.add(candidate.mycashbackId);
      const list = claimantsByAccount.get(candidate.mycashbackId);
      if (list === undefined) {
        claimantsByAccount.set(candidate.mycashbackId, [scan]);
      } else if (!list.some((other) => other.userId === scan.userId)) {
        list.push(scan);
      }
    }
  }

  const decidedUsers = new Set<string>();
  const decidedAccounts = new Set<string>();

  const recordLink = (decision: GapLinkDecision) => {
    links.push(decision);
    decidedUsers.add(decision.userId);
    for (const id of decision.mycashbackIds) decidedAccounts.add(id);
  };

  const recordSkip = (skip: GapSkip) => {
    skips.push(skip);
    decidedUsers.add(skip.userId);
    for (const id of skip.mycashbackIds) decidedAccounts.add(id);
  };

  // --- exclusive-bundle / ambiguous-shared (multi-candidate users) ----------
  for (const scan of scans) {
    if (scan.alreadyLinked) continue;
    if (scan.candidates.length < 2) continue;
    if (scan.matchedBy === 'none') continue;

    const candidateIds = sortedUnique(
      scan.candidates.map((candidate) => candidate.mycashbackId),
    );

    const exclusive = candidateIds.every((mycashbackId) => {
      if (accountAlreadyOwned(mycashbackId, scan.userId, linkedAccountOwners)) {
        return false;
      }
      const claimants = claimantsByAccount.get(mycashbackId) ?? [];
      return claimants.length === 1 && claimants[0]?.userId === scan.userId;
    });

    if (exclusive) {
      recordLink({
        kind: 'exclusive-bundle',
        userId: scan.userId,
        mycashbackIds: candidateIds,
        matchedBy: scan.matchedBy,
        maskedMobile: scan.maskedMobile,
        maskedEmail: scan.maskedEmail,
      });
      continue;
    }

    const otherUserIds = sortedUnique(
      candidateIds.flatMap((mycashbackId) =>
        (claimantsByAccount.get(mycashbackId) ?? [])
          .map((claimant) => claimant.userId)
          .filter((userId) => userId !== scan.userId),
      ),
    );
    recordSkip({
      kind: 'ambiguous-shared',
      userId: scan.userId,
      mycashbackIds: candidateIds,
      matchedBy: scan.matchedBy,
      maskedMobile: scan.maskedMobile,
      maskedEmail: scan.maskedEmail,
      otherUserIds,
    });
  }

  // --- contested single-account claimants -----------------------------------
  // Contested gaps are users who each resolve to exactly ONE candidate — the
  // same account — so per-user uniqueness looked fine and #810 withheld them.
  // Already-linked users stay in this set: dropping them under-counts the
  // contest (e.g. M linked to AccOther + U1 phone + U2 email on AccX collapses
  // to phone-over-email and steals AccX). Linked claimants never receive a
  // skip/link row — they only block auto-attribution for everyone else.
  const contestedAccounts = [...claimantsByAccount.entries()]
    .map(([mycashbackId, claimants]) => ({
      mycashbackId,
      claimants: claimants
        .filter(
          (scan) =>
            !decidedUsers.has(scan.userId) &&
            scan.candidates.length === 1 &&
            scan.candidates[0]?.mycashbackId === mycashbackId &&
            scan.matchedBy !== 'none',
        )
        .sort((left, right) => compareIds(left.userId, right.userId)),
    }))
    .filter((entry) => entry.claimants.length >= 2)
    .sort((left, right) => compareIds(left.mycashbackId, right.mycashbackId));

  for (const { mycashbackId, claimants } of contestedAccounts) {
    if (decidedAccounts.has(mycashbackId)) continue;
    if (
      claimants.some((scan) =>
        accountAlreadyOwned(mycashbackId, scan.userId, linkedAccountOwners),
      ) ||
      claimants.some((scan) => scan.alreadyLinked)
    ) {
      // Account already linked on disk, OR a user linked elsewhere still
      // heuristically claims it — cannot safely attribute. Skip every
      // remaining unlinked single-candidate claimant against this account.
      for (const scan of claimants) {
        if (decidedUsers.has(scan.userId) || scan.alreadyLinked) continue;
        recordSkip({
          kind: 'ambiguous-shared',
          userId: scan.userId,
          mycashbackIds: [mycashbackId],
          matchedBy: scan.matchedBy,
          maskedMobile: scan.maskedMobile,
          maskedEmail: scan.maskedEmail,
          otherUserIds: sortedUnique(
            claimants
              .map((other) => other.userId)
              .filter((userId) => userId !== scan.userId),
          ),
        });
      }
      continue;
    }

    if (claimants.length > 2) {
      for (const scan of claimants) {
        if (decidedUsers.has(scan.userId)) continue;
        recordSkip({
          kind: 'contested-many',
          userId: scan.userId,
          mycashbackIds: [mycashbackId],
          matchedBy: scan.matchedBy,
          maskedMobile: scan.maskedMobile,
          maskedEmail: scan.maskedEmail,
          otherUserIds: sortedUnique(
            claimants
              .map((other) => other.userId)
              .filter((userId) => userId !== scan.userId),
          ),
        });
      }
      continue;
    }

    // Exactly two claimants.
    const [first, second] = claimants;
    if (!first || !second) continue;

    const settledOwners = [
      ...(settled.usersByAccount.get(mycashbackId) ?? []),
    ].filter((userId) => userId === first.userId || userId === second.userId);
    const settledAmongClaimants = sortedUnique(settledOwners);

    if (settledAmongClaimants.length === 1) {
      const winnerId = settledAmongClaimants[0]!;
      const winner = winnerId === first.userId ? first : second;
      const loser = winnerId === first.userId ? second : first;
      recordLink({
        kind: 'contested-settled-owner',
        userId: winner.userId,
        mycashbackIds: [mycashbackId],
        matchedBy: winner.matchedBy as MyCashbackClaimMatchMode,
        maskedMobile: winner.maskedMobile,
        maskedEmail: winner.maskedEmail,
      });
      // Loser is withheld without a skip row — the link decision is the receipt.
      decidedUsers.add(loser.userId);
      continue;
    }

    const modes = [first.matchedBy, second.matchedBy].sort();
    if (modes[0] === 'email' && modes[1] === 'phone') {
      const winner = first.matchedBy === 'phone' ? first : second;
      const loser = winner.userId === first.userId ? second : first;
      recordLink({
        kind: 'contested-phone-over-email',
        userId: winner.userId,
        mycashbackIds: [mycashbackId],
        matchedBy: 'phone',
        maskedMobile: winner.maskedMobile,
        maskedEmail: winner.maskedEmail,
      });
      decidedUsers.add(loser.userId);
      continue;
    }

    if (first.matchedBy === 'phone' && second.matchedBy === 'phone') {
      for (const scan of claimants) {
        recordSkip({
          kind: 'both-phone',
          userId: scan.userId,
          mycashbackIds: [mycashbackId],
          matchedBy: scan.matchedBy,
          maskedMobile: scan.maskedMobile,
          maskedEmail: scan.maskedEmail,
          otherUserIds: sortedUnique(
            claimants
              .map((other) => other.userId)
              .filter((userId) => userId !== scan.userId),
          ),
        });
      }
      continue;
    }

    if (first.matchedBy === 'email' && second.matchedBy === 'email') {
      for (const scan of claimants) {
        recordSkip({
          kind: 'both-email',
          userId: scan.userId,
          mycashbackIds: [mycashbackId],
          matchedBy: scan.matchedBy,
          maskedMobile: scan.maskedMobile,
          maskedEmail: scan.maskedEmail,
          otherUserIds: sortedUnique(
            claimants
              .map((other) => other.userId)
              .filter((userId) => userId !== scan.userId),
          ),
        });
      }
      continue;
    }
  }

  links.sort((left, right) => compareIds(left.userId, right.userId));
  skips.sort((left, right) => {
    const byUser = compareIds(left.userId, right.userId);
    if (byUser !== 0) return byUser;
    return compareIds(
      left.mycashbackIds[0] ?? '',
      right.mycashbackIds[0] ?? '',
    );
  });

  return { links, skips };
}
