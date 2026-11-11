import { randomUUID } from 'node:crypto';

import type { Model } from 'mongoose';
import mongoose, { Types } from 'mongoose';

import type { AdminActivityService } from '../activity/admin-activity.service';
import {
  memberMergeLateMoved,
  recordMemberMergeLateMoves,
} from './member-merge-late-trail';
import {
  MEMBER_MERGE_MOVERS,
  type MemberMergeMover,
} from './member-merge-movers';
import type {
  MemberMergeAfterCommitModels,
  MemberMergeLatePass,
} from './member-merge-record-movers';
import type { MemberMerge } from './schemas/member-merge.schema';

/**
 * #4336 slice B2 review M1: the late sweep. A merge's own after-commit pass
 * runs once, in the request; if it throws, if the process stops after the
 * commit, or if a row changed between its read and its write, a conversion
 * that ingest wrote for the closed account while the merge ran would stay
 * there for good (a re-pull of it is forwarded to the kept account and
 * quarantined as an attribution conflict). So the merge transaction sets
 * `late_sweep_due` on its record, and this sweep, run on a schedule by the
 * worker (`member-merge-late-sweep.cron.ts`), re-runs every mover's
 * `afterCommit` for each due record until a pass finds nothing, then clears
 * the marker.
 *
 * - Bounded: at most `batchSize` records a run, oldest merge first, and at
 *   most `MEMBER_MERGE_LATE_SWEEP_PASSES` passes per record.
 * - Settled first: a record is swept only once the merge is
 *   `MEMBER_MERGE_LATE_SWEEP_SETTLE_MS` old, so a clean pass cannot come
 *   before a write that read no pointer and was still on its way.
 * - One runner per record: a lease (`late_sweep_lease_until` and a token)
 *   claimed atomically; a record whose lease has not ended is skipped, and a
 *   runner that dies leaves a lease that simply runs out.
 * - Idempotent: a pass moves only rows that still count for the closed
 *   account, each only while it is as read.
 * - A failed pass keeps the marker, counts the attempt, records the error
 *   name and releases the lease; the caller is told (an ops alert).
 */

export const MEMBER_MERGE_LATE_SWEEP_SETTLE_MS = 2 * 60_000;
const MEMBER_MERGE_LATE_SWEEP_LEASE_MS = 5 * 60_000;
const MEMBER_MERGE_LATE_SWEEP_BATCH = 20;
const MEMBER_MERGE_LATE_SWEEP_PASSES = 3;

export type MemberMergeLateSweepFailure = Readonly<{
  mergeId: string;
  attempts: number;
  error: string;
}>;

export type MemberMergeLateSweepDeps = {
  memberMergeModel: Model<MemberMerge>;
  models: MemberMergeAfterCommitModels;
  /** Each pass that moves a row leaves a system activity entry (L-P4). */
  adminActivity: Pick<AdminActivityService, 'appendRequired'>;
  /** `MEMBER_MERGE_MOVERS` when absent; specs only. */
  movers?: readonly MemberMergeMover[];
  batchSize?: number;
};

export type MemberMergeLateSweepResult = {
  /** Records this run held a lease on. */
  swept: number;
  /** Records whose clean pass cleared the marker. */
  cleared: number;
  /** Rows the passes found to move. */
  moved: number;
  failures: MemberMergeLateSweepFailure[];
};

type DueRecord = {
  _id: Types.ObjectId;
  merge_id: string;
  kept_user_id: Types.ObjectId;
  closed_user_id: Types.ObjectId;
  late_sweep_attempts?: number;
};

function errorName(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name ? name.slice(0, 80) : 'Error';
}

export async function runMemberMergeLateSweep(
  deps: MemberMergeLateSweepDeps,
  now: Date = new Date(),
): Promise<MemberMergeLateSweepResult> {
  const movers = (deps.movers ?? MEMBER_MERGE_MOVERS).filter(
    (mover) => mover.afterCommit,
  );
  const batchSize = deps.batchSize ?? MEMBER_MERGE_LATE_SWEEP_BATCH;
  const settledBefore = new Date(
    now.getTime() - MEMBER_MERGE_LATE_SWEEP_SETTLE_MS,
  );
  const result: MemberMergeLateSweepResult = {
    swept: 0,
    cleared: 0,
    moved: 0,
    failures: [],
  };
  const seen: Types.ObjectId[] = [];
  const collection = deps.memberMergeModel.collection;

  while (result.swept < batchSize) {
    const token = randomUUID();
    const record = (await collection.findOneAndUpdate(
      {
        status: 'done',
        late_sweep_due: true,
        merged_at: mongoose.trusted({ $lte: settledBefore }),
        _id: mongoose.trusted({ $nin: seen }),
        $or: [
          { late_sweep_lease_until: mongoose.trusted({ $exists: false }) },
          { late_sweep_lease_until: null },
          { late_sweep_lease_until: mongoose.trusted({ $lte: now }) },
        ],
      },
      {
        $set: {
          late_sweep_lease_until: new Date(
            now.getTime() + MEMBER_MERGE_LATE_SWEEP_LEASE_MS,
          ),
          late_sweep_lease_token: token,
        },
        $inc: { late_sweep_attempts: 1 },
      },
      {
        sort: { merged_at: 1, _id: 1 },
        returnDocument: 'after',
        projection: {
          _id: 1,
          merge_id: 1,
          kept_user_id: 1,
          closed_user_id: 1,
          late_sweep_attempts: 1,
        },
      },
    )) as DueRecord | null;
    if (!record) break;
    seen.push(record._id);
    result.swept += 1;

    const mine = { _id: record._id, late_sweep_lease_token: token };
    try {
      let clean = false;
      let moved = 0;
      for (
        let pass = 0;
        pass < MEMBER_MERGE_LATE_SWEEP_PASSES && !clean;
        pass += 1
      ) {
        const keptId = new Types.ObjectId(String(record.kept_user_id));
        const closedId = new Types.ObjectId(String(record.closed_user_id));
        let found = 0;
        const passes: MemberMergeLatePass[] = [];
        for (const mover of movers) {
          const pass = await mover.afterCommit!({
            keptId,
            closedId,
            mergeId: record.merge_id,
            models: deps.models,
          });
          found += pass.found;
          passes.push(pass);
        }
        // Privacy review M-P1 and L-P4: on the merge's own record, and one
        // system activity entry per pass that moved something.
        await recordMemberMergeLateMoves(
          {
            memberMergeModel: deps.memberMergeModel,
            adminActivity: deps.adminActivity,
          },
          {
            mergeId: record.merge_id,
            keptId,
            closedId,
            moved: memberMergeLateMoved(passes),
            source: 'late_sweep',
          },
        );
        moved += found;
        clean = found === 0;
      }
      result.moved += moved;
      await collection.updateOne(mine, {
        $set: {
          ...(clean
            ? { late_sweep_due: false, late_sweep_cleared_at: now }
            : {}),
          late_sweep_last_error: null,
          late_sweep_lease_until: null,
          late_sweep_lease_token: null,
        },
        $inc: { late_sweep_moved: moved },
      });
      if (clean) result.cleared += 1;
    } catch (error) {
      const name = errorName(error);
      result.failures.push({
        mergeId: record.merge_id,
        attempts: record.late_sweep_attempts ?? 1,
        error: name,
      });
      await collection.updateOne(mine, {
        $set: {
          late_sweep_last_error: name,
          late_sweep_lease_until: null,
          late_sweep_lease_token: null,
        },
      });
    }
  }
  return result;
}
