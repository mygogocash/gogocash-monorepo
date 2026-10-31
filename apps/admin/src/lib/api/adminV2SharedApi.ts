import client from "@/lib/axios/client";
import {
  ADMIN_V2_ACTIVITY_PATH,
  ADMIN_V2_FEATURE_STATUS_PATH,
  ADMIN_V2_MEMBER_LOOKUP_PATH,
  ADMIN_V2_SUMMARY_PATHS,
  adminV2QuestLiveScoringPath,
} from "@gogocash/contracts";
import type {
  AdminV2ActivityListResponse,
  AdminV2ActivityQuery,
  AdminV2CategoriesSummary,
  AdminV2ConversionListSummary,
  AdminV2CreditScoresSummary,
  AdminV2CustomerInboxSummary,
  AdminV2FeatureStatusResponse,
  AdminV2FeeCouponsSummary,
  AdminV2MarketsSummary,
  AdminV2MembershipSummary,
  AdminV2MemberLookupResponse,
  AdminV2MyCashbackUsersSummary,
  AdminV2ProductAccessSummary,
  AdminV2QuestLiveScoring,
  AdminV2ReferralPayoutsSummary,
  AdminV2RewardsSummary,
  AdminV2SubscriptionsSummary,
  AdminV2SummaryQuery,
  AdminV2SummaryResponse,
} from "@gogocash/contracts";

/**
 * Admin redesign v2 shared reads (#4375): typed calls for the routes in
 * `packages/contracts/src/admin-v2-shared.ts`. Mock mode answers from
 * `@/lib/mockAdminV2Shared`.
 */

export async function getCustomerInboxSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2CustomerInboxSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2CustomerInboxSummary>
  >(ADMIN_V2_SUMMARY_PATHS.customerInbox, { params: query });
  return data;
}

export async function getReferralPayoutsSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2ReferralPayoutsSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2ReferralPayoutsSummary>
  >(ADMIN_V2_SUMMARY_PATHS.referralPayouts, { params: query });
  return data;
}

export async function getConversionListSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2ConversionListSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2ConversionListSummary>
  >(ADMIN_V2_SUMMARY_PATHS.conversions, { params: query });
  return data;
}

export async function getMyCashbackUsersSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2MyCashbackUsersSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2MyCashbackUsersSummary>
  >(ADMIN_V2_SUMMARY_PATHS.myCashbackUsers, { params: query });
  return data;
}

export async function getCreditScoresSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2CreditScoresSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2CreditScoresSummary>
  >(ADMIN_V2_SUMMARY_PATHS.creditScores, { params: query });
  return data;
}

export async function getMembershipSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2MembershipSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2MembershipSummary>
  >(ADMIN_V2_SUMMARY_PATHS.membership, { params: query });
  return data;
}

export async function getSubscriptionsSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2SubscriptionsSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2SubscriptionsSummary>
  >(ADMIN_V2_SUMMARY_PATHS.subscriptions, { params: query });
  return data;
}

export async function getProductAccessSummary(): Promise<
  AdminV2SummaryResponse<AdminV2ProductAccessSummary>
> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2ProductAccessSummary>
  >(ADMIN_V2_SUMMARY_PATHS.productAccess);
  return data;
}

export async function getCategoriesSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2CategoriesSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2CategoriesSummary>
  >(ADMIN_V2_SUMMARY_PATHS.categories, { params: query });
  return data;
}

export async function getFeeCouponsSummary(
  query: AdminV2SummaryQuery = {},
): Promise<AdminV2SummaryResponse<AdminV2FeeCouponsSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2FeeCouponsSummary>
  >(ADMIN_V2_SUMMARY_PATHS.feeCoupons, { params: query });
  return data;
}

export async function getMarketsSummary(): Promise<
  AdminV2SummaryResponse<AdminV2MarketsSummary>
> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2MarketsSummary>
  >(ADMIN_V2_SUMMARY_PATHS.markets);
  return data;
}

/** #4177: the Rewards and compensation frames; the route takes no filters. */
export async function getRewardsSummary(): Promise<
  AdminV2SummaryResponse<AdminV2RewardsSummary>
> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2RewardsSummary>
  >(ADMIN_V2_SUMMARY_PATHS.rewards);
  return data;
}

export async function getPlatformActivity(
  query: AdminV2ActivityQuery = {},
): Promise<AdminV2ActivityListResponse> {
  const { data } = await client.get<AdminV2ActivityListResponse>(
    ADMIN_V2_ACTIVITY_PATH,
    { params: query },
  );
  return data;
}

export async function getFeatureStatus(): Promise<AdminV2FeatureStatusResponse> {
  const { data } = await client.get<AdminV2FeatureStatusResponse>(
    ADMIN_V2_FEATURE_STATUS_PATH,
  );
  return data;
}

export async function lookupMember(
  q: string,
): Promise<AdminV2MemberLookupResponse> {
  const { data } = await client.get<AdminV2MemberLookupResponse>(
    ADMIN_V2_MEMBER_LOOKUP_PATH,
    { params: { q } },
  );
  return data;
}

export async function getQuestLiveScoring(
  questId: string,
): Promise<AdminV2QuestLiveScoring> {
  const { data } = await client.get<AdminV2QuestLiveScoring>(
    adminV2QuestLiveScoringPath(questId),
  );
  return data;
}
