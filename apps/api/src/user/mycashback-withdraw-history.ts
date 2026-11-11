/**
 * Withdraw-history conflict detection for the #810 MyCashback link backfill.
 *
 * A link is the only thing authorising a MyCashback deduction, so writing one is
 * an attribution of real money. `mycashback-backfill-claims.ts` proves the
 * attribution is unique among LINKS. That is not enough: `withdraws` is where
 * money that has ALREADY moved is recorded, and each settled row carries the
 * `mycashback_id` set it was settled against. If that record disagrees with the
 * link about to be written, the link is wrong — and the disagreement is already
 * on disk, waiting to be read.
 *
 * Two shapes of disagreement, both disqualifying:
 *
 *   candidate-settled-under-other-user
 *     The candidate account already has settled withdraw rows under a DIFFERENT
 *     `user_id`. Somebody has drawn against this balance. Linking a second
 *     person to it is the double-payout #810 exists to close, except here the
 *     first payout has already happened.
 *
 *   user-settled-against-other-accounts
 *     This user has settled rows, and the account ids stamped on them are
 *     DISJOINT from the candidate. The candidate is therefore not the account
 *     they were drawing against. Worse than merely wrong: `getMyCashbackBalance`
 *     scopes its deduction to `mycashback_id: { $in: <linked ids> }`, so those
 *     historical rows stop being subtracted the moment the new link lands and
 *     the money they represent becomes withdrawable a second time.
 *
 * OVERLAP IS DELIBERATELY NOT A CONFLICT. The legacy heuristic aggregated EVERY
 * match, so one person's migration duplicates were routinely stamped 2-3 account
 * ids onto a single withdrawal (#831 measured 11 such settled rows and
 * reconciled them to single people). A user whose stamped set merely CONTAINS
 * the candidate alongside others is consistent with that, so only a fully
 * disjoint set is treated as evidence against the attribution.
 *
 * Nothing here holds a contact detail. The report formatter is handed values
 * `maskTail` has already reduced, so it cannot print a full phone or email.
 */

import mongoose from 'mongoose';
import type { MyCashbackClaim } from './mycashback-backfill-claims';
import { WITHDRAW_RESERVED_STATUSES } from 'src/withdraw/withdraw-status';

/**
 * The statuses that mean money has moved, or is committed to. Mirrors the filter
 * in `withdraw.service.ts#getMyCashbackBalance`, which deducts exactly these —
 * a status this list omits would be money the balance already treats as spent
 * but the backfill would treat as absent.
 */
/**
 * #1351 — now sourced from `withdraw-status.ts` instead of being re-declared,
 * so it cannot drift from the deduction filters it is supposed to mirror.
 *
 * BEHAVIOUR CHANGE, called out because this feeds an operational audit tool:
 * the set gained `completed`, so `buildSettledMyCashbackWithdrawPipeline` now
 * matches legacy rows carrying that spelling. The #810 backfill will therefore
 * surface conflicts it previously missed. That is the conservative direction —
 * it can only block more attributions, never approve one it would have
 * rejected before — but a dry run will report different counts than it did
 * prior to this change, and that difference is expected rather than a defect.
 */
export const SETTLED_WITHDRAW_STATUSES = WITHDRAW_RESERVED_STATUSES;

/**
 * One `(user, account, currency)` bundle of settled withdraw rows.
 *
 * `amountNet` is the sum of `amount_net` over settled rows STAMPED with this
 * account — not a per-account split of them. A legacy withdrawal stamped with
 * three accounts counts its full net against each of the three, because nothing
 * in the data says how it divided. This is evidence for a human deciding an
 * owner, never an input to a ledger.
 */
export type SettledMyCashbackWithdrawGroup = {
  userId: string;
  mycashbackId: string;
  currency: string;
  /** Distinct settled statuses seen, sorted. */
  statuses: string[];
  withdrawCount: number;
  amountNet: number;
};

/** Raw aggregation output. Ids arrive as `ObjectId`, so everything is `unknown`. */
export type SettledMyCashbackWithdrawRow = {
  userId?: unknown;
  mycashbackId?: unknown;
  currency?: unknown;
  statuses?: unknown;
  withdrawCount?: unknown;
  amountNet?: unknown;
};

