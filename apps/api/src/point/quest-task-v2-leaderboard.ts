import mongoose, { Types } from 'mongoose';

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
 */
export function questTaskV2LedgerKeyPrefixRange(questId: string): {
  $gte: string;
  $lt: string;
} {
  const prefix = questTaskV2LedgerKeyPrefix(questId);
  return mongoose.trusted({
    $gte: prefix,
    $lt: `${prefix}\uffff`,
  });
}

/** Net signed points: add contributes +, remove contributes −. */
export function questTaskV2NetPointExpression() {
  return mongoose.trusted({
    $cond: [
      { $eq: ['$type', 'add'] },
      '$point',
      {
        $cond: [{ $eq: ['$type', 'remove'] }, { $multiply: ['$point', -1] }, 0],
      },
    ],
  });
}

export function buildTaskV2QuestRankPipeline(
  questId: string,
  userId?: string,
): Record<string, unknown>[] {
  const match: Record<string, unknown> = {
    idempotency_key: questTaskV2LedgerKeyPrefixRange(questId),
    type: mongoose.trusted({ $in: ['add', 'remove'] }),
  };
  if (userId) {
    match.user_id = new Types.ObjectId(userId);
  }

  return [
    { $match: match },
    {
      $group: {
        _id: '$user_id',
        point: mongoose.trusted({ $sum: questTaskV2NetPointExpression() }),
        // #4940: the part of `point` a Friend referral task earned (its
        // `:referrer:` keys, GoGoPass boost included). The app's My Rank card
        // shows `point` minus these columns as spending, so a referral-only
        // score left at 0 here read as money the member spent.
        extra_point_referral: mongoose.trusted({
          $sum: {
            $cond: [
              {
                $gte: [{ $indexOfCP: ['$idempotency_key', ':referrer:'] }, 0],
              },
              questTaskV2NetPointExpression(),
              0,
            ],
          },
        }),
      },
    },
    { $match: { point: mongoose.trusted({ $gt: 0 }) } },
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
        conversion: mongoose.trusted({ $literal: [] }),
        unique_merchants: mongoose.trusted({ $literal: [] }),
        extra_point_received: mongoose.trusted({ $literal: 0 }),
        extra_point_referral: 1,
        point_social_reward: mongoose.trusted({ $literal: 0 }),
        bonus_over_300_received: mongoose.trusted({ $literal: 0 }),
      },
    },
    { $sort: { point: -1, _id: 1 } },
  ];
}
