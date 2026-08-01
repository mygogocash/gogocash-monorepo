export type QuestCampaignBannerDraft = {
  bannerEn: File | null;
  bannerTh: File | null;
  subBannerEn: File | null;
  subBannerTh: File | null;
  subBannerRightEn: File | null;
  subBannerRightTh: File | null;
};

export type QuestCampaignFormInput = QuestCampaignBannerDraft & {
  requestKey: string;
  campaignRevision: number;
  configRevision: number;
  questId?: string | null;
  startDate: string;
  endDate: string;
  facebookPage: string;
  facebookPost: string;
  line: string;
};

export type QuestCampaignRequest = {
  fingerprint: string;
  requestKey: string;
};

/**
 * Mirrors QUEST_MEDIA_SLOTS in @gogocash/contracts, keyed by the camelCase
 * draft field. `required` is per-slot: the right-hand sub banner is optional,
 * so a create is not blocked on it and existing quests stay editable.
 */
const BANNER_FIELDS = [
  {
    draftKey: "bannerEn",
    formKey: "banner_en",
    label: "Banner EN",
    required: true,
  },
  {
    draftKey: "bannerTh",
    formKey: "banner_th",
    label: "Banner TH",
    required: true,
  },
  {
    draftKey: "subBannerEn",
    formKey: "sub_banner_en",
    label: "Sub banner EN",
    required: true,
  },
  {
    draftKey: "subBannerTh",
    formKey: "sub_banner_th",
    label: "Sub banner TH",
    required: true,
  },
  {
    draftKey: "subBannerRightEn",
    formKey: "sub_banner_right_en",
    label: "Sub banner right EN",
    required: false,
  },
  {
    draftKey: "subBannerRightTh",
    formKey: "sub_banner_right_th",
    label: "Sub banner right TH",
    required: false,
  },
] as const;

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
  return BANNER_FIELDS.filter(({ required }) => required).every(({ draftKey }) =>
    isBrowserFile(draft[draftKey]),
  );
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
    BANNER_FIELDS.map(({ draftKey, formKey }) => {
      const value = input[draftKey];
      return [
        formKey,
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
    startDate: input.startDate,
    endDate: input.endDate,
    facebookPage: input.facebookPage,
    facebookPost: input.facebookPost,
    line: input.line,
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
  form.append("start_date", input.startDate);
  form.append("end_date", input.endDate);
  form.append("facebook_page", sanitizeQuestCampaignText(input.facebookPage));
  form.append("facebook_post", sanitizeQuestCampaignText(input.facebookPost));
  form.append("line", sanitizeQuestCampaignText(input.line));

  for (const { draftKey, formKey, label } of BANNER_FIELDS) {
    const value = input[draftKey];
    if (value === null) continue;
    if (!isBrowserFile(value)) {
      throw new Error(`${label} must be a newly selected image file.`);
    }
    form.append(formKey, value);
  }
  return form;
}
