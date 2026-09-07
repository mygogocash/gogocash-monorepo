import type { QuestRewardModel } from "@/types/quest";

/**
 * Which scoring model a quest saves with.
 *
 * Two different reasons land on `task_v2`, and they are worth keeping apart:
 *
 * - CAPABILITY. Referral and spend-target tasks, a narrowed audience, and
 *   per-user reward caps are things the old model cannot express, so a quest
 *   using any of them has to move. The server refuses otherwise.
 * - IDENTITY. A sponsor quest runs ALONGSIDE the monthly campaign. The old
 *   model records a point as a user, an amount and a time — with no quest
 *   attached — so two quests over the same dates share one pool by
 *   construction and cannot have separate leaderboards. Founder call
 *   2026-09-02: a sponsor quest always scores per quest.
 *
 * GoGoQuest is deliberately left alone. It never overlaps another GoGoQuest,
 * and every quest in the catalogue today is `legacy_v1`; changing its default
 * would move the monthly campaign's scoring for no gain.
 *
 * Lifted out of the save handler so this rule is readable and testable. It
 * decides whether a quest HAS a leaderboard of its own.
 */
export type QuestRewardModelInput = {
  questType: "ggq" | "sponsor";
  /** Referral or spend-target tasks — the old model cannot score them. */
  hasAdvancedTasks: boolean;
  /** Anything other than "everyone". */
  hasNarrowAudience: boolean;
  /** Any per-user award or referral cap. */
  hasRewardCaps: boolean;
  isInitialCreate: boolean;
  /** What the last successful save used, when this session made one. */
  committedRewardModel?: QuestRewardModel;
  /** What the loaded quest record carries. */
  campaignRewardModel?: QuestRewardModel;
};

export function resolveQuestRewardModel(
  input: QuestRewardModelInput,
): QuestRewardModel {
  if (input.questType === "sponsor") return "task_v2";
  if (
    input.hasAdvancedTasks ||
    input.hasNarrowAudience ||
    input.hasRewardCaps
  ) {
    return "task_v2";
  }
  if (input.isInitialCreate) return "legacy_v1";
  return input.committedRewardModel ?? input.campaignRewardModel ?? "legacy_v1";
}
