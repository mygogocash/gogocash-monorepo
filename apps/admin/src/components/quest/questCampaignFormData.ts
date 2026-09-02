import {
  QUEST_BANNER_FIELDS,
  type CampaignBannerDraftKey,
} from "./questBannerFields";

/**
 * One pending file per banner slot, keyed by the same closed union the editor
 * renders from. Deriving it means a slot added to the registry surfaces as a
 * compile error here rather than as a field the form quietly never carries.
 */
export type QuestCampaignBannerDraft = Record<
  CampaignBannerDraftKey,
  File | null
>;

export type QuestCampaignFormInput = QuestCampaignBannerDraft & {
  requestKey: string;
  campaignRevision: number;
  configRevision: number;
  questId?: string | null;
  /** Operator label, e.g. "GGQ August 2026". Never shown to customers. */
  name?: string;
  startDate: string;
  endDate: string;
  facebookPage: string;
  facebookPost: string;
  line: string;
  /**
   * What KIND of campaign this is. Only meaningful when CREATING — the server
   * fixes the kind at creation, because relabelling a live GGQ as a sponsor
   * quest would exempt it from the one-at-a-time window rule.
   */
  questType?: "ggq" | "sponsor";
  /** One line for the customer's quest card, per language. */
  descriptionEn?: string;
  descriptionTh?: string;
};

export type QuestCampaignRequest = {
  fingerprint: string;
  requestKey: string;
};

/** The non-image half of the campaign form. */
export type QuestCampaignTextDraft = {
  startDate: string;
  endDate: string;
  facebookPage: string;
  facebookPost: string;
  line: string;
};

export type QuestCampaignDraft = QuestCampaignTextDraft &
  QuestCampaignBannerDraft;

/**
 * The payload for saving banners without saving the rest of the campaign:
 * images from the draft, everything else from the saved quest.
 *
 * There is no banner-only endpoint to post to, and there cannot easily be one —
 * `questPatch` unconditionally `$set`s `start_date`, `end_date`,
 * `facebook_page`, `facebook_post` and `line` on every campaign write. So a
 * banner save must carry those fields regardless; the only question is whose
 * values it carries. Taking them from the baseline means they round-trip
 * unchanged, and an operator who edited the schedule but only pressed "Save
 * banners" does not silently commit that edit too.
 */
export function bannerOnlyCampaignInput(
  baseline: QuestCampaignDraft,
  draft: QuestCampaignBannerDraft,
): QuestCampaignDraft {
  return {
    startDate: baseline.startDate,
    endDate: baseline.endDate,
    facebookPage: baseline.facebookPage,
    facebookPost: baseline.facebookPost,
    line: baseline.line,
    bannerEn: draft.bannerEn,
    bannerTh: draft.bannerTh,
    subBannerEn: draft.subBannerEn,
    subBannerTh: draft.subBannerTh,
    subBannerRightEn: draft.subBannerRightEn,
    subBannerRightTh: draft.subBannerRightTh,
    cardBannerEn: draft.cardBannerEn,
    cardBannerTh: draft.cardBannerTh,
  };
}

/**
 * Every slot with no pending file, for resetting a draft once a save has
 * consumed the picked images.
 *
 * A caller spreading its own `{ bannerEn: null, ... }` over the draft would
 * compile fine after a slot is added to the registry — the spread already
 * carries the new key — and would silently leave that slot's file selected.
 * Deriving the reset means it covers whatever the registry holds.
 */
export function clearedQuestBanners(): QuestCampaignBannerDraft {
  return Object.fromEntries(
    QUEST_BANNER_FIELDS.map(({ draftKey }) => [draftKey, null]),
  ) as QuestCampaignBannerDraft;
}

/** Whether any slot holds a newly picked image, i.e. there is anything to save. */
export function hasPendingQuestBanner(
  draft: QuestCampaignBannerDraft,
): boolean {
  return QUEST_BANNER_FIELDS.some(({ draftKey }) =>
    isBrowserFile(draft[draftKey]),
  );
}

function isBrowserFile(value: unknown): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

/**
 * Normalize free-text campaign fields (facebook_page/facebook_post/line).
 *
 * Older saves persisted the literal strings "undefined"/"null" (from
 * `String(undefined)` on an empty field). Those flowed back into the editor and
 * re-saved, so the fields showed "undefined". Treat the sentinels — and any
 * non-string / whitespace-only value — as empty, both on load and on save.
 */
export function sanitizeQuestCampaignText(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed === "undefined" || trimmed === "null" ? "" : trimmed;
}

/**
 * Gates quest creation. Only the required slots count — adding the optional
 * right sub banner here would block every create until it is uploaded.
 */
export function hasCompleteQuestBannerSet(
  draft: QuestCampaignBannerDraft,
): boolean {
  return QUEST_BANNER_FIELDS.filter(({ required }) => required).every(
    ({ draftKey }) => isBrowserFile(draft[draftKey]),
  );
}

/** The saved artwork URLs a quest response carries for its required slots. */
export type QuestSavedBannerUrls = {
  banner_en?: string | null;
  banner_th?: string | null;
  sub_banner_en?: string | null;
  sub_banner_th?: string | null;
};

