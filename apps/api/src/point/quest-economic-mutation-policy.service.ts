import { ConflictException, Injectable } from '@nestjs/common';

import { QUEST_TASK_CONFIG_FROZEN } from './quest-task.contract';

export const QUEST_ALREADY_STARTED = 'QUEST_ALREADY_STARTED';
export const QUEST_HAS_EFFECTS = 'QUEST_HAS_EFFECTS';
export const QUEST_REVISION_PUBLISHED = 'QUEST_REVISION_PUBLISHED';
export const QUEST_ECONOMICS_WINDOW_CLOSED = 'QUEST_ECONOMICS_WINDOW_CLOSED';

export type QuestMutationCapabilities = {
  can_edit_campaign_economics: boolean;
  can_edit_task_economics: boolean;
  /**
   * Mid-campaign task economics editing (issue #1300). Distinct from
   * `can_edit_task_economics`, which stays false once the quest starts: this
   * one may be true while a campaign is running, so it carries its own fence.
   * Once the earning window closes the quest is settling — rank prizes are
   * still being paid — and no economics may move.
   */
  can_edit_task_economics_live: boolean;
  can_edit_rewards: boolean;
  can_edit_presentation: boolean;
  can_create_revision: boolean;
  freeze_reason:
    | typeof QUEST_ALREADY_STARTED
    | typeof QUEST_HAS_EFFECTS
    | typeof QUEST_REVISION_PUBLISHED
    | typeof QUEST_ECONOMICS_WINDOW_CLOSED
    | null;
};

export type QuestEconomicState = {
  has_outbox?: boolean;
  has_progress?: boolean;
  has_award?: boolean;
};

type QuestEconomicRecord = {
  revision_of?: unknown;
  publication_status?: unknown;
  start_date?: unknown;
  end_date?: unknown;
  task_v2_state_frozen_at?: unknown;
  legacy_payout_resolution_started_at?: unknown;
  legacy_payout_resolution_command_key?: unknown;
  legacy_payout_config_checksum?: unknown;
};

function hasStarted(quest: QuestEconomicRecord, now: Date): boolean {
  const start = new Date(quest.start_date as Date | string);
  return Number.isNaN(start.getTime()) || start.getTime() <= now.getTime();
}

/**
 * True once the earning window has closed on a campaign that actually ran —
 * the settlement phase, where rank prizes are still being paid out and no
 * economics may move.
 *
 * Two deliberate asymmetries with `hasStarted`:
 * - An absent or unparseable `end_date` means "no known close", never
 *   "closed". Treating a bad field as closed would silently freeze a running
 *   campaign.
 * - A window cannot close before it opens, so this requires `hasStarted`. That
 *   also keeps inverted fixtures (end_date before start_date) out of the
 *   settlement path, where they describe a quest that never earned anything.
 */
function hasWindowClosed(quest: QuestEconomicRecord, now: Date): boolean {
  if (quest.end_date === undefined || quest.end_date === null) return false;
  if (!hasStarted(quest, now)) return false;
  const end = new Date(quest.end_date as Date | string);
  return !Number.isNaN(end.getTime()) && end.getTime() <= now.getTime();
}

function hasKnownEffects(
  quest: QuestEconomicRecord,
  state?: QuestEconomicState,
): boolean {
  return Boolean(
    quest.task_v2_state_frozen_at ||
    quest.legacy_payout_resolution_started_at ||
    quest.legacy_payout_resolution_command_key ||
    quest.legacy_payout_config_checksum ||
    state?.has_outbox ||
    state?.has_progress ||
    state?.has_award,
  );
}

@Injectable()
export class QuestEconomicMutationPolicy {
  capabilities(
    quest: QuestEconomicRecord,
    state?: QuestEconomicState,
    now = new Date(),
  ): QuestMutationCapabilities {
    const effectsExist = hasKnownEffects(quest, state);
    const publishedRevision = Boolean(
      quest.revision_of && quest.publication_status === 'published',
    );
    const started = hasStarted(quest, now);
    const windowClosed = hasWindowClosed(quest, now);
    const freezeReason = windowClosed
      ? QUEST_ECONOMICS_WINDOW_CLOSED
      : effectsExist
        ? QUEST_HAS_EFFECTS
        : publishedRevision
          ? QUEST_REVISION_PUBLISHED
          : started
            ? QUEST_ALREADY_STARTED
            : null;
    const canEditEconomics = freezeReason === null;

    return {
      can_edit_campaign_economics: canEditEconomics,
      can_edit_task_economics: canEditEconomics,
      can_edit_task_economics_live: !windowClosed,
      can_edit_rewards: canEditEconomics,
      can_edit_presentation: true,
      can_create_revision: true,
      freeze_reason: freezeReason,
    };
  }

  /**
   * A brand-new campaign has no prior record to diff against, so the
   * `assertEconomicMutationAllowed` freeze check never fires for it. Creating a
   * campaign whose window already opened would still strand it: every later
   * economic stage (tasks, rewards) refuses to write to a started quest, so the
   * campaign lands live with no tasks and no rewards.
   */
  assertFutureStartWindow(startDate: Date, now = new Date()): void {
    if (
      !Number.isNaN(startDate.getTime()) &&
      startDate.getTime() > now.getTime()
    ) {
      return;
    }

    throw new ConflictException({
      code: QUEST_TASK_CONFIG_FROZEN,
      message:
        'Quest economics can only be configured before the campaign starts. Choose a start time in the future.',
      freeze_reason: QUEST_ALREADY_STARTED,
    });
  }

  assertEconomicMutationAllowed(
    quest: QuestEconomicRecord,
    state?: QuestEconomicState,
    options: { now?: Date; next_start_date?: Date } = {},
  ): void {
    const now = options.now ?? new Date();
    const capabilities = this.capabilities(quest, state, now);
    const nextStart = options.next_start_date;
    const nextWindowHasStarted = nextStart
      ? Number.isNaN(nextStart.getTime()) ||
        nextStart.getTime() <= now.getTime()
      : false;

    if (capabilities.can_edit_campaign_economics && !nextWindowHasStarted) {
      return;
    }

    throw new ConflictException({
      code: QUEST_TASK_CONFIG_FROZEN,
      message:
        'Quest economics are frozen after publication, start, or progress. Create a new revision with a future window.',
      freeze_reason:
        capabilities.freeze_reason ??
        (nextWindowHasStarted ? QUEST_ALREADY_STARTED : null),
    });
  }
}
