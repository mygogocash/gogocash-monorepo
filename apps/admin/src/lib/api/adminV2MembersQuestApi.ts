import client from "@/lib/axios/client";
import {
  ADMIN_V2_POINT_GRANT_PATH,
  adminV2MemberSignInsPath,
  adminV2MembershipTierPath,
  adminV2ScoreHistoryPath,
} from "@gogocash/contracts";
import type {
  AdminV2MemberSignInsQuery,
  AdminV2MemberSignInsResponse,
  AdminV2MembershipTierDeleteResponse,
  AdminV2PointGrantRequest,
  AdminV2PointGrantResponse,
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
