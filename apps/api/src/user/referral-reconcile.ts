import { Types } from 'mongoose';

import { buildReferralAttributionRepairedOutboxDoc } from '../quest-task-engine/referral-phone-verified-recovery';
import { MergedAccountUnresolvedError } from './merged-account';
import { hasMergePointer } from './merged-account-lock';
import {
  openedBeforeJoining,
  resolveReferralAttribution,
} from './referral-attribution';
import {
  inviterChainReaches,
  inviterRows,
  keptInviterId,
  referredByReaderFrom,
} from './referral-chain';
import { NO_INVITER_YET, recordInviterIfUnset } from './referral-claim-settle';

/**
 * Credit the inviters our own funnel already knows about (owner call
 * 2026-09-17).
 *
 * An invitation is remembered in two places that fail INDEPENDENTLY: the
 * friend's phone, which is what writes `referred_by` at signup, and our own
 * funnel row, which the server writes from the install's consent id. A friend
 * who opened the link in LINE and finished in Safari loses the first and keeps
 * the second — and until this existed, nobody read the second.
 *
 * So the ordinary case is a route row sitting beside an empty `referred_by`,
 * with an inviter who earned nothing and a friend who never noticed. This walks
 * those and credits them, with no form to fill in and no operator to wait for.
 *
 * WHY A RECONCILER AND NOT A HOOK. The same job repairs accounts that converted
 * before any of this existed, which a hook on the signup path structurally
 * cannot. It is also the only shape that can be run once, read, and only then
 * trusted with money — see `apply`.
 *
 * EVERY INVARIANT OF THE OPERATOR QUEUE HOLDS HERE, because it performs the
 * same write through the same function: an existing inviter is never
 * overwritten, the condition travels in the update filter rather than only in a
 * read before it, and the member write goes first so a failed audit row leaves
 * the safe end state rather than a phantom approval.
 *
 * NOTHING IS PAID HERE. It writes `referred_by`, which is what the bonus engine
 * reads at the friend's NEXT approved conversion. Settled purchases are never
 * reopened.
 *
 * NO LOOPS (#2608). A route naming somebody the friend themselves invited,
 * directly or further down, is refused like every other door refuses it, and
 * counted as `referralCycle` in both modes. A chain the walk cannot follow
 * because a merge link in it is broken is refused too, counted as
 * `mergeUnresolved`, and the pass goes on to the next friend (#9000).
 *
 * A CODE WHOSE OWNER WAS MERGED INTO ANOTHER ACCOUNT CREDITS THE KEPT ACCOUNT
 * (#9096). The kept account is the inviter then: the self check, the loop
 * guard, the write, the audit row and the join points all name it, never the
 * closed account. An owner whose merge link cannot be followed refuses this
 * friend and is counted as `mergeUnresolved`.
 *
 * A FRIEND WHOSE OWN ACCOUNT WAS MERGED INTO ANOTHER ONE IS LEFT ALONE
 * (#9000). The walk follows each inviter through merges, so it never meets a
 * closed friend: a loop back through one reads as clear, and the write would
 * land on the closed row. The read leaves closed friends out before it applies
 * the pass's limit, whatever their pointer holds ({@link NO_MERGE_POINTER}).
 * Nothing is ever written to them, so each night would read
 * the same ones again, and enough of them would fill every pass and hide the
 * open friends behind them. One that still arrives is counted as examined and
 * skipped.
 */

