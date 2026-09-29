import { formatDate } from "@/lib/dateFormat";
import { lockedRewardRanks } from "../questRewardLock";
import { questRewardLockNotice } from "../questScheduleAdvisory";
import { validateQuestRevisionDraft } from "./questRevision";
import type { QuestTableState } from "./useQuestTableState";

/**
 * What the operator may change on this quest, and what the revision workflow
 * allows, derived from the role and the server's mutation capabilities.
 */
export function questEditorCapabilities(state: QuestTableState) {
  const {
    canEditCampaign,
    canEditTasks,
    canInspectEffectiveTasks,
    combinedDirty,
    creatingNew,
    derivedCampaignStatus,
    effectiveTaskCatalog,
    effectiveTasksQuery,
    revisionDraft,
    revisionFeedbackByQuest,
    selectedQuest,
  } = state;
  const selectedQuestLabel = selectedQuest
    ? `${formatDate(selectedQuest.start_date)} - ${formatDate(selectedQuest.end_date)}`
    : "New Quest";
  const mutationCapabilities = effectiveTaskCatalog?.capabilities;
  const capabilityContractUnavailable =
    canInspectEffectiveTasks &&
    !creatingNew &&
    Boolean(selectedQuest) &&
    !mutationCapabilities;
  const canEditCampaignEconomics =
    canEditCampaign &&
    (creatingNew || mutationCapabilities?.can_edit_campaign_economics === true);
  // A running campaign no longer freezes task or reward economics — only a
  // closed earning window does. `*_live` is optional on the wire, so an older
  // server that omits it falls back to the stricter flag rather than opening
  // an editor the API would refuse.
  const canEditTaskEconomics =
    canEditTasks &&
    (creatingNew ||
      mutationCapabilities?.can_edit_task_economics === true ||
      mutationCapabilities?.can_edit_task_economics_live === true);
  const canEditRewards =
    canEditTasks &&
    (creatingNew ||
      mutationCapabilities?.can_edit_rewards === true ||
      mutationCapabilities?.can_edit_rewards_live === true);
  // Audience and per-user caps are NOT task economics. They are the terms an
  // entrant joined under, so the live unfreeze must not reach them — raising a
  // cap mid-campaign retroactively changes how much anyone could have earned.
  const canEditQuestEligibility =
    canEditTasks &&
    (creatingNew || mutationCapabilities?.can_edit_task_economics === true);
  // True only while the campaign is running, i.e. the edit is permitted but
  // changes terms entrants are already competing under. On its own this is
  // NOT consent — it only means consent has to be asked for.
  const rewardsNeedLiveAcknowledgement =
    !creatingNew &&
    mutationCapabilities?.can_edit_rewards === false &&
    mutationCapabilities?.can_edit_rewards_live === true;
  const canEditPresentation =
    canEditCampaign &&
    (creatingNew || mutationCapabilities?.can_edit_presentation === true);
  const canEditTaskPresentation =
    canEditTasks &&
    (creatingNew || mutationCapabilities?.can_edit_presentation === true);
  const revisionFeedback = selectedQuest
    ? revisionFeedbackByQuest[selectedQuest._id]
    : undefined;
  const revisionWorkflow = effectiveTasksQuery.isFetching
    ? undefined
    : effectiveTaskCatalog?.revision_workflow;
  const isRevisionDraft =
    !creatingNew && selectedQuest?.publication_status === "draft";
  /**
   * Whether the revision panel is worth any space in the editor.
   *
   * Direct create is the default route and now carries the same guards the
   * revision preflight had, so a panel whose every control is inert is pure
   * noise on the one screen an operator uses monthly.
   *
   * Driven by the SERVER's readiness rather than a hardcoded false: if the
   * rollout gate is switched back on the panel returns with no code change.
   * An existing draft keeps it regardless — hiding the only publish control
   * for a draft that already exists would strand it with no way to finish.
   */
  /**
   * Prize ranks the server will refuse to change, mirrored so the screen does
   * not offer an edit that cannot be saved. `derivedCampaignStatus` is the
   * same window the server judges by.
   */
  const lockedRanks = lockedRewardRanks(
    selectedQuest?.rewards,
    derivedCampaignStatus,
  );
  // Keyed on SAVED prizes, not the draft list: the lock protects amounts
  // entrants have seen, and a row added in this session has no entrant behind
  // it. Same input `lockedRewardRanks` reads, so the notice and the greyed-out
  // rows can never disagree.
  const rewardLockNotice = questRewardLockNotice({
    status: derivedCampaignStatus,
    savedRewardCount: selectedQuest?.rewards?.length ?? 0,
  });

  const showRevisionWorkflow =
    isRevisionDraft || revisionWorkflow?.workflow_enabled === true;
  const revisionBlockedDecisions = Array.from(
    new Set([
      ...(selectedQuest?.blocked_decisions ?? []),
      ...(revisionFeedback?.blocked_decisions ?? []),
    ]),
  );
  const revisionValidationError =
    !creatingNew && selectedQuest && !isRevisionDraft
      ? validateQuestRevisionDraft(revisionDraft)
      : null;
  const revisionCreationAvailable =
    canEditCampaign &&
    !isRevisionDraft &&
    revisionWorkflow?.can_create_revision === true;
  const canCreateRevision =
    revisionCreationAvailable && !revisionValidationError;
  const canPublishRevision =
    canEditCampaign &&
    isRevisionDraft &&
    revisionWorkflow?.can_publish === true &&
    revisionBlockedDecisions.length === 0 &&
    !combinedDirty &&
    !capabilityContractUnavailable;
  // Frozen means genuinely unwritable, not merely "started" — a running
  // campaign is editable now, so showing the freeze banner there would tell
  // the operator the opposite of the truth.
  // This banner sits in the CAMPAIGN section, so it must speak for campaign
  // economics — window, audience, caps — not for tasks. A freeze_reason alone
  // no longer implies frozen: QUEST_ALREADY_STARTED is set for every running
  // campaign, which is now the editable case for task and reward economics.
  const campaignEconomicsFrozen =
    mutationCapabilities?.can_edit_campaign_economics === false;
  const taskEconomicsFrozen =
    !creatingNew &&
    Boolean(mutationCapabilities) &&
    mutationCapabilities?.can_edit_task_economics === false &&
    mutationCapabilities?.can_edit_task_economics_live !== true;

  return {
    selectedQuestLabel,
    mutationCapabilities,
    capabilityContractUnavailable,
    canEditCampaignEconomics,
    canEditTaskEconomics,
    canEditRewards,
    canEditQuestEligibility,
    rewardsNeedLiveAcknowledgement,
    canEditPresentation,
    canEditTaskPresentation,
    revisionFeedback,
    revisionWorkflow,
    isRevisionDraft,
    lockedRanks,
    rewardLockNotice,
    showRevisionWorkflow,
    revisionBlockedDecisions,
    revisionValidationError,
    revisionCreationAvailable,
    canCreateRevision,
    canPublishRevision,
    campaignEconomicsFrozen,
    taskEconomicsFrozen,
  };
}

export type QuestEditorCapabilities = ReturnType<
  typeof questEditorCapabilities
>;
