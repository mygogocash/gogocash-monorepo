import type { ResponseQuestDate } from "@/types/quest";
import { bangkokDateTimeInputToISOString } from "../questDateTime";
import { uniqueDraftId } from "./questTableDrafts";
import {
  REFERRAL_CAP_REQUIRED_MESSAGE,
  REFERRAL_TASK_DUPLICATE_MESSAGE,
} from "./questTaskConfig";

export function formatQuestFreezeReason(
  reason: string | null | undefined,
): string {
  if (!reason) {
    return "Quest economics are frozen by the server for this campaign.";
  }
  if (reason === "QUEST_ECONOMICS_WINDOW_CLOSED") {
    return "Quest economics are frozen because the earning window has closed. Rank prizes are paid from the final standings.";
  }
  if (reason === "QUEST_ALREADY_STARTED") {
    return "Quest economics are frozen because the campaign has started.";
  }
  if (reason === "QUEST_HAS_EFFECTS") {
    return "Quest economics are frozen because the campaign started or participant progress exists.";
  }
  if (reason === "QUEST_REVISION_PUBLISHED") {
    return "Quest economics are frozen because this revision is published. Create a new future revision to make economic changes.";
  }
  return reason;
}

export type QuestRevisionDraftInput = {
  startDate: string;
  endDate: string;
  reason: string;
};

export type IdempotentQuestCommand = {
  fingerprint: string;
  requestKey: string;
};

export const EMPTY_QUEST_REVISION_DRAFT: QuestRevisionDraftInput = {
  startDate: "",
  endDate: "",
  reason: "",
};

const QUEST_REVISION_BLOCKER_LABELS: Record<string, string> = {
  QUEST_REVISION_WORKFLOW_DISABLED:
    "Future revision creation is disabled by the server rollout gate.",
  QUEST_TASK_V2_UNAVAILABLE:
    "Quest task-v2 must be enabled before this revision can publish.",
  QUEST_REVISION_PUBLISH_NOT_READY:
    "Publishing remains disabled until the server publication lock is ready.",
  QUEST_REVISION_PREFLIGHT_REQUIRED:
    "Publishing remains disabled until the server verifies the future window, source revision, offers, and campaign overlap.",
  QUEST_REVISION_WINDOW_INVALID:
    "Choose a valid future campaign window before publishing.",
  QUEST_REVISION_SOURCE_STALE:
    "The source Quest changed or its revision lineage is incomplete. Create a fresh revision.",
  QUEST_REVISION_OFFERS_UNAVAILABLE:
    "One or more brand tasks reference a missing, disabled, or unapproved offer.",
  QUEST_REVISION_WINDOW_OVERLAP:
    "This campaign window overlaps another published Quest.",
  QUEST_REVISION_NOT_DRAFT: "Only a future revision draft can be published.",
  QUEST_REVISION_TASKS_REQUIRED:
    "Add at least one enabled canonical Quest task.",
  QUEST_REVISION_REWARDS_REQUIRED: "Configure at least one rank reward.",
  QUEST_REVISION_MEDIA_REQUIRED:
    "Provide all four required Quest banner assets.",
  QUEST_REVISION_REFERRAL_SPLIT_UNEVEN:
    "Use an even number of points. An account + purchase referral splits its points in half, so an odd value cannot divide.",
  QUEST_REVISION_REFERRAL_CAP_REQUIRED: REFERRAL_CAP_REQUIRED_MESSAGE,
  QUEST_REVISION_REFERRAL_TASK_DUPLICATE: REFERRAL_TASK_DUPLICATE_MESSAGE,
  QUEST_REVISION_DECISION_REQUIRED:
    "Resolve the listed product decisions before publishing.",
};

/** Exported for QuestTable.referralCap.test.ts. */
export function revisionBlockerLabel(blocker: string): string {
  return QUEST_REVISION_BLOCKER_LABELS[blocker] ?? blocker;
}

export function questRevisionSourceId(quest: ResponseQuestDate): string | null {
  if (!quest.revision_of) return null;
  return typeof quest.revision_of === "string"
    ? quest.revision_of
    : quest.revision_of._id;
}

export function nextIdempotentQuestCommand(
  current: IdempotentQuestCommand | null,
  fingerprint: string,
  prefix: "quest-revision" | "quest-publish",
): IdempotentQuestCommand {
  if (current?.fingerprint === fingerprint) return current;
  return {
    fingerprint,
    requestKey: `${prefix}:${uniqueDraftId()}`,
  };
}

export function validateQuestRevisionDraft(
  draft: QuestRevisionDraftInput,
): string | null {
  const reason = draft.reason.trim();
  if (reason.length < 4) {
    return "Add a revision reason with at least 4 characters.";
  }
  if (!draft.startDate || !draft.endDate) {
    return "Choose a future start and end time in Bangkok time.";
  }
  const start = new Date(
    bangkokDateTimeInputToISOString(draft.startDate),
  ).getTime();
  const end = new Date(
    bangkokDateTimeInputToISOString(draft.endDate),
  ).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return "Choose valid revision dates.";
  }
  if (start <= Date.now()) {
    return "The revision start time must be in the future.";
  }
  if (end <= start) {
    return "The revision end time must be after its start time.";
  }
  return null;
}
