import client from "@/lib/axios/client";
import {
  ADMIN_V2_MEMBER_MERGE_PATH,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_PATH,
} from "@gogocash/contracts";
import type {
  AdminV2MemberMergePreviewResponse,
  AdminV2MemberMergeRequest,
  AdminV2MemberMergeResponse,
} from "@gogocash/contracts";

/**
 * Admin redesign v2, Phase 5 slice 4 (#4379): typed calls for the merge
 * routes in `packages/contracts/src/admin-v2-member-merge.ts`. Mock mode
 * answers from `@/lib/mockAdminV2MemberMerge`. The page is #4337; the
 * server is #4336.
 */

/** The compare sheet for the profile member and the account just found. */
export async function previewMemberMerge(
  userId: string,
  otherUserId: string,
): Promise<AdminV2MemberMergePreviewResponse> {
  const { data } = await client.get<AdminV2MemberMergePreviewResponse>(
    ADMIN_V2_MEMBER_MERGE_PREVIEW_PATH,
    { params: { userId, otherUserId } },
  );
  return data;
}

/**
 * A merge with four pictures is about 5.6 MB of JSON. Past two minutes the
 * upload is given up as a network error, so the page offers Try again with
 * the same `mergeId` instead of "Merging…" for ever.
 */
const MERGE_WRITE_TIMEOUT_MS = 120_000;

/**
 * Merges the closing account into the kept one. The same `mergeId` is a
 * retry: read `duplicate`, and only a false one moved money.
 */
export async function mergeMemberAccounts(
  body: AdminV2MemberMergeRequest,
): Promise<AdminV2MemberMergeResponse> {
  const { data } = await client.post<AdminV2MemberMergeResponse>(
    ADMIN_V2_MEMBER_MERGE_PATH,
    body,
    { timeout: MERGE_WRITE_TIMEOUT_MS },
  );
  return data;
}
