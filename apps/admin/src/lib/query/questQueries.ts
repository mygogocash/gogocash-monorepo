import apiClient from "@/lib/api";
import client from "@/lib/axios/client";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import type {
  CreateQuestRevisionPayload,
  PublishQuestRevisionPayload,
  PublishQuestRevisionResponse,
  QuestEffectiveTasksResponse,
  QuestLeaderboardResponse,
  QuestManagementCapabilities,
  QuestRevisionResponse,
  QuestRewardSavePayload,
  QuestTaskConfigSavePayload,
  QuestTaskDeeplinkSummaryResponse,
  QuestReferralEarningsResponse,
  QuestTaskInsightsResponse,
  ResponseQuestDate,
} from "@/types/quest";

export const questListQueryKey = ["quest", "list"] as const;
export const questManagementCapabilitiesQueryKey = [
  "quest",
  "management-capabilities",
] as const;
export const questTaskDeeplinkSummaryQueryKey = (questId: string) =>
  ["quest", questId, "task-deeplinks"] as const;
export const questTaskInsightsQueryKey = (questId: string) =>
  ["quest", questId, "task-insights"] as const;
export const questReferralEarningsQueryKey = (questId: string) =>
  ["quest", questId, "referral-earnings"] as const;
export const questLeaderboardQueryKey = (questId: string) =>
  ["quest", questId, "leaderboard"] as const;
/** #4068: one member's row. It begins with the board's own key, so a board refresh reaches it. */
export const questMemberLeaderboardQueryKey = (
  questId: string,
  userId: string,
) => ["quest", questId, "leaderboard", "member", userId] as const;
export const questEffectiveTasksQueryKey = (questId: string) =>
  ["quest", questId, "effective-tasks"] as const;

export async function fetchAdminQuests(): Promise<ResponseQuestDate[]> {
  const { data } = await client.get<ResponseQuestDate[]>(
    "/point/admin-get-quest",
  );
  return data;
}

export async function fetchQuestManagementCapabilities(): Promise<QuestManagementCapabilities> {
  const { data } = await client.get<QuestManagementCapabilities>(
    "/point/admin-quest-capabilities",
  );
  return data;
}

export async function saveQuestCampaign(
  formData: FormData,
): Promise<ResponseQuestDate> {
  const questId = formData.get("_id");
  if (typeof questId === "string" && questId.trim()) {
    // The quest id belongs in the route contract for edits. Keeping it out of
    // the body also lets the API reject all unknown multipart fields.
    formData.delete("_id");
    const { data } = await client.patch<ResponseQuestDate>(
      `/point/admin-quest/${encodeURIComponent(questId.trim())}/campaign`,
      formData,
      multipartPostConfig(),
    );
    return data;
  }
  const { data } = await client.post<ResponseQuestDate>(
    "/point/create-quest",
    formData,
    multipartPostConfig(),
  );
  return data;
}

export async function saveQuestTasks(
  questId: string,
  payload: QuestTaskConfigSavePayload,
): Promise<ResponseQuestDate> {
  const { data } = await client.patch<ResponseQuestDate>(
    `/point/admin-quest/${questId}/tasks`,
    payload,
  );
  return data;
}

export async function saveQuestRewards(
  questId: string,
  payload: QuestRewardSavePayload,
): Promise<ResponseQuestDate> {
  const { data } = await client.patch<ResponseQuestDate>(
    `/point/admin-quest/${questId}/rewards`,
    payload,
  );
  return data;
}

export async function fetchQuestLeaderboard(
  questId: string,
): Promise<QuestLeaderboardResponse> {
  const { data } = await client.get<QuestLeaderboardResponse>(
    `/point/admin-quest/${questId}/leaderboard`,
  );
  return data;
}

/**
 * #4068, one member's row. The API ranks the whole board, then keeps only that
 * member's row (#3533), so the caller matches the row by user_id, never by
 * position.
 */
export async function fetchQuestMemberLeaderboard(
  questId: string,
  userId: string,
): Promise<QuestLeaderboardResponse> {
  const { data } = await client.get<QuestLeaderboardResponse>(
    `/point/admin-quest/${encodeURIComponent(questId)}/leaderboard`,
    { params: { userId } },
  );
  return data;
}

export async function distributeQuestRank(
  body: {
    quest_id: string;
    rank: number;
    user: string;
    expected_amount: number;
    expected_currency: string;
    reason: string;
  },
  idempotencyKey: string,
  expectedAdminId: string,
): Promise<unknown> {
  return apiClient.distributeQuestRank(body, idempotencyKey, expectedAdminId);
}

export async function fetchQuestEffectiveTasks(
  questId: string,
): Promise<QuestEffectiveTasksResponse> {
  const { data } = await client.get<QuestEffectiveTasksResponse>(
    `/point/admin-quest/${questId}/effective-tasks`,
  );
  return data;
}

export async function fetchQuestTaskDeeplinkSummary(
  questId: string,
): Promise<QuestTaskDeeplinkSummaryResponse> {
  const { data } = await client.get<QuestTaskDeeplinkSummaryResponse>(
    `/point/admin-quest/${questId}/task-deeplinks`,
  );
  return data;
}

export async function fetchQuestTaskInsights(
  questId: string,
  range?: { from?: string; to?: string },
): Promise<QuestTaskInsightsResponse> {
  const { data } = await client.get<QuestTaskInsightsResponse>(
    `/point/quest-tasks/${encodeURIComponent(questId)}/insights`,
    {
      params: {
        ...(range?.from ? { from: range.from } : {}),
        ...(range?.to ? { to: range.to } : {}),
      },
    },
  );
  return data;
}

export async function createQuestRevision(
  questId: string,
  payload: CreateQuestRevisionPayload,
): Promise<QuestRevisionResponse> {
  const { data } = await client.post<QuestRevisionResponse>(
    `/point/admin-quest/${questId}/revisions`,
    payload,
  );
  return data;
}

export async function publishQuestRevision(
  questId: string,
  payload: PublishQuestRevisionPayload,
): Promise<PublishQuestRevisionResponse> {
  const { data } = await client.post<PublishQuestRevisionResponse>(
    `/point/admin-quest/${questId}/publish`,
    payload,
  );
  return data;
}

/** #2586 — a quest's referral rules and who earned what under them. */
export async function fetchQuestReferralEarnings(
  questId: string,
): Promise<QuestReferralEarningsResponse> {
  const { data } = await client.get<QuestReferralEarningsResponse>(
    `/point/quest-tasks/${encodeURIComponent(questId)}/referral-earnings`,
  );
  return data;
}
