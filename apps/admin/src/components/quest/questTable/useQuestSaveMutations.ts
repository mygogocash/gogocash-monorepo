import { useMutation } from "@tanstack/react-query";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  createQuestRevision,
  publishQuestRevision,
  questEffectiveTasksQueryKey,
  questLeaderboardQueryKey,
  questListQueryKey,
  questTaskDeeplinkSummaryQueryKey,
  saveQuestCampaign,
  saveQuestRewards,
  saveQuestTasks,
} from "@/lib/query/questQueries";
import type {
  QuestRewardModel,
  QuestTaskConfigSavePayload,
  ResponseQuestDate,
} from "@/types/quest";
import { ownTaskDrafts } from "../questBackupTasks";
import {
  buildQuestCampaignFormData,
  nextQuestCampaignRequest,
  questCampaignFingerprint,
} from "../questCampaignFormData";
import { bangkokDateTimeInputToISOString } from "../questDateTime";
import { resolveQuestRewardModel } from "../questRewardModel";
import {
  adoptCommittedQuestTaskKeys,
  adoptSavedQuestTaskKeys,
  buildQuestTaskPayloads,
} from "../questTaskEditor";
import {
  nextIdempotentQuestCommand,
  validateQuestRevisionDraft,
} from "./questRevision";
import { questTaskSaveErrorMessage } from "./questTaskConfig";
import type { QuestEditorCapabilities } from "./questEditorCapabilities";
import type { QuestTableState } from "./useQuestTableState";

/**
 * The combined campaign → tasks → rewards save, and the revision create and
 * publish commands.
 */
