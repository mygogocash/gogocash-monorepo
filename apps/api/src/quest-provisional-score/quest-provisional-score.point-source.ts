import mongoose from 'mongoose';
import { stableScorePayloadHash } from './quest-provisional-score.policy';

export type QuestPointSourceRow = {
  _id?: unknown;
  user_id?: unknown;
  point?: unknown;
  type?: unknown;
  action?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  idempotency_key?: unknown;
};

export type QuestPointSourceSummary = {
  referralPoints: number;
  socialPoints: number;
  pointSourceHighWater: string;
};

export type QuestPointProjectionSnapshot = {
  referral_points?: unknown;
  social_points?: unknown;
  point_source_high_water?: unknown;
};

/** Ledger action the quest task engine writes every task award under. */
const QUEST_TASK_ACTION = 'quest_task_v2';

/**
 * The quest a referral award belongs to, read out of its ledger key.
 *
 * A referral award is anchored to its quest by identity, not by date: the
 * second half lands when the friend's cashback is approved, which is weeks
 * after the campaign window closed. Matching on a timestamp would file it
 * under the wrong quest, or under none.
 *
 * Only `referrer:`-shaped keys qualify. Every other task type already reaches
 * the score through the conversion path, so counting those here would pay
 * them twice. The `^quest:` anchor keeps the display-only `partnersoft:`
 * namespace out.
 */
export function questReferralAwardQuestId(
  idempotencyKey: unknown,
): string | null {
  const key = typeof idempotencyKey === 'string' ? idempotencyKey : '';
  const match = /^quest:([0-9a-fA-F]{24}):task:.+?:referrer:/.exec(key);
  return match ? match[1] : null;
}

/**
 * Where the board's referral column comes from, for one member on one quest.
 *
 * Two shapes, because two eras sit side by side:
 *
 *  - the legacy flat signup bonus (`action: 'referral'`), which is gone for new
 *    signups but still on the books for quests that already ran. Date-bounded,
 *    because those rows carry no quest.
 *  - the quest task referral awards, matched on the quest in their ledger key
 *    and deliberately NOT date-bounded — the half that pays on approved
 *    cashback lands weeks after the window shuts, and it still belongs to the
 *    quest that was live when the friend joined.
 */
export function questReferralPointSourceFilter(
  userId: unknown,
  questId: string,
  config: { window_start_at: Date; window_end_exclusive_at: Date },
): Record<string, any> {
  return {
    user_id: userId,
    $or: [
      {
        action: 'referral',
        type: 'add',
        createdAt: mongoose.trusted({
          $gte: config.window_start_at,
          $lt: config.window_end_exclusive_at,
        }),
      },
      {
        action: QUEST_TASK_ACTION,
        idempotency_key: mongoose.trusted({
          $regex: `^quest:${questId}:task:.+?:referrer:`,
        }),
      },
    ],
  };
}

/**
 * Which quests a changed Point row could move the board for.
 *
 * A referral award names its quest, so it is pinned to that one and the window
 * dates drop out — the half that pays on approved cashback is dated months
 * after the campaign and would match no window at all. Everything else keeps
 * the original date match.
 */
export function questRefreshCandidateFilter<T>(
  allowlist: readonly T[],
  sourceAt: Date,
  awardQuestId: string | null,
): Record<string, any> {
  if (awardQuestId) {
    return {
      _id: mongoose.trusted({
        $in: allowlist.filter((id) => String(id) === awardQuestId),
      }),
    };
  }
  return {
    _id: mongoose.trusted({ $in: [...allowlist] }),
    'provisional_scoring.window_start_at': mongoose.trusted({ $lte: sourceAt }),
    'provisional_scoring.window_end_exclusive_at': mongoose.trusted({
      $gt: sourceAt,
    }),
  };
}

/**
 * The instant a refresh is judged against `arrival_grace_end_at`: the later of
 * the point's own time and now.
 *
 * The point's own time alone let an old row through. The gap scan passes each
 * row's `updatedAt`, so a September social point first reached in November
 * still read as inside September's grace and would rebuild a closed month's
 * board row on any quest still allowlisted and still shadow or live (#4940
 * review).
 * Prizes are paid by rank, so a reorder there could pay a second prize. Once
 * grace has passed for a quest, nothing moves its board.
 */
export function questRefreshGraceInstant(acceptedAt: Date, now: Date): Date {
  return acceptedAt.getTime() >= now.getTime() ? acceptedAt : now;
}

