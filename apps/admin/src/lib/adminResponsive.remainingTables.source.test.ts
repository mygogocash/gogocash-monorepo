import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const remainingTables = [
  "src/components/user/MyCashbackUsersTable.tsx",
  "src/components/admin/AdminUsersTable.tsx",
  "src/components/banner/BannerTable.tsx",
  "src/components/banner/AppOpenPopupStatusTable.tsx",
  "src/components/banner/BannerInactiveSlotsSection.tsx",
  "src/components/category/CategoryTable.tsx",
  "src/components/policy/PolicyTable.tsx",
  "src/components/quest/QuestTable.tsx",
  "src/components/partners/PartnersTable.tsx",
  "src/components/membership/MembershipManagement.tsx",
  "src/components/subscription/SubscriptionManagement.tsx",
  "src/components/credit-score/CreditScoreManagement.tsx",
  "src/components/credit-score/UserScoringPanel.tsx",
  "src/components/referral/ReferralManagement.tsx",
  "src/components/catalog/CatalogManagementClient.tsx",
  "src/components/coupon/CouponHistoryTable.tsx",
  "src/components/coupon/WithdrawFeeCouponTable.tsx",
  "src/components/coupon/FormCoupon.tsx",
  "src/components/offer/ProductTypeTable.tsx",
  "src/components/activity/PlatformActivityTable.tsx",
  "src/components/transaction/TransactionsManagement.tsx",
  "src/components/deeplink/DeeplinkTable.tsx",
  "src/components/ecommerce/RecentActivity.tsx",
  "src/components/ecommerce/DashboardQuestAnalyticsSection.tsx",
  "src/components/points/PointTransactionSummaryTable.tsx",
  "src/components/reward/RewardHistoryTable.tsx",
  "src/components/withdraw/BenefitsBillingHistory.tsx",
  "src/components/withdraw/MyCashbackBalancesTable.tsx",
  "src/components/user/ViewMyCashback.tsx",
  "src/components/market/MarketAvailabilityPanel.tsx",
  "src/components/market/MarketsIndex.tsx",
  "src/components/search-config/SearchConfigManagement.tsx",
  "src/components/search-config/SearchRulesSummary.tsx",
  "src/components/auth-provider-config/AuthProviderAvailabilityMatrix.tsx",
  "src/components/partners/PartnerDetail.tsx",
  // #3478: the member page's Login Tracking table moved here from WithdrawDetail.
  "src/components/user/MemberSignInsTab.tsx",
  "src/app/(admin)/(others-pages)/executive/ExecutiveDashboardPageClient.tsx",
] as const;

describe("remaining admin tables", () => {
  it("given the other list screens > then each wide list uses the shared sideways scroller", () => {
    for (const rel of remainingTables) {
      const source = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(source, rel).toContain("ADMIN_TABLE_SCROLL_CLASS");
    }
  });
});
