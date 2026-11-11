import mongoose from 'mongoose';
import type { Model } from 'mongoose';
import type { Types } from 'mongoose';

import type { AdminActivityService } from '../activity/admin-activity.service';
import {
  MEMBER_MERGE_MOVED_IDS_CAP,
  type MemberMergeLatePass,
  type MemberMergeTrailCollection,
} from './member-merge-record-movers';
import type { MemberMerge } from './schemas/member-merge.schema';

/**
 * #4336 slice B2, privacy review M-P1 and L-P4: a move made after the
 * merge committed (the in-request pass, a replay of the `mergeId`, the
 * scheduled late sweep) is added to the same `member_merges` record, under
 * the same per-collection counts and id lists, and leaves one Platform
 * activity entry by the system. Ids and counts only.
 */
const MEMBER_MERGE_LATE_ROWS_ACTIVITY_ACTION =
  'member.accounts_merged_late_rows';
const MEMBER_MERGE_SYSTEM_ACTOR_ID = 'member-merge';

export type MemberMergeLateSource = 'after_commit' | 'replay' | 'late_sweep';

export type MemberMergeLateTrailDeps = {
  memberMergeModel: Model<MemberMerge>;
  adminActivity: Pick<AdminActivityService, 'appendRequired'>;
};

type MovedIds = Partial<Record<MemberMergeTrailCollection, string[]>>;

/** The ids of several passes, per collection. */
export function memberMergeLateMoved(
  passes: readonly MemberMergeLatePass[],
): MovedIds {
  const out: MovedIds = {};
  for (const pass of passes) {
    for (const [name, ids] of Object.entries(pass.moved) as [
      MemberMergeTrailCollection,
      string[] | undefined,
    ][]) {
      if (!ids || ids.length === 0) continue;
      out[name] = [...(out[name] ?? []), ...ids];
    }
  }
  return out;
}

/**
 * Appends what moved after the commit to the merge record and writes one
 * system activity entry. Returns how many rows that was; writes nothing for
 * none. A failure propagates: the caller logs it (in the request) or fails
 * the sweep, so the marker stays and the alert fires.
 */
export async function recordMemberMergeLateMoves(
  deps: MemberMergeLateTrailDeps,
  input: {
    mergeId: string;
    keptId: Types.ObjectId;
    closedId: Types.ObjectId;
    moved: MovedIds;
    source: MemberMergeLateSource;
  },
): Promise<number> {
  const entries = (
    Object.entries(input.moved) as [MemberMergeTrailCollection, string[]][]
  ).filter(([, ids]) => ids.length > 0);
  const total = entries.reduce((sum, [, ids]) => sum + ids.length, 0);
  if (total === 0) return 0;

  const collection = deps.memberMergeModel.collection;
  const current = (await collection.findOne(
    { merge_id: input.mergeId },
    { projection: { moved_ids: 1 } },
  )) as { moved_ids?: Record<string, unknown[]> } | null;
  const inc: Record<string, number> = {};
  const push: Record<string, { $each: string[] }> = {};
  const cut: string[] = [];
  const listed: Record<string, string[]> = {};
  for (const [name, ids] of entries) {
    inc[`audit.moved.${name}`] = ids.length;
    const have = current?.moved_ids?.[name]?.length ?? 0;
    const room = Math.max(0, MEMBER_MERGE_MOVED_IDS_CAP - have);
    if (ids.length > room) cut.push(name);
    if (room > 0)
      push[`moved_ids.${name}`] = mongoose.trusted({
        $each: ids.slice(0, room),
      });
    listed[name] = ids.slice(0, MEMBER_MERGE_MOVED_IDS_CAP);
  }
  const updated = await collection.updateOne(
    { merge_id: input.mergeId },
    // Dynamic field names: the driver's typed update cannot name them.
    {
      $inc: inc,
      ...(Object.keys(push).length > 0 ? { $push: push } : {}),
      ...(cut.length > 0
        ? {
            $addToSet: {
              moved_ids_truncated: mongoose.trusted({ $each: cut }),
            },
          }
        : {}),
    } as never,
  );
  if (updated.matchedCount !== 1) {
    throw new Error('member merge: the merge record of a late move is missing');
  }
  await deps.adminActivity.appendRequired({
    actor_type: 'system',
    actor_id: MEMBER_MERGE_SYSTEM_ACTOR_ID,
    action: MEMBER_MERGE_LATE_ROWS_ACTIVITY_ACTION,
    entity_type: 'user',
    entity_id: input.keptId.toHexString(),
    summary: `Moved ${total} late record(s) of a merged account`,
    metadata: {
      merge_id: input.mergeId,
      kept_user_id: input.keptId.toHexString(),
      closed_user_id: input.closedId.toHexString(),
      source: input.source,
      moved: Object.fromEntries(
        entries.map(([name, ids]) => [name, ids.length]),
      ),
      moved_ids: listed,
    },
  });
  return total;
}
