import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { usePermissions } from "@/hooks/usePermissions";
import { getMembershipTiers } from "@/lib/api/adminModulesApi";
import { fetchOffersList, offersListQueryKey } from "@/lib/query/offersQueries";
import {
  fetchAdminQuests,
  fetchQuestEffectiveTasks,
  fetchQuestLeaderboard,
  fetchQuestManagementCapabilities,
  fetchQuestTaskDeeplinkSummary,
  fetchQuestTaskInsights,
  questEffectiveTasksQueryKey,
  questLeaderboardQueryKey,
  questListQueryKey,
  questManagementCapabilitiesQueryKey,
  questTaskDeeplinkSummaryQueryKey,
  questTaskInsightsQueryKey,
} from "@/lib/query/questQueries";
import { deriveQuestStatus } from "@/lib/questStatus";
import type { Offer } from "@/types/api";
import type {
  QuestConfigWarning,
  QuestRevisionResponse,
  QuestRewardModel,
  QuestTask,
  QuestTaskInsightRow,
  ResponseQuestDate,
} from "@/types/quest";
import {
  adoptTouchedBackupDrafts,
  makeBackupTaskDrafts,
  ownTaskDrafts,
} from "../questBackupTasks";
import {
  type QuestCampaignRequest,
  hasCompleteQuestBannerSet,
  questRequiredBannerPresence,
  validateQuestCreateSchedule,
} from "../questCampaignFormData";
import { bangkokDateTimeInputToISOString } from "../questDateTime";
import { defaultQuestName } from "../questDefaultName";
import type { QuestListStatusFilter } from "../questListFilter";
import {
  type RewardDistributionDraft,
  type RewardDraft,
  buildQuestRewardSavePayload,
  validateQuestRewardDistribution,
  validateQuestRewards,
} from "../questRewardEditor";
import { questScheduleAdvisory } from "../questScheduleAdvisory";
import { type QuestStepId, questStepStates } from "../questStepState";
import { isQuestStepperEnabled } from "../questStepperFlag";
import {
  type TaskDraft,
  buildQuestTaskPayloads,
  questTaskErrors,
  sameJson,
} from "../questTaskEditor";
import {
  type QuestWinnerGate,
  questHasReferralPurchaseTask,
  questWinnerGate,
} from "../questWinnerGate";
import {
  EMPTY_QUEST_REVISION_DRAFT,
  type IdempotentQuestCommand,
  type QuestRevisionDraftInput,
} from "./questRevision";
import {
  type CampaignDraft,
  EMPTY_MEMBERSHIP_TIERS,
  EMPTY_OFFERS,
  EMPTY_QUESTS,
  OFFERS_QUERY,
  QUEST_BANNERS_REQUIRED_MESSAGE,
  type QuestDetailTab,
  type QuestTableView,
  getTaskOffer,
  makeCampaignDraft,
  makeRewardDistributionDraft,
  makeRewardDrafts,
  makeTaskDrafts,
} from "./questTableDrafts";
import {
  type TaskConfigDraft,
  buildTaskConfigPayload,
  enabledReferralTaskCount,
  makeTaskConfigDraft,
  validateTaskConfig,
} from "./questTaskConfig";

/**
 * QuestTable's state, server queries, draft hydration and derived validation.
 * Everything here was the top of the one QuestTable component; the order of
 * the hooks is unchanged.
 */
