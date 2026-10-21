import { cutMoney2 } from "@gogocash/contracts";
import type { QuestStatus } from "@/lib/questStatus";

/**
 * Whether each step of the three-step Create Quest flow reads finished.
 *
 * ADVISORY ONLY. Navigation is deliberately unrestricted — the operator asked
 * to be guided rather than blocked, so Next always advances and every step is
 * one click away. This decides colour and wording, nothing else. Adding a
 * `blocked` flag here would quietly break that promise.
 *
 * The thresholds are the operator's: at least one funded prize tier and at
 * least five tasks. GGQ August 2026 launched with an empty prize table and the
 * page gave no sign of it — an amber step is the cheapest way to surface that
 * before launch rather than at payout time, five weeks later.
 */
export const MIN_REWARD_TIERS = 1;
export const MIN_TASKS = 5;
/**
 * The floor once a quest is RUNNING. The server drops to one there rather than
 * five: six existing quests hold fewer than five tasks, and a flat five would
 * have made every one of them permanently unsaveable — the admin always posts
 * the whole list, so any save would be judged against the full rule.
 */
const MIN_TASKS_WHILE_LIVE = 1;

export type QuestStepId = "general" | "rewards" | "tasks";

export type QuestStepInput = {
  startDate?: string;
  endDate?: string;
  /**
   * The four the API requires. The right sub-banner is genuinely optional and
   * is absent on purpose: treating it as required would leave every quest
   * permanently amber and teach the operator to ignore the colour.
   */
  banners: {
    mainEn: boolean;
    mainTh: boolean;
    subLeftEn: boolean;
    subLeftTh: boolean;
  };
  rewardTierCount: number;
  rewardTotalTHB: number;
  taskCount: number;
  /**
   * Where the quest is in its life, so the rail never states a requirement the
   * server does not have. Absent while creating — a quest being drafted has not
   * started, so the pre-start bar is the right default.
   */
  questStatus?: QuestStatus;
};

export type QuestStepState = {
  id: QuestStepId;
  status: "ready" | "incomplete";
  /** Shown under the step name: a summary when ready, what is left when not. */
  label: string;
};

/** Whole baht. #3106: cut, never rounded up (2,999.99 is ฿2,999). */
const thb = (amount: number): string =>
  "฿" + Math.trunc(cutMoney2(amount)).toLocaleString("en-US");

function generalState(input: QuestStepInput): QuestStepState {
  const missingDates = !input.startDate?.trim() || !input.endDate?.trim();
  if (missingDates) {
    return {
      id: "general",
      status: "incomplete",
      label: "Add the start and end date",
    };
  }

  const missingArtwork = Object.values(input.banners).filter(
    (uploaded) => !uploaded,
  ).length;
  if (missingArtwork > 0) {
    return {
      id: "general",
      status: "incomplete",
      label: `${missingArtwork} banner${missingArtwork === 1 ? "" : "s"} still to upload`,
    };
  }

  return { id: "general", status: "ready", label: "Dates and artwork set" };
}

function rewardsState(input: QuestStepInput): QuestStepState {
  // Tiers that add to nothing are GGQ August's exact shape — present on the
  // page, worth zero at payout. The distribution refuses them, so neither
  // should this read as funded.
  const funded =
    input.rewardTierCount >= MIN_REWARD_TIERS && input.rewardTotalTHB > 0;

  if (!funded) {
    return {
      id: "rewards",
      status: "incomplete",
      label: `Needs at least ${MIN_REWARD_TIERS} funded prize tier`,
    };
  }

  return {
    id: "rewards",
    status: "ready",
    label: `${thb(input.rewardTotalTHB)} · ${input.rewardTierCount} ranks`,
  };
}

function tasksState(input: QuestStepInput): QuestStepState {
  const ready: QuestStepState = {
    id: "tasks",
    status: "ready",
    label: `${input.taskCount} brands earning points`,
  };

  // Ended: nothing about the task list is actionable any more, and the status
  // badge already says Closed. A second amber demand would just be noise.
  if (input.questStatus === "close") return ready;

  if (input.questStatus === "open") {
    return input.taskCount < MIN_TASKS_WHILE_LIVE
      ? {
          id: "tasks",
          status: "incomplete",
          label: "A running quest needs at least one task",
        }
      : ready;
  }

  if (input.taskCount < MIN_TASKS) {
    return {
      id: "tasks",
      status: "incomplete",
      label: `Needs at least ${MIN_TASKS} tasks · ${input.taskCount} so far`,
    };
  }

  return ready;
}

export function questStepStates(input: QuestStepInput): QuestStepState[] {
  return [generalState(input), rewardsState(input), tasksState(input)];
}