export interface ReferralReconcileDeps {
  userModel: {
    find(filter: Record<string, unknown>): {
      limit(count: number): {
        lean(): { exec(): Promise<Record<string, unknown>[]> };
      };
    };
    /**
     * One hop of the loop guard's walk: `_id`, `referred_by` and the merge
     * pointer.
     */
    findById(id: unknown): {
      select(fields: string): {
        lean(): { exec(): Promise<unknown> };
      };
    };
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ modifiedCount?: number } | null>;
  };
  visitModel: {
    find(filter: Record<string, unknown>): {
      lean(): { exec(): Promise<Record<string, unknown>[]> };
      limit(count: number): {
        lean(): { exec(): Promise<Record<string, unknown>[]> };
      };
    };
  };
  claimModel: {
    create(doc: Record<string, unknown>): Promise<unknown>;
  };
  /**
   * Where the inviter's JOIN POINTS are queued, separately from their cash.
   *
   * Optional so a caller without it still repairs links rather than refusing
   * to run — but its absence is counted in the summary rather than passing
   * silently, because a repair that pays cash and no points is the exact gap
   * this closes.
   */
  questOutboxModel?: {
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options: Record<string, unknown>,
    ): Promise<unknown>;
  };
  /** Turns an invite code or raw inviter id into an account id, or null. */
  resolveCode(code: string): Promise<string | null>;
}

export interface ReferralReconcileInput {
  /**
   * False reports what it WOULD do and writes nothing. Default, and the only
   * mode anybody should reach for first: this moves money, and a run nobody has
   * read is a run nobody can defend.
   */
  apply?: boolean;
  /** How many un-credited members to examine in one pass. */
  limit?: number;
  now?: Date;
}

export interface ReferralReconcileSummary {
  examined: number;
  /** Had a candidate we could have credited. */
  creditable: number;
  credited: number;
  /** The route named a code no account owns any more. */
  unknownCode: number;
  /** The route named the friend themselves. */
  selfReferral: number;
  /**
   * The route named somebody the friend invited, directly or further down, or
   * an inviter whose chain is too long to walk (#2608). Crediting either would
   * risk making the two each other's inviter, so neither is credited.
   */
  referralCycle: number;
  /**
   * The inviter chain runs through a merge link the walk cannot follow: a
   * pointer that is not an account id, a merge that loops, one too deep to
   * walk, or an account that is gone (#9000). Refused like a loop, since the
   * chain cannot be proven clear, and counted apart so somebody repairs the
   * link. The pass goes on to the next friend; one broken link must not stop
   * every night's pass at the same place.
   */
  mergeUnresolved: number;
  /** Somebody else credited them between the read and the write. */
  alreadyReferred: number;
  /** Credits whose join points were queued as well as their cash. */
  pointsQueued: number;
  /** Invitation records read this pass. */
  invitationsScanned: number;
  /**
   * The invitation scan filled up, so some records were not read at all.
   *
   * Reported rather than swallowed. The defect this whole pass was rewritten to
   * fix was a cap nobody could see; a second silent cap would be the same
   * mistake in a different place.
   */
  invitationScanCapped: boolean;
}

const DEFAULT_LIMIT = 500;

/**
 * The friends read's "no merge pointer" condition (#9000): absent or null,
 * never an array. `NOT_MERGED` alone also matches an array that holds null,
 * which `hasMergePointer` reads as a pointer: that friend would pass the read,
 * be skipped after the limit, and keep its place every night. An empty array
 * never matches null. `MongoReferralReconcileAdapter` reads with it too.
 */
export const NO_MERGE_POINTER = {
  merged_into_user_id: { $eq: null, $not: { $type: 'array' } },
} as const;

/**
 * How many invitation records one pass will read.
 *
 * Far above the real number: there is one row per friend who arrived on a link
 * and became a member. It exists so a runaway collection cannot turn this into
 * an unbounded read, not as a working limit — if it is ever actually reached,
 * the summary says so rather than quietly examining a slice.
 */
export const INVITATION_SCAN_LIMIT = 10_000;