/**
 * Whether each required banner slot will hold artwork once this draft saves —
 * an image already on the quest, or a file picked to replace it.
 *
 * `hasCompleteQuestBannerSet` above asks a different question: has the operator
 * selected files in this session. That is the right question while creating and
 * the wrong one the moment a quest exists, because someone editing June's dates
 * has picked nothing and would read as having no artwork at all. The editor
 * used to dodge that by passing a hardcoded `true` for every slot on edit,
 * which meant step 1 reported artwork it had never looked at: GGQ June 2026
 * reads "Dates and artwork set" with four empty slots underneath it.
 *
 * A blank or whitespace-only URL is absence. The API returns "" for an unset
 * slot rather than omitting the key, so a truthiness check alone would count
 * the empty string as an image.
 */
export function questRequiredBannerPresence(
  saved: QuestSavedBannerUrls | null | undefined,
  draft: QuestCampaignBannerDraft,
): {
  mainEn: boolean;
  mainTh: boolean;
  subLeftEn: boolean;
  subLeftTh: boolean;
} {
  const present = (
    url: string | null | undefined,
    draftKey: CampaignBannerDraftKey,
  ): boolean =>
    Boolean(url && url.trim().length > 0) || isBrowserFile(draft[draftKey]);

  return {
    mainEn: present(saved?.banner_en, "bannerEn"),
    mainTh: present(saved?.banner_th, "bannerTh"),
    subLeftEn: present(saved?.sub_banner_en, "subBannerEn"),
    subLeftTh: present(saved?.sub_banner_th, "subBannerTh"),
  };
}

/**
 * A new campaign must open in the future. The API freezes task and reward
 * economics the moment a quest starts, so a campaign created on or after its
 * own start time commits its banners and then loses its tasks and rewards to
 * the freeze. Mirrors the rule the revision editor already enforces.
 */
export function validateQuestCreateSchedule(
  startIso: string,
  endIso: string,
  now: Date = new Date(),
): string | null {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return "Choose a valid quest start and end time.";
  }
  if (start <= now.getTime()) {
    return "The quest start time must be in the future. Tasks and rewards cannot be configured once the campaign has started.";
  }
  if (end <= start) {
    return "The quest end time must be after its start time.";
  }
  return null;
}

export function questCampaignFingerprint(
  input: Omit<QuestCampaignFormInput, "requestKey">,
): string {
  const files = Object.fromEntries(
    QUEST_BANNER_FIELDS.map(({ draftKey, slotKey }) => {
      const value = input[draftKey];
      return [
        slotKey,
        isBrowserFile(value)
          ? {
              name: value.name,
              size: value.size,
              type: value.type,
              lastModified: value.lastModified,
            }
          : value === null
            ? null
            : "invalid",
      ];
    }),
  );
  return JSON.stringify({
    questId: input.questId ?? null,
    campaignRevision: input.campaignRevision,
    configRevision: input.configRevision,
    // Without this a rename-only save reuses the previous request key and the
    // API discards it as a replay.
    name: input.name?.trim() ?? "",
    startDate: input.startDate,
    endDate: input.endDate,
    facebookPage: input.facebookPage,
    facebookPost: input.facebookPost,
    line: input.line,
    // Omitted for GGQ, so the fingerprint of every existing quest is untouched
    // by the field's arrival.
    ...(input.questType === "sponsor" ? { questType: "sponsor" } : {}),
    descriptionEn: input.descriptionEn ?? "",
    descriptionTh: input.descriptionTh ?? "",
    files,
  });
}

export function nextQuestCampaignRequest(
  current: QuestCampaignRequest | null,
  fingerprint: string,
  createId: () => string = () => globalThis.crypto.randomUUID(),
): QuestCampaignRequest {
  if (current?.fingerprint === fingerprint) return current;
  return {
    fingerprint,
    requestKey: `quest-media:${createId()}`,
  };
}

export function buildQuestCampaignFormData(
  input: QuestCampaignFormInput,
): FormData {
  const form = new FormData();
  if (input.questId) form.append("_id", input.questId);
  form.append("request_key", input.requestKey);
  form.append("campaign_revision", String(input.campaignRevision));
  form.append("expected_config_revision", String(input.configRevision));
  // Left off entirely when blank rather than sent as "", so the API's
  // `!== undefined` guard treats "no opinion" as "leave the name alone".
  const name = input.name?.trim();
  if (name) form.append("name", name);
  form.append("start_date", input.startDate);
  form.append("end_date", input.endDate);
  // Sent only for a sponsor quest. Absent already means GGQ on the server, so
  // sending "ggq" explicitly would change the replay identity of every
  // ordinary create and buy nothing.
  if (input.questType === "sponsor") form.append("quest_type", "sponsor");
  // `!== undefined` and not a truthiness check: an empty string is the
  // operator clearing the box, and dropping it would make the description
  // impossible to remove once set.
  if (input.descriptionEn !== undefined)
    form.append("description_en", input.descriptionEn);
  if (input.descriptionTh !== undefined)
    form.append("description_th", input.descriptionTh);
  form.append("facebook_page", sanitizeQuestCampaignText(input.facebookPage));
  form.append("facebook_post", sanitizeQuestCampaignText(input.facebookPost));
  form.append("line", sanitizeQuestCampaignText(input.line));

  for (const { draftKey, slotKey, label } of QUEST_BANNER_FIELDS) {
    const value = input[draftKey];
    if (value === null) continue;
    if (!isBrowserFile(value)) {
      throw new Error(`${label} must be a newly selected image file.`);
    }
    form.append(slotKey, value);
  }
  return form;
}
