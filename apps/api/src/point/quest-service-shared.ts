import { BadRequestException, HttpException } from '@nestjs/common';
import { Quest } from './schemas/quest.schema';
import { withDerivedQuestStatus } from './quest-status';
import {
  CanonicalQuestTask,
  canonicalizeStoredQuestTask,
  effectiveQuestRewardModel,
  QUEST_TIMEZONE,
  QuestAudience,
  QuestRewardCaps,
} from './quest-task.contract';

/*
 * Quest record helpers shared by PointService (customer quest reads),
 * QuestAdminService (admin CRUD) and QuestLeaderboardService. They were
 * private methods on PointService and hold no state, so they live here as
 * plain functions rather than forcing the three services to inject each other.
 */

export const ACTIVE_OFFER_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
};

export const QUEST_TASK_OFFER_SELECT =
  'offer_id merchant_id offer_name offer_name_display logo logo_circle logo_mobile logo_desktop tracking_link preview_url disabled status extra_point countries_iso countries';

export type NormalizedQuestReward = {
  rank: number;
  reward: number;
  currency: string;
};

export function withEffectiveQuestStatus(quest: Record<string, any>) {
  if (quest.status === 'close') {
    return { ...quest, status: 'close' as const };
  }
  return withDerivedQuestStatus(
    quest as Record<string, any> & {
      start_date: Date | string;
      end_date: Date | string;
    },
  );
}

export function normalizeQuestAudience(
  value: unknown,
  options: { requireCanonicalTierIds?: boolean } = {},
): QuestAudience {
  const audience = value as { kind?: unknown; tier_ids?: unknown[] } | null;
  if (!audience || audience.kind === 'all') return { kind: 'all' };
  if (audience.kind !== 'membership_tiers') {
    throw new HttpException('Quest audience is invalid', 400);
  }
  const tierIds = [
    ...new Set(
      (audience.tier_ids ?? [])
        .map((tier) => String(tier).trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (tierIds.length === 0) {
    throw new HttpException(
      'Quest membership-tier audience requires at least one tier',
      400,
    );
  }
  if (
    options.requireCanonicalTierIds &&
    tierIds.some((tierId) => !/^[a-f0-9]{24}$/.test(tierId))
  ) {
    throw new BadRequestException({
      code: 'QUEST_MEMBERSHIP_TIER_ID_INVALID',
      message:
        'Quest membership tiers must use canonical membership tier IDs. Reload the tier list and try again.',
    });
  }
  return { kind: 'membership_tiers', tier_ids: tierIds.sort() };
}

export function normalizeQuestRewardCaps(value: unknown): QuestRewardCaps {
  const caps = (value ?? {}) as {
    max_awards_per_user?: unknown;
    max_referrals_per_user?: unknown;
  };
  const normalize = (raw: unknown, field: string) => {
    if (raw === undefined || raw === null || raw === '') return null;
    const amount = Number(raw);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000) {
      throw new HttpException(`${field} must be a positive integer`, 400);
    }
    return amount;
  };
  return {
    max_awards_per_user: normalize(
      caps.max_awards_per_user,
      'max_awards_per_user',
    ),
    max_referrals_per_user: normalize(
      caps.max_referrals_per_user,
      'max_referrals_per_user',
    ),
  };
}

export function canonicalQuestTasksForRead(
  quest: Partial<Quest> | Record<string, any>,
): CanonicalQuestTask[] {
  const questId = String((quest as any)?._id ?? 'unknown-quest');
  return ((quest as any)?.tasks ?? []).map((task: any) =>
    canonicalizeStoredQuestTask(questId, task, (quest as any)?.reward_model),
  ) as CanonicalQuestTask[];
}

export function withCanonicalQuestTasks<T extends Record<string, any>>(
  quest: T,
): T {
  return {
    ...quest,
    reward_model: effectiveQuestRewardModel(quest.reward_model),
    config_revision: Number(quest.config_revision ?? 0),
    timezone: quest.timezone ?? QUEST_TIMEZONE,
    audience: normalizeQuestAudience(quest.audience),
    reward_caps: normalizeQuestRewardCaps(quest.reward_caps),
    tasks: canonicalQuestTasksForRead(quest),
  };
}
