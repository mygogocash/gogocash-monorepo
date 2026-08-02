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

export function questPointSourceTimestamp(
  row: QuestPointSourceRow,
): Date | null {
  if (String(row.type ?? '') !== 'add') return null;
  const action = String(row.action ?? '');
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
    if (
      String(row.type ?? '') !== 'add' ||
      (actionPrefix === 'referral'
        ? action !== actionPrefix
        : !action.startsWith(actionPrefix))
    ) {
      throw new Error('Quest point source query returned an invalid row.');
    }
    return total + Number(row.point);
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
