import { Types } from 'mongoose';

/**
 * Anchored ledger identity prefix for task_v2 awards.
 * Matches `quest:${questId}:task:${taskKey}:user|referrer:...` keys from the
 * quest-task engine (see quest-progress-state / quest-task-progress.service).
 */
export function questTaskV2LedgerKeyPrefix(questId: string): string {
  const id = String(questId ?? '').trim();
  if (!id) {
    throw new Error('questTaskV2LedgerKeyPrefix requires a quest id');
  }
  return `quest:${id}:task:`;
}

/**
 * Index-usable range for `uniq_point_idempotency_key` prefix scans.
 * Prefer this over an unanchored regex so Mongo can walk the unique index.
 * That index is partial on `{ $type: 'string', $gt: '' }`, and the planner
 * uses a partial index only when the query implies its filter: the bounds
 * imply `$gt: ''` but not `$type`, so without the explicit `$type` the
 * leaderboard `$match` is a COLLSCAN of the whole points ledger (MongoDB
 * explain). The `$type` changes nothing that matches (see
 * `pointLedgerKeyFilter` for the same fix on exact-key lookups).
 */
export function questTaskV2LedgerKeyPrefixRange(questId: string): {
  $gte: string;
  $lt: string;
  $type: 'string';
} {
  const prefix = questTaskV2LedgerKeyPrefix(questId);
  return {
    $gte: prefix,
    $lt: `${prefix}\uffff`,
    $type: 'string' as const,
  };
}

/** Net signed points: add contributes +, remove contributes −. */
export function questTaskV2NetPointExpression() {
  return {
    $cond: [
      { $eq: ['$type', 'add'] },
      '$point',
      {
        $cond: [{ $eq: ['$type', 'remove'] }, { $multiply: ['$point', -1] }, 0],
      },
    ],
  };
}

export function buildTaskV2QuestRankPipeline(
  questId: string,
  userId?: string,
): Record<string, unknown>[] {
  const match: Record<string, unknown> = {
    idempotency_key: questTaskV2LedgerKeyPrefixRange(questId),
    type: { $in: ['add', 'remove'] },
  };
  if (userId) {
    match.user_id = new Types.ObjectId(userId);
  }

  return [
    { $match: match },
    {
      $group: {
        _id: '$user_id',
        point: { $sum: questTaskV2NetPointExpression() },
      },
    },
    { $match: { point: { $gt: 0 } } },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user',
      },
    },
    { $unwind: '$user' },
    {
      $project: {
        _id: '$_id',
        user_id: '$_id',
        username: '$user.username',
        email: '$user.email',
        point: 1,
        conversion: { $literal: [] },
        unique_merchants: { $literal: [] },
        extra_point_received: { $literal: 0 },
        extra_point_referral: { $literal: 0 },
        point_social_reward: { $literal: 0 },
        bonus_over_300_received: { $literal: 0 },
      },
    },
    { $sort: { point: -1, _id: 1 } },
  ];
}
