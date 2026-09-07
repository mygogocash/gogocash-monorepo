import type { QuestStatus } from "@/lib/questStatus";

/**
 * What the campaign editor should say about a quest's schedule, if anything.
 *
 * The rule is not "is this start date in the past" — it is "can the operator
 * still act on what I am about to tell them". Those diverge the moment a quest
 * exists:
 *
 * - Creating, with a start that is not in the future: the date is a field they
 *   can still change, so naming the GGQ August 2026 trap is worth an amber box.
 *   A quest created after its own start instant is born already-running and
 *   locks its own setup on the spot.
 * - Editing a quest that is already running: the window locked when it opened.
 *   "Choose a later start" is advice that cannot be taken, so it says what is
 *   true instead.
 * - Editing a quest that has ended: nothing about its schedule is actionable.
 *   The derived status badge already reads Closed. A second box demanding an
 *   impossible change is how an operator learns to skip every amber box on the
 *   page, including the ones that matter.
 */
export type QuestScheduleAdvisory = {
  tone: "success" | "warning";
  title: string;
  body: string;
};

export function questScheduleAdvisory(input: {
  status: QuestStatus;
  creatingNew: boolean;
}): QuestScheduleAdvisory | null {
  if (input.status === "scheduled") {
    return {
      tone: "success",
      title: "Starts in the future — everything stays editable.",
      body: "Prizes and tasks can be changed freely until the start time. After that the campaign window locks, because entrants have already joined under it.",
    };
  }

  if (input.creatingNew) {
    return {
      tone: "warning",
      title: "This start time is not in the future.",
      body: "A quest that begins already-running locks its own campaign window immediately. Choose a later start.",
    };
  }

  if (input.status === "open") {
    return {
      tone: "warning",
      title: "This quest is already running.",
      body: "The campaign window is locked — the start and end times cannot move now that entrants have joined under them.",
    };
  }

  return null;
}

/**
 * The prize rule, stated where prizes are actually edited — as ONE notice.
 *
 * This lived at the end of the schedule box, which put a prize rule beside the
 * date fields: the operator read it, then had to work out which step prizes
 * were in. It belongs to the Rewards step.
 *
 * There used to be two boxes in that step, showing together and disagreeing: a
 * hardcoded green "change these any time before the quest starts" footer, and
 * this amber lock. The green one also still described the confirmation prompt
 * that the lock replaced, so on a live quest the operator was promised a dialog
 * that no longer exists and met a flat refusal instead. Green now means
 * "nothing is locked" and amber means "something is", which makes them
 * mutually exclusive rather than merely differently worded.
 *
 * It never returns null: every state has a rule the server enforces, and a
 * silent step is how an operator discovers one at save time.
 *
 * `savedRewardCount` rather than status alone, because the lock is about
 * prizes that EXIST. `savedRewardLockViolation` on the server returns null for
 * an empty saved list, so a live quest that has never saved a prize is not
 * locked, and saying otherwise would refuse an edit the operator can make.
 */
export function questRewardLockNotice(input: {
  status: QuestStatus;
  savedRewardCount: number;
}): QuestScheduleAdvisory {
  if (input.status === "close") {
    return {
      tone: "warning",
      title: "This quest has ended.",
      body: "The prizes are settled and the leaderboard is final, so nothing here can change.",
    };
  }

  if (input.status === "open") {
    return input.savedRewardCount > 0
      ? {
          tone: "warning",
          title: "Prizes are locked while the quest runs.",
          body: "A prize that is already saved cannot be changed or removed — entrants are competing for it. You can still add a new prize.",
        }
      : {
          tone: "warning",
          title: "This quest is already running.",
          body: "Nothing is locked yet because no prize has been saved. Whatever you save now locks straight away — entrants are already competing.",
        };
  }

  return {
    tone: "success",
    title: "Change these any time before the quest starts.",
    body: "Once it starts, every prize you have saved locks — entrants will be competing for those amounts. You can still add a new prize after that.",
  };
}
