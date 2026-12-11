import {
  clearedQuestBanners,
  hasPendingQuestBanner,
  sanitizeQuestCampaignText,
  type QuestCampaignBannerDraft,
  type QuestCampaignFormInput,
} from "@/components/quest/questCampaignFormData";
import { QUEST_BANNER_FIELDS } from "@/components/quest/questBannerFields";
import {
  bangkokDateTimeInputToISOString,
  toBangkokDateTimeInput,
} from "@/components/quest/questDateTime";
import { serverLength } from "../ui/serverLength";
import type {
  QuestMutationCapabilities,
  ResponseQuestDate,
} from "@/types/quest";

/** The API's limits (`UpdateQuestCampaignDto`): name 120, each card line 160. */
export const QUEST_NAME_MAX = 120;
export const CARD_LINE_MAX = 160;

/**
 * The General step of Edit quest: what `PATCH /point/admin-quest/:id/campaign`
 * saves. Dates are Bangkok `datetime-local` values. A banner is a newly picked
 * file, or null to keep the stored picture.
 */
export type EditQuestGeneral = {
  name: string;
  cardTh: string;
  cardEn: string;
  startDate: string;
  endDate: string;
  facebookPage: string;
  facebookPost: string;
  line: string;
  banners: QuestCampaignBannerDraft;
};

/** The quest as stored, read into the step's fields (as the classic editor's `makeCampaignDraft`). */
export function generalFromQuest(quest: ResponseQuestDate): EditQuestGeneral {
  return {
    name: quest.name ?? "",
    cardTh: quest.description_th ?? "",
    cardEn: quest.description_en ?? "",
    startDate: toBangkokDateTimeInput(quest.start_date),
    endDate: toBangkokDateTimeInput(quest.end_date),
    facebookPage: sanitizeQuestCampaignText(quest.facebook_page),
    facebookPost: sanitizeQuestCampaignText(quest.facebook_post),
    line: sanitizeQuestCampaignText(quest.line),
    banners: clearedQuestBanners(),
  };
}

const TEXT_KEYS = [
  "name",
  "cardTh",
  "cardEn",
  "startDate",
  "endDate",
  "facebookPage",
  "facebookPost",
  "line",
] as const satisfies readonly (keyof EditQuestGeneral)[];

/** True when the draft's words and dates differ from the stored quest. */
function generalTextChanged(
  draft: EditQuestGeneral,
  quest: ResponseQuestDate,
): boolean {
  const base = generalFromQuest(quest);
  return TEXT_KEYS.some((key) => draft[key] !== base[key]);
}

const SCHEDULE_FIELDS = [
  "startDate",
  "endDate",
  "facebookPage",
  "facebookPost",
  "line",
] as const;

/** True when the draft changes a date or a share link (locked once it starts). */
export function generalScheduleChanged(
  draft: EditQuestGeneral,
  quest: ResponseQuestDate,
): boolean {
  const stored = generalFromQuest(quest);
  // As the save sends it: "null" or "undefined" typed in a link goes as an
  // empty link, so it is no change to a stored empty one (#7485 review).
  return SCHEDULE_FIELDS.some(
    (field) =>
      sanitizeQuestCampaignText(draft[field]) !==
      sanitizeQuestCampaignText(stored[field]),
  );
}

/** The draft with the dates and share links put back as stored. */
export function withStoredSchedule(
  draft: EditQuestGeneral,
  quest: ResponseQuestDate,
): EditQuestGeneral {
  const stored = generalFromQuest(quest);
  const next = { ...draft };
  for (const field of SCHEDULE_FIELDS) next[field] = stored[field];
  return next;
}

/** True when the draft differs from the quest it was opened from. */
export function generalChanged(
  draft: EditQuestGeneral,
  quest: ResponseQuestDate,
): boolean {
  return (
    generalTextChanged(draft, quest) || hasPendingQuestBanner(draft.banners)
  );
}

/**
 * True when a save stored the quest after `base` was read: a revision went
 * up. An older copy (a list read that began before the save) never counts,
 * so it cannot pull the fields back to what was there before.
 */
export function questMoved(
  base: ResponseQuestDate,
  latest: ResponseQuestDate,
): boolean {
  return (
    (latest.campaign_revision ?? 0) > (base.campaign_revision ?? 0) ||
    (latest.config_revision ?? 0) > (base.config_revision ?? 0)
  );
}