/**
 * Lookup built once per run from the grouped rows.
 *
 * Keyed by string id in both directions so a claim can be checked without
 * another query, and so the check cannot be skipped for cost reasons.
 */
export type SettledMyCashbackWithdrawIndex = {
  /** account id → user ids with settled rows stamped with it. */
  usersByAccount: Map<string, Set<string>>;
  /** user id → account ids stamped on that user's settled rows. */
  accountsByUser: Map<string, Set<string>>;
  /** Every group, sorted by user id then account id then currency. */
  groups: SettledMyCashbackWithdrawGroup[];
};

export type MyCashbackHistoryConflictKind =
  'candidate-settled-under-other-user' | 'user-settled-against-other-accounts';

/** Settled money that contradicts the link the backfill was about to write. */
export type MyCashbackHistoryConflict = {
  userId: string;
  mycashbackId: string;
  /** Every disqualifying shape found, in a fixed order. Never empty. */
  kinds: MyCashbackHistoryConflictKind[];
  /** Other users with settled rows against the candidate account, sorted. */
  otherUserIds: string[];
  /** Account ids stamped on THIS user's settled rows, sorted. */
  userStampedAccountIds: string[];
  /** Evidence: settled groups for the candidate under other users. */
  candidateGroups: SettledMyCashbackWithdrawGroup[];
  /** Evidence: this user's own settled groups, whichever account they name. */
  userGroups: SettledMyCashbackWithdrawGroup[];
};

