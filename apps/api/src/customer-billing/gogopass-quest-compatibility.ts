import { BadRequestException } from '@nestjs/common';

export const GOGOPASS_QUEST_INCOMPATIBLE =
  'GOGOPASS_QUEST_INCOMPATIBLE' as const;

type GoGoPassQuestCompatibilityReason =
  'reward_model' | 'provisional_scoring' | 'brand_purchase';

type GoGoPassQuestRecord = {
  reward_model?: unknown;
  provisional_scoring?: unknown;
  tasks?: unknown;
};

export function isEnabledFlag(raw: unknown): boolean {
  return ['1', 'true', 'yes'].includes(
    String(raw ?? '')
      .trim()
      .toLowerCase(),
  );
}

function incompatibility(
  quest: GoGoPassQuestRecord,
): { message: string; reason: GoGoPassQuestCompatibilityReason } | null {
  if (quest.reward_model !== 'task_v2') {
    return {
      message: 'GoGoPass requires Quest reward_model=task_v2.',
      reason: 'reward_model',
    };
  }

  const provisionalScoring =
    quest.provisional_scoring && typeof quest.provisional_scoring === 'object'
      ? (quest.provisional_scoring as Record<string, unknown>)
      : null;
  const provisionalState = String(provisionalScoring?.state ?? '')
    .trim()
    .toLowerCase();
  if (provisionalState === 'live' || provisionalState === 'frozen') {
    return {
      message:
        'GoGoPass is incompatible with live or frozen Quest provisional scoring.',
      reason: 'provisional_scoring',
    };
  }

  const hasPositiveBrandPurchase =
    Array.isArray(quest.tasks) &&
    quest.tasks.some((candidate) => {
      if (!candidate || typeof candidate !== 'object') return false;
      const task = candidate as Record<string, unknown>;
      const points = Number(task.points);
      const extraPoints = Number(task.extra_point);
      const hasPositivePoints =
        (Number.isFinite(points) && points > 0) ||
        (Number.isFinite(extraPoints) && extraPoints > 0);
      return (
        task.task_type === 'brand_purchase' &&
        task.enabled !== false &&
        hasPositivePoints
      );
    });
  if (hasPositiveBrandPurchase) {
    return {
      message:
        'GoGoPass is incompatible with enabled positive-point brand_purchase Quest tasks.',
      reason: 'brand_purchase',
    };
  }

  return null;
}

export function assertGoGoPassQuestCompatible(
  quest: GoGoPassQuestRecord,
  env: Record<string, string | undefined> = process.env,
): void {
  if (!isEnabledFlag(env.REVENUECAT_ENTITLEMENTS_ENABLED)) return;
  const issue = incompatibility(quest);
  if (!issue) return;
  throw new BadRequestException({
    code: GOGOPASS_QUEST_INCOMPATIBLE,
    message: issue.message,
    reason: issue.reason,
  });
}
