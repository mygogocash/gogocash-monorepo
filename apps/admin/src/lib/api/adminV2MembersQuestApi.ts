import client from "@/lib/axios/client";
import {
  ADMIN_V2_MEMBER_DELETION_PATH,
  ADMIN_V2_POINT_GRANT_PATH,
  ADMIN_V2_POINT_GRANTS_KEY_HEADER,
  ADMIN_V2_POINT_GRANTS_PATH,
  ADMIN_V2_QUEST_PRIZE_ACTOR_HEADER,
  ADMIN_V2_QUEST_PRIZE_KEY_HEADER,
  ADMIN_V2_QUEST_PRIZE_PATH,
  ADMIN_V2_GOGOPASS_MEMBERS_PATH,
  ADMIN_V2_GOGOPASS_PATH,
  adminV2GoGoPassMemberPath,
  adminV2MemberSignInsPath,
  adminV2MembershipTierPath,
  adminV2PointGrantApprovePath,
  adminV2PointGrantCancelPath,
  adminV2ScoreHistoryPath,
} from "@gogocash/contracts";
import type {
  AdminV2GoGoPassMemberResponse,
  AdminV2GoGoPassMembersQuery,
  AdminV2GoGoPassMembersResponse,
  AdminV2GoGoPassSummaryResponse,
  AdminV2MemberDeletionRequest,
  AdminV2MemberDeletionResponse,
  AdminV2MemberSignInsQuery,
  AdminV2MemberSignInsResponse,
  AdminV2MembershipTierDeleteResponse,
  AdminV2PointGrantAskRequest,
  AdminV2PointGrantAskResponse,
  AdminV2PointGrantCancelRequest,
  AdminV2PointGrantOutcomeResponse,
  AdminV2PointGrantRequest,
  AdminV2PointGrantResponse,
  AdminV2PointGrantsQuery,
  AdminV2PointGrantsResponse,
  AdminV2QuestPrizeRequest,
  AdminV2QuestPrizeResponse,
  AdminV2ScoreHistoryQuery,
  AdminV2ScoreHistoryResponse,
} from "@gogocash/contracts";

/**
 * Admin redesign v2, Phase 5 (#4379): typed calls for the routes in
 * `packages/contracts/src/admin-v2-members-quest.ts`. Mock mode answers from
 * `@/lib/mockAdminV2MembersQuest`.
 */

export async function getScoreHistory(
  userId: string,
  query: AdminV2ScoreHistoryQuery = {},
): Promise<AdminV2ScoreHistoryResponse> {
  const { data } = await client.get<AdminV2ScoreHistoryResponse>(
    adminV2ScoreHistoryPath(userId),
    { params: query },
  );
  return data;
}

export async function getMemberSignIns(
  userId: string,
  query: AdminV2MemberSignInsQuery = {},
): Promise<AdminV2MemberSignInsResponse> {
  const { data } = await client.get<AdminV2MemberSignInsResponse>(
    adminV2MemberSignInsPath(userId),
    { params: query },
  );
  return data;
}

export async function removeMembershipTier(
  tierId: string,
): Promise<AdminV2MembershipTierDeleteResponse> {
  const { data } = await client.delete<AdminV2MembershipTierDeleteResponse>(
    adminV2MembershipTierPath(tierId),
  );
  return data;
}

/** Without a key the API refuses the same grant twice; with one it replays it. */
export async function grantPoints(
  body: AdminV2PointGrantRequest,
  idempotencyKey?: string,
): Promise<AdminV2PointGrantResponse> {
  const { data } = idempotencyKey
    ? await client.post<AdminV2PointGrantResponse>(
        ADMIN_V2_POINT_GRANT_PATH,
        body,
        { headers: { "Idempotency-Key": idempotencyKey } },
      )
    : await client.post<AdminV2PointGrantResponse>(
        ADMIN_V2_POINT_GRANT_PATH,
        body,
      );
  return data;
}

/**
 * Starts the member's own 30-day deletion (Super Admin only). Asking again
 * never moves the date: read `status`, only `scheduled` started one.
 */