/**
 * True when the quest's settings revision moved past the base. A Tasks or
 * Rewards save checks only this revision, so a General save that moved the
 * campaign revision alone leaves it refused the same way (#7485 review).
 */
export function configMoved(
  base: ResponseQuestDate,
  latest: ResponseQuestDate,
): boolean {
  return (latest.config_revision ?? 0) > (base.config_revision ?? 0);
}

/**
 * True when a read has moved past the copy a General save was refused on
 * (409 `QUEST_CONFIG_REVISION_CONFLICT`), so a Save from it can pass. The
 * API (`PointService`) sends that code from two checks: a date or share-link
 * change on an older `config_revision`, and, for any other save, the campaign
 * write's own revision match (a schedule save that fails that match gets
 * `QUEST_TASK_CONFIG_FROZEN` instead). So a schedule save waits for the
 * config revision to move; any other save waits for either revision
 * (CodeRabbit on #7485).
 */
export function refusedCopyPassed(
  sent: { base: ResponseQuestDate; draft: EditQuestGeneral },
  latest: ResponseQuestDate,
): boolean {
  return generalScheduleChanged(sent.draft, sent.base)
    ? configMoved(sent.base, latest)
    : questMoved(sent.base, latest);
}

/** True when any stored picture differs between the two copies. */
function picturesMoved(
  base: ResponseQuestDate,
  latest: ResponseQuestDate,
): boolean {
  return QUEST_BANNER_FIELDS.some(
    (field) => (base[field.slotKey] ?? "") !== (latest[field.slotKey] ?? ""),
  );
}

/**
 * True when this step's own fields (words, dates or stored pictures) differ
 * between the two copies. Another step's save (Rewards, Tasks) moves only the
 * revisions.
 */
export function generalFieldsMoved(
  base: ResponseQuestDate,
  latest: ResponseQuestDate,
): boolean {
  return (
    generalTextChanged(generalFromQuest(base), latest) ||
    storedDatesMoved(base, latest) ||
    picturesMoved(base, latest)
  );
}

/** A stored date as an instant, so "…:00Z" and "…:00.000Z" are the same. */
function instantOf(value: unknown): string {
  const text =
    value instanceof Date ? value.toISOString() : String(value ?? "");
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? String(ms) : text;
}

/**
 * True when a stored start or end instant differs. The boxes show minutes,
 * so a move within the minute (17:00:00 to 17:00:30) changes no box, yet a
 * save from the older copy would write the older instant back
 * (CodeRabbit on #7484).
 */
function storedDatesMoved(
  base: ResponseQuestDate,
  latest: ResponseQuestDate,
): boolean {
  return (
    instantOf(base.start_date) !== instantOf(latest.start_date) ||
    instantOf(base.end_date) !== instantOf(latest.end_date)
  );
}

/**
 * What a read made after an unclear save says about it: `notSaved` when this
 * step's fields (words, dates and stored pictures) have not moved since the
 * save's base; `saved` when they moved, hold exactly the words and dates
 * sent and the save carried no picture; `unsure` when it also carried
 * pictures and each slot now holds a new address, which cannot say whose;
 * `other` when they moved to something else, so someone else saved (perhaps
 * as well).
 */
export function generalOutcome(
  sent: { base: ResponseQuestDate; draft: EditQuestGeneral },
  latest: ResponseQuestDate,
): "notSaved" | "saved" | "unsure" | "other" {
  if (
    !questMoved(sent.base, latest) ||
    !generalFieldsMoved(sent.base, latest)
  ) {
    return "notSaved";
  }
  if (generalTextChanged(sent.draft, latest)) return "other";
  // A picture is stored under a new address, so a picked file that left its
  // slot as it was did not go through, whatever else moved.
  const picked = QUEST_BANNER_FIELDS.filter(
    (field) => sent.draft.banners[field.draftKey] instanceof File,
  );
  const pictureKept = picked.some(
    (field) =>
      (sent.base[field.slotKey] ?? "") === (latest[field.slotKey] ?? ""),
  );
  if (pictureKept) return "other";
  // A new address proves a picture landed, not whose it is: another admin
  // may have saved that slot first (#7484 review).
  return picked.length > 0 ? "unsure" : "saved";
}

export type GeneralField =
  "name" | "cardTh" | "cardEn" | "startDate" | "endDate";

