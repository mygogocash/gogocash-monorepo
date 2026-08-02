import { ConflictException, Injectable } from '@nestjs/common';

import { QUEST_TASK_CONFIG_FROZEN } from './quest-task.contract';

export const QUEST_ALREADY_STARTED = 'QUEST_ALREADY_STARTED';
export const QUEST_HAS_EFFECTS = 'QUEST_HAS_EFFECTS';
export const QUEST_REVISION_PUBLISHED = 'QUEST_REVISION_PUBLISHED';
export const QUEST_ECONOMICS_WINDOW_CLOSED = 'QUEST_ECONOMICS_WINDOW_CLOSED';
/**
 * Distinct from QUEST_TASK_CONFIG_FROZEN on purpose: this is not a refusal,
 * it is a prompt. The admin re-submits with the acknowledgement to proceed.
 */
const QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED =
  'QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED';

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
  /**
   * Rewards may move while a campaign runs, but only behind an explicit
   * acknowledgement — see `assertRewardMutationAllowed`. Kept separate from
   * `can_edit_rewards` so existing readers of that flag are unaffected.
   */
  can_edit_rewards_live: boolean;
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
 * NOTE the opposite reading in `quest-task-seed-from-offers.ts`, which treats
 * an absent `end_date` as CLOSED. Both are conservative, in opposite
 * directions, and deliberately so: refusing to freeze on a bad field keeps a
 * running campaign editable, while refusing to WRITE on one keeps the seed
 * from repricing a campaign whose window nobody can establish. Change either
 * and check the other.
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
      can_edit_rewards_live: !windowClosed,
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

  /**
   * The gate for editing TASK economics, which — unlike campaign economics —
   * may move while a campaign is running.
   *
   * The asymmetry is deliberate. A campaign's window, audience and caps are the
   * terms users entered under and must not move beneath them. A task's price is
   * the thing an operator actually needs to change mid-flight, and #1313 sized
   * `can_edit_task_economics_live` for exactly that: the settlement fence
   * alone, no other freeze reason.
   *
   * Before start, nothing has changed — the stricter campaign gate still
   * applies, so a published revision is refused as it always was.
   *
   * After `end_date` the refusal stands, and that fence is not negotiable:
   * rank prizes are paid from final standings, so repricing then changes who
   * won after the fact.
   */
  assertTaskEconomicMutationAllowed(
    quest: QuestEconomicRecord,
    state?: QuestEconomicState,
    options: {
      now?: Date;
      next_start_date?: Date;
      /**
       * The payload changes something other than the task list — audience,
       * per-user caps, reward_model or timezone. `updateQuestTasks` carries
       * all of those in one request.
       */
      touches_non_task_economics?: boolean;
    } = {},
  ): void {
    const now = options.now ?? new Date();
    if (!hasStarted(quest, now)) {
      this.assertEconomicMutationAllowed(quest, state, options);
      return;
    }

    // The live relaxation is scoped to TASKS. Audience and caps are the terms
    // an entrant joined under — raising a cap mid-campaign retroactively
    // changes how much anyone could have earned — and reward_model or timezone
    // reinterpret the campaign wholesale. Those keep the strict gate.
    if (options.touches_non_task_economics) {
      this.assertEconomicMutationAllowed(quest, state, options);
      return;
    }

    // A task_v2 state freeze is an explicit, separate decision to stop the
    // task graph moving. Live editing relaxes the START fence, not that one —
    // note the DB write also carries a matching fence, so allowing it here
    // would only turn a clear 409 into a silent no-match.
    if (quest.task_v2_state_frozen_at) {
      throw new ConflictException({
        code: QUEST_TASK_CONFIG_FROZEN,
        message:
          'Quest task state is frozen. Create a new revision to change task economics.',
        freeze_reason: QUEST_HAS_EFFECTS,
      });
    }

    if (this.capabilities(quest, state, now).can_edit_task_economics_live) {
      return;
    }

    throw new ConflictException({
      code: QUEST_TASK_CONFIG_FROZEN,
      message:
        'Quest task economics are frozen once the earning window closes — rank prizes are paid from final standings.',
      freeze_reason: QUEST_ECONOMICS_WINDOW_CLOSED,
    });
  }

  /**
   * The gate for editing REWARD TIERS, which is deliberately stricter than the
   * task gate even though both relax the same start fence.
   *
   * Changing a task's price changes what a future purchase earns. Changing a
   * reward tier rewrites what a rank is worth to someone already competing for
   * it, and the figure is rendered into banner artwork that will not change
   * with the document. So a running campaign requires the caller to
   * acknowledge the change explicitly; a revision CAS prevents lost updates
   * but does not make anyone read what they are changing.
   *
   * Before start, nothing is different and no acknowledgement is asked for.
   * After `end_date` no acknowledgement unlocks it.
   */
  assertRewardMutationAllowed(
    quest: QuestEconomicRecord,
    state?: QuestEconomicState,
    options: {
      now?: Date;
      next_start_date?: Date;
      acknowledged?: boolean;
    } = {},
  ): void {
    const now = options.now ?? new Date();
    if (!hasStarted(quest, now)) {
      this.assertEconomicMutationAllowed(quest, state, options);
      return;
    }

    if (!this.capabilities(quest, state, now).can_edit_rewards_live) {
      throw new ConflictException({
        code: QUEST_TASK_CONFIG_FROZEN,
        message:
          'Quest rewards are frozen once the earning window closes — rank prizes are paid from final standings.',
        freeze_reason: QUEST_ECONOMICS_WINDOW_CLOSED,
      });
    }

    if (!options.acknowledged) {
      throw new ConflictException({
        code: QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED,
        message:
          'This campaign is running. Changing reward tiers now changes what entrants are competing for, and the banner artwork will still show the previous amounts. Re-submit with acknowledge_live_reward_change to proceed.',
        freeze_reason: QUEST_ALREADY_STARTED,
      });
    }
  }
}