export function useQuestTableState({
  view,
  questId,
}: {
  view: QuestTableView;
  questId?: string;
}) {
  const cardList = useAdminCardList();
  const queryClient = useQueryClient();
  const { role } = usePermissions();
  const canEditCampaign = role === "super_admin";
  const canEditTasks = role === "super_admin";
  const canInspectEffectiveTasks = role === "super_admin";

  // Consent for a live reward change, held in a ref so the value the mutation
  // reads is the one the operator just confirmed rather than a re-render away.
  const liveRewardChangeConfirmedRef = useRef(false);
  const [liveRewardPromptOpen, setLiveRewardPromptOpen] = useState(false);
  const [selectedQuestId, setSelectedQuestId] = useState<string | null>(
    questId ?? null,
  );
  const [creatingNew, setCreatingNew] = useState(view === "create");
  const [campaignDraft, setCampaignDraft] = useState<CampaignDraft>(
    makeCampaignDraft(null),
  );
  const [taskDrafts, setRawTaskDrafts] = useState<TaskDraft[]>([]);
  /**
   * Every write to the task list passes through here.
   *
   * A BACKUP row the operator edits becomes their own task — their rule: a
   * task they wrote is core, backup is secondary, core replaces backup. Doing
   * that here rather than in each of the two dozen field handlers means a
   * handler added later cannot leave a row marked BACKUP while showing what
   * the operator typed, which would drop their work at save time.
   */
  const setTaskDrafts = useCallback<Dispatch<SetStateAction<TaskDraft[]>>>(
    (update) =>
      setRawTaskDrafts((current) =>
        adoptTouchedBackupDrafts(
          current,
          typeof update === "function"
            ? (update as (previous: TaskDraft[]) => TaskDraft[])(current)
            : update,
        ),
      ),
    [],
  );
  /**
   * Backup brands this quest switches off. Not a delete — a backup row is not
   * stored on the quest — so the list travels to the server, which drops those
   * brands from BOTH the customer catalogue and the score.
   */
  const [hiddenBackupOfferIds, setHiddenBackupOfferIds] = useState<string[]>(
    [],
  );
  const [taskConfigDraft, setTaskConfigDraft] = useState<TaskConfigDraft>(
    makeTaskConfigDraft(null),
  );
  const [rewardDrafts, setRewardDrafts] = useState<RewardDraft[]>([]);
  const [rewardDistributionDraft, setRewardDistributionDraft] =
    useState<RewardDistributionDraft>(makeRewardDistributionDraft(null));
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [revisionDraft, setRevisionDraft] = useState<QuestRevisionDraftInput>(
    EMPTY_QUEST_REVISION_DRAFT,
  );
  const [revisionFeedbackByQuest, setRevisionFeedbackByQuest] = useState<
    Record<string, QuestRevisionResponse>
  >({});
  const [revisionError, setRevisionError] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [hasIncompleteSettingsSave, setHasIncompleteSettingsSave] =
    useState(false);
  const [offerLookup, setOfferLookup] = useState<Record<string, Offer>>({});
  // Flag off keeps the historical landing tab so the old layout is
  // byte-identical; on, the flow starts at step 1 as an operator expects.
  const stepperEnabled = isQuestStepperEnabled();
  const [launchReviewOpen, setLaunchReviewOpen] = useState(false);
  /** Quest list toolbar: search text, status filter, and the page shown. */
  const [listSearch, setListSearch] = useState("");
  const [listStatus, setListStatus] = useState<QuestListStatusFilter>("");
  const [listPage, setListPage] = useState(1);
  /** Which task is being dragged, and which row it is hovering over. */
  const [taskDragFrom, setTaskDragFrom] = useState<number | null>(null);
  const [taskDragOver, setTaskDragOver] = useState<number | null>(null);
  /*
   * `?panel=winners` is the quest list's shortcut landing here. Without it the
   * shortcut would drop the operator on step 1 of the editor and make them
   * find the winner list themselves, which is the click it exists to save.
   */
  const searchParams = useSearchParams();
  const [activeDetailTab, setActiveDetailTab] = useState<QuestDetailTab>(
    searchParams?.get("panel") === "winners"
      ? "leaderboard"
      : stepperEnabled
        ? "general"
        : "tasks",
  );
  const campaignRequestRef = useRef<QuestCampaignRequest | null>(null);
  const revisionRequestRef = useRef<IdempotentQuestCommand | null>(null);
  const publishRequestRef = useRef<IdempotentQuestCommand | null>(null);
  const committedCampaignRef = useRef<{
    draftFingerprint: string;
    quest: ResponseQuestDate;
    taskKeySourceTasks?: QuestTask[];
    campaignTasks?: QuestTask[];
    taskFingerprint?: string;
    taskQuest?: ResponseQuestDate;
    taskRewardModel?: QuestRewardModel;
  } | null>(null);

  const questsQuery = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
  });
  const quests = questsQuery.data ?? EMPTY_QUESTS;
  const managementCapabilitiesQuery = useQuery({
    queryKey: questManagementCapabilitiesQueryKey,
    queryFn: fetchQuestManagementCapabilities,
  });
  const directCreateEnabled =
    managementCapabilitiesQuery.data?.direct_create_enabled === true;

  const selectedQuest = useMemo(() => {
    if (view === "list") return null;
    if (creatingNew) return null;
    if (selectedQuestId) {
      return quests.find((quest) => quest._id === selectedQuestId) ?? null;
    }
    return null;
  }, [creatingNew, quests, selectedQuestId, view]);

  /**
   * Advisory problems the API reports on an already-running quest.
   *
   * Defensive on purpose: a server that predates `config_warnings` simply omits
   * it, and "missing" must read as "no warnings" rather than putting a box on
   * every quest. Entries without a message are dropped for the same reason —
   * an empty bullet tells the operator nothing and costs them trust in the
   * whole strip.
   */
  const questConfigWarnings = useMemo<QuestConfigWarning[]>(() => {
    const raw = selectedQuest?.config_warnings;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (warning): warning is QuestConfigWarning =>
        typeof warning?.message === "string" && warning.message.trim() !== "",
    );
  }, [selectedQuest]);

  const offersQuery = useQuery({
    queryKey: offersListQueryKey(OFFERS_QUERY),
    queryFn: () => fetchOffersList(OFFERS_QUERY),
    enabled: view !== "list",
    staleTime: 30_000,
  });
  const offers = offersQuery.data?.data ?? EMPTY_OFFERS;
  const membershipTiersQuery = useQuery({
    queryKey: ["admin", "membership", "tiers", "quest-audience"],
    queryFn: getMembershipTiers,
    enabled: view !== "list",
    staleTime: 30_000,
  });
  const membershipTiers = membershipTiersQuery.data ?? EMPTY_MEMBERSHIP_TIERS;
  const offersById = useMemo(() => {
    const map = new Map<string, Offer>();
    for (const offer of offers) {
      map.set(offer._id, offer);
    }
    for (const offer of Object.values(offerLookup)) {
      map.set(offer._id, offer);
    }
    for (const task of selectedQuest?.tasks ?? []) {
      const embedded = getTaskOffer(task);
      if (embedded) {
        map.set(embedded._id, embedded);
      }
    }
    return map;
  }, [offerLookup, offers, selectedQuest]);

  const deeplinkSummaryQuery = useQuery({
    queryKey: questTaskDeeplinkSummaryQueryKey(selectedQuest?._id ?? ""),
    queryFn: () => fetchQuestTaskDeeplinkSummary(selectedQuest?._id ?? ""),
    enabled: view !== "list" && Boolean(selectedQuest?._id),
  });
  const deeplinkSummaries = deeplinkSummaryQuery.data?.data ?? [];

  const taskInsightsQuery = useQuery({
    queryKey: questTaskInsightsQueryKey(selectedQuest?._id ?? ""),
    queryFn: () => fetchQuestTaskInsights(selectedQuest?._id ?? ""),
    enabled: view !== "list" && !creatingNew && Boolean(selectedQuest?._id),
  });
  const taskInsights: QuestTaskInsightRow[] =
    taskInsightsQuery.data?.tasks ?? [];
  const taskInsightsUnavailable = taskInsightsQuery.isError;

  const effectiveTasksQuery = useQuery({
    queryKey: questEffectiveTasksQueryKey(selectedQuest?._id ?? ""),
    queryFn: () => fetchQuestEffectiveTasks(selectedQuest?._id ?? ""),
    enabled:
      canInspectEffectiveTasks &&
      view !== "list" &&
      !creatingNew &&
      Boolean(selectedQuest?._id),
  });
  // Never authorize writes from stale capabilities after a failed refresh.
  const effectiveTaskCatalog = effectiveTasksQuery.isError
    ? undefined
    : effectiveTasksQuery.data;

  const leaderboardQuery = useQuery({
    queryKey: questLeaderboardQueryKey(selectedQuest?._id ?? ""),
    queryFn: () => fetchQuestLeaderboard(selectedQuest?._id ?? ""),
    enabled: view === "edit" && Boolean(selectedQuest?._id),
  });
  const leaderboardRows = leaderboardQuery.data?.data ?? [];
  const leaderboardRewards = leaderboardQuery.data?.rewards ?? [];
  const isLatestAvailableLeaderboard =
    leaderboardQuery.data?.data_source === "latest_available";

  /*
   * Whether this round's winner list may be read as an answer. Derived from
   * the quest's own dates, so it needs no extra request and cannot drift out
   * of step with what the payout job will do.
   */
  const winnerGate = useMemo<QuestWinnerGate>(
    () =>
      questWinnerGate({
        startDate: selectedQuest?.start_date ?? "",
        endDate: selectedQuest?.end_date ?? "",
        rewardDistributionDelayDays:
          selectedQuest?.reward_distribution_delay_days,
        rewardDistributionScheduledAt:
          selectedQuest?.reward_distribution_scheduled_at,
        rewardStatus: selectedQuest?.reward_status,
        hasReferralPurchaseTask: questHasReferralPurchaseTask(selectedQuest),
      }),
    [selectedQuest],
  );

  const activeQuestId = selectedQuest?._id ?? null;
  const [draftSourceQuestId, setDraftSourceQuestId] = useState<string | null>(
    null,
  );
  if (!creatingNew && activeQuestId && activeQuestId !== draftSourceQuestId) {
    setDraftSourceQuestId(activeQuestId);
    setCampaignDraft(makeCampaignDraft(selectedQuest));
    setTaskDrafts(makeTaskDrafts(selectedQuest));
    setHiddenBackupOfferIds(selectedQuest?.hidden_backup_offer_ids ?? []);
    setTaskConfigDraft(makeTaskConfigDraft(selectedQuest));
    setRewardDrafts(makeRewardDrafts(selectedQuest));
    setRewardDistributionDraft(makeRewardDistributionDraft(selectedQuest));
    setSaveError(null);
  }

  /**
   * Fold the BACKUP set into the one task list.
   *
   * The server's catalogue is the merged customer view — the operator's stored
   * tasks AND the brands standing in for the ones they have not written. Only
   * the second kind is added here; the first is already in the editor.
   *
   * Render-phase rather than an effect, matching the draft hydration above,
   * and guarded by a signature so it runs when the catalogue or the hidden
   * list actually moves rather than on every render. A backup row the operator
   * has since adopted is dropped: it is their task now, and the catalogue only
   * learns that after the next save.
   */
  const backupCatalogTasks = useMemo(
    () =>
      (effectiveTaskCatalog?.tasks ?? []).filter(
        (task) => task.source !== "quest_task",
      ),
    [effectiveTaskCatalog],
  );
  const backupSourceSignature = effectiveTaskCatalog
    ? JSON.stringify([
        backupCatalogTasks.map((task) => task.task_key),
        hiddenBackupOfferIds,
      ])
    : null;
  const [loadedBackupSignature, setLoadedBackupSignature] = useState<
    string | null
  >(null);
  if (
    !creatingNew &&
    backupSourceSignature &&
    backupSourceSignature !== loadedBackupSignature
  ) {
    setLoadedBackupSignature(backupSourceSignature);
    setRawTaskDrafts((current) => {
      const own = ownTaskDrafts(current);
      const covered = new Set(
        own.map((task) => task.offer).filter(Boolean) as string[],
      );
      return [
        ...own,
        ...makeBackupTaskDrafts(backupCatalogTasks, own.length).filter(
          (draft) =>
            !hiddenBackupOfferIds.includes(draft.backup?.offer ?? "") &&
            !covered.has(draft.backup?.offer ?? ""),
        ),
      ];
    });
  }

  const campaignBaseline = useMemo(
    () => makeCampaignDraft(selectedQuest),
    [selectedQuest],
  );
  const tasksBaseline = useMemo(
    () => ({
      ...buildTaskConfigPayload(makeTaskConfigDraft(selectedQuest)),
      tasks: buildQuestTaskPayloads(makeTaskDrafts(selectedQuest), offersById),
      hidden_backup_offer_ids: selectedQuest?.hidden_backup_offer_ids ?? [],
    }),
    [selectedQuest, offersById],
  );
  const taskConfigPayload = useMemo(
    () => buildTaskConfigPayload(taskConfigDraft),
    [taskConfigDraft],
  );
  /**
   * The rows that are actually saved. Backup rows are the server's, not the
   * operator's — saving one would turn every brand in the shop catalogue into
   * a task they never wrote.
   */
  const ownDrafts = useMemo(() => ownTaskDrafts(taskDrafts), [taskDrafts]);
  const currentTaskPayloads = useMemo(
    () =>
      ownDrafts.every((task) => task.task_type)
        ? buildQuestTaskPayloads(ownDrafts, offersById)
        : null,
    [ownDrafts, offersById],
  );
  const rewardsBaseline = useMemo(
    () =>
      buildQuestRewardSavePayload(
        makeRewardDrafts(selectedQuest),
        makeRewardDistributionDraft(selectedQuest),
      ),
    [selectedQuest],
  );
  const rewardsPayload = useMemo(
    () => buildQuestRewardSavePayload(rewardDrafts, rewardDistributionDraft),
    [rewardDrafts, rewardDistributionDraft],
  );
  const campaignDirty =
    creatingNew || !sameJson(campaignDraft, campaignBaseline);
  const tasksDirty = !sameJson(
    currentTaskPayloads
      ? {
          ...taskConfigPayload,
          tasks: currentTaskPayloads,
          hidden_backup_offer_ids: hiddenBackupOfferIds,
        }
      : {
          ...taskConfigPayload,
          drafts: ownDrafts,
          hidden_backup_offer_ids: hiddenBackupOfferIds,
        },
    tasksBaseline,
  );
  const rewardsDirty = !sameJson(rewardsPayload, rewardsBaseline);
  /*
    The name box shows the suggestion as its value rather than as a
    placeholder, so what an operator reads is what gets saved. No "touched"
    flag and no effect: the draft holds only what was actually typed, and the
    suggestion fills in whenever that is empty. A quest created before this
    field existed therefore picks up a name the next time it is saved.
  */
  const suggestedQuestName = defaultQuestName(campaignDraft.startDate);
  const questNameValue = campaignDraft.name || suggestedQuestName;
  const questNameForSave = questNameValue.trim();

  /*
    One message per task, so a frame can state its own problem. The save gate
    still needs a single answer, and takes the first of them — the same message
    validateQuestTasks would have returned.
  */
  // Own rows only: a backup row is the server's, and holding it to the
  // editor's rules would show "needs a brand" on a brand the operator never
  // chose. Own rows come first, so `taskErrors[index]` still lines up.
  const taskErrors = questTaskErrors(ownDrafts, offersById);
  /*
    Audience and the per-user caps belong to no single task, so they keep a
    message of their own next to the frame that sets them. Everything else
    now reads inside the task it is about.
  */
  // The referral cap is a campaign term: it freezes when the quest starts,
  // exactly when `can_edit_task_economics` turns false (the live flag reaches
  // task rows only). Same signal that disables the input below.
  const referralCapLocked =
    !creatingNew &&
    effectiveTaskCatalog?.capabilities?.can_edit_task_economics === false;
  const hasEnabledReferralTask = enabledReferralTaskCount(ownDrafts) > 0;
  const revisionsEnabled =
    effectiveTaskCatalog?.revision_workflow?.workflow_enabled === true;
  const taskConfigError = validateTaskConfig(taskConfigDraft, ownDrafts, {
    capLocked: referralCapLocked,
    revisionsEnabled,
    // What the quest has stored now: the server compares against the same.
    storedTasks: selectedQuest?.tasks ?? [],
  });
  const taskValidationError = taskErrors.find(Boolean) ?? taskConfigError;
  const rewardValidationError =
    validateQuestRewards(rewardDrafts) ??
    validateQuestRewardDistribution(rewardDistributionDraft);
  const bannerValidationError =
    creatingNew && !hasCompleteQuestBannerSet(campaignDraft)
      ? QUEST_BANNERS_REQUIRED_MESSAGE
      : null;
  const scheduleValidationError =
    creatingNew && campaignDraft.startDate && campaignDraft.endDate
      ? validateQuestCreateSchedule(
          bangkokDateTimeInputToISOString(campaignDraft.startDate),
          bangkokDateTimeInputToISOString(campaignDraft.endDate),
        )
      : null;
  /**
   * Readiness for the three-step rail. Derived from the same drafts the save
   * chain reads, so an amber step always reflects what would actually be sent.
   *
   * Banners count only while creating: on an existing quest the artwork is
   * already stored and is not a browser File, so requiring one would leave
   * every edit permanently amber.
   */
  const stepperStepId: QuestStepId =
    activeDetailTab === "leaderboard"
      ? "tasks"
      : (activeDetailTab as QuestStepId);

  const derivedCampaignStatus =
    campaignDraft.startDate && campaignDraft.endDate
      ? deriveQuestStatus(
          bangkokDateTimeInputToISOString(campaignDraft.startDate),
          bangkokDateTimeInputToISOString(campaignDraft.endDate),
        )
      : "scheduled";
  const questStepperStates = useMemo(
    () =>
      questStepStates({
        startDate: campaignDraft.startDate,
        endDate: campaignDraft.endDate,
        // Creating asks whether files have been picked; editing asks whether
        // the quest will have artwork once saved. Passing `true` on edit — the
        // shape this replaced — meant step 1 reported artwork it never read,
        // which is how GGQ June 2026 shows "Dates and artwork set" above four
        // empty slots.
        banners: creatingNew
          ? {
              mainEn: hasCompleteQuestBannerSet(campaignDraft),
              mainTh: hasCompleteQuestBannerSet(campaignDraft),
              subLeftEn: hasCompleteQuestBannerSet(campaignDraft),
              subLeftTh: hasCompleteQuestBannerSet(campaignDraft),
            }
          : questRequiredBannerPresence(selectedQuest, campaignDraft),
        rewardTierCount: rewardDrafts.length,
        // sumRewardTotal formats for display; readiness needs the number.
        rewardTotalTHB: rewardsPayload.rewards.reduce(
          (total, tier) => total + Number(tier.reward ?? 0),
          0,
        ),
        taskCount: taskDrafts.length,
        // The five-task bar is the server's PRE-START rule. A running quest
        // only has to keep one, and an ended one has no rule at all, so the
        // rail is told where the quest is rather than assuming it is being
        // created. Saying "needs at least 5" beside a Save that succeeds is
        // how an operator learns to disbelieve the colour.
        questStatus: creatingNew ? undefined : derivedCampaignStatus,
      }),
    [
      campaignDraft,
      creatingNew,
      derivedCampaignStatus,
      rewardDrafts,
      rewardsPayload,
      selectedQuest,
      taskDrafts,
    ],
  );
  const combinedDirty =
    campaignDirty || tasksDirty || rewardsDirty || hasIncompleteSettingsSave;
  const scheduleAdvisory = questScheduleAdvisory({
    status: derivedCampaignStatus,
    creatingNew,
  });

  return {
    cardList,
    queryClient,
    role,
    canEditCampaign,
    canEditTasks,
    canInspectEffectiveTasks,
    liveRewardChangeConfirmedRef,
    liveRewardPromptOpen,
    setLiveRewardPromptOpen,
    selectedQuestId,
    setSelectedQuestId,
    creatingNew,
    setCreatingNew,
    campaignDraft,
    setCampaignDraft,
    taskDrafts,
    setRawTaskDrafts,
    setTaskDrafts,
    hiddenBackupOfferIds,
    setHiddenBackupOfferIds,
    taskConfigDraft,
    setTaskConfigDraft,
    rewardDrafts,
    setRewardDrafts,
    rewardDistributionDraft,
    setRewardDistributionDraft,
    detailsOpen,
    setDetailsOpen,
    saveError,
    setSaveError,
    revisionDraft,
    setRevisionDraft,
    revisionFeedbackByQuest,
    setRevisionFeedbackByQuest,
    revisionError,
    setRevisionError,
    publishError,
    setPublishError,
    setHasIncompleteSettingsSave,
    setOfferLookup,
    stepperEnabled,
    launchReviewOpen,
    setLaunchReviewOpen,
    listSearch,
    setListSearch,
    listStatus,
    setListStatus,
    listPage,
    setListPage,
    taskDragFrom,
    setTaskDragFrom,
    taskDragOver,
    setTaskDragOver,
    activeDetailTab,
    setActiveDetailTab,
    campaignRequestRef,
    revisionRequestRef,
    publishRequestRef,
    committedCampaignRef,
    questsQuery,
    quests,
    managementCapabilitiesQuery,
    directCreateEnabled,
    selectedQuest,
    questConfigWarnings,
    membershipTiersQuery,
    membershipTiers,
    offersById,
    deeplinkSummaries,
    taskInsights,
    taskInsightsUnavailable,
    effectiveTasksQuery,
    effectiveTaskCatalog,
    leaderboardQuery,
    leaderboardRows,
    leaderboardRewards,
    isLatestAvailableLeaderboard,
    winnerGate,
    setDraftSourceQuestId,
    taskConfigPayload,
    ownDrafts,
    currentTaskPayloads,
    rewardsBaseline,
    rewardsPayload,
    tasksDirty,
    rewardsDirty,
    questNameValue,
    questNameForSave,
    taskErrors,
    referralCapLocked,
    hasEnabledReferralTask,
    revisionsEnabled,
    taskConfigError,
    taskValidationError,
    rewardValidationError,
    bannerValidationError,
    scheduleValidationError,
    stepperStepId,
    derivedCampaignStatus,
    questStepperStates,
    combinedDirty,
    scheduleAdvisory,
    view,
    questId,
  };
}

export type QuestTableState = ReturnType<typeof useQuestTableState>;