export async function deleteMemberPersonalData(
  userId: string,
): Promise<AdminV2MemberDeletionResponse> {
  const body: AdminV2MemberDeletionRequest = { userId };
  const { data } = await client.post<AdminV2MemberDeletionResponse>(
    ADMIN_V2_MEMBER_DELETION_PATH,
    body,
  );
  return data;
}

/**
 * Credits a quest rank's prize to the winner's wallet. The API requires both
 * headers: the key makes a retry answer the first credit, and the admin id
 * must be the signed-in admin's.
 */
export async function creditQuestPrize(
  body: AdminV2QuestPrizeRequest,
  headers: { idempotencyKey: string; expectedAdminId: string },
): Promise<AdminV2QuestPrizeResponse> {
  const { data } = await client.post<AdminV2QuestPrizeResponse>(
    ADMIN_V2_QUEST_PRIZE_PATH,
    body,
    {
      headers: {
        [ADMIN_V2_QUEST_PRIZE_KEY_HEADER]: headers.idempotencyKey,
        [ADMIN_V2_QUEST_PRIZE_ACTOR_HEADER]: headers.expectedAdminId,
      },
    },
  );
  return data;
}

/** The three frames and the fixed benefits. Renewals stay unrecorded until the ledger is on. */
export async function getGoGoPassSummary(): Promise<AdminV2GoGoPassSummaryResponse> {
  const { data } = await client.get<AdminV2GoGoPassSummaryResponse>(
    ADMIN_V2_GOGOPASS_PATH,
  );
  return data;
}

/** The pilot table. `q` matches a username or a member id. */
export async function getGoGoPassMembers(
  query: AdminV2GoGoPassMembersQuery = {},
): Promise<AdminV2GoGoPassMembersResponse> {
  const { data } = await client.get<AdminV2GoGoPassMembersResponse>(
    ADMIN_V2_GOGOPASS_MEMBERS_PATH,
    { params: query },
  );
  return data;
}

/** One member's side panel. The id is encoded in the path. */
export async function getGoGoPassMember(
  userId: string,
): Promise<AdminV2GoGoPassMemberResponse> {
  const { data } = await client.get<AdminV2GoGoPassMemberResponse>(
    adminV2GoGoPassMemberPath(userId),
  );
  return data;
}

/** Give later (#6151): newest first. Works while the switch is off. */
export async function listPointGrants(
  query: AdminV2PointGrantsQuery = {},
): Promise<AdminV2PointGrantsResponse> {
  const { data } = await client.get<AdminV2PointGrantsResponse>(
    ADMIN_V2_POINT_GRANTS_PATH,
    { params: query },
  );
  return data;
}

/**
 * Asks for a grant to be given later or after approval. The key makes a retry
 * answer the first request. Answers 503 while the switch is off.
 */
export async function askPointGrant(
  body: AdminV2PointGrantAskRequest,
  idempotencyKey: string,
): Promise<AdminV2PointGrantAskResponse> {
  const { data } = await client.post<AdminV2PointGrantAskResponse>(
    ADMIN_V2_POINT_GRANTS_PATH,
    body,
    { headers: { [ADMIN_V2_POINT_GRANTS_KEY_HEADER]: idempotencyKey } },
  );
  return data;
}

/** Another admin approves a `waiting_approval` grant. Answers 503 while the switch is off. */
export async function approvePointGrant(
  id: string,
): Promise<AdminV2PointGrantOutcomeResponse> {
  const { data } = await client.post<AdminV2PointGrantOutcomeResponse>(
    adminV2PointGrantApprovePath(id),
  );
  return data;
}

/** Cancels a `scheduled` or `waiting_approval` grant. Works while the switch is off. */
export async function cancelPointGrant(
  id: string,
  body: AdminV2PointGrantCancelRequest,
): Promise<AdminV2PointGrantOutcomeResponse> {
  const { data } = await client.post<AdminV2PointGrantOutcomeResponse>(
    adminV2PointGrantCancelPath(id),
    body,
  );
  return data;
}
