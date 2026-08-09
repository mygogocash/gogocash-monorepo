/**
 * Quest campaign authoring.
 *
 * Contract verified against apps/api/src/point (2026-08-09 investigation):
 *   POST  /point/create-quest              multipart, @Roles('superadmin')
 *   PATCH /point/admin-quest/:id/campaign  same shape minus _id
 *   GET   /point/admin-quest-capabilities  { revision_workflow_enabled,
 *                                            direct_create_enabled }
 *
 * WHY THE CAPABILITY PROBE IS NOT OPTIONAL
 *
 * When QUEST_REVISION_WORKFLOW_ENABLED is true the server refuses direct
 * creation with 409 QUEST_DIRECT_CREATE_DISABLED — which is the posture on
 * preview today. A create form rendered blind there is a form that always
 * fails. The screen asks first and says which path is available, rather than
 * discovering it on submit.
 *
 * Editing is NOT gated by that flag: the block only fires when `_id` is absent.
 */
import type { AdminApiClient } from "./client";
import {
  type AdminPickedImage,
  appendImagePart,
} from "@admin/media/adminMediaTypes";

/** Four required on create; the two `_right_` slots are optional. */
export const QUEST_BANNER_SLOTS = [
  "banner_en",
  "banner_th",
  "sub_banner_en",
  "sub_banner_th",
] as const;

export type QuestBannerSlot = (typeof QUEST_BANNER_SLOTS)[number];

export type QuestCapabilities = {
  revision_workflow_enabled: boolean;
  direct_create_enabled: boolean;
};

export async function fetchQuestCapabilities(
  client: AdminApiClient,
): Promise<QuestCapabilities> {
  const body = await client.request<Partial<QuestCapabilities>>(
    "/point/admin-quest-capabilities",
  );
  return {
    revision_workflow_enabled: body?.revision_workflow_enabled === true,
    // Default DENY. If the probe answers something unexpected, offering a
    // create form that will 409 is worse than offering none.
    direct_create_enabled: body?.direct_create_enabled === true,
  };
}

export type QuestCampaignInput = {
  /** Present for an edit; absent for a create. */
  questId?: string;
  requestKey: string;
  campaignRevision: number;
  configRevision: number;
  name?: string;
  startDate: string;
  endDate: string;
  facebookPage: string;
  facebookPost: string;
  line: string;
  banners: Partial<Record<QuestBannerSlot, AdminPickedImage>>;
};

export class InvalidQuestError extends Error {}

/**
 * `request_key` must be fresh per distinct payload and stable across retries of
 * the identical one — the server keys its durable media-write journal on it.
 * Deriving it from the payload (as the web does) gives both properties without
 * the caller having to think about it.
 */
export function questRequestKey(input: {
  questId?: string;
  startDate: string;
  endDate: string;
  bannerNames: readonly string[];
}): string {
  const parts = [
    input.questId ?? "new",
    input.startDate,
    input.endDate,
    ...input.bannerNames,
  ].join("|");
  let hash = 0;
  for (let i = 0; i < parts.length; i += 1) {
    hash = (hash * 31 + parts.charCodeAt(i)) | 0;
  }
  // The server's pattern requires 8+ chars from a restricted alphabet.
  return `quest:${Math.abs(hash).toString(36).padStart(8, "0")}`;
}

export function assertQuestCampaignValid(
  input: QuestCampaignInput,
  mode: "create" | "edit",
): void {
  if (!input.startDate.trim() || !input.endDate.trim()) {
    throw new InvalidQuestError("Both start and end dates are required.");
  }
  if (mode === "create") {
    // The server rejects a non-future start with 409 QUEST_TASK_CONFIG_FROZEN.
    // Caught here so the operator sees the reason, not a conflict code.
    if (new Date(input.startDate).getTime() <= Date.now()) {
      throw new InvalidQuestError("Start date must be in the future.");
    }
    const missing = QUEST_BANNER_SLOTS.filter((slot) => !input.banners[slot]);
    if (missing.length > 0) {
      throw new InvalidQuestError(
        `All four banners are required. Missing: ${missing.join(", ")}.`,
      );
    }
  }
}

function buildForm(
  input: QuestCampaignInput,
  mode: "create" | "edit",
): FormData {
  const form = new FormData();
  // _id only on the create route — it is what turns that call into an edit.
  // The PATCH route takes the id from the URL and rejects it in the body.
  if (mode === "create" && input.questId) form.append("_id", input.questId);
  form.append("request_key", input.requestKey);
  form.append("campaign_revision", String(input.campaignRevision));
  form.append("expected_config_revision", String(input.configRevision));
  // Omitted when blank, not sent as "": the API treats absent as
  // "leave the name alone".
  if (input.name?.trim()) form.append("name", input.name.trim());
  form.append("start_date", input.startDate);
  form.append("end_date", input.endDate);
  // These three are $set UNCONDITIONALLY by the server, so an edit must
  // round-trip the loaded values or it silently blanks them.
  form.append("facebook_page", input.facebookPage);
  form.append("facebook_post", input.facebookPost);
  form.append("line", input.line);

  for (const slot of QUEST_BANNER_SLOTS) {
    const image = input.banners[slot];
    if (image) appendImagePart(form, slot, image);
  }
  return form;
}

export async function createQuestCampaign(
  client: AdminApiClient,
  input: QuestCampaignInput,
): Promise<unknown> {
  assertQuestCampaignValid(input, "create");
  return client.request("/point/create-quest", {
    method: "POST",
    body: buildForm(input, "create"),
  });
}

export async function updateQuestCampaign(
  client: AdminApiClient,
  questId: string,
  input: QuestCampaignInput,
): Promise<unknown> {
  assertQuestCampaignValid(input, "edit");
  return client.request(
    `/point/admin-quest/${encodeURIComponent(questId)}/campaign`,
    { method: "PATCH", body: buildForm(input, "edit") },
  );
}

export function describeQuestCampaign(
  input: { name?: string; startDate: string; endDate: string },
  mode: "create" | "edit",
): { effect: string; consequences: string[] } {
  const label = input.name?.trim() || "this quest";
  if (mode === "create") {
    return {
      effect: `Create quest ${label}, running ${input.startDate} to ${input.endDate}`,
      consequences: [
        "Tasks and rewards are configured separately — this creates the campaign only.",
      ],
    };
  }
  return {
    effect: `Update ${label}'s campaign to run ${input.startDate} to ${input.endDate}`,
    consequences: [
      // The economic-change fence is the one that surprises people.
      "Changing dates or social links is refused once the quest has started.",
      "Banners you did not replace are left as they are.",
    ],
  };
}
