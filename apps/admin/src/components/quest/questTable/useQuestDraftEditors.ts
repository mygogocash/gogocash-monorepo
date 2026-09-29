import {
  defaultQuestTaskWording,
  shouldReplaceQuestWording,
} from "@/lib/questTaskWording";
import type { Offer } from "@/types/api";
import type { QuestTaskType } from "@/types/quest";
import { hiddenAfterRemoving } from "../questBackupTasks";
import type { RewardDraft } from "../questRewardEditor";
import {
  defaultQuestTaskPoints,
  switchQuestTaskType,
} from "../questTaskEditor";
import { uniqueDraftId } from "./questTableDrafts";
import { withDefaultReferralCap } from "./questTaskConfig";
import type { QuestEditorCapabilities } from "./questEditorCapabilities";
import type { QuestTableState } from "./useQuestTableState";

/** Add, change, reorder and remove task rows and prize ranks. */
export function useQuestDraftEditors(
  model: QuestTableState & QuestEditorCapabilities,
) {
  const {
    canEditQuestEligibility,
    offersById,
    setHiddenBackupOfferIds,
    setOfferLookup,
    setRawTaskDrafts,
    setRewardDrafts,
    setTaskConfigDraft,
    setTaskDrafts,
    taskDrafts,
  } = model;
  const addTask = () => {
    setTaskDrafts((current) => [
      ...current,
      {
        clientId: `new-task-${uniqueDraftId()}`,
        task_type: null,
        points: 50,
        sort_order: current.length,
        enabled: true,
        wording_en: "",
        wording_th: "",
        notes: "",
      },
    ]);
  };

  const updateTaskType = (index: number, taskType: QuestTaskType) => {
    setTaskDrafts((current) =>
      current.map((task, i) =>
        i === index ? switchQuestTaskType(task, taskType) : task,
      ),
    );
    if (canEditQuestEligibility) {
      setTaskConfigDraft((current) =>
        withDefaultReferralCap(current, taskType),
      );
    }
  };

  const updateTaskOffer = (index: number, offer: Offer) => {
    setOfferLookup((current) => ({ ...current, [offer._id]: offer }));
    setTaskDrafts((current) =>
      current.map((task, i) => {
        if (i !== index) return task;
        const previousOffer = task.offer
          ? offersById.get(task.offer)
          : undefined;
        const previousEnDefault = defaultQuestTaskWording(previousOffer, "en");
        const previousThDefault = defaultQuestTaskWording(previousOffer, "th");
        const replaceEn = shouldReplaceQuestWording(
          task.wording_en,
          previousEnDefault,
        );
        const replaceTh = shouldReplaceQuestWording(
          task.wording_th,
          previousThDefault,
        );
        return {
          ...task,
          task_type: "brand_purchase" as const,
          offer: offer._id,
          offer_id: offer.offer_id,
          merchant_id: offer.merchant_id,
          points:
            Number(task.points) >= 2 && Number(task.points) <= 10000
              ? Number(task.points)
              : defaultQuestTaskPoints(offer),
          wording_en: replaceEn ? "" : (task.wording_en ?? ""),
          wording_th: replaceTh ? "" : (task.wording_th ?? ""),
        };
      }),
    );
  };

  /**
   * Lift the dragged task out and insert it at the drop position.
   *
   * Not a swap. The Up/Down buttons this replaces swapped neighbours, which is
   * indistinguishable from a move over one place — but dragging row 1 onto
   * row 5 has to leave rows 2–5 in their existing order, and a swap would
   * fling row 5 to the top instead.
   */
  const reorderTask = (from: number, to: number) => {
    setTaskDrafts((current) => {
      if (
        from === to ||
        from < 0 ||
        to < 0 ||
        from >= current.length ||
        to >= current.length
      ) {
        return current;
      }
      const next = [...current];
      const [lifted] = next.splice(from, 1);
      next.splice(to, 0, lifted);
      return next.map((task, i) => ({ ...task, sort_order: i }));
    });
  };

  /**
   * Remove a row.
   *
   * One of the operator's own tasks simply leaves the list. A BACKUP row has
   * nothing to delete — it is computed from the shop catalogue, not stored on
   * the quest — so it joins the quest's suppression list instead, which stops
   * the brand both showing to customers and paying into their score.
   */
  const removeTask = (index: number) => {
    const removed = taskDrafts[index];
    if (removed?.backup) {
      setHiddenBackupOfferIds((current) =>
        hiddenAfterRemoving(current, removed),
      );
    }
    setRawTaskDrafts((current) =>
      current
        .filter((_, i) => i !== index)
        .map((task, i) => ({ ...task, sort_order: i })),
    );
  };

  /**
   * Rank is the row's position, not a typed value.
   *
   * A prize ladder is ordered by definition, so letting the number be edited
   * only created ways to break it — two rank 1s, or a gap at 3 — which the API
   * then rejected at save time with "a reward rank can only appear once".
   * Renumbering on every change means the field can be read-only and the
   * saved payload always matches what is on screen.
   */
  const renumberRewards = (rewards: RewardDraft[]): RewardDraft[] =>
    rewards.map((reward, index) => ({ ...reward, rank: index + 1 }));

  const addReward = () => {
    setRewardDrafts((current) =>
      renumberRewards([
        ...current,
        {
          clientId: `reward-new-${uniqueDraftId()}`,
          rank: current.length + 1,
          reward: 0,
          currency: "THB",
        },
      ]),
    );
  };

  const updateReward = (
    index: number,
    patch: Partial<Omit<RewardDraft, "clientId">>,
  ) => {
    setRewardDrafts((current) =>
      current.map((reward, i) =>
        i === index ? { ...reward, ...patch } : reward,
      ),
    );
  };

  const removeReward = (index: number) => {
    // Closing the gap keeps the ladder contiguous: removing 2nd place must
    // promote 3rd, not leave rank 3 with nothing above it.
    setRewardDrafts((current) =>
      renumberRewards(current.filter((_, i) => i !== index)),
    );
  };

  return {
    addTask,
    updateTaskType,
    updateTaskOffer,
    reorderTask,
    removeTask,
    addReward,
    updateReward,
    removeReward,
  };
}