export async function reconcileReferralAttribution(
  deps: ReferralReconcileDeps,
  input: ReferralReconcileInput = {},
): Promise<ReferralReconcileSummary> {
  const now = input.now ?? new Date();
  const apply = input.apply === true;
  const summary: ReferralReconcileSummary = {
    alreadyReferred: 0,
    creditable: 0,
    credited: 0,
    examined: 0,
    mergeUnresolved: 0,
    referralCycle: 0,
    selfReferral: 0,
    unknownCode: 0,
    pointsQueued: 0,
    invitationsScanned: 0,
    invitationScanCapped: false,
  };

  /*
   * START FROM THE EVIDENCE, NOT FROM THE MEMBERS.
   *
   * This used to read "every member with no inviter", which is very nearly
   * every member we have, take the first 500 in no particular order, and stop.
   * Members nobody ever invited never change, so they held those 500 places for
   * good and the whole nightly budget went on them. A friend whose invitation
   * we actually hold, sitting further down the list, was never examined — not
   * that night and not any night after. The job reported a calm zero while
   * doing nothing.
   *
   * The invitation records are the only rows that can ever produce a credit,
   * and there is one per friend who arrived on a link, so the list is small and
   * bounded by real invitations rather than by how many members we have.
   */
  const invitations = await deps.visitModel
    .find({
      converted_user_id: { $ne: null },
      referral_code: { $type: 'string', $gt: '' },
    })
    .limit(INVITATION_SCAN_LIMIT)
    .lean()
    .exec();

  // One entry per friend: a friend who opened the link twice is still one
  // person, and `$in` with duplicates would just make the query longer.
  summary.invitationsScanned = (invitations ?? []).length;
  summary.invitationScanCapped =
    summary.invitationsScanned >= INVITATION_SCAN_LIMIT;

  const candidateIds = [
    ...new Map(
      (invitations ?? [])
        .map(
          (row) => (row as { converted_user_id?: unknown }).converted_user_id,
        )
        .filter((id): id is object => Boolean(id))
        .map((id) => [String(id), id] as const),
    ).values(),
  ];

  // Closed (merged) friends are left out before the limit (#9000): see the
  // header.
  const friends = candidateIds.length
    ? await deps.userModel
        .find({
          _id: { $in: candidateIds },
          $or: NO_INVITER_YET,
          ...NO_MERGE_POINTER,
        })
        .limit(input.limit ?? DEFAULT_LIMIT)
        .lean()
        .exec()
    : [];

  for (const friend of friends ?? []) {
    summary.examined += 1;

    // A closed account is no friend still missing an inviter (#9000). The
    // read leaves them out; this catches one that still arrives. Any stored
    // pointer counts, a malformed one included.
    if (hasMergePointer(friend as { merged_into_user_id?: unknown })) continue;

    const friendId = objectId((friend as { _id?: unknown })._id);
    if (!friendId) continue;

    const visits = await deps.visitModel
      .find({ converted_user_id: friendId })
      .lean()
      .exec();

    /*
     * Only a link opened before the account existed can have brought this
     * person in (#2819). One opened later is an existing member tapping a
     * friend's share; earlier sign-ins and refreshes converted rows like that,
     * so they are in the collection and have to be refused here. With no
     * creation time to judge against, nothing counts. The rule is shared
     * with every other reader of converted rows (`openedBeforeJoining`).
     */
    const joinedAt = (friend as { createdAt?: unknown }).createdAt;
    const beforeJoining = (visits ?? []).filter((visit) =>
      openedBeforeJoining(visit as { first_seen_at?: unknown }, joinedAt),
    );

    const attribution = resolveReferralAttribution({
      referredBy: (friend as { referred_by?: unknown }).referred_by,
      visits: beforeJoining,
    });
    if (!attribution.candidate) continue;

    const codeOwner = await deps.resolveCode(attribution.candidate.inviterCode);
    if (!codeOwner) {
      summary.unknownCode += 1;
      continue;
    }
    // The owner may have been merged into another account (#9096): the kept
    // account is the inviter, so every check below and the write name it.
    // The loop guard reads through the same rows: each account once. The
    // friend's own code needs no lookup: the friend was shown unmerged above.
    const rows = inviterRows(deps.userModel);
    let inviterId = codeOwner;
    if (codeOwner !== friendId.toHexString()) {
      try {
        inviterId = await keptInviterId(rows, codeOwner);
      } catch (error) {
        if (!(error instanceof MergedAccountUnresolvedError)) throw error;
        summary.mergeUnresolved += 1;
        continue;
      }
    }
    /*
     * People do open their own invite link — to check it works, or straight
     * out of a screenshot of their own share sheet. Crediting that would let
     * anyone take a share of their own cashback.
     */
    if (inviterId === friendId.toHexString()) {
      summary.selfReferral += 1;
      continue;
    }

    /*
     * The loop guard every door shares. Walked in the report-only run as well,
     * so the number somebody reads before switching writes on is honest. A
     * merge link the walk cannot follow refuses this friend and is counted;
     * any other reader failure throws and ends the pass, like any other
     * failed read.
     */
    let reachesFriend: boolean;
    try {
      reachesFriend = await inviterChainReaches(
        referredByReaderFrom(rows),
        inviterId,
        friendId.toHexString(),
      );
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      summary.mergeUnresolved += 1;
      continue;
    }
    if (reachesFriend) {
      summary.referralCycle += 1;
      continue;
    }

    summary.creditable += 1;
    if (!apply) continue;

    /*
     * The condition rides in the filter, not only in the read above. Between
     * that read and this write the friend may have gained an inviter by the
     * ordinary route, and replacing it would move a bonus from one member to
     * another with no record of why. The write also re-walks the chain once it
     * has landed, and takes itself back if a write beside it closed a loop.
     */
    let written: Awaited<ReturnType<typeof recordInviterIfUnset>>;
    try {
      written = await recordInviterIfUnset(deps.userModel, {
        friendId,
        inviterId,
      });
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      // A link that broke beside the write. The write has already taken
      // itself back; counted in `creditable` too, like a lost race.
      summary.mergeUnresolved += 1;
      continue;
    }
    if (written === 'already_referred') {
      summary.alreadyReferred += 1;
      continue;
    }
    // Counted in `creditable` too, like a lost race: it passed every check
    // that could be made before the write.
    if (written === 'referral_cycle') {
      summary.referralCycle += 1;
      continue;
    }

    summary.credited += 1;

    /*
     * The join points, queued alongside the cash.
     *
     * The bonus engine reads `referred_by` at the friend's next purchase, so
     * repairing the link was always enough for the money. The points are not
     * like that: they settle from a row written at SIGN-UP, and at sign-up
     * this friend had no inviter on record. Without this the inviter is paid
     * cash and silently scores nothing, which is the whole defect.
     *
     * Queued, not awarded. The consumer decides, and it already refuses to pay
     * the same friend's join points twice across every quest that has ever
     * run — so this row and the other rescue door can both fire without
     * double-paying anybody.
     */
    if (deps.questOutboxModel) {
      const doc = buildReferralAttributionRepairedOutboxDoc({
        userId: friendId,
        referrerId: new Types.ObjectId(inviterId),
        occurredAt: now,
      });
      try {
        await deps.questOutboxModel.updateOne(
          {
            source_type: doc.source_type,
            source_event_id: doc.source_event_id,
          },
          { $setOnInsert: doc },
          { upsert: true },
        );
        summary.pointsQueued += 1;
      } catch {
        /*
         * The credit already stands and must not be undone by a queue that
         * would not take the row. `pointsQueued` falling behind `credited` is
         * the signal, and the nightly line carries both.
         */
      }
    }

    /*
     * The audit row goes second on purpose. If it fails the credit still
     * stands and the next run reads the friend as already referred, which is
     * the safe end state; the opposite order would file an approval that never
     * moved anything.
     */
    await deps.claimModel
      .create({
        claimant_id: friendId,
        decided_at: now,
        // Not an operator id: the trail has to say a rule did this, not a
        // person, or the next reader goes looking for who approved it.
        decided_by: 'auto',
        evidence: attribution.candidate.evidence,
        inviter_id: new Types.ObjectId(inviterId),
        referral_code: attribution.candidate.inviterCode,
        status: 'approved',
      })
      .catch(() => null);
  }

  return summary;
}

function objectId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  const raw = typeof value === 'string' ? value.trim() : '';
  return Types.ObjectId.isValid(raw) ? new Types.ObjectId(raw) : null;
}