/**
 * The same decision, re-made inside the transaction against freshly read rows.
 * `acceptedAt` here is `questRefreshGraceInstant`, never the point's own time.
 *
 * `arrival_grace_end_at` is deliberately still enforced for referral awards:
 * it is the operator's own control over how late anything may still move a
 * board, and a referral is not entitled to bypass it.
 */
export function questRefreshAccepts(
  awardQuestId: string | null,
  questId: string,
  sourceAt: Date,
  acceptedAt: Date,
  config: {
    window_start_at: Date;
    window_end_exclusive_at: Date;
    arrival_grace_end_at: Date;
  },
): boolean {
  if (acceptedAt >= config.arrival_grace_end_at) return false;
  if (awardQuestId) return awardQuestId === questId;
  return (
    sourceAt >= config.window_start_at &&
    sourceAt < config.window_end_exclusive_at
  );
}

export function questPointSourceTimestamp(
  row: QuestPointSourceRow,
): Date | null {
  const action = String(row.action ?? '');
  // A quest task award changes state on reversal as well as on award, so it is
  // timestamped on both. The others are add-only.
  if (action === QUEST_TASK_ACTION) {
    if (!questReferralAwardQuestId(row.idempotency_key)) return null;
    return asDate(row.updatedAt) ?? asDate(row.createdAt);
  }
  if (String(row.type ?? '') !== 'add') return null;
  if (action === 'referral') return asDate(row.createdAt);
  if (action.startsWith('reward_quest_social')) {
    return asDate(row.updatedAt);
  }
  return null;
}

export function summarizeQuestPointSources(
  referralRows: QuestPointSourceRow[],
  socialRows: QuestPointSourceRow[],
): QuestPointSourceSummary {
  const referralPoints = sumRows(referralRows, 'referral');
  const socialPoints = sumRows(socialRows, 'reward_quest_social');
  return {
    referralPoints,
    socialPoints,
    pointSourceHighWater: stableScorePayloadHash({
      rows: [...referralRows, ...socialRows]
        .map((row) => ({
          point_key: stableScorePayloadHash({
            id: String(row._id ?? ''),
          }),
          action: String(row.action ?? ''),
          type: String(row.type ?? ''),
          point: Number(row.point),
          source_at: questPointSourceTimestamp(row)?.toISOString() ?? null,
          idempotency_key_hash:
            typeof row.idempotency_key === 'string' &&
            row.idempotency_key.length > 0
              ? stableScorePayloadHash({
                  idempotency_key: row.idempotency_key,
                })
              : null,
        }))
        .sort((left, right) => left.point_key.localeCompare(right.point_key)),
    }),
  };
}

export function questPointProjectionNeedsRefresh(
  projection: QuestPointProjectionSnapshot | null | undefined,
  summary: QuestPointSourceSummary,
): boolean {
  return (
    !projection ||
    Number(projection.referral_points ?? 0) !== summary.referralPoints ||
    Number(projection.social_points ?? 0) !== summary.socialPoints ||
    projection.point_source_high_water !== summary.pointSourceHighWater
  );
}

function sumRows(rows: QuestPointSourceRow[], actionPrefix: string): number {
  const sum = rows.reduce((total, row) => {
    const action = String(row.action ?? '');
    const type = String(row.type ?? '');
    const isQuestTaskAward =
      actionPrefix === 'referral' &&
      action === QUEST_TASK_ACTION &&
      questReferralAwardQuestId(row.idempotency_key) !== null;
    const accepted =
      actionPrefix === 'referral'
        ? action === 'referral' || isQuestTaskAward
        : action.startsWith(actionPrefix);
    // Only a quest task award has a reversal path. A `remove` on any other
    // source is corrupt data, and stays a hard failure.
    const typeAllowed = isQuestTaskAward
      ? type === 'add' || type === 'remove'
      : type === 'add';
    if (!accepted || !typeAllowed) {
      throw new Error('Quest point source query returned an invalid row.');
    }
    // A refunded half writes a compensating `remove` beside its `add`, so the
    // board has to net them. Summing adds alone would keep paying rank for a
    // purchase the shop took back.
    return total + (type === 'remove' ? -Number(row.point) : Number(row.point));
  }, 0);
  if (!Number.isFinite(sum) || sum < 0) {
    throw new Error('Quest legacy point addition is invalid.');
  }
  return sum;
}

function asDate(value: unknown): Date | null {
  const parsed = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