/** Problems the page can see before sending; the API still checks everything. */
export function generalProblems(
  draft: EditQuestGeneral,
  base: ResponseQuestDate,
): { field: GeneralField; message: string }[] {
  const problems: { field: GeneralField; message: string }[] = [];
  if (!draft.name.trim() && base.name?.trim()) {
    // A blank name is sent as no name, which the API reads as "leave it":
    // clearing it would save nothing and still look saved.
    problems.push({
      field: "name",
      message: "Enter a name. A quest's name can be changed, not removed.",
    });
  } else if (serverLength(draft.name.trim()) > QUEST_NAME_MAX) {
    problems.push({
      field: "name",
      message: `The name is ${QUEST_NAME_MAX} characters at most.`,
    });
  }
  // Counted as the API's `@MaxLength(160)` counts: each Thai mark is one.
  for (const [field, language] of [
    ["cardTh", "Thai"],
    ["cardEn", "English"],
  ] as const) {
    if (serverLength(draft[field]) > CARD_LINE_MAX) {
      problems.push({
        field,
        message: `The ${language} card line is ${CARD_LINE_MAX} characters at most, each Thai mark counted.`,
      });
    }
  }
  const start = Date.parse(bangkokDateTimeInputToISOString(draft.startDate));
  const end = Date.parse(bangkokDateTimeInputToISOString(draft.endDate));
  if (!Number.isFinite(start)) {
    problems.push({ field: "startDate", message: "Choose a start time." });
  } else if (!Number.isFinite(end)) {
    problems.push({ field: "endDate", message: "Choose an end time." });
  } else if (end <= start) {
    problems.push({
      field: "endDate",
      message: "The end time must be after the start time.",
    });
  }
  return problems;
}

/**
 * The instant a save sends for a date box. A box left as read sends the
 * stored instant exactly: the box shows whole minutes, and a stored start
 * with seconds sent back rounded is a schedule change to the API
 * (`PointService` compares instants), so a name-only save would need the
 * schedule unlocked and its refusal would read as a name conflict
 * (CodeRabbit on #7485).
 */
function sentInstant(box: string, stored: string | Date | undefined): string {
  if (stored !== undefined && box === toBangkokDateTimeInput(stored)) {
    const instant = new Date(stored);
    if (!Number.isNaN(instant.getTime())) return instant.toISOString();
  }
  return bangkokDateTimeInputToISOString(box);
}

/**
 * The campaign save, built on the revisions of the quest the edit started
 * from, so the API refuses it (409) when someone saved in between rather
 * than writing over their change.
 */
export function generalCampaignInput(
  base: ResponseQuestDate,
  draft: EditQuestGeneral,
): Omit<QuestCampaignFormInput, "requestKey"> {
  return {
    questId: base._id,
    campaignRevision: base.campaign_revision ?? 0,
    configRevision: base.config_revision ?? 0,
    name: draft.name.trim(),
    startDate: sentInstant(draft.startDate, base.start_date),
    endDate: sentInstant(draft.endDate, base.end_date),
    questType: base.quest_type === "sponsor" ? "sponsor" : "ggq",
    descriptionEn: draft.cardEn,
    descriptionTh: draft.cardTh,
    facebookPage: draft.facebookPage,
    facebookPost: draft.facebookPost,
    line: draft.line,
    ...draft.banners,
  };
}

/**
 * What the quest's own capabilities let this step change. With no answer
 * (an older server, or the read failed) nothing is editable: the API would
 * refuse what the page cannot vouch for.
 */
export type GeneralLocks = {
  /** Dates and share links (`can_edit_campaign_economics`). */
  schedule: boolean;
  /** Pictures (`can_edit_presentation`). */
  pictures: boolean;
};

export function generalLocks(
  capabilities: QuestMutationCapabilities | null | undefined,
): GeneralLocks {
  return {
    schedule: capabilities?.can_edit_campaign_economics !== true,
    pictures: capabilities?.can_edit_presentation !== true,
  };
}

export function kindWords(quest: ResponseQuestDate): string {
  return quest.quest_type === "sponsor" ? "Sponsor quest" : "GoGoQuest monthly";
}

export function savedWords(quest: ResponseQuestDate): string {
  const name = quest.name?.trim() || "The quest";
  return `${name} is saved. The card, dates and pictures show in the app as saved.`;
}