export function useQuestSaveMutations(
  model: QuestTableState & QuestEditorCapabilities,
) {
  const {
    campaignDraft,
    campaignRequestRef,
    committedCampaignRef,
    creatingNew,
    currentTaskPayloads,
    hiddenBackupOfferIds,
    liveRewardChangeConfirmedRef,
    offersById,
    ownDrafts,
    publishRequestRef,
    queryClient,
    questNameForSave,
    revisionDraft,
    revisionRequestRef,
    revisionsEnabled,
    rewardsDirty,
    rewardsNeedLiveAcknowledgement,
    rewardsPayload,
    selectedQuest,
    selectedQuestId,
    setCreatingNew,
    setDraftSourceQuestId,
    setHasIncompleteSettingsSave,
    setLiveRewardPromptOpen,
    setPublishError,
    setRawTaskDrafts,
    setRevisionError,
    setRevisionFeedbackByQuest,
    setSaveError,
    setSelectedQuestId,
    taskConfigPayload,
    tasksDirty,
  } = model;
  const runSaveAll = () => {
    if (rewardsNeedLiveAcknowledgement && rewardsDirty) {
      setLiveRewardPromptOpen(true);
      return;
    }
    liveRewardChangeConfirmedRef.current = false;
    saveAllMutation.mutate();
  };

  const saveAllMutation = useMutation({
    mutationFn: async () => {
      const committedCampaign = committedCampaignRef.current;
      const campaignIdentity = committedCampaign?.quest ?? selectedQuest;
      const isInitialCreate = creatingNew && !committedCampaign;
      const questIdForSave = isInitialCreate
        ? null
        : (campaignIdentity?._id ?? selectedQuestId);
      const campaignInput = {
        campaignRevision: isInitialCreate
          ? 0
          : (campaignIdentity?.campaign_revision ?? 0),
        configRevision: isInitialCreate
          ? 0
          : (campaignIdentity?.config_revision ?? 0),
        questId: questIdForSave,
        name: questNameForSave,
        startDate: bangkokDateTimeInputToISOString(campaignDraft.startDate),
        endDate: bangkokDateTimeInputToISOString(campaignDraft.endDate),
        questType: campaignDraft.questType,
        descriptionEn: campaignDraft.descriptionEn,
        descriptionTh: campaignDraft.descriptionTh,
        facebookPage: campaignDraft.facebookPage,
        facebookPost: campaignDraft.facebookPost,
        line: campaignDraft.line,
        bannerEn: campaignDraft.bannerEn,
        bannerTh: campaignDraft.bannerTh,
        subBannerEn: campaignDraft.subBannerEn,
        subBannerTh: campaignDraft.subBannerTh,
        subBannerRightEn: campaignDraft.subBannerRightEn,
        subBannerRightTh: campaignDraft.subBannerRightTh,
        cardBannerEn: campaignDraft.cardBannerEn,
        cardBannerTh: campaignDraft.cardBannerTh,
      };
      const draftFingerprint = questCampaignFingerprint({
        ...campaignInput,
        campaignRevision: 0,
        configRevision: 0,
        questId: null,
      });
      let campaign =
        committedCampaign?.draftFingerprint === draftFingerprint
          ? committedCampaign.quest
          : null;
      const didSaveCampaignStage = !campaign;
      const taskKeySourceTasks = didSaveCampaignStage
        ? campaignIdentity?.tasks
        : (committedCampaign?.taskKeySourceTasks ?? campaignIdentity?.tasks);
      if (!campaign) {
        const fingerprint = questCampaignFingerprint(campaignInput);
        campaignRequestRef.current = nextQuestCampaignRequest(
          campaignRequestRef.current,
          fingerprint,
        );
        const fd = buildQuestCampaignFormData({
          ...campaignInput,
          requestKey: campaignRequestRef.current.requestKey,
        });
        campaign = await saveQuestCampaign(fd);
        committedCampaignRef.current = {
          draftFingerprint,
          quest: campaign,
          taskKeySourceTasks,
          campaignTasks: campaign.tasks,
        };

        // Adopt a committed create before saving its settings. Pinning both the
        // draft source and id preserves in-progress task/reward drafts, while a
        // later campaign change becomes an id+revision CAS update instead of a
        // second deterministic create.
        queryClient.setQueryData<ResponseQuestDate[]>(
          questListQueryKey,
          (current = []) => [
            campaign!,
            ...current.filter((item) => item._id !== campaign!._id),
          ],
        );
        setSelectedQuestId(campaign._id);
        setDraftSourceQuestId(campaign._id);
        setCreatingNew(false);
        setHasIncompleteSettingsSave(true);
      }
      const campaignTasks = didSaveCampaignStage
        ? campaign.tasks
        : (committedCampaign?.campaignTasks ?? campaign.tasks);

      const draftTaskPayloads =
        currentTaskPayloads ?? buildQuestTaskPayloads(ownDrafts, offersById);
      const campaignTaskPayloads = adoptCommittedQuestTaskKeys(
        draftTaskPayloads,
        taskKeySourceTasks,
        campaignTasks,
      );
      const taskRewardModel: QuestRewardModel = resolveQuestRewardModel({
        questType: campaignDraft.questType,
        hasAdvancedTasks: ownDrafts.some(
          (task) =>
            task.task_type === "friend_referral" ||
            task.task_type === "spend_target",
        ),
        hasNarrowAudience: taskConfigPayload.audience.kind !== "all",
        hasRewardCaps:
          taskConfigPayload.reward_caps.max_awards_per_user !== null ||
          taskConfigPayload.reward_caps.max_referrals_per_user !== null,
        isInitialCreate,
        committedRewardModel: committedCampaign?.taskRewardModel,
        campaignRewardModel: campaign.reward_model,
      });
      const taskPayload: QuestTaskConfigSavePayload = {
        reward_model: taskRewardModel,
        expected_config_revision: Number(campaign.config_revision ?? 0),
        timezone: "Asia/Bangkok",
        audience: taskConfigPayload.audience,
        reward_caps: taskConfigPayload.reward_caps,
        // A schedule revision rotates task identities atomically in the
        // campaign endpoint. Adopt those committed keys before the task save
        // so its config CAS continues from the server's new identity set.
        tasks: campaignTaskPayloads,
        hidden_backup_offer_ids: hiddenBackupOfferIds,
      };
      const taskFingerprint = JSON.stringify({
        ...taskPayload,
        expected_config_revision: 0,
      });
      const hasCommittedTaskStage = Boolean(
        committedCampaign?.taskFingerprint === taskFingerprint &&
        committedCampaign.taskQuest,
      );
      const mustSaveTaskStage =
        isInitialCreate ||
        tasksDirty ||
        Boolean(committedCampaign && !committedCampaign.taskFingerprint);
      const didSaveTaskStage = !hasCommittedTaskStage && mustSaveTaskStage;
      const taskQuest = hasCommittedTaskStage
        ? (committedCampaign?.taskQuest ?? campaign)
        : didSaveTaskStage
          ? await saveQuestTasks(campaign._id, taskPayload)
          : campaign;
      const committedTaskPayloads = didSaveTaskStage
        ? adoptSavedQuestTaskKeys(campaignTaskPayloads, taskQuest.tasks)
        : campaignTaskPayloads;
      const committedTaskFingerprint = JSON.stringify({
        ...taskPayload,
        expected_config_revision: 0,
        tasks: committedTaskPayloads,
      });
      if (didSaveTaskStage && taskQuest.tasks?.length === ownDrafts.length) {
        const savedTaskKeys = taskQuest.tasks.map((task) => task.task_key);
        // Positional, over the operator's OWN rows only: backup rows are not
        // in the saved list, so counting them would shift every key by one.
        setRawTaskDrafts((current) => {
          let own = -1;
          return ownTaskDrafts(current).length === savedTaskKeys.length
            ? current.map((task) =>
                task.backup
                  ? task
                  : {
                      ...task,
                      task_key: savedTaskKeys[++own] ?? task.task_key,
                    },
              )
            : current;
        });
      }
      committedCampaignRef.current = {
        draftFingerprint,
        quest: {
          ...taskQuest,
          ...campaign,
          config_revision: Math.max(
            Number(taskQuest.config_revision ?? 0),
            Number(campaign.config_revision ?? 0),
          ),
          tasks: taskQuest.tasks ?? campaign.tasks,
        },
        taskKeySourceTasks,
        campaignTasks,
        taskFingerprint: committedTaskFingerprint,
        taskQuest,
        taskRewardModel,
      };
      const rewardQuest = await saveQuestRewards(campaign._id, {
        ...rewardsPayload,
        expected_config_revision: Number(
          taskQuest.config_revision ?? campaign.config_revision ?? 0,
        ),
        // Only ever true once the operator has confirmed the live-change
        // dialog. Defaulting this to the campaign being live would have the
        // client grant its own consent, which is the opposite of the point.
        ...(liveRewardChangeConfirmedRef.current
          ? { acknowledge_live_reward_change: true }
          : {}),
      });
      return {
        ...campaign,
        ...taskQuest,
        ...rewardQuest,
        tasks: taskQuest.tasks ?? campaign.tasks,
        rewards: rewardQuest.rewards ?? campaign.rewards,
      };
    },
    onSuccess: (quest) => {
      queryClient.setQueryData<ResponseQuestDate[]>(
        questListQueryKey,
        (current = []) => [
          quest,
          ...current.filter((item) => item._id !== quest._id),
        ],
      );
      setCreatingNew(false);
      setSelectedQuestId(quest._id);
      setDraftSourceQuestId(null);
      setHasIncompleteSettingsSave(false);
      committedCampaignRef.current = null;
      setSaveError(null);
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questTaskDeeplinkSummaryQueryKey(quest._id),
      });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(quest._id),
      });
      void queryClient.invalidateQueries({
        queryKey: questLeaderboardQueryKey(quest._id),
      });
    },
    onError: (error) => {
      setSaveError(questTaskSaveErrorMessage(error, revisionsEnabled));
    },
  });

  const createRevisionMutation = useMutation({
    mutationFn: async () => {
      if (!selectedQuest) {
        throw new Error("Select a source Quest before creating a revision.");
      }
      const validationError = validateQuestRevisionDraft(revisionDraft);
      if (validationError) throw new Error(validationError);
      const commandInput = {
        sourceQuestId: selectedQuest._id,
        expectedCampaignRevision: Number(selectedQuest.campaign_revision ?? 0),
        expectedConfigRevision: Number(selectedQuest.config_revision ?? 0),
        startDate: bangkokDateTimeInputToISOString(revisionDraft.startDate),
        endDate: bangkokDateTimeInputToISOString(revisionDraft.endDate),
        reason: revisionDraft.reason.trim(),
      };
      const fingerprint = JSON.stringify(commandInput);
      revisionRequestRef.current = nextIdempotentQuestCommand(
        revisionRequestRef.current,
        fingerprint,
        "quest-revision",
      );
      return createQuestRevision(selectedQuest._id, {
        request_key: revisionRequestRef.current.requestKey,
        expected_campaign_revision: commandInput.expectedCampaignRevision,
        expected_config_revision: commandInput.expectedConfigRevision,
        start_date: commandInput.startDate,
        end_date: commandInput.endDate,
        reason: commandInput.reason,
      });
    },
    onSuccess: (response) => {
      const draft = response.quest;
      setRevisionFeedbackByQuest((current) => ({
        ...current,
        [draft._id]: response,
      }));
      queryClient.setQueryData<ResponseQuestDate[]>(
        questListQueryKey,
        (current = []) => [
          draft,
          ...current.filter((item) => item._id !== draft._id),
        ],
      );
      setRevisionError(null);
      setSelectedQuestId(draft._id);
      setDraftSourceQuestId(null);
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(draft._id),
      });
    },
    onError: (error) => {
      setRevisionError(
        getApiErrorMessage(
          error,
          "Couldn't create the future Quest revision. Review the schedule and retry.",
        ),
      );
    },
  });

  const publishRevisionMutation = useMutation({
    mutationFn: async () => {
      if (!selectedQuest || selectedQuest.publication_status !== "draft") {
        throw new Error("Only a selected Quest revision draft can publish.");
      }
      const commandInput = {
        questId: selectedQuest._id,
        expectedCampaignRevision: Number(selectedQuest.campaign_revision ?? 0),
        expectedConfigRevision: Number(selectedQuest.config_revision ?? 0),
      };
      const fingerprint = JSON.stringify(commandInput);
      publishRequestRef.current = nextIdempotentQuestCommand(
        publishRequestRef.current,
        fingerprint,
        "quest-publish",
      );
      return publishQuestRevision(selectedQuest._id, {
        request_key: publishRequestRef.current.requestKey,
        expected_campaign_revision: commandInput.expectedCampaignRevision,
        expected_config_revision: commandInput.expectedConfigRevision,
      });
    },
    onSuccess: (response) => {
      const published = response.quest;
      queryClient.setQueryData<ResponseQuestDate[]>(
        questListQueryKey,
        (current = []) =>
          current.map((item) =>
            item._id === published._id ? published : item,
          ),
      );
      setRevisionFeedbackByQuest((current) => {
        const next = { ...current };
        delete next[published._id];
        return next;
      });
      setPublishError(null);
      setDraftSourceQuestId(null);
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(published._id),
      });
    },
    onError: (error) => {
      setPublishError(
        getApiErrorMessage(
          error,
          "Couldn't publish the Quest revision. Reload readiness and retry.",
        ),
      );
    },
  });

  return {
    runSaveAll,
    saveAllMutation,
    createRevisionMutation,
    publishRevisionMutation,
  };
}