function toId(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

function compareGroups(
  left: SettledMyCashbackWithdrawGroup,
  right: SettledMyCashbackWithdrawGroup,
): number {
  const key = (group: SettledMyCashbackWithdrawGroup) =>
    `${group.userId}|${group.mycashbackId}|${group.currency}`;
  const a = key(left);
  const b = key(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The one grouped read the backfill does over `withdraws`.
 *
 * Grouping happens server-side on purpose: what comes back is one small row per
 * `(user, account, currency)` that has ALREADY settled money, so the script
 * never holds the collection — or even the raw settled rows — in memory. The
 * `mycashback_id.0` filter keeps the scan off every non-MyCashback withdrawal.
 */
export function buildSettledMyCashbackWithdrawPipeline(): Record<
  string,
  unknown
>[] {
  return [
    {
      $match: {
        status: mongoose.trusted({ $in: [...SETTLED_WITHDRAW_STATUSES] }),
        'mycashback_id.0': mongoose.trusted({ $exists: true }),
      },
    },
    {
      $project: {
        _id: 0,
        user_id: 1,
        mycashback_id: 1,
        status: 1,
        amount_net: 1,
        currency: 1,
      },
    },
    { $unwind: '$mycashback_id' },
    {
      $group: {
        _id: {
          userId: '$user_id',
          mycashbackId: '$mycashback_id',
          currency: '$currency',
        },
        statuses: mongoose.trusted({ $addToSet: '$status' }),
        withdrawCount: mongoose.trusted({ $sum: 1 }),
        amountNet: mongoose.trusted({ $sum: '$amount_net' }),
      },
    },
    {
      $project: {
        _id: 0,
        userId: '$_id.userId',
        mycashbackId: '$_id.mycashbackId',
        currency: '$_id.currency',
        statuses: 1,
        withdrawCount: 1,
        amountNet: 1,
      },
    },
    { $sort: { userId: 1, mycashbackId: 1, currency: 1 } },
  ];
}

/**
 * Turns the grouped rows into the two-way lookup the classifier uses.
 *
 * Rows missing a user id or an account id are dropped: an unattributable row is
 * not evidence about any particular pairing, and keeping it under the empty
 * string would invent a shared "account" that every such row conflicts over.
 */
export function indexSettledMyCashbackWithdraws(
  rows: readonly SettledMyCashbackWithdrawRow[],
): SettledMyCashbackWithdrawIndex {
  const usersByAccount = new Map<string, Set<string>>();
  const accountsByUser = new Map<string, Set<string>>();
  const groups: SettledMyCashbackWithdrawGroup[] = [];

  for (const row of rows) {
    const userId = toId(row.userId);
    const mycashbackId = toId(row.mycashbackId);
    if (userId.length === 0 || mycashbackId.length === 0) continue;

    const currency = toId(row.currency) || '(unknown)';
    const statuses = sortedStrings(
      new Set(
        (Array.isArray(row.statuses) ? row.statuses : [])
          .map((status) => toId(status))
          .filter((status) => status.length > 0),
      ),
    );

    groups.push({
      userId,
      mycashbackId,
      currency,
      statuses,
      withdrawCount: toCount(row.withdrawCount),
      amountNet: toCount(row.amountNet),
    });

    const users = usersByAccount.get(mycashbackId);
    if (users === undefined)
      usersByAccount.set(mycashbackId, new Set([userId]));
    else users.add(userId);

    const accounts = accountsByUser.get(userId);
    if (accounts === undefined)
      accountsByUser.set(userId, new Set([mycashbackId]));
    else accounts.add(mycashbackId);
  }

  groups.sort(compareGroups);
  return { usersByAccount, accountsByUser, groups };
}

/**
 * `null` when settled history is silent about this pairing or agrees with it.
 *
 * Silence is not approval, only the absence of contradiction — a user who has
 * never withdrawn produces no evidence either way and stays linkable.
 */
export function findMyCashbackHistoryConflict(
  index: SettledMyCashbackWithdrawIndex,
  pairing: { userId: string; mycashbackId: string },
): MyCashbackHistoryConflict | null {
  const { userId, mycashbackId } = pairing;
  const kinds: MyCashbackHistoryConflictKind[] = [];

  const otherUserIds = sortedStrings(
    [...(index.usersByAccount.get(mycashbackId) ?? [])].filter(
      (candidateUserId) => candidateUserId !== userId,
    ),
  );
  if (otherUserIds.length > 0) {
    kinds.push('candidate-settled-under-other-user');
  }

  const stamped = index.accountsByUser.get(userId) ?? new Set<string>();
  // Disjoint, not "different": an overlapping set is legacy's multi-account
  // aggregation for one person and is consistent with the attribution.
  if (stamped.size > 0 && !stamped.has(mycashbackId)) {
    kinds.push('user-settled-against-other-accounts');
  }

  if (kinds.length === 0) return null;

  return {
    userId,
    mycashbackId,
    // Pushed in a fixed order above, so the report is stable without a sort.
    kinds,
    otherUserIds,
    userStampedAccountIds: sortedStrings(stamped),
    candidateGroups: index.groups.filter(
      (group) => group.mycashbackId === mycashbackId && group.userId !== userId,
    ),
    userGroups: index.groups.filter((group) => group.userId === userId),
  };
}

/**
 * Review output for one conflict. Contact details arrive already masked by
 * `maskTail`, so no full phone or email can reach a log through here.
 */
export function formatMyCashbackHistoryConflict(
  conflict: MyCashbackHistoryConflict,
  claim: Pick<MyCashbackClaim, 'matchedBy' | 'maskedMobile' | 'maskedEmail'>,
): string[] {
  const lines = [
    `  - user=${conflict.userId} mobile=${claim.maskedMobile} email=${claim.maskedEmail} matched_by=${claim.matchedBy} would_link_mycashback_id=${conflict.mycashbackId} conflict=${conflict.kinds.join(',')}`,
  ];

  if (conflict.otherUserIds.length > 0) {
    lines.push(
      `      candidate account already settled under user(s) ${conflict.otherUserIds.join(', ')}`,
    );
    for (const group of conflict.candidateGroups) {
      lines.push(
        `        user=${group.userId} mycashback_id=${group.mycashbackId} status=[${group.statuses.join(',')}] withdraws=${group.withdrawCount} amount_net=${group.amountNet} ${group.currency}`,
      );
    }
  }

  if (conflict.kinds.includes('user-settled-against-other-accounts')) {
    lines.push(
      `      this user's settled withdraws are stamped with mycashback_id(s) ${conflict.userStampedAccountIds.join(', ')} — disjoint from the candidate`,
    );
    for (const group of conflict.userGroups) {
      lines.push(
        `        mycashback_id=${group.mycashbackId} status=[${group.statuses.join(',')}] withdraws=${group.withdrawCount} amount_net=${group.amountNet} ${group.currency}`,
      );
    }
  }

  return lines;
}
